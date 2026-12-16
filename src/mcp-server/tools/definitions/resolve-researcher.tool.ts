/**
 * @fileoverview Disambiguate an author name to a verified ORCID iD. Returns a
 * ranked candidate list with transparent disambiguation signals: name match type,
 * institution overlap, and anchor type (doi/pmid/none).
 * @module mcp-server/tools/definitions/resolve-researcher.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { joinNotices } from '@/mcp-server/tools/notices.js';
import { blockquote, singleLine } from '@/mcp-server/tools/third-party-text.js';
import { unsearchableValue } from '@/mcp-server/tools/unsearchable-value.js';
import { getOrcidService } from '@/services/orcid/orcid-service.js';
import {
  DOI_INPUT_PATTERN,
  doiSelfClause,
  escapeSolrValue,
  isInitial,
  isSearchableValue,
  PMID_INPUT_PATTERN,
  splitNameWords,
  stripIdentifierPrefix,
} from '@/services/orcid/solr-query.js';
import { foldForMatching, foldNameForMatching } from '@/services/orcid/text-folding.js';
import type { ExpandedSearchResult } from '@/services/orcid/types.js';

/**
 * Generic organization words that carry no disambiguating signal on their own. A name — or
 * a matched run — made of nothing but these words can't establish institution overlap, so
 * a bare "university"/"institute" never marks unrelated institutions as overlapping (#20),
 * in English or in the other languages ORCID affiliations commonly use (#46).
 *
 * Entries are folded (no accents, lowercase). Short connectives are included for exact
 * name comparisons, where short tokens are retained. The non-English entries are the same
 * concepts as the English ones, taken from live ORCID `affiliation-org-name` values. A word
 * that names a specific place or institution stays out even when it is also common ("para" is
 * the Brazilian state Pará, as in "Universidade Federal do Pará"; "dell" is the Italian
 * "dell'" but also "Dell Medical School").
 */
const ORG_STOPWORDS = new Set([
  'university',
  'universities',
  'institute',
  'institutes',
  'institution',
  'institutions',
  'college',
  'colleges',
  'school',
  'schools',
  'department',
  'departments',
  'dept',
  'center',
  'centre',
  'centers',
  'centres',
  'laboratory',
  'laboratories',
  'lab',
  'labs',
  'hospital',
  'hospitals',
  'of',
  'the',
  'and',
  'for',
  'national',
  'state',
  // University (es, pt, it, ca/de, fr, nl, sv/da/no) and its adjective forms.
  'universidad',
  'universidade',
  'universita',
  'universitat',
  'universite',
  'universiteit',
  'universitet',
  'universitetet',
  'universitario',
  'universitaria',
  'universitaire',
  'universitetssjukhuset',
  // Institute (fr/de, es/pt, it, nl, no, sv) and the Swedish department word.
  'institut',
  'instituto',
  'istituto',
  'instituut',
  'institutt',
  'institutet',
  'institutionen',
  // College and school.
  'colegio',
  'escuela',
  'escola',
  'ecole',
  'scuola',
  'hochschule',
  'hogeschool',
  'hogskolan',
  'hogskola',
  'skole',
  // Center and laboratory.
  'centro',
  'zentrum',
  'senter',
  'laboratoire',
  'laboratorio',
  'laboratorium',
  // Hospital.
  'hopital',
  'ospedale',
  'sjukhus',
  'sykehus',
  'ziekenhuis',
  // National and state.
  'nacional',
  'nazionale',
  'nationale',
  'nationaal',
  'estadual',
  // Connectives and articles retained in exact matches ("Università degli Studi di").
  'a',
  'af',
  'al',
  'at',
  'av',
  'da',
  'das',
  'de',
  'del',
  'den',
  'der',
  'des',
  'di',
  'do',
  'dos',
  'du',
  'e',
  'en',
  'et',
  'fur',
  'i',
  'in',
  'la',
  'las',
  'le',
  'les',
  'los',
  'och',
  'og',
  'til',
  'und',
  'van',
  'von',
  'y',
  'degli',
  'della',
  'delle',
  'voor',
  'studi',
]);

/** Rejection text for an empty or whitespace-only `name`; also the synthesized recovery hint. */
const BLANK_NAME_MESSAGE =
  'Provide a non-blank author name to disambiguate, such as "Jennifer Doudna" or "J. Doudna".';

/** The most candidates one search stage requests, and so the most the ranking can cover. */
const MAX_CANDIDATES = 20;

/** Name match type based on how well the result name matches input. */
type NameMatchType = 'exact' | 'partial' | 'other-name' | 'none';

