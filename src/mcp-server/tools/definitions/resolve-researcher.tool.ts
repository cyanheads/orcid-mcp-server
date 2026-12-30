/**
 * @fileoverview Disambiguate an author name to a verified ORCID iD. Returns a
 * ranked candidate list with transparent disambiguation signals: name match type,
 * institution overlap, and anchor type (doi/pmid/none).
 * @module mcp-server/tools/definitions/resolve-researcher.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { indexedPlaceholderNotice } from '@/mcp-server/tools/deprecated-id-notice.js';
import {
  affixSpellings,
  comparableNames,
  type NameReading,
  readName,
  searchableNameWords,
  splitRunTogetherInitials,
  stripLeadingTitles,
  typedAffixesHeld,
} from '@/mcp-server/tools/name-reading.js';
import {
  accentsLeftOutNotice,
  andList,
  joinNotices,
  typedOnlyNotice,
} from '@/mcp-server/tools/notices.js';
import {
  isAbortError,
  passesThrough,
  queryFailedMessage,
} from '@/mcp-server/tools/search-failure.js';
import { blockquote, singleLine } from '@/mcp-server/tools/third-party-text.js';
import { unsearchableValue } from '@/mcp-server/tools/unsearchable-value.js';
import {
  accentPrefixClause,
  everySpellingClause,
  referencePhrases,
  takesAccents,
} from '@/services/orcid/accent-spellings.js';
import { getOrcidService } from '@/services/orcid/orcid-service.js';
import { searchFits } from '@/services/orcid/search-url.js';
import {
  DOI_INPUT_PATTERN,
  doiInputClause,
  escapeSolrValue,
  fullNameSpellings,
  hasValidDoiSuffix,
  isInitial,
  isSearchableValue,
  joinHyphenatedName,
  PMID_INPUT_PATTERN,
  phraseSpellings,
  pmidSelfClause,
  type Spelling,
  stripIdentifierPrefix,
  toNfc,
} from '@/services/orcid/solr-query.js';
import {
  foldForMatching,
  foldLatinLetters,
  foldNameForMatching,
} from '@/services/orcid/text-folding.js';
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

/**
 * Pure-CJK name characters: Han, Hangul, Hiragana, Katakana, the iteration mark `々` (U+3005),
 * and the katakana-hiragana prolonged sound mark `ー` (U+30FC), plus whitespace.
 */
const PURE_CJK_NAME =
  /^[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\u3005\u30FC\s]+$/u;

/**
 * Upper bound on unspaced CJK code points for generating `(family-name AND given-names)` splits:
 * 32 CJK code points produce 31 splits whose URL-encoded CJK bytes alone exceed
 * `31 × 32 × 9 = 8,928 > MAX_SEARCH_URL_LENGTH`, so longer inputs can never fit with splits and
 * skipping split construction keeps runtime linear while preserving the exact `unranked` output.
 */
const MAX_UNSPACED_CJK_SPLIT_CHARS = 32;

/** True when `value` has at least two Unicode code points (O(1) without array allocation). */
function hasAtLeastTwoCodePoints(value: string): boolean {
  let count = 0;
  for (const _ of value) {
    if (++count >= 2) return true;
  }
  return false;
}

/**
 * Family-name-first `(family-name AND given-names)` split clauses for pure-CJK names (#143):
 * every code-point split for an unspaced name of 2+ characters (iterated by code point so
 * surrogate pairs such as `𠮷` never tear), or the single `(family, given)` pair for a two-part
 * spaced name. Returns `[]` for mixed/other scripts, 1-char names, 3+ parts, or unspaced names
 * too long for splits to ever fit in an ORCID search URL.
 */
function cjkSplitClauses(value: string): string[] {
  const nfc = toNfc(value).trim();
  if (!nfc || !PURE_CJK_NAME.test(nfc)) return [];
  const parts = nfc.split(/\s+/);
  if (parts.length === 1) {
    const [part] = parts;
    if (!part || part.length > MAX_UNSPACED_CJK_SPLIT_CHARS * 2) return [];
    const chars = [...part];
    if (chars.length < 2 || chars.length > MAX_UNSPACED_CJK_SPLIT_CHARS) return [];
    const splits: string[] = [];
    for (let i = 1; i < chars.length; i++) {
      const family = escapeSolrValue(chars.slice(0, i).join(''));
      const given = escapeSolrValue(chars.slice(i).join(''));
      splits.push(`(family-name:"${family}" AND given-names:"${given}")`);
    }
    return splits;
  }
  if (parts.length === 2) {
    const [family, given] = parts;
    if (!family || !given) return [];
    return [
      `(family-name:"${escapeSolrValue(family)}" AND given-names:"${escapeSolrValue(given)}")`,
    ];
  }
  return [];
}

/**
 * OR `splits` into `base`'s exact-phrase clause, attaching `base` as `unranked` so `compose`
 * drops the splits cleanly when they would push the request past ORCID's URL length limit (#143).
 */
function withCjkSplits(base: Clause, splits: readonly string[]): Clause {
  if (splits.length === 0) return base;
  const suffix = ` OR ${splits.join(' OR ')})`;
  const addSplits = (compiled: string) =>
    compiled.endsWith(')') ? `${compiled.slice(0, -1)}${suffix}` : `(${compiled}${suffix}`;
  const baseEvery = base.every;
  return {
    ...clause(
      base.matches,
      (spelling) => addSplits(base.compile(spelling)),
      baseEvery && (() => addSplits(baseEvery())),
    ),
    unranked: base.unranked ?? base,
  };
}

/**
 * Merge up to `limit` unique candidates: `leading` first (deduplicated, capped at `limit`), then
 * the shortest contiguous prefix of `rest` needed to reach `limit` unique candidates, deduplicated
 * by `orcidId`. `restConsumed` is the exact `start` offset in `rest` where the next unshown
 * candidate begins — advanced past any immediately following `rest[i]` already in `leading`, so
 * paging `rest` neither skips unshown rows nor repeats an immediately-next duplicate (#153).
 */
function mergeCandidates(
  leading: readonly ExpandedSearchResult[],
  rest: readonly ExpandedSearchResult[],
  limit: number,
): { results: ExpandedSearchResult[]; restConsumed: number } {
  const results: ExpandedSearchResult[] = [];
  const seen = new Set<string>();
  const add = (candidate: ExpandedSearchResult) => {
    if (seen.has(candidate.orcidId)) return;
    seen.add(candidate.orcidId);
    results.push(candidate);
  };
  for (const candidate of leading) {
    if (results.length >= limit) break;
    add(candidate);
  }
  let restConsumed = 0;
  for (const candidate of rest) {
    if (results.length >= limit) break;
    restConsumed++;
    add(candidate);
  }
  while (restConsumed < rest.length) {
    const next = rest[restConsumed];
    if (!next || !seen.has(next.orcidId)) break;
    restConsumed++;
  }
  return { results, restConsumed };
}

/** Rejection text for an empty or whitespace-only `name`; also the synthesized recovery hint. */
const BLANK_NAME_MESSAGE =
  'Provide a non-blank author name to disambiguate, such as "Jennifer Doudna" or "J. Doudna".';

/** The most candidates one search stage requests, and so the most the ranking can cover. */
const MAX_CANDIDATES = 20;

/** Name match type based on how well the result name matches input. */
type NameMatchType = 'exact' | 'partial' | 'other-name' | 'none';

/**
 * A clause built from a value ORCID holds only as each record spells it, compiled with every
 * spelling the value gives (#117) or with the value only as typed. `every` compiles it with every
 * spelling a record may hold (#130, #127), and is absent when those are no more. `matches` names
 * what its spellings search, for the notice when a request leaves some out. `unranked` is the same
 * clause without the part that only orders its matches ({@link heldAffixesFirst}), which a request
 * gives up before any spelling, and `typedAffixes` the same clause ordering them by the typed
 * spellings of the suffixes, credentials, and titles alone (#134), which a request falls back to
 * before that.
 */
type Clause = {
  creditRecovery?: Clause;
  matches: string;
  compile: (spelling: Spelling) => string;
  every?: (() => string) | undefined;
  typedAffixes?: Clause;
  unranked?: Clause;
};

/** A {@link Clause} that compiles each form once, however many stages carry it. */
function clause(
  matches: string,
  compile: (spelling: Spelling) => string,
  every?: () => string,
): Clause {
  const compiled: Partial<Record<Spelling, string>> = {};
  let widest: string | undefined;
  return {
    matches,
    compile: (spelling) => (compiled[spelling] ??= compile(spelling)),
    every: every && (() => (widest ??= every())),
  };
}

/**
 * A supplied DOI or PMID: its bare value and the clause every stage carries it as. A DOI's clause
 * matches every stored spelling of its punctuation and trailing `.`/`,` (#121, #157), and a PMID's
 * clause matches bare digits alongside stored label, URL, and space forms (#156), or each falls
 * back to its shorter `'typed'` form when the request would exceed ORCID's URL limit.
 */
type Anchor = { type: 'doi' | 'pmid'; value: string; clause: Clause };

/**
 * The values a search sent in fewer spellings than a record may hold, because every one would make
 * the request longer than ORCID accepts: `accents`, as typed and with either apostrophe but without
 * the accented spellings they leave out (#130), or `typed`, only as typed (#117), the DOI without
 * the escaped spellings of its punctuation (#121), and the PMID only as a bare number (#156).
 */
type Narrowed = { form: 'accents' | 'typed'; clauses: readonly Clause[] };

/** The notice text naming what `narrowed` left out, starting with the first name as given. */
function leftOutSpellings(
  { form, clauses }: Narrowed,
  doi: Clause | undefined,
  pmid: Clause | undefined,
): string {
  if (form === 'accents') return accentsLeftOutNotice(matchedNames(clauses));
  return typedOnlyNotice(
    matchedNames(clauses.filter((part) => part !== doi && part !== pmid)),
    doi && clauses.includes(doi) ? doi.matches : undefined,
    pmid && clauses.includes(pmid) ? pmid.matches : undefined,
  );
}

/**
 * Notice parts for the spellings the call's searches left out: what `used`, the search that
 * produced the candidates, left out, then each value only `earlier` searches, which all found
 * nothing, left out (#135), in the same terms. Each value is named once: by `used` when it narrowed
 * it too, else in the narrowest form an earlier search sent it.
 */
function spellingsNotice(
  used: StageQuery,
  earlier: readonly StageQuery[],
  doi: Clause | undefined,
  pmid: Clause | undefined,
): string {
  const named = new Set(matchedNames(used.narrowed?.clauses ?? []));
  const narrowedEarlier = earlier.flatMap(({ narrowed }) => (narrowed ? [narrowed] : []));
  // Each value only earlier searches narrowed, and the narrowest form they sent it in.
  const formOf = new Map<string, Narrowed['form']>();
  for (const { form, clauses } of narrowedEarlier) {
    for (const { matches } of clauses) {
      if (!named.has(matches) && formOf.get(matches) !== 'typed') formOf.set(matches, form);
    }
  }
  const earlierPart = (form: Narrowed['form']) => {
    const inForm = (part: Clause) => formOf.get(part.matches) === form;
    const searches = narrowedEarlier.filter(
      (narrowed) => narrowed.form === form && narrowed.clauses.some(inForm),
    );
    const clauses = searches.flatMap((narrowed) => narrowed.clauses.filter(inForm));
    const where = searches.length === 1 ? 'an earlier search' : 'earlier searches';
    return (
      clauses.length > 0 &&
      `In ${where} that found nothing, ${leftOutSpellings({ form, clauses }, doi, pmid)}`
    );
  };
  return joinNotices(
    used.narrowed && sentence(leftOutSpellings(used.narrowed, doi, pmid)),
    earlierPart('typed'),
    earlierPart('accents'),
  );
}

/** What `clauses` match, each name once. */
const matchedNames = (clauses: readonly Clause[]) => [
  ...new Set(clauses.map((part) => part.matches)),
];