/** A supplied DOI or PMID: its bare value and the clause every stage carries it as. */
type Anchor = { type: 'doi' | 'pmid'; value: string; clause: string };

/** Format supplied anchors as `"DOI 10.x"` or `"DOI 10.x and PMID 123"`. */
function formatSuppliedAnchors(anchors: Anchor[]): string {
  return anchors.map((a) => `${a.type.toUpperCase()} ${a.value}`).join(' and ');
}

/**
 * Notice part when both anchors were supplied and only `matched` matched the name (#88):
 * no combined-anchor stage found a record carrying both, so these candidates come from the
 * single-anchor name union before anchor-only fallback.
 */
function singleAnchorNameNotice(name: string, anchors: Anchor[], matched: Anchor): string {
  return `No record matched "${name}" with both ${formatSuppliedAnchors(anchors)}; these candidates matched the name with the ${matched.type.toUpperCase()} anchor.`;
}

/**
 * Notice part for candidates an anchor-only stage found (#85): no name stage matched a record
 * with every anchor supplied, and these were found by `answered` alone. With both anchors
 * supplied they may still hold the named person, so they are not called other people.
 */
function anchorOnlyNotice(name: string, anchors: Anchor[], answered: Anchor): string {
  return `No record matched "${name}" with ${formatSuppliedAnchors(anchors)}; these candidates were found by the ${answered.type.toUpperCase()} alone.`;
}

/**
 * Notice part when every search stage returned zero candidates (#88): names every supplied
 * anchor so a dual-anchor miss never hides the PMID behind DOI precedence.
 */
function emptyResultNotice(name: string, anchors: Anchor[]): string {
  const [only] = anchors;
  if (!only) {
    return `No ORCID records found matching "${name}". Try a different spelling or use orcid_search_researchers with a broader query.`;
  }
  if (anchors.length === 1) {
    const label = only.type.toUpperCase();
    return `No ORCID records found matching "${name}" with the provided ${label} anchor. Verify the ${label} is correct or try without the anchor using orcid_search_researchers.`;
  }
  const labels = anchors.map((a) => a.type.toUpperCase()).join(' and ');
  return `No ORCID records found matching "${name}" with the provided ${labels} anchors. Verify the ${labels} are correct or try without the anchors using orcid_search_researchers.`;
}

/**
 * Notice part when the ranking covers `ranked` of `total` matches (#85), `''` when it covers
 * them all: a larger `rows` while `rows` is below what one stage can rank, and the search
 * tool's paging step once the matches outnumber the candidate cap.
 */
function rankingNotice(ranked: number, total: number, rows: number): string {
  if (total <= ranked) return '';
  const rankable = Math.min(total, MAX_CANDIDATES);
  return joinNotices(
    `The ranking covers ${ranked} of ${total.toLocaleString('en-US')} records matching queryUsed.`,
    rows < rankable &&
      `Call again with rows: ${rankable} to rank ${rankable === total ? 'all of them' : `the first ${rankable}`}.`,
    total > MAX_CANDIDATES &&
      `To list the records not ranked here, call orcid_search_researchers with query set to queryUsed and start: ${ranked}; it returns them in ORCID's relevance order, without match signals.`,
  );
}

/**
 * Read a "Family, Given" name — exactly one comma, both sides non-blank — as "Given Family",
 * the order the phrase clause and the name comparison expect (#53). Any other name is trimmed.
 */
function reorderCommaName(name: string): string {
  const parts = name.split(',');
  if (parts.length === 2) {
    const [family, given] = parts.map((part) => part.trim());
    if (family && given) return `${given} ${family}`;
  }
  return name.trim();
}

/**
 * The words of a name ORCID can search. ORCID drops punctuation standing alone, so counting it
 * as a word would read "J. -" as a byline and search a bare `J*` (#110).
 */
function searchableNameWords(name: string): string[] {
  return splitNameWords(name).filter(isSearchableValue);
}

/** Match either name field and add up both scores, so a record matching in both ranks first. */
function nameFieldGroup(expression: string): string {
  return `(given-and-family-names:${expression} OR credit-name:${expression})`;
}

/**
 * The clause for a phrase of two or more words: the given and family names, or a credit name on
 * a record those do not match. Lucene adds up the scores of every OR branch a record matches and
 * few records publish a credit name, so overlapping branches rank a longer name that has one
 * ("José García Moros") above the exact name without one. The exclusion stops the double score,
 * and the weight keeps a given and family match ahead of a credit-name-only one (#109).
 */
function namePhraseClause(phrase: string): string {
  return `(given-and-family-names:${phrase}^4 OR (credit-name:${phrase} -given-and-family-names:${phrase}))`;
}

/**
 * The byline clause for a name with initials (#53); undefined when the name has no initial or
 * no other searchable word. Two or more other words form a phrase whose slop absorbs the
 * dropped initials ("Jennifer A. Doudna" → `"Jennifer Doudna"~1`), which keeps phrase precision
 * where an AND of the words would rank repeated-word names ("Wei Wei Wang") above exact ones.
 * One other word pairs with the first initial as a prefix term
 * ("J. Doudna" → `("Doudna" AND J*)`). That clause is so broad that it ranks better with both
 * fields scored: a credit name matching it is usually the person asked for. A bare initial
 * needs no escaping.
 */
function bylineClause(name: string): string | undefined {
  const words = searchableNameWords(name);
  const initials = words.filter(isInitial);
  const others = words.filter((word) => !isInitial(word));
  const [firstInitial] = initials;
  if (!firstInitial || others.length === 0) return undefined;
  const phrase = escapeSolrValue(others.join(' '));
  if (others.length > 1) return namePhraseClause(`"${phrase}"~${initials.length}`);
  return nameFieldGroup(`("${phrase}" AND ${firstInitial.normalize('NFC')}*)`);
}

/**
 * Folded words of a name for token comparison; periods separate words ("J.A." → j, a). A dash
 * joins the words beside it ("Min-Jun" → minjun) unless `fold` reads it as a space.
 */
function matchTokens(name: string, fold = foldForMatching): string[] {
  return fold(name.replace(/\./g, ' ')).split(/\s+/).filter(Boolean);
}

function computeNameMatch(candidate: ExpandedSearchResult, inputName: string): NameMatchType {
  // Accent-insensitive on both sides (#35): a record often carries the ASCII rendering of an
  // accented name, and the input may be either form. A dash is compared both ways — dropped
  // ("Min-Jun" = "Minjun") and read as a space ("Jean-Pierre" = "Jean Pierre") — since a name
  // is written in both spellings.
  const joined = (s: string) => foldForMatching(s).trim();
  const spaced = (s: string) => foldNameForMatching(s).trim();

  const inputJoined = joined(inputName);
  // A name with no letters or digits left has nothing to compare — and would otherwise
  // equal the empty string of a candidate with no credit name.
  if (!inputJoined) return 'none';
  const inputSpaced = spaced(inputName);
  const isInputName = (s: string) => joined(s) === inputJoined || spaced(s) === inputSpaced;

  // Build full names from candidate
  const fullName = [candidate.givenNames, candidate.familyNames].filter(Boolean).join(' ');
  const creditName = candidate.creditName ?? '';

  if (isInputName(fullName) || isInputName(creditName)) {
    return 'exact';
  }

  // First-initial prefix matching applies only when the input has at least two words and
  // either starts with a Latin initial ("J. Doudna", "J. A. Doudna", "J.-L. Picard") or has
  // one non-initial word ("Doudna J.", "Steinegger M."). That keeps a middle initial in a
  // full name ("Alice M. Steinegger") from matching another researcher's first given name
  // (#96), and prevents a lone initial ("J.") from matching every name starting with J.
  // When non-initial words exist, all Latin initials are dropped from `wordTokens` while
  // `needed` stays based on the unfiltered token count, so middle or secondary initials never
  // satisfy token overlap on their own.
  const words = searchableNameWords(inputName);
  const [leadWord] = words;
  const othersCount = words.filter((word) => !isInitial(word)).length;
  const firstInitial =
    words.length >= 2 && ((leadWord !== undefined && isInitial(leadWord)) || othersCount === 1)
      ? words.find(isInitial)
      : undefined;
  const initial = firstInitial ? foldForMatching(firstInitial) : '';
  // The input's words joined at a dash and split at it ("Jean-Luc" → jeanluc; jean, luc), so a
  // dashed input word offers its parts as a dashed record word does.
  const inputForms = [matchTokens(inputName), matchTokens(inputName, foldNameForMatching)].map(
    (tokens) => {
      const initialAt = initial ? tokens.indexOf(initial) : -1;
      return {
        initialAt,
        needed: Math.min(2, tokens.length),
        wordTokens:
          othersCount > 0
            ? tokens.filter((t) => !isInitial(t))
            : tokens.filter((_, i) => i !== initialAt),
      };
    },
  );
  const covers = (name: string, firstWord: string | undefined) => {
    // A dashed record word offers its whole and its parts, so "Wei" matches in "Qian-Wei".
    const candidateWords = new Set([
      ...matchTokens(name),
      ...matchTokens(name, foldNameForMatching),
    ]);
    const initialHit = initial && firstWord?.startsWith(initial) ? 1 : 0;
    return inputForms.some(
      ({ initialAt, needed, wordTokens }) =>
        wordTokens.filter((t) => candidateWords.has(t)).length +
          (initialAt !== -1 ? initialHit : 0) >=
        needed,
    );
  };

  if (
    covers(fullName, matchTokens(candidate.givenNames ?? '')[0]) ||
    (creditName && covers(creditName, matchTokens(creditName)[0]))
  ) {
    return 'partial';
  }

  // Check other-names
  for (const otherName of candidate.otherNames) {
    if (isInputName(otherName)) return 'other-name';
    if (covers(otherName, matchTokens(otherName)[0])) return 'other-name';
  }

  return 'none';
}