/** Capitalize the first letter of a notice part. */
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * Notice part for searches left out because even sent only as typed they would make the request
 * longer than ORCID accepts: `stages` name the stages skipped, `unionParts` the name clauses left
 * out of the name search with each anchor in `unionAnchors`. Only optional searches are left out:
 * the relaxed name without a byline initial and the first and last words (#116). `''` when
 * nothing was left out.
 */
function leftOutNotice(
  stages: ReadonlySet<string>,
  unionParts: ReadonlySet<string>,
  unionAnchors: readonly Anchor[],
): string {
  const reason = 'would make the request longer than ORCID accepts';
  return joinNotices(
    stages.size > 0 &&
      `${sentence(andList.format(stages))} ${stages.size === 1 ? 'search was' : 'searches were'} skipped, because even matched only as typed ${stages.size === 1 ? 'it' : 'they'} ${reason}.`,
    unionParts.size > 0 &&
      unionAnchors.length > 0 &&
      `${sentence(andList.format(unionParts))} ${unionParts.size === 1 ? 'was' : 'were'} left out of the name ${unionAnchors.length === 1 ? 'search' : 'searches'} with the ${andList.format(unionAnchors.map((a) => a.type.toUpperCase()))} ${unionAnchors.length === 1 ? 'anchor' : 'anchors'}, because adding ${unionParts.size === 1 ? 'it' : 'them'} ${reason}.`,
  );
}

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
 * supplied they may still hold the named person, so they are not called other people. When
 * `named` of them grade above `none`, a record does carry the name, so the notice says the name
 * searches missed it and counts them, instead of saying no record matched the name (#116).
 */
function anchorOnlyNotice(
  name: string,
  anchors: Anchor[],
  answered: Anchor,
  named: number,
): string {
  const found = `these candidates were found by the ${answered.type.toUpperCase()} alone`;
  const supplied = formatSuppliedAnchors(anchors);
  return named === 0
    ? `No record matched "${name}" with ${supplied}; ${found}.`
    : `No name search matched "${name}" with ${supplied}; ${found}, and ${named} of them ${named === 1 ? 'matches' : 'match'} the name by nameMatchType.`;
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
 * Notice part when the ranking covers `covered` of `total` records matching `queryUsed` (#85, #153),
 * `''` when every matching record is already covered: a larger `rows` while `rows` is below what
 * one stage can rank, and the search tool's paging step once unranked matches cannot fit in one
 * `MAX_CANDIDATES` page. `extraLeading` is the count of stage-1-only slots kept ahead of a merged
 * byline stage (0 for non-merged stages), so `neededRows = total + extraLeading` determines whether
 * raising `rows` suffices or paging from `start: covered` is required. `listedBy` is the output
 * field holding the query that step passes on. A credit page advances past every record
 * checked, even those that did not qualify for ranking.
 */
function rankingNotice(
  covered: number,
  total: number,
  rows: number,
  listedBy: string,
  extraLeading: number,
  credit: { ranked: number; rejected: number } | undefined,
): string {
  if (covered >= total && (!credit || credit.ranked === covered)) return '';
  const neededRows = total + extraLeading;
  const rankable = Math.min(neededRows, MAX_CANDIDATES);
  const count = total.toLocaleString('en-US');
  return joinNotices(
    credit
      ? `Checked ${covered} of ${count} credit name results and ranked ${credit.ranked}.`
      : `The ranking covers ${covered} of ${count} matching records.`,
    credit &&
      credit.rejected > 0 &&
      `Excluded ${credit.rejected} ${credit.rejected === 1 ? 'record' : 'records'} without a matching initial and surname in the credit name. The total counts records before filtering.`,
    rows < rankable &&
      `Call again with rows: ${rankable} to ${credit ? 'check' : 'rank'} ${rankable === neededRows ? 'all of them' : `the first ${rankable}`}.`,
    neededRows > MAX_CANDIDATES &&
      `To list the records not ${credit ? 'checked' : 'ranked'} here, call orcid_search_researchers with query set to ${listedBy} and start: ${covered}; it returns them in ORCID's relevance order, without match signals.`,
  );
}

/**
 * True when a one-surname byline's folded first initial starts any folded token of `surname`
 * (checked both joined and split at dashes, #154): e.g. `K. Kim`, `M. Martin`, `S. K. Singh`,
 * `E. Étienne`, `O. Østergaard`, `M. Smith-Miller`, `J. Smith-Jones`, `O. O'Connor`. In ORCID's
 * combined name fields (`given-and-family-names`, `credit-name`), the surname token itself
 * satisfies `I*`, so every record with that surname matches regardless of given name.
 */
function isCollidingByline(surname: string, initial: string): boolean {
  const foldedInitial = foldForMatching(initial);
  if (!foldedInitial) return false;
  return [...matchTokens(surname), ...matchTokens(surname, foldNameForMatching)].some((token) =>
    token.startsWith(foldedInitial),
  );
}

/**
 * Prefix expression for a byline initial in ORCID's unfolded `given-names` field (#154): matches
 * the NFC initial as typed, and in `'all'` also its Latin-folded plain form when accented (`É` →
 * `(É* OR E*)`) so an accented initial reaches plain given names even without the `every` half.
 */
function givenInitialPrefix(initial: string, spelling: Spelling): string {
  const nfc = toNfc(initial);
  const folded = foldLatinLetters(nfc);
  if (spelling === 'typed' || folded === nfc) return `${escapeSolrValue(nfc)}*`;
  return `(${escapeSolrValue(nfc)}* OR ${escapeSolrValue(folded)}*)`;
}

/**
 * Relaxed byline clause when the initial collides with a surname token (#154): searches
 * `family-name` and `given-names` separately (omitting `credit-name:("Surname" AND I*)`, which
 * leaks non-matches upstream) with personal-name and accent expansion on both fields.
 */
function collidingBylineClause(surname: string, initial: string): Clause {
  const family = (spelling: Spelling) =>
    `family-name:${phraseSpellings(surname, '', spelling, {
      personalName: true,
      joinedWeights: { typed: '^4' },
    })}`;
  const given = (spelling: Spelling) => `given-names:${givenInitialPrefix(initial, spelling)}`;
  const familyHasAccents = takesAccents(surname);
  const givenAccent = accentPrefixClause('given-names', initial);
  const matches =
    givenAccent || given('all') !== given('typed') ? 'given and family names' : 'family names';
  return clause(
    matches,
    (spelling) => `(${family(spelling)} AND ${given(spelling)})`,
    familyHasAccents || givenAccent
      ? () =>
          `(${everySpellingClause('family-name', surname, { personalName: true })} AND ${givenAccent ?? given('all')})`
      : undefined,
  );
}

/**
 * Match `value` in either name field and add up both scores, so a record matching in both ranks
 * first. ORCID folds accents and apostrophes in the given and family names but not `&apos;` (#145)
 * or hyphen-joined names (#144), and holds a credit name only as the record spells it, so both
 * fields expand personal-name spellings (with typed ahead of joined) or send only as typed. With
 * `initial`, each field also needs a word starting with it — unless the initial collides with a
 * surname token (#154), in which case {@link collidingBylineClause} splits `family-name` and
 * `given-names` so the surname cannot satisfy the initial wildcard.
 */
function nameFieldGroup(value: string, initial?: string): Clause {
  if (initial && isCollidingByline(value, initial)) return collidingBylineClause(value, initial);
  const prefix = initial && `${initial.normalize('NFC')}*`;
  const withInitial = (phrase: string) => (prefix ? `(${phrase} AND ${prefix})` : phrase);
  const fullName = (spelling: Spelling, weights?: { typed?: string; joined?: string }) =>
    `given-and-family-names:${withInitial(fullNameSpellings(value, '', spelling, weights))}`;
  return clause(
    'credit names',
    (spelling) =>
      `(${fullName(spelling, { typed: '^4' })} OR credit-name:${withInitial(
        phraseSpellings(value, '', spelling, {
          personalName: true,
          joinedWeights: { typed: '^4' },
        }),
      )})`,
    takesAccents(value)
      ? () => {
          const credit = everySpellingClause('credit-name', value, { personalName: true });
          return everyName(
            fullName('all', { typed: '^4' }),
            fullName('all'),
            prefix ? `(${credit} AND credit-name:${prefix})` : credit,
          );
        }
      : undefined,
  );
}

/**
 * The every-spelling form of a name clause (#130): `fullNameScored`, or `credit`, a credit name in
 * any accented spelling, on a record `fullNameMatch` does not match, at a constant score below
 * every full-name score. The exclusion comes first because its slop would not count after the
 * credit-name clause (`accentClause` in accent-spellings.ts).
 */
function everyName(fullNameScored: string, fullNameMatch: string, credit: string): string {
  return `(${fullNameScored} OR (-${fullNameMatch} ${credit}^=0.1))`;
}

/** `clauses` ORed in one group, or the one clause alone. */
const anyOf = (clauses: readonly string[]) =>
  clauses.length > 1 ? `(${clauses.join(' OR ')})` : (clauses[0] ?? '');

/**
 * The clause for a phrase of two or more words, `slop` included: the given and family names, or
 * a credit name in every spelling (#117, #144, #145) or only as typed, on a record those do not
 * match. Lucene adds up the scores of every OR branch a record matches and few records publish a
 * credit name, so overlapping branches rank a longer name that has one ("José García Moros") above
 * the exact name without one. The exclusion stops the double score, and the weights keep given and
 * family matches ahead of credit-name-only ones (#109) and typed hyphenation ahead of joined-only
 * matches (#144: typed full `^16`, joined full `^4`, typed credit `^1`, joined credit `^0.25`).
 * Several `values` are alternative phrases of one name, matched as one: a record matching any of
 * them in its full name is excluded from them all in the credit name.
 */
function namePhraseClause(values: readonly string[], slop = 0): Clause {
  const suffix = slop > 0 ? `~${slop}` : '';
  const hasJoined = values.some((value) => joinHyphenatedName(toNfc(value)) !== undefined);
  // Several phrases of one name are alternatives (`NameReading.phrases`), each in each field.
  const fullNameMatch = (spelling: Spelling) =>
    anyOf(
      values.map((value) => `given-and-family-names:${fullNameSpellings(value, suffix, spelling)}`),
    );
  const fullNameScored = (spelling: Spelling) => {
    if (spelling === 'typed' || !hasJoined) return `${fullNameMatch(spelling)}^4`;
    return anyOf(
      values.map((value) => {
        const joined = joinHyphenatedName(toNfc(value)) !== undefined;
        return joined
          ? `given-and-family-names:${fullNameSpellings(value, suffix, 'all', { typed: '^16', joined: '^4' })}`
          : `given-and-family-names:${fullNameSpellings(value, suffix, 'all')}^16`;
      }),
    );
  };
  const creditName = (spelling: Spelling) =>
    anyOf(
      values.map(
        (value) =>
          `credit-name:${phraseSpellings(value, suffix, spelling, {
            personalName: true,
            ...(hasJoined && { joinedWeights: { joined: '^0.25' } }),
          })}`,
      ),
    );
  return clause(
    'credit names',
    (spelling) =>
      `(${fullNameScored(spelling)} OR (${creditName(spelling)} -${fullNameMatch(spelling)}))`,
    values.some((value) => takesAccents(value))
      ? () =>
          everyName(
            fullNameScored('all'),
            fullNameMatch('all'),
            anyOf(
              values.map((value) =>
                everySpellingClause('credit-name', value, { personalName: true, slop }),
              ),
            ),
          )
      : undefined,
  );
}

/**
 * `matching`, the clause for `words`, with the records that also hold a suffix, credential, or
 * title the caller typed ranked first (#131), since a common name matches more records than a
 * search returns. Each one held adds a constant higher than any phrase scores, so a record holding
 * more of them comes ahead of one holding fewer ("Dr Mohammad Khan PhD" puts Dr. Mohammad Jobair
 * Khan, PhD before every Dr. Mohammad Khan), and at the same number the full name ahead of the
 * credit name (#109). With `initial`, the given names need a word starting with it, because in the
 * whole name `J*` matches the `Jr` itself.
 *
 * Each affix is searched in every spelling records hold it in (#134), since ORCID's index holds
 * `PhD`, `Ph.D.`, and `Ph. D.` as different words, and its constant counts once however many of them
 * a record holds. `typedAffixes` ranks only the spellings typed, the form a request falls back to
 * before it gives up the ranking.
 */
function heldAffixesFirst(
  matching: Clause,
  words: string,
  reading: NameReading,
  slop: number,
  initial?: string,
  colliding = false,
): Clause {
  const phrases = (suffixes: readonly string[][], titles: readonly string[][]) => [
    ...suffixes.map((spellings) => spellings.map((suffix) => `${words} ${suffix}`)),
    ...titles.map((spellings) => spellings.map((title) => `${title} ${words}`)),
  ];
  const typed = phrases(
    reading.suffixes.map((suffix) => [suffix]),
    reading.titles.map((title) => [title]),
  );
  if (typed.length === 0) return matching;
  const spellings = affixSpellings(reading);
  const every = phrases(spellings.suffixes, spellings.titles);
  // For a colliding byline (#154), keep affix boost branches inside `family-name AND given-names`
  // so a surname-as-given-name record holding the affix (`Martin / Smith PhD`) is never added.
  const withInitial = (spelling: Spelling) => {
    if (!initial) return '';
    if (!colliding) return ` AND given-names:${initial.normalize('NFC')}*`;
    const family = `family-name:${phraseSpellings(words, '', spelling, {
      personalName: true,
      joinedWeights: { typed: '^4' },
    })}`;
    return ` AND ${family} AND given-names:${givenInitialPrefix(initial, spelling)}`;
  };
  const scoreOf = (values: readonly string[], spelling: Spelling) => {
    const fullName = anyOf(
      values.map(
        (value) => `given-and-family-names:${fullNameSpellings(value, `~${slop}`, spelling)}`,
      ),
    );
    const creditName = anyOf(
      values.map(
        (value) =>
          `credit-name:${phraseSpellings(value, `~${slop}`, spelling, { personalName: true })}`,
      ),
    );
    const constraint = withInitial(spelling);
    return `(${fullName}${constraint})^=2000 OR (${creditName}${constraint} -${fullName})^=1800`;
  };
  const rankedBy = (held: readonly (readonly string[])[]) =>
    clause(
      matching.matches,
      (spelling) =>
        `(${[matching.compile(spelling), ...held.map((values) => scoreOf(values, spelling))].join(' OR ')})`,
      matching.every,
    );
  const asTyped = rankedBy(typed);
  const typedOnly =
    every.length === typed.length &&
    every.every((values, i) => values.length === 1 && values[0] === typed[i]?.[0]);
  return typedOnly
    ? { ...asTyped, unranked: matching }
    : { ...rankedBy(every), typedAffixes: asTyped, unranked: matching };
}

/** The clauses that loosen a name's exact phrase (#116); either is absent when the name has none. */
type RelaxedNameClauses = { relaxed?: Clause; firstLast?: Clause };

/**
 * Build the relaxed byline clause for `surname` paired with `firstInitial`, using
 * {@link collidingBylineClause} when the initial starts any folded surname token (#154) and
 * ranking records that hold typed affixes first.
 */
function bylineClause(
  surname: string,
  firstInitial: string,
  reading: NameReading,
  slop: number,
): Clause {
  const byline = nameFieldGroup(surname, firstInitial);
  const colliding = isCollidingByline(surname, firstInitial);
  const ranked = heldAffixesFirst(byline, surname, reading, slop, firstInitial, colliding);
  if (!colliding) return ranked;
  // The surname itself matches the wildcard. Search it separately and check the initial
  // against the returned credit name before accepting a record (#169).
  const creditRecovery = clause(
    'credit and family names',
    (spelling) => {
      const phrase = phraseSpellings(surname, '', spelling, { personalName: true });
      return `(credit-name:${phrase} -family-name:${phrase})`;
    },
    takesAccents(surname)
      ? () =>
          `(${everySpellingClause('credit-name', surname, { personalName: true })} -${everySpellingClause('family-name', surname, { personalName: true })})`
      : undefined,
  );
  return { ...ranked, creditRecovery };
}

/**
 * Relaxed byline clause for a {@link splitRunTogetherInitials} reading (`"J. A. De Vries"`,
 * `"J. A. Doudna"`): keeps the full surname phrase paired with the first split initial even when
 * the surname has multiple words (`"De Vries"`, `"van den Berg"`, `"de la Cruz"`), and splits
 * `family-name` and `given-names` when the initial collides with any surname token (#154, #155).
 */
function splitBylineClause(reading: NameReading): Clause | undefined {
  const words = searchableNameWords(reading.name);
  const initials = words.filter(isInitial);
  const others = words.filter((word) => !isInitial(word));
  const [firstInitial] = initials;
  if (others.length === 0 || !firstInitial) return;
  return bylineClause(others.join(' '), firstInitial, reading, Math.max(2, initials.length));
}

/**
 * The clauses that loosen a name's exact phrase (#116). Both drop the name's byline initials and
 * keep its other searchable words as a phrase whose slop, 2 or the number of initials when larger,
 * lets a record hold that many words the input lacks ("David Relman" → `"David Relman"~2` finds
 * David A. Relman) and a two-word name in the other order ("Steinegger Martin" finds Martin
 * Steinegger). A phrase keeps its precision, where an AND of the words would rank repeated-word
 * names ("Wei Wei Wang") above exact ones; three words in another order stay out of reach.
 *
 * `relaxed` is every other word, for a name of two or more. One other word beside initials pairs
 * with the first initial as a prefix term instead (#53, "J. Doudna" → `("Doudna" AND J*)`); that
 * clause is so broad that it ranks better with both fields scored, since a credit name matching it
 * is usually the person asked for. A bare initial needs no escaping. A one-word or initials-only
 * name has no relaxed clause.
 *
 * `firstLast` is only the first and last other words, for a name of three or more, so a record
 * without a typed middle name still matches ("Jennifer Anne Doudna" → `"Jennifer Doudna"~2`).
 * It drops words the caller typed, so it runs after the other names and never with the
 * affiliation.
 *
 * Neither holds a suffix, credential, or title, which would stand in for the surname or the given
 * name ("William R. Jacobs Jr." → `"William Jr"~2`); they only rank ({@link heldAffixesFirst}).
 */
function relaxedNameClauses(reading: NameReading, words: readonly string[]): RelaxedNameClauses {
  const initials = words.filter(isInitial);
  const others = words.filter((word) => !isInitial(word));
  const slop = Math.max(2, initials.length);
  if (others.length < 2) {
    const [only] = others;
    const [firstInitial] = initials;
    if (!only || !firstInitial) return {};
    return { relaxed: bylineClause(only, firstInitial, reading, slop) };
  }
  const phrase = (value: string) =>
    heldAffixesFirst(namePhraseClause([value], slop), value, reading, slop);
  const relaxed = phrase(others.join(' '));
  if (others.length === 2) return { relaxed };
  return { relaxed, firstLast: phrase([others[0], others.at(-1)].join(' ')) };
}

/**
 * The clause for an affiliation: the spellings the value gives (#117), or every spelling a record
 * may hold it in, accented (#130) or with character references (#127). The every-spelling form adds
 * no score, so an institution match alone never ranks one added record above another.
 */
function affiliationNameClause(affiliation: string): Clause {
  const field = 'affiliation-org-name';
  const spelled = (spelling: Spelling) => `${field}:${phraseSpellings(affiliation, '', spelling)}`;
  const references = referencePhrases(affiliation);
  return clause(
    'the affiliation',
    spelled,
    references || takesAccents(affiliation)
      ? () => `${everySpellingClause(field, affiliation, { references: true })}^=0`
      : undefined,
  );
}

/** Assembles a stage's query from its clauses, each written by `write`. */
type BuildQuery = (write: (part: Clause) => string) => string;

/**
 * One stage's query: as `sent`, as `shown` to the caller, and the values it sent in fewer spellings,
 * absent when none. The two differ when the query sent also holds the every-spelling half
 * ({@link everySpellingQuery}), letter patterns a caller has no use for.
 */
type StageQuery = { sent: string; shown: string; narrowed?: Narrowed };

/**
 * A stage's query widened to every spelling a record may hold a value in (#130, #127):
 * `(<spelled>) OR (<every spelling>)^0.0001`.
 *
 * The two are joined as whole queries because ORCID ignores the slop (`"…"~2`) of any phrase that
 * follows an accent clause: inside one name clause, the relaxed name's exclusion would lose its
 * slop, and so would every later clause of a name union. The weight keeps every record the first
 * half matches ahead of the ones only the second matches, in the same order. Among the added
 * records the full name keeps its score, so one matched only by credit name or other name, at a
 * constant, never outranks one matched by given and family names (#109).
 */
function everySpellingQuery(spelled: string, build: BuildQuery): string {
  return `(${spelled}) OR (${build((part) => part.every?.() ?? part.compile('all'))})^0.0001`;
}

/**
 * Folded words of a name for token comparison; periods separate words ("J.A." → j, a). A dash
 * joins the words beside it ("Min-Jun" → minjun) unless `fold` reads it as a space.
 */
function matchTokens(name: string, fold = foldForMatching): string[] {
  return fold(name.replace(/\./g, ' ')).split(/\s+/).filter(Boolean);
}

/** The parts of a candidate's full name it holds, given names first. */
const fullNameFields = ({ givenNames, familyNames }: ExpandedSearchResult): string[] =>
  [givenNames, familyNames].flatMap((field) => field || []);

function computeNameMatch(
  candidate: ExpandedSearchResult,
  input: NameReading,
  mode: 'standard' | 'split' | 'credit' | { requiredWord: string } = 'standard',
): NameMatchType {
  const creditOnly = mode === 'credit';
  const requireFirstInitial = creditOnly || mode === 'split';
  const requiredWord = typeof mode === 'object' ? mode.requiredWord : undefined;
  // Accent-insensitive on both sides (#35): a record often carries the ASCII rendering of an
  // accented name, and the input may be either form. A dash is compared both ways — dropped
  // ("Min-Jun" = "Minjun") and read as a space ("Jean-Pierre" = "Jean Pierre") — since a name
  // is written in both spellings.
  const joined = (s: string) => foldForMatching(s).trim();
  const spaced = (s: string) => foldNameForMatching(s).trim();

  const exactForms = input.exact.map((form) => [joined(form), spaced(form)]);
  // A name with no letters or digits left has nothing to compare — and would otherwise
  // equal the empty string of a candidate with no credit name.
  if (!exactForms[0]?.[0]) return 'none';
  // A record may hold any of the typed credentials and titles, so it is also compared without them.
  const isInputName = (fields: readonly string[]) =>
    comparableNames(input, fields).some((form) =>
      exactForms.some(
        ([inJoined, inSpaced]) => joined(form) === inJoined || spaced(form) === inSpaced,
      ),
    );

  const nameFields = fullNameFields(candidate);
  const fullName = nameFields.join(' ');
  const creditName = candidate.creditName ?? '';

  // Pure-CJK names (>= 2 code points ignoring spaces) match exact regardless of spacing or
  // family/given order (#143); longer given names (e.g. 娜娜 for 李娜) do not match exact.
  const nfcInput = toNfc(input.name).trim();
  const compact = (s: string) => foldForMatching(s).replace(/\s+/g, '');
  const compactCjkInput =
    nfcInput.length > 0 &&
    PURE_CJK_NAME.test(nfcInput) &&
    hasAtLeastTwoCodePoints(nfcInput.replace(/\s+/g, ''))
      ? compact(nfcInput)
      : '';
  const isCompactCjk = (value: string) =>
    compactCjkInput !== '' && value !== '' && compact(value) === compactCjkInput;
  const given = candidate.givenNames ?? '';
  const family = candidate.familyNames ?? '';

  if (
    !creditOnly &&
    (isInputName(nameFields) ||
      isInputName([creditName]) ||
      isCompactCjk(`${family}${given}`) ||
      isCompactCjk(`${given}${family}`) ||
      isCompactCjk(creditName))
  ) {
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
  // A suffix, credential, or title is not a name word, so sharing one counts for nothing (#131).
  const inputName = input.name;
  const words = searchableNameWords(inputName);
  const [leadWord] = words;
  const othersCount = words.filter((word) => !isInitial(word)).length;
  const firstInitial =
    words.length >= 2 && ((leadWord !== undefined && isInitial(leadWord)) || othersCount === 1)
      ? words.find(isInitial)
      : undefined;
  const initial = firstInitial ? foldForMatching(firstInitial) : '';
  // One-surname bylines (including hyphenated surnames like `G. García-Gómez`) and split-initials
  // readings (`De Vries JA`) supply only initials plus the surname, never a full given name, so a
  // candidate whose first name does not match the initial cannot grade `partial` by surname tokens
  // alone (#154, #155).
  const mustMatchInitial = Boolean(initial) && (othersCount === 1 || requireFirstInitial);
  // The input's words joined at a dash and split at it ("Jean-Luc" → jeanluc; jean, luc), so a
  // dashed input word offers its parts as a dashed record word does.
  const inputForms = [matchTokens(inputName), matchTokens(inputName, foldNameForMatching)].map(
    (tokens) => {
      const initialAt = initial ? tokens.indexOf(initial) : -1;
      const wordTokens =
        othersCount > 0
          ? tokens.filter((t) => !isInitial(t))
          : tokens.filter((_, i) => i !== initialAt);
      return {
        initialAt,
        needed:
          requireFirstInitial && initialAt !== -1
            ? wordTokens.length + 1
            : Math.min(2, tokens.length),
        wordTokens,
      };
    },
  );
  /** Remove one occurrence of each token in `consumed` from `tokens`. */
  const withoutOnce = (tokens: readonly string[], consumed: readonly string[]): string[] => {
    const remaining = [...tokens];
    for (const token of consumed) {
      const at = remaining.indexOf(token);
      if (at !== -1) remaining.splice(at, 1);
    }
    return remaining;
  };
  const covers = (name: string, strippedFirstField: string) => {
    // A dashed record word offers its whole and its parts, so "Wei" matches in "Qian-Wei".
    const joinedTokens = matchTokens(name);
    const spacedTokens = matchTokens(name, foldNameForMatching);
    const firstRaw = strippedFirstField
      .replace(/\./g, ' ')
      .trim()
      .split(/\s+/)
      .find((word) => matchTokens(word).length > 0);
    const firstJoined = firstRaw ? matchTokens(firstRaw) : [];
    const initialHit = initial && firstJoined[0]?.startsWith(initial) ? 1 : 0;
    const allCandidateWords = new Set([...joinedTokens, ...spacedTokens]);
    // A literal reading of "De Vries JA" needs JA in this same name field (#168).
    if (requiredWord && !allCandidateWords.has(requiredWord)) return false;
    // When `initialHit` consumes the candidate's first given-name word, remove one occurrence of
    // its joined and spaced tokens so a single token cannot satisfy both the initial and surname (#154).
    const remainingWords =
      initialHit && firstRaw
        ? new Set([
            ...withoutOnce(joinedTokens, firstJoined),
            ...withoutOnce(spacedTokens, matchTokens(firstRaw, foldNameForMatching)),
          ])
        : allCandidateWords;
    return inputForms.some(({ initialAt, needed, wordTokens }) => {
      const hit = initialAt !== -1 ? initialHit : 0;
      if (mustMatchInitial && !hit) return false;
      const candidateWords = hit ? remainingWords : allCandidateWords;
      return wordTokens.filter((t) => candidateWords.has(t)).length + hit >= needed;
    });
  };

  // Strip leading recognized titles per candidate field (never on joined `fullName`, so title-only
  // `givenNames: "Dr."` never exposes `familyNames` as `firstWord`, #153).
  if (
    (!creditOnly && covers(fullName, stripLeadingTitles(given))) ||
    (creditName && covers(creditName, stripLeadingTitles(creditName)))
  ) {
    return 'partial';
  }
  if (creditOnly) return 'none';

  // Check other-names
  for (const otherName of candidate.otherNames) {
    if (isInputName([otherName]) || isCompactCjk(otherName)) return 'other-name';
    if (covers(otherName, stripLeadingTitles(otherName))) return 'other-name';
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
    'Disambiguate an author name to a verified ORCID iD. Returns ranked candidates (5 by default, at most 20 per search stage) with transparent disambiguation signals — name match type (exact/partial/other-name/none), institution overlap flag, and whether a DOI or PMID anchor was used in the query — plus other names and public email addresses when available. Searches given and family names and published credit names as an exact phrase first (with family-and-given-name splits ORed in for pure-CJK names written family name first, unspaced or two-part), then relaxed: a suffix, credential, or title (Jr., PhD, Dr.) left out, initials dropped, and up to two extra words allowed, more for a name with more initials (David Relman finds David A. Relman), a two-word name in either order, and a lone surname with its first initial (J. Doudna). When exact hits leave room, two Latin words and one-surname bylines also try a relaxed search at the same scope. Bylines preserve earlier matching hits. If the surname starts with the initial and no byline match qualifies, a separate search checks credit names for a distinct first initial and surname. With an affiliation, the exact and relaxed names are searched at that institution before anywhere. Other names come next, then a split-initials fallback for run-together citation initials (Doudna JA, Doudna, JA, JA Doudna — affiliation first when supplied), then the first and last words alone of a name of three or more words; each search runs only when earlier stages did not satisfy the stop rule, and a relaxed match grades partial, or exact when only a credential or title was left out. A DOI or PMID anchor is near-deterministic — it filters to researchers who have linked that specific work to their ORCID record; when both are supplied and no name stage matches both together, each anchor is tried with the name (DOI then PMID, including split-initials when applicable) before falling back to each anchor alone, and the notice says which anchor matched or answered alone. The ranking covers only the candidates returned. When more records remain to check, the notice gives a larger rows value or an orcid_search_researchers call to list the rest without match signals. Use this tool (not orcid_search_researchers) when the input is an ambiguous name that needs ranked disambiguation. No synthetic scores are used — raw signals only.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z.object({
    name: z
      .string()
      .min(1, { message: BLANK_NAME_MESSAGE, abort: true })
      .refine((name) => name.trim().length > 0, { message: BLANK_NAME_MESSAGE })
      .describe(
        'Author name to disambiguate: a full name ("Jennifer Doudna"), a byline with spaced or run-together citation initials ("J. Doudna", "J.-L. Picard", "Doudna JA", "Doudna, JA"), "Family, Given" ("Doudna, Jennifer", read as Jennifer Doudna, or "Zhang, Wei" for family-first romanization), or a Chinese, Japanese, or Korean name written family name first ("김민준", "王晓明", "長谷川太郎", "王 晓明", "김 민준"). The exact phrase across full and credit names (plus family-and-given splits for pure-CJK names) comes first; relaxed (initials dropped, extra words, two words reversed; one-surname bylines and two Latin words without a comma, affixes or initials also try the relaxed stage when exact hits do not fill rows), other-name, split-initials (splitting 2–4 leading or trailing uppercase Latin letters such as "Doudna JA" → "J. A. Doudna" only after earlier stages return 0), and first-and-last-word fallbacks follow. A hyphenated non-initial name also matches the joined spelling (Xiao-Ming Wang finds Xiaoming Wang, with the typed spelling ranked first), and an apostrophe also matches records stored with &apos; (O\'Donnell finds O&apos;Donnell). A generational suffix (Jr., III), credential (PhD, MD), or title (Dr., Prof.) can stay in: the exact phrase puts one typed after a comma where records hold it ("Smith, John, Jr." as John Smith Jr.), the fallbacks leave it out when two other words remain, and the relaxed ones rank records holding it first, in any of its common spellings (PhD, Ph.D., or Ph. D.; Prof. or Professor). A value with no letter, digit, or emoji is rejected.',
      ),
    affiliation: z
      .string()
      .optional()
      .describe(
        "Researcher's institution or organization name. Used for institution overlap scoring, which ignores accents, and optionally as a search constraint, where an unaccented name finds every accented spelling, an accented one finds itself and its unaccented spelling, and a straight or curly apostrophe finds either. Blank means unset; a value with no letter, digit, or emoji is rejected.",
      ),
    doi: z
      .string()
      .regex(
        DOI_INPUT_PATTERN,
        'Provide doi as a complete DOI (10.1126/science.1225829), optionally prefixed by doi: or a doi.org URL; omit it or leave it blank when unknown.',
      )
      .refine(
        (value) =>
          !DOI_INPUT_PATTERN.test(value) || value.trim() === '' || hasValidDoiSuffix(value),
        'Provide doi as a complete DOI (10.1126/science.1225829), optionally prefixed by doi: or a doi.org URL; omit it or leave it blank when unknown.',
      )
      .optional()
      .describe(
        'Complete DOI of a work authored by this researcher, bare (10.1126/science.1225829), with a doi.org, dx.doi.org, or www.doi.org URL, or with a doi: label. Requires 10., a registrant of digits and dots, a slash (/ or %2F), and a non-whitespace suffix containing at least one character other than . or ,; trailing periods and commas are ignored, and blank means unset. Acts as a near-deterministic anchor — filters to researchers who linked this DOI to their ORCID record, matched in any letter case, whether the record holds it bare, with trailing periods or commas, or as one of those forms, and whether the value or the record writes its punctuation as is, percent-encoded (%3C), or as a character reference (&lt;).',
      ),
    pmid: z
      .string()
      .regex(
        PMID_INPUT_PATTERN,
        'Provide pmid as digits (22745249), optionally prefixed by PMID:, PMID, PubMed:, PubMed ID:, PubMed-ID:, PubMed PMID:, or a PubMed URL; omit it or leave it blank when unknown.',
      )
      .optional()
      .describe(
        'Numeric PubMed ID of a work authored by this researcher, bare (22745249), with a PMID, PubMed, PubMed ID, PubMed-ID, or PubMed PMID label (with or without colon), or as a pubmed.ncbi.nlm.nih.gov or ncbi.nlm.nih.gov/pubmed URL; an optional trailing period is ignored, and blank means unset. A label or URL without digits is invalid. Acts as a near-deterministic anchor — filters to researchers who linked this PMID to their ORCID record, whether the record holds it bare, with spaces or trailing punctuation, with one of those labels, or as a PubMed URL.',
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
            emails: z
              .array(z.string().describe('Public email address.'))
              .optional()
              .describe(
                'Public addresses in the ORCID search index. Omitted when none are shown. Use orcid_get_profile for verification flags.',
              ),
            institutionNames: z
              .array(z.string().describe('Institution name.'))
              .describe('Affiliated institutions from the ORCID record.'),
            nameMatchType: z
              .enum(['exact', 'partial', 'other-name', 'none'])
              .describe(
                'How closely the candidate matches the input name, compared case- and accent-insensitively (José = Jose, Søren = Soren): exact (the full or credit name matches, whether or not it holds the credentials and titles in the input, and a suffix in any of its common spellings, 3rd for III; for pure-CJK names of 2+ characters, family+given, given+family, or credit name matches ignoring spaces), partial (name token overlap, with the first-name prefix for eligible leading or single-surname initials ignoring leading recognized titles on candidate fields; a suffix, credential, or title is not a name token, and a full name without the Jr. or III in the input is partial), other-name (match on an alternate name), or none.',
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
        'Ranked candidates: those whose name holds the most of the suffixes, credentials, and titles typed in the input first, each in any of its common spellings (Prof. for Professor, Ph.D. for PhD; only a Jr. or III counts when one is typed), then by name match quality, then institution overlap. The ranking covers only these: totalFound counts every matching record, and when it is larger the notice says how to reach the rest.',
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
      when: 'ORCID rejects a search built from the supplied name, affiliation, or identifier anchor, or that search is longer than ORCID accepts.',
      recovery:
        'Check name for stray punctuation and verify doi or pmid is a real identifier, then retry with affiliation omitted. When the message says the search is too long, shorten the longest value.',
    },
  ],

  // Agent-facing context: the queries used, total match count, and the notice (candidate cap,
  // anchor-only answer, ranking coverage, or empty-result guidance).
  // Reaches both structuredContent and content[] without a format() entry.
  enrichment: {
    queryUsed: z
      .string()
      .describe(
        'The Solr query that produced the returned candidates — the primary query or the fallback that supplied the page, including a relaxed search merged with earlier matches. Like relaxedQuery and primaryQuery, it never shows the accented spellings of credit names, given and family names, other names, and the affiliation, or the character-reference ones of the affiliation, that a search also matches when they fit in the request; the notice says when this query, or an earlier search that found nothing, was sent without them. Paired with totalFound.',
      ),
    fullQuery: z
      .string()
      .optional()
      .describe(
        "queryUsed with every spelling it matched written out, for orcid_search_researchers' query input. Present only when the notice names it, because more records match than one call can rank.",
      ),
    relaxedQuery: z
      .string()
      .optional()
      .describe(
        'The effective fallback query when a relaxed name, credit name recovery, alternate name, split initials, first and last words, dropped affiliation or reduced anchors produced the result.',
      ),
    totalFound: z
      .number()
      .describe(
        'Total ORCID records matching queryUsed (the query that produced the returned candidates), in every spelling searched, before local credit name filtering.',
      ),
    primaryQuery: z
      .string()
      .describe(
        'The primary, most-constrained Solr query attempted first (exact name phrase + optional anchor + optional affiliation). Always populated; equals queryUsed when the primary supplies the page.',
      ),
    primaryTotalFound: z
      .number()
      .describe(
        'Total ORCID records matching primaryQuery, in every spelling searched, before local credit name filtering. Zero when the primary query found nothing and a relaxed fallback produced the returned candidates; can be nonzero when a byline or two Latin words left room for a relaxed search.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        "One string joining, in order: the requested/effective candidate cap, any incomplete searches, skipped credit name pages and interpretation of split initials; what the call's searches matched without the spellings the value leaves out (accents on credit names, given and family names, other names, or the affiliation, or character references on the affiliation), or only as typed (those or the DOI) or only as a bare number (the PMID), because their other spellings or variants (for the DOI, the percent-encoded and character-reference ones of its punctuation; for the PMID, label, URL, and space forms) would make the request longer than ORCID accepts, first for queryUsed, then for each value only an earlier search, which found nothing, sent so, named once and in the narrowest form any of them sent it; the optional searches (the relaxed name without a byline initial, the split-initials byline, credit name recovery, the first and last words) skipped, or left out of a single-anchor name search, because even matched only as typed they would make the request longer than ORCID accepts; when both anchors were supplied and only one matched the name, or when candidates were found by a DOI or PMID anchor alone, which anchor produced them, and for an anchor alone how many of them match the name by nameMatchType; how many records were checked and ranked when credit names were filtered, and, when records matching queryUsed remain, the larger rows value or orcid_search_researchers call to inspect more; then the candidates ORCID's search index lists under its deactivation placeholder instead of a name, whose givenNames and familyNames are omitted and never graded as a name match (orcid_get_profile shows each record's current state). With no candidates, the cap, incomplete searches, omitted spellings or stages, and recovery guidance instead.",
      ),
  },

  enrichmentTrailer: {
    queryUsed: { label: 'Query Used' },
    fullQuery: { label: 'Full Query' },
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
    if (!isSearchableValue(toNfc(input.name))) {
      const { message, data } = unsearchableValue('name', '"Jennifer Doudna"');
      throw ctx.fail('unsearchable_value', message, data);
    }
    const affiliation = input.affiliation?.trim();
    if (affiliation && !isSearchableValue(toNfc(affiliation))) {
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
    // signal — the service layer has already exhausted its retry budget. Each query sent is kept,
    // since the notice names the spellings any of them left out (#135).
    const sentQueries: { query: StageQuery; numFound: number }[] = [];
    const search = async (query: StageQuery, role?: 'supplement') => {
      const { sent, shown } = query;
      try {
        const response = await service.expandedSearch({ q: sent, rows: effectiveRows }, ctx, role);
        sentQueries.push({ query, numFound: response.numFound });
        return response;
      } catch (err) {
        if (passesThrough(err, ctx.signal)) throw err;
        throw ctx.fail('query_failed', queryFailedMessage(err, shown), undefined, { cause: err });
      }
    };

    // Model every supplied anchor as its own clause, highest precedence first (DOI before
    // PMID): the DOI as one regex term matching every letter case, URL/label form, escaped
    // punctuation spelling, and trailing `.`/`,` (#84, #121, #157), and the PMID as one regex term
    // matching bare digits plus stored label, URL, space, and trailing `.`/`/` forms (#156), each
    // degrading to its shorter `'typed'` form when the request URL would exceed ORCID's limit. The
    // anchor-only fallback retries each independently so a valid anchor is never discarded when a
    // wrong one zeroes out the combined query. A URL-form identifier is reduced to the bare one;
    // one that is genuinely blank anchors nothing; malformed nonblank inputs fail validation.
    const anchorClauses: Anchor[] = [];
    const doiInput = input.doi;
    const doi = doiInput && stripIdentifierPrefix('doi', doiInput);
    if (doiInput && doi) {
      const doiClause = clause('the DOI', (spelling) => doiInputClause(doiInput, spelling));
      anchorClauses.push({ type: 'doi', value: doi, clause: doiClause });
    }
    const pmid = input.pmid && stripIdentifierPrefix('pmid', input.pmid);
    if (pmid) {
      anchorClauses.push({
        type: 'pmid',
        value: pmid,
        clause: clause('the PMID', (spelling) => pmidSelfClause(pmid, spelling)),
      });
    }

    // A "Family, Given" name is read as "Given Family", and suffixes, credentials, and titles are
    // told apart from the name words (#131), before any clause is built or compared.
    const name = readName(input.name);
    // Affiliations, credit names, and other names are held only as the record spells them, so
    // each is matched in every spelling (#117, #130).
    const affiliationClause = affiliation ? affiliationNameClause(affiliation) : undefined;
    const fits = (q: string) => searchFits('expanded-search', { q, rows: effectiveRows });
    const doiClause = anchorClauses.find((anchor) => anchor.type === 'doi')?.clause;
    const pmidClause = anchorClauses.find((anchor) => anchor.type === 'pmid')?.clause;
    // Every spelling searched lengthens the request (#117), the DOI's escaped punctuation most of
    // all (#121), so each query is sent in the widest form ORCID accepts: every spelling a record
    // may hold (#130), else the ones the values give, else the values as typed. Ranking the records
    // that hold a typed suffix first (#131) gives way before a spelling does, and the suffix's
    // spellings other than the one typed (#134) before the ranking.
    const compose = (clauses: readonly Clause[], build: BuildQuery): StageQuery => {
      const more = clauses.filter((part) => part.every);
      const formOf =
        (form: 'typedAffixes' | 'unranked'): BuildQuery =>
        (write) =>
          build((part) => write(part[form] ?? part));
      const builds: BuildQuery[] = [
        build,
        ...(clauses.some((part) => part.typedAffixes) ? [formOf('typedAffixes')] : []),
        ...(clauses.some((part) => part.unranked) ? [formOf('unranked')] : []),
      ];
      const spelled = builds
        .map((form) => ({ form, shown: form((part) => part.compile('all')) }))
        .filter(({ shown }) => fits(shown));
      for (const { form, shown } of spelled) {
        const sent = more.length > 0 ? everySpellingQuery(shown, form) : shown;
        if (fits(sent)) return { sent, shown };
      }
      if (spelled[0]) {
        const { shown } = spelled[0];
        return { sent: shown, shown, narrowed: { form: 'accents', clauses: more } };
      }
      const asTyped = builds.map((form) => form((part) => part.compile('typed')));
      const typed = asTyped.find(fits) ?? (asTyped.at(-1) as string);
      const narrowed = clauses.filter(
        (part) => part.every || part.compile('all') !== part.compile('typed'),
      );
      return { sent: typed, shown: typed, narrowed: { form: 'typed', clauses: narrowed } };
    };
    // An optional search (#116) is left out when even its typed form does not fit, so it never
    // fails a call the exact phrase, byline, other names, or anchors alone would answer.
    const composeIfFits = (clauses: readonly Clause[], build: BuildQuery) => {
      const query = compose(clauses, build);
      return fits(query.sent) ? query : undefined;
    };
    const anchorParts = anchorClauses.map((anchor) => anchor.clause);
    // A single-anchor retry replaces the combined anchors and drops the affiliation.
    const stageParts = (nameClause: Clause, withAffiliation: boolean, anchor?: Anchor) => {
      const parts = [
        nameClause,
        ...(anchor ? [anchor.clause] : anchorParts),
        ...(!anchor && withAffiliation && affiliationClause ? [affiliationClause] : []),
      ];
      const build: BuildQuery = (write) => parts.map(write).join(' AND ');
      return [parts, build] as const;
    };

    // The exact phrase runs first. Compose further stages only as needed: the relaxed name with the
    // affiliation, so a looser match at the institution comes ahead of the exact name
    // elsewhere; the exact and relaxed names without it; the other names listed on records;
    // then the first and last words alone, which drop words the caller typed and so come after
    // the other names. Folding other-names into the first query was rejected — a hyphenated
    // other name ("Chih-Wei Wang") contains a common name's phrase and crowds exact matches out
    // of the candidate pool. Many people with a single name are recorded with it twice
    // ("Suharto Suharto"), and the weighted clause ranks those records above the exact matches
    // (#109).
    const nameWords = searchableNameWords(name.name);
    const typedWords = name.typed === name.name ? nameWords : searchableNameWords(name.typed);
    // A second phrase (`NameReading.phrases`) gives way first when the request is too long, so a
    // stage that fit with the typed phrase alone still sends it. Pure-CJK names (unspaced 2+ chars
    // or two-part spaced) OR `(family-name AND given-names)` splits into the exact phrase and fall
    // back to the base phrase via `unranked` when splits push the URL past ORCID's limit (#143).
    const basePhrase =
      typedWords.length > 1
        ? {
            ...namePhraseClause(name.phrases),
            ...(name.phrases.length > 1 && { unranked: namePhraseClause([name.typed]) }),
          }
        : nameFieldGroup(name.typed);
    const phrase = withCjkSplits(basePhrase, cjkSplitClauses(name.typed));
    const { relaxed, firstLast } = relaxedNameClauses(name, nameWords);
    const splitName = splitRunTogetherInitials(name, nameWords);
    const splitRelaxed = splitName ? splitBylineClause(splitName) : undefined;
    // With a byline initial, the relaxed clause is the byline stage (#53), which always runs;
    // without one it is optional, as are the split-initials byline (#155) and first-and-last
    // stages, and an optional stage that cannot fit is skipped.
    const hasInitial = nameWords.some(isInitial);
    const isOneSurnameByline =
      hasInitial && nameWords.filter((word) => !isInitial(word)).length === 1;
    const mergeTwoWords =
      !hasInitial &&
      nameWords.length === 2 &&
      !name.titles.length &&
      !name.suffixes.length &&
      /^\p{Script=Latin}[\p{Script=Latin}\p{M}'’\p{Pd}]*\s+\p{Script=Latin}[\p{Script=Latin}\p{M}'’\p{Pd}]*$/u.test(
        input.name.trim(),
      );
    const newRelaxed = hasInitial ? undefined : 'the relaxed name';
    const newSplitInitials = 'the split-initials byline';
    const newFirstLast = 'the first and last words';
    // A phrase of the name words also matches another name listed with the suffix or title.
    const otherNames = clause(
      'other names',
      (spelling) =>
        `other-names:${phraseSpellings(name.name, '', spelling, {
          personalName: true,
          joinedWeights: { typed: '^4' },
        })}`,
      takesAccents(name.name)
        ? () => `${everySpellingClause('other-names', name.name, { personalName: true })}^=0.1`
        : undefined,
    );
    const primaryQuery = compose(...stageParts(phrase, true));
    type FallbackStage = readonly [
      nameClause: Clause,
      withAffiliation: boolean,
      optionalLabel: string | undefined,
    ];
    const fallbackStages: FallbackStage[] = [
      ...(relaxed && affiliationClause ? [[relaxed, true, newRelaxed] as const] : []),
      ...(affiliationClause ? [[phrase, false, undefined] as const] : []),
      ...(relaxed ? [[relaxed, false, newRelaxed] as const] : []),
      [otherNames, false, undefined],
      ...(splitRelaxed && affiliationClause
        ? [[splitRelaxed, true, newSplitInitials] as const]
        : []),
      ...(splitRelaxed ? [[splitRelaxed, false, newSplitInitials] as const] : []),
      ...(firstLast ? [[firstLast, false, newFirstLast] as const] : []),
    ];
    const skippedStages = new Set<string>();
    const leftOutOfUnion = new Set<string>();
    const narrowedUnions: Anchor[] = [];

    const matchesInstitution = institutionOverlapMatcher(input.affiliation);
    const matchOrder: NameMatchType[] = ['exact', 'partial', 'other-name', 'none'];
    const literalMode = splitName && { requiredWord: foldForMatching(splitName.literal) };
    const gradeName = (candidate: ExpandedSearchResult, split: boolean) => {
      if (!split || !splitName) return computeNameMatch(candidate, name);
      const grade = computeNameMatch(candidate, splitName, 'split');
      if (grade === 'exact') return grade;
      const literal = computeNameMatch(candidate, name, literalMode);
      return matchOrder.indexOf(literal) < matchOrder.indexOf(grade) ? literal : grade;
    };
    const scoreCandidate = (candidate: ExpandedSearchResult, split = false) => {
      const reading = split && splitName ? splitName : name;
      const nameMatch = gradeName(candidate, split);
      return {
        candidate,
        nameMatch,
        instOverlap: matchesInstitution(candidate),
        // Sharing only a credential says nothing about the person.
        affixesHeld:
          nameMatch === 'exact' || nameMatch === 'partial'
            ? Math.max(
                typedAffixesHeld(reading, fullNameFields(candidate)),
                typedAffixesHeld(reading, [candidate.creditName ?? '']),
              )
            : 0,
      };
    };
    type ScoredCandidate = ReturnType<typeof scoreCandidate>;
    // Sort: the record holding the most typed suffixes, credentials, and titles first, as the
    // relaxed searches rank it (#131), then exact > partial > other-name > none, then institution
    // overlap.
    const compareScored = (a: ScoredCandidate, b: ScoredCandidate) => {
      if (a.affixesHeld !== b.affixesHeld) return b.affixesHeld - a.affixesHeld;
      const aOrder = matchOrder.indexOf(a.nameMatch);
      const bOrder = matchOrder.indexOf(b.nameMatch);
      if (aOrder !== bOrder) return aOrder - bOrder;
      if (a.instOverlap !== b.instOverlap) return a.instOverlap ? -1 : 1;
      return 0;
    };

    const primaryResponse = await search(primaryQuery);

    let relaxedQuery: StageQuery | undefined;
    let finalResponse = primaryResponse;
    let consumed: number | undefined;
    let usedSplitInitials = false;
    let rejectedCredit: number | undefined;
    const skippedCreditPages: string[] = [];
    const incompleteSearches = new Set<string>();
    let singleAnchorNameMatch: Anchor | undefined;
    type Answer = { query: StageQuery; response: typeof primaryResponse };
    let unmatched: (Answer & { split: boolean; anchor?: Anchor }) | undefined;

    // Keep the original page available if a supplementary search fails. Cancellation and
    // programming errors are never optional.
    const canKeepPage = (err: unknown) =>
      err instanceof McpError &&
      !isAbortError(err, ctx.signal) &&
      err.code !== JsonRpcErrorCode.ConfigurationError &&
      (err.data?.reason !== 'query_failed' || err.cause instanceof McpError);
    const supplement = async (query: StageQuery, stage: 'credit' | 'byline' | 'two-word') => {
      try {
        // The regular byline stage still gets the full remaining budget.
        return await search(query, stage === 'byline' ? undefined : 'supplement');
      } catch (err) {
        if (!canKeepPage(err)) throw err;
        incompleteSearches.add(
          stage === 'credit' ? 'the credit name search' : 'the relaxed name search',
        );
        return;
      }
    };

    const recoverCredit = async (
      credit: Clause,
      reading: NameReading,
      withAffiliation: boolean,
      anchor?: Anchor,
    ) => {
      const query = composeIfFits(...stageParts(credit, withAffiliation, anchor));
      if (!query) {
        skippedStages.add('the credit name');
        return;
      }
      const page = await supplement(query, 'credit');
      if (!page) return;
      const matches = page.results.filter(
        (candidate) => computeNameMatch(candidate, reading, 'credit') !== 'none',
      );
      if (!matches.length) {
        if (page.results.length < page.numFound) {
          const scope = anchor
            ? anchor.type.toUpperCase()
            : withAffiliation
              ? 'the affiliation'
              : 'the supplied name';
          skippedCreditPages.push(
            `For ${scope}, only the first ${page.results.length} of ${page.numFound} credit name results were checked. None matched both the initial and surname. Later records may match.`,
          );
        }
        return;
      }
      consumed = page.results.length;
      rejectedCredit = consumed - matches.length;
      return {
        query,
        response: {
          numFound: page.numFound,
          results: mergeCandidates([], matches, effectiveRows).results,
        },
      };
    };

    // A split can match unrelated given names. Preserve the first such page as a last resort
    // while looking for a genuine match at later stages (#168).
    const acceptStage = async (
      query: StageQuery,
      response: typeof primaryResponse,
      byline: Clause | undefined,
      withAffiliation: boolean,
      anchor?: Anchor,
    ) => {
      const split = byline !== undefined && byline === splitRelaxed;
      if (
        (split || byline?.creditRecovery) &&
        !response.results.some((candidate) => gradeName(candidate, split) !== 'none')
      ) {
        const reading = split && splitName ? splitName : name;
        const credit =
          byline?.creditRecovery &&
          (await recoverCredit(byline.creditRecovery, reading, withAffiliation, anchor));
        if (credit) {
          ({ query, response } = credit);
        } else if (response.numFound > 0) {
          unmatched ??= { query, response, split, ...(anchor && { anchor }) };
          return;
        }
      }
      relaxedQuery = query;
      finalResponse = response;
      if (response.numFound > 0) {
        usedSplitInitials = split;
        singleAnchorNameMatch = anchor;
      }
    };

    let answeredAlone: Anchor | undefined;
    try {
      // Only phrase hits can trigger a same-scope merge. Keep matching byline hits (#153)
      // or exact Latin names (#172), then consume a contiguous relaxed prefix for paging.
      for (const [nameClause, withAffiliation, newStage] of fallbackStages) {
        // Each relaxed clause immediately follows its same-scope phrase.
        let kept: ExpandedSearchResult[] | undefined;
        if (finalResponse.numFound > 0) {
          if (nameClause !== relaxed || !(isOneSurnameByline || mergeTwoWords)) break;
          const graded = finalResponse.results.map((candidate) => scoreCandidate(candidate));
          if (graded.filter((entry) => entry.nameMatch === 'exact').length >= effectiveRows) break;
          kept = graded
            .filter((entry) =>
              isOneSurnameByline ? entry.nameMatch !== 'none' : entry.nameMatch === 'exact',
            )
            .sort(compareScored)
            .map((entry) => entry.candidate);
        }
        const composeStage = newStage ? composeIfFits : compose;
        const query = composeStage(...stageParts(nameClause, withAffiliation));
        if (query === undefined) {
          if (newStage) skippedStages.add(newStage);
          if (kept) break;
          continue;
        }
        if (!kept) {
          await acceptStage(query, await search(query), nameClause, withAffiliation);
          continue;
        }
        const page = await supplement(query, isOneSurnameByline ? 'byline' : 'two-word');
        if (!page) break;
        if (!kept.length && nameClause.creditRecovery) {
          unmatched ??= {
            query: relaxedQuery ?? primaryQuery,
            response: finalResponse,
            split: false,
          };
          finalResponse = { numFound: 0, results: [] };
          await acceptStage(query, page, nameClause, withAffiliation);
          continue;
        }
        if (page.numFound > 0) {
          const merged = mergeCandidates(kept, page.results, effectiveRows);
          consumed = merged.restConsumed;
          relaxedQuery = query;
          finalResponse = { numFound: page.numFound, results: merged.results };
        }
        break;
      }

      // Dual-anchor name fallback (#88): when both anchors were supplied and no combined-anchor
      // name stage matched, try one combined name union per anchor (DOI then PMID, no
      // affiliation) before dropping the name entirely in anchor-only fallback.
      if (finalResponse.numFound === 0 && anchorClauses.length > 1) {
        const unionQuery = (nameClauses: Clause[], anchor: Anchor) => {
          const build: BuildQuery = (write) =>
            `(${nameClauses.map(write).join(' OR ')}) AND ${write(anchor.clause)}`;
          return [[...nameClauses, anchor.clause], build] as const;
        };
        const nameClauses = [phrase, relaxed, otherNames, firstLast].filter(
          (part): part is Clause => part !== undefined,
        );
        // The core union: the exact phrase, the byline when the name has an initial, and other names.
        const sentBefore = [phrase, ...(relaxed && hasInitial ? [relaxed] : []), otherNames];
        for (const anchor of anchorClauses) {
          let query = composeIfFits(...unionQuery(nameClauses, anchor));
          if (query === undefined) {
            query = compose(...unionQuery(sentBefore, anchor));
            if (relaxed && newRelaxed) leftOutOfUnion.add(newRelaxed);
            if (firstLast) leftOutOfUnion.add(newFirstLast);
            narrowedUnions.push(anchor);
          }
          await acceptStage(query, await search(query), relaxed, false, anchor);
          if (finalResponse.numFound > 0) break;
        }
        // When the single-anchor literal name unions also returned 0, try the split-initials byline
        // per anchor (DOI then PMID) before dropping the name in anchor-only fallback (#155).
        if (finalResponse.numFound === 0 && splitRelaxed) {
          for (const anchor of anchorClauses) {
            const query = composeIfFits(...stageParts(splitRelaxed, false, anchor));
            if (query === undefined) {
              skippedStages.add(newSplitInitials);
              continue;
            }
            await acceptStage(query, await search(query), splitRelaxed, false, anchor);
            if (finalResponse.numFound > 0) break;
          }
        }
      }

      // Anchor-only fallback: if every name stage still found nothing, retry each supplied
      // anchor on its own — DOI first, then PMID — and report the anchor that actually matched.
      if (finalResponse.numFound === 0 && anchorClauses.length > 0) {
        for (const anchor of anchorClauses) {
          relaxedQuery = compose([anchor.clause], (write) => write(anchor.clause));
          finalResponse = await search(relaxedQuery);
          if (finalResponse.numFound > 0) {
            answeredAlone = anchor;
            break;
          }
        }
      }
    } catch (err) {
      if (!unmatched || !canKeepPage(err)) throw err;
      incompleteSearches.add('a later search');
    }

    if (finalResponse.numFound === 0 && unmatched) {
      relaxedQuery = unmatched.query === primaryQuery ? undefined : unmatched.query;
      finalResponse = unmatched.response;
      singleAnchorNameMatch = unmatched.anchor;
      usedSplitInitials = unmatched.split;
    }

    // The anchor that produced the candidates: the one an anchor-only or single-anchor name
    // stage matched, else the highest-precedence supplied anchor from the combined stages.
    const anchorType: Anchor['type'] | 'none' =
      answeredAlone?.type ?? singleAnchorNameMatch?.type ?? anchorClauses[0]?.type ?? 'none';

    const scored = finalResponse.results.map((candidate) =>
      scoreCandidate(candidate, usedSplitInitials),
    );
    scored.sort(compareScored);

    const topScored = scored.slice(0, effectiveRows);

    ctx.log.info('orcid_resolve_researcher completed', {
      primaryFound: primaryResponse.numFound,
      finalFound: finalResponse.numFound,
      candidateCount: topScored.length,
    });

    const candidates = topScored.map(({ candidate, nameMatch, instOverlap }) => ({
      orcidId: candidate.orcidId,
      orcidUri: `https://orcid.org/${candidate.orcidId}`,
      ...(candidate.givenNames && { givenNames: candidate.givenNames }),
      ...(candidate.familyNames && { familyNames: candidate.familyNames }),
      ...(candidate.creditName && { creditName: candidate.creditName }),
      otherNames: candidate.otherNames,
      ...(candidate.emails.length > 0 && { emails: candidate.emails }),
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
      queryUsed: effectiveQuery.shown,
      totalFound: finalResponse.numFound,
      primaryQuery: primaryQuery.shown,
      primaryTotalFound: primaryResponse.numFound,
    });
    if (relaxedQuery) ctx.enrich({ relaxedQuery: relaxedQuery.shown });
    const covered = consumed ?? candidates.length;
    const extraLeading = Math.max(0, candidates.length - covered);
    // Past the candidate cap the notice hands the query to the search tool, which sends a raw query
    // verbatim, so that step needs every spelling written out.
    const listsInFull =
      candidates.length > 0 &&
      covered < finalResponse.numFound &&
      finalResponse.numFound + extraLeading > MAX_CANDIDATES &&
      effectiveQuery.sent !== effectiveQuery.shown;
    if (listsInFull) ctx.enrich({ fullQuery: effectiveQuery.sent });

    const capNotice =
      input.rows > effectiveRows &&
      `Requested rows ${input.rows}; using the maximum of ${effectiveRows} candidates per search stage.`;
    const resultNotice =
      candidates.length > 0
        ? joinNotices(
            singleAnchorNameMatch &&
              singleAnchorNameNotice(input.name, anchorClauses, singleAnchorNameMatch),
            answeredAlone &&
              anchorOnlyNotice(
                input.name,
                anchorClauses,
                answeredAlone,
                topScored.filter(({ nameMatch }) => nameMatch !== 'none').length,
              ),
            rankingNotice(
              covered,
              finalResponse.numFound,
              effectiveRows,
              listsInFull ? 'fullQuery' : 'queryUsed',
              extraLeading,
              rejectedCredit === undefined
                ? undefined
                : { ranked: candidates.length, rejected: rejectedCredit },
            ),
          )
        : skippedCreditPages.length || incompleteSearches.size
          ? 'No candidates were confirmed. Try orcid_search_researchers to inspect more records.'
          : emptyResultNotice(input.name, anchorClauses);
    // Only earlier searches that actually found nothing are labeled as such in the spellings notice
    // (#141: a one-surname byline's stage 1 can return non-zero hits before falling through).
    const effectiveIndex = sentQueries.findIndex((entry) => entry.query === effectiveQuery);
    const earlierEmptyQueries = (
      effectiveIndex === -1 ? sentQueries : sentQueries.slice(0, effectiveIndex)
    )
      .filter((entry) => entry.numFound === 0)
      .map((entry) => entry.query);
    const notice = joinNotices(
      capNotice,
      incompleteSearches.size > 0 &&
        `ORCID could not complete ${andList.format(incompleteSearches)}. Results may be incomplete.`,
      ...skippedCreditPages,
      usedSplitInitials &&
        splitName &&
        `The search read "${splitName.literal}" as initials (${splitName.initials}).`,
      spellingsNotice(effectiveQuery, earlierEmptyQueries, doiClause, pmidClause),
      leftOutNotice(skippedStages, leftOutOfUnion, narrowedUnions),
      resultNotice,
      indexedPlaceholderNotice(
        topScored
          .filter(({ candidate }) => candidate.namePlaceholder)
          .map(({ candidate }) => candidate.orcidId),
      ),
    );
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
      if (c.emails) lines.push(`**Emails:** ${c.emails.map(singleLine).join('; ')}`);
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