/**
 * Fold an institution name and keep its word order. Punctuation separates words
 * ("Max-Planck-Institute" → max, planck, institute) before the accent-insensitive fold
 * (#35), so "Université de Montréal" and "Universite de Montreal" produce the same words.
 */
function normalizeInstitutionName(name: string): string {
  return foldForMatching(name.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when the shorter content-word sequence appears as a contiguous run inside the
 * longer one, and that run carries at least one non-generic word.
 *
 * Requiring the whole of one name to appear inside the other is what closes #27: a single
 * shared proper noun ("washington") no longer matches wherever it happens to appear, since
 * "university of washington" is not a contiguous run of "george washington university".
 * Abbreviated forms still match, because the abbreviation's content words are a run of the
 * full name ("UC Berkeley" → "University of California, Berkeley").
 *
 * Known residual: a name that is a genuine prefix or suffix of a different institution's
 * name still matches — "Washington University" is a contiguous run of "George Washington
 * University". Anchoring the run (rejecting a match preceded by another content word)
 * would close it, but would also reject "UC Berkeley" against "University of California,
 * Berkeley" and "Genomics Institute" against "Innovative Genomics Institute", which are
 * both correct matches. The narrower false positive is the better trade.
 */
function sharesWholeRun(a: string[], b: string[]): boolean {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (shorter.length === 0) return false;
  // A run of nothing but generic org words ("institute", "university") is not a signal.
  if (!shorter.some((t) => !ORG_STOPWORDS.has(t))) return false;

  for (let i = 0; i + shorter.length <= longer.length; i++) {
    if (shorter.every((t, j) => longer[i + j] === t)) return true;
  }
  return false;
}

/** Prepare the input affiliation once for all candidates in the ranking. */
function institutionOverlapMatcher(
  affiliation: string | undefined,
): (candidate: ExpandedSearchResult) => boolean {
  if (!affiliation) return () => false;
  const normalized = normalizeInstitutionName(affiliation);
  const words = normalized.split(' ');
  if (!normalized || words.every((word) => ORG_STOPWORDS.has(word))) return () => false;

  // Short words carry identity in an exact name (MIT, University of Ulm). For a partial
  // match keep the length filter, so UC Berkeley still overlaps University of California, Berkeley.
  const contentWords = words.filter((word) => word.length > 3);
  return (candidate) =>
    candidate.institutionNames.some((institution) => {
      const candidateName = normalizeInstitutionName(institution);
      return (
        candidateName === normalized ||
        sharesWholeRun(
          contentWords,
          candidateName.split(' ').filter((word) => word.length > 3),
        )
      );
    });
}

export const orcidResolveResearcher = tool('orcid_resolve_researcher', {
  title: 'Resolve ORCID Researcher',
  description:
    'Disambiguate an author name to a verified ORCID iD. Returns ranked candidates (5 by default, at most 20 per search stage) with transparent disambiguation signals — name match type (exact/partial/other-name/none), institution overlap flag, and whether a DOI or PMID anchor was used in the query — plus the other names listed on each record. Searches given and family names and published credit names as exact phrases first, then with byline initials (J. Doudna, Jennifer A. Doudna). Other names are a later fallback. A DOI or PMID anchor is near-deterministic — it filters to researchers who have linked that specific work to their ORCID record; when both are supplied and no name stage matches both together, each anchor is tried with the name (DOI then PMID) before falling back to each anchor alone, and the notice says which anchor matched or answered alone. The ranking covers only the candidates returned: when totalFound is larger, the notice gives the rows value that ranks more and the orcid_search_researchers call that lists the rest, without match signals. Use this tool (not orcid_search_researchers) when the input is an ambiguous name that needs ranked disambiguation. No synthetic scores are used — raw signals only.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z.object({
    name: z
      .string()
      .min(1, { message: BLANK_NAME_MESSAGE, abort: true })
      .refine((name) => name.trim().length > 0, { message: BLANK_NAME_MESSAGE })
      .describe(
        'Author name to disambiguate: a full name ("Jennifer Doudna"), a byline with initials ("J. Doudna", "J.-L. Picard"), or "Family, Given" ("Doudna, Jennifer", read as Jennifer Doudna). Exact phrases across full and credit names precede byline and other-name fallbacks. A value with no letter, digit, or emoji is rejected.',
      ),
    affiliation: z
      .string()
      .optional()
      .describe(
        "Researcher's institution or organization name. Used for institution overlap scoring and optionally as a search constraint. Blank means unset; a value with no letter, digit, or emoji is rejected.",
      ),
    doi: z
      .string()
      .regex(
        DOI_INPUT_PATTERN,
        'Provide doi as a complete DOI (10.1126/science.1225829), optionally prefixed by doi: or a doi.org URL; omit it or leave it blank when unknown.',
      )
      .optional()
      .describe(
        'Complete DOI of a work authored by this researcher, bare (10.1126/science.1225829), with a doi.org, dx.doi.org, or www.doi.org URL, or with a doi: label. Requires 10., digits, a slash, and a non-whitespace suffix; blank means unset. Acts as a near-deterministic anchor — filters to researchers who linked this DOI to their ORCID record, matched in any letter case and whether the record holds it bare or as one of those forms.',
      ),
    pmid: z
      .string()
      .regex(
        PMID_INPUT_PATTERN,
        'Provide pmid as digits (22745249), optionally prefixed by PMID: or a PubMed URL; omit it or leave it blank when unknown.',
      )
      .optional()
      .describe(
        'Numeric PubMed ID of a work authored by this researcher, bare (22745249), as PMID:22745249, or as a pubmed.ncbi.nlm.nih.gov or ncbi.nlm.nih.gov/pubmed URL. Blank means unset; a label or URL without digits is invalid. Acts as a near-deterministic anchor — filters to researchers who linked this PMID to their ORCID record.',
      ),
    rows: z
      .number()
      .int()
      .min(1)
      .max(10000)
      .default(5)
      .describe(
        'Candidates to return. Default 5; a larger value returns at most 20 per search stage and says so.',
      ),
  }),

  output: z.object({
    candidates: z
      .array(
        z
          .object({
            orcidId: z.string().describe('Candidate ORCID iD (bare format).'),
            orcidUri: z.string().describe('Full ORCID URI.'),
            givenNames: z.string().optional().describe('Given names from the ORCID record.'),
            familyNames: z.string().optional().describe('Family name from the ORCID record.'),
            creditName: z.string().optional().describe('Published credit name, if set.'),
            otherNames: z
              .array(z.string().describe('Alternative name.'))
              .describe('Other names listed on the ORCID record.'),
            institutionNames: z
              .array(z.string().describe('Institution name.'))
              .describe('Affiliated institutions from the ORCID record.'),
            nameMatchType: z
              .enum(['exact', 'partial', 'other-name', 'none'])
              .describe(
                'How closely the candidate matches the input name, compared case- and accent-insensitively (José = Jose): exact (the full or credit name matches), partial (name token overlap, with the first-name prefix for eligible leading or single-surname initials), other-name (match on an alternate name), or none.',
              ),
            institutionOverlap: z
              .boolean()
              .describe(
                "True for a folded exact institution name, including a short acronym, or a contiguous run of the full name's content words. Generic-only names and runs carry no overlap signal.",
              ),
            anchorType: z
              .enum(['doi', 'pmid', 'none'])
              .describe(
                'Type of identifier anchor used in the query: doi, pmid, or none. A doi or pmid anchor means the candidate has linked that work to their ORCID record.',
              ),
          })
          .describe('Disambiguation candidate with transparency signals.'),
      )
      .describe(
        'Ranked candidates, ordered by name match quality then institution overlap. The ranking covers only these: totalFound counts every record matching queryUsed, and when it is larger the notice says how to reach the rest.',
      ),
  }),

  errors: [
    {
      reason: 'unsearchable_value',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'name or a non-blank affiliation has no letter, digit, or emoji, so ORCID would ignore it and search on the rest.',
      recovery:
        'Set the named field to a value with at least one letter or digit; affiliation can be omitted instead, name is required.',
    },
    {
      reason: 'query_failed',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'ORCID rejects a search built from the supplied name, affiliation, or identifier anchor.',
      recovery:
        'Check name for stray punctuation and verify doi or pmid is a real identifier, then retry with affiliation omitted.',
    },
  ],

  // Agent-facing context: the queries used, total match count, and the notice (candidate cap,
  // anchor-only answer, ranking coverage, or empty-result guidance).
  // Reaches both structuredContent and content[] without a format() entry.
  enrichment: {
    queryUsed: z
      .string()
      .describe(
        'The Solr query that produced the returned candidates — the primary query, or the last fallback stage run when the primary found nothing. Paired with totalFound.',
      ),
    relaxedQuery: z
      .string()
      .optional()
      .describe(
        'The last fallback stage run (byline initials, affiliation dropped, other names, name with one anchor when both were supplied, or an anchor alone), present only when the primary query found nothing.',
      ),
    totalFound: z
      .number()
      .describe(
        'Total ORCID records matching queryUsed (the query that produced the returned candidates).',
      ),
    primaryQuery: z
      .string()
      .describe(
        'The primary, most-constrained Solr query attempted first (exact name phrase + optional anchor + optional affiliation). Always populated; equals queryUsed when no fallback ran.',
      ),
    primaryTotalFound: z
      .number()
      .describe(
        'Total ORCID records matching primaryQuery. Zero when the primary query found nothing and a relaxed fallback produced the returned candidates.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'One string joining, in order: the requested/effective candidate cap; when both anchors were supplied and only one matched the name, or when candidates were found by a DOI or PMID anchor alone, which anchor produced them; and, when totalFound exceeds the candidates returned, how many the ranking covers, the rows value that ranks more, and the orcid_search_researchers call that lists the rest. With no candidates, the cap and recovery guidance instead.',
      ),
  },

  enrichmentTrailer: {
    queryUsed: { label: 'Query Used' },
    relaxedQuery: { label: 'Relaxed Query' },
    totalFound: { label: 'Total Found' },
    primaryQuery: { label: 'Primary Query' },
    primaryTotalFound: { label: 'Primary Total Found' },
    // The notice quotes the caller's name and anchors as written, so structuredContent carries
    // them raw; only this rendering escapes the whole notice, which is plain text throughout.
    notice: { render: (notice) => blockquote(escapeMarkdownInline(String(notice))) },
  },

  async handler(input, ctx) {
    // ORCID answers a clause with nothing searchable in it by dropping the clause, so the
    // candidates would be reported as matching a name or affiliation that was never searched.
    if (!isSearchableValue(input.name)) {
      const { message, data } = unsearchableValue('name', '"Jennifer Doudna"');
      throw ctx.fail('unsearchable_value', message, data);
    }
    const affiliation = input.affiliation?.trim();
    if (affiliation && !isSearchableValue(affiliation)) {
      const { message, data } = unsearchableValue(
        'affiliation',
        '"University of California, Berkeley"',
        'resolve the name without it',
      );
      throw ctx.fail('unsearchable_value', message, data);
    }

    const service = getOrcidService();
    const effectiveRows = Math.min(input.rows, MAX_CANDIDATES);
    ctx.log.info('orcid_resolve_researcher', {
      name: input.name,
      hasAffiliation: !!input.affiliation,
      hasDoi: !!input.doi,
      hasPmid: !!input.pmid,
    });

    // Every search stage (primary, affiliation-relaxed, anchor-only) goes through here so
    // an upstream rejection carries the contract's recovery hint no matter which one fired.
    // Transient conditions keep their original code so the client retains the retryable
    // signal — the service layer has already exhausted its retry budget.
    const search = async (q: string) => {
      try {
        return await service.expandedSearch({ q, rows: effectiveRows }, ctx);
      } catch (err) {
        if (
          ctx.signal.aborted ||
          (err instanceof Error && err.name === 'AbortError') ||
          (err instanceof McpError &&
            (err.code === JsonRpcErrorCode.ServiceUnavailable ||
              err.code === JsonRpcErrorCode.Timeout ||
              err.code === JsonRpcErrorCode.RateLimited))
        ) {
          throw err;
        }
        throw ctx.fail(
          'query_failed',
          `ORCID could not complete the search for query: ${q}`,
          undefined,
          { cause: err },
        );
      }
    };

    // Model every supplied anchor as its own clause, highest precedence first (DOI before
    // PMID): the DOI as one regex term matching every letter case and URL form it may be
    // deposited in (#84), the PMID escaped and phrase-quoted (#47). The anchor-only fallback
    // retries each independently so a valid anchor is never discarded when a wrong one zeroes
    // out the combined query. A URL-form identifier is reduced to the bare one; one that is
    // genuinely blank anchors nothing; malformed nonblank inputs fail validation.
    const anchorClauses: Anchor[] = [];
    const doi = input.doi && stripIdentifierPrefix('doi', input.doi);
    if (doi) {
      anchorClauses.push({ type: 'doi', value: doi, clause: doiSelfClause(doi) });
    }
    const pmid = input.pmid && stripIdentifierPrefix('pmid', input.pmid);
    if (pmid) {
      anchorClauses.push({
        type: 'pmid',
        value: pmid,
        clause: `pmid-self:"${escapeSolrValue(pmid)}"`,
      });
    }

    // A "Family, Given" name is read as "Given Family" before any clause is built or compared.
    const name = reorderCommaName(input.name);
    const affiliationClause = affiliation
      ? `affiliation-org-name:"${escapeSolrValue(affiliation)}"`
      : undefined;
    // Every name stage carries every anchor; only the phrase and byline stages are tried with
    // the affiliation first.
    const stage = (nameClause: string, withAffiliation: boolean) =>
      [
        nameClause,
        ...anchorClauses.map((a) => a.clause),
        ...(withAffiliation && affiliationClause ? [affiliationClause] : []),
      ].join(' AND ');

    // The exact phrase always runs first, so a name that matches as written sends one query
    // (#4). The later stages run in order, each only while every earlier one found
    // nothing (#53): byline initials with the affiliation, then the phrase and the byline
    // without it, then the other names listed on records. Folding other-names into the first
    // query was rejected — a hyphenated other name ("Chih-Wei Wang") contains a common name's
    // phrase and crowds exact matches out of the candidate pool.
    const quotedName = `"${escapeSolrValue(name)}"`;
    // Many people with a single name are recorded with it twice ("Suharto Suharto"), and the
    // weighted clause ranks those records above the exact matches (#109).
    const phrase =
      searchableNameWords(name).length > 1
        ? namePhraseClause(quotedName)
        : nameFieldGroup(quotedName);
    const byline = bylineClause(name);
    const otherNames = `other-names:${quotedName}`;
    const primaryQuery = stage(phrase, true);
    const fallbackQueries = [
      ...(byline && affiliationClause ? [stage(byline, true)] : []),
      ...(affiliationClause ? [stage(phrase, false)] : []),
      ...(byline ? [stage(byline, false)] : []),
      stage(otherNames, false),
    ];

    const primaryResponse = await search(primaryQuery);

    let relaxedQuery: string | undefined;
    let finalResponse = primaryResponse;

    for (const query of fallbackQueries) {
      if (finalResponse.numFound > 0) break;
      relaxedQuery = query;
      finalResponse = await search(query);
    }

    // Dual-anchor name fallback (#88): when both anchors were supplied and no combined-anchor
    // name stage matched, try one combined name union per anchor (DOI then PMID, no
    // affiliation) before dropping the name entirely in anchor-only fallback.
    let singleAnchorNameMatch: Anchor | undefined;
    if (finalResponse.numFound === 0 && anchorClauses.length > 1) {
      const nameUnion = `(${[phrase, ...(byline ? [byline] : []), otherNames].join(' OR ')})`;
      for (const anchor of anchorClauses) {
        const query = `${nameUnion} AND ${anchor.clause}`;
        relaxedQuery = query;
        finalResponse = await search(query);
        if (finalResponse.numFound > 0) {
          singleAnchorNameMatch = anchor;
          break;
        }
      }
    }

    // Anchor-only fallback: if every name stage still found nothing, retry each supplied
    // anchor on its own — DOI first, then PMID — and report the anchor that actually matched.
    let answeredAlone: Anchor | undefined;
    if (finalResponse.numFound === 0 && anchorClauses.length > 0) {
      for (const anchor of anchorClauses) {
        relaxedQuery = anchor.clause;
        finalResponse = await search(anchor.clause);
        if (finalResponse.numFound > 0) {
          answeredAlone = anchor;
          break;
        }
      }
    }

    // The anchor that produced the candidates: the one an anchor-only or single-anchor name
    // stage matched, else the highest-precedence supplied anchor from the combined stages.
    const anchorType: Anchor['type'] | 'none' =
      answeredAlone?.type ?? singleAnchorNameMatch?.type ?? anchorClauses[0]?.type ?? 'none';

    ctx.log.info('orcid_resolve_researcher completed', {
      primaryFound: primaryResponse.numFound,
      finalFound: finalResponse.numFound,
      candidateCount: finalResponse.results.length,
    });

    const matchesInstitution = institutionOverlapMatcher(input.affiliation);
    const scored = finalResponse.results.map((r) => ({
      candidate: r,
      nameMatch: computeNameMatch(r, name),
      instOverlap: matchesInstitution(r),
    }));

    // Sort: exact > partial > other-name > none, then institution overlap within each tier
    const matchOrder: NameMatchType[] = ['exact', 'partial', 'other-name', 'none'];
    scored.sort((a, b) => {
      const aOrder = matchOrder.indexOf(a.nameMatch);
      const bOrder = matchOrder.indexOf(b.nameMatch);
      if (aOrder !== bOrder) return aOrder - bOrder;
      // Within same tier, institution overlap comes first
      if (a.instOverlap !== b.instOverlap) return a.instOverlap ? -1 : 1;
      return 0;
    });

    const candidates = scored.map(({ candidate, nameMatch, instOverlap }) => ({
      orcidId: candidate.orcidId,
      orcidUri: `https://orcid.org/${candidate.orcidId}`,
      ...(candidate.givenNames && { givenNames: candidate.givenNames }),
      ...(candidate.familyNames && { familyNames: candidate.familyNames }),
      ...(candidate.creditName && { creditName: candidate.creditName }),
      otherNames: candidate.otherNames,
      institutionNames: candidate.institutionNames,
      nameMatchType: nameMatch,
      institutionOverlap: instOverlap,
      anchorType,
    }));

    // queryUsed/totalFound must describe the SAME query — the effective query that
    // produced the returned candidates (the primary query, or the last fallback stage
    // run). primaryQuery/primaryTotalFound preserve the primary attempt.
    const effectiveQuery = relaxedQuery ?? primaryQuery;
    ctx.enrich({
      queryUsed: effectiveQuery,
      totalFound: finalResponse.numFound,
      primaryQuery,
      primaryTotalFound: primaryResponse.numFound,
    });
    if (relaxedQuery) ctx.enrich({ relaxedQuery });

    const capNotice =
      input.rows > effectiveRows &&
      `Requested rows ${input.rows}; using the maximum of ${effectiveRows} candidates per search stage.`;
    const resultNotice =
      candidates.length > 0
        ? joinNotices(
            singleAnchorNameMatch &&
              singleAnchorNameNotice(input.name, anchorClauses, singleAnchorNameMatch),
            answeredAlone && anchorOnlyNotice(input.name, anchorClauses, answeredAlone),
            rankingNotice(candidates.length, finalResponse.numFound, effectiveRows),
          )
        : emptyResultNotice(input.name, anchorClauses);
    const notice = joinNotices(capNotice, resultNotice);
    if (notice) ctx.enrich.notice(notice);

    return { candidates };
  },

  format: (result) => {
    const lines: string[] = [`## ORCID Disambiguation Results`];

    if (result.candidates.length === 0) {
      lines.push('', 'No candidates found.');
      return [{ type: 'text', text: lines.join('\n') }];
    }

    lines.push('', `**Candidates (${result.candidates.length}):**`);
    result.candidates.forEach((c, i) => {
      const nameParts = [c.givenNames, c.familyNames].filter(Boolean);
      const displayName = c.creditName ?? (nameParts.length ? nameParts.join(' ') : c.orcidId);
      lines.push('');
      lines.push(`### ${i + 1}. ${singleLine(displayName)}`);
      lines.push(`**ORCID iD:** ${c.orcidId}`);
      lines.push(`**ORCID URI:** ${c.orcidUri}`);
      if (c.givenNames) lines.push(`**Given Names:** ${singleLine(c.givenNames)}`);
      if (c.familyNames) lines.push(`**Family Names:** ${singleLine(c.familyNames)}`);
      if (c.creditName) lines.push(`**Credit Name:** ${singleLine(c.creditName)}`);
      if (c.otherNames.length) {
        lines.push(`**Other Names:** ${c.otherNames.map(singleLine).join(', ')}`);
      }
      lines.push(`**Name Match:** ${c.nameMatchType}`);
      lines.push(`**Institution Overlap:** ${c.institutionOverlap ? 'Yes' : 'No'}`);
      lines.push(`**Anchor Type:** ${c.anchorType}`);
      if (c.institutionNames.length) {
        lines.push(`**Institutions:** ${c.institutionNames.map(singleLine).join('; ')}`);
      }
    });

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
