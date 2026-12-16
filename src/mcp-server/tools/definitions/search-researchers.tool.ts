/**
 * @fileoverview Search the ORCID registry using structured field parameters or
 * raw Solr syntax. Returns ORCID iDs with inline name and institution data.
 * @module mcp-server/tools/definitions/search-researchers.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { indexedPlaceholderNotice } from '@/mcp-server/tools/deprecated-id-notice.js';
import { clampNotice, joinNotices, typedOnlyNotice } from '@/mcp-server/tools/notices.js';
import { singleLine } from '@/mcp-server/tools/third-party-text.js';
import { unsearchableValue } from '@/mcp-server/tools/unsearchable-value.js';
import { getOrcidService } from '@/services/orcid/orcid-service.js';
import { searchFits } from '@/services/orcid/search-url.js';
import {
  DOI_INPUT_PATTERN,
  doiInputClause,
  escapeSolrValue,
  ISSN_INPUT_PATTERN,
  isExclusionOnlyQuery,
  isGrantNumberPrefix,
  isInitial,
  isSearchableValue,
  isValidIssn,
  isValidRorId,
  normalizeIssn,
  normalizeRorId,
  PMID_INPUT_PATTERN,
  phraseSpellings,
  ROR_ID_INPUT_PATTERN,
  type Spelling,
  splitNameWords,
  stripIdentifierPrefix,
  toNfc,
} from '@/services/orcid/solr-query.js';
import type { CsvInstitutionSplit, ExpandedSearchResponse } from '@/services/orcid/types.js';

/** The ORCID Public API rejects `start` beyond this offset for unauthenticated requests. */
const MAX_START = 10_000;

/** The ORCID Public API rejects `rows` above this; a larger request is clamped with a notice. */
const MAX_ROWS = 1000;

/**
 * The free-text fields, in input order, each with a valid value for the `unsearchable_value`
 * hint. When several are unsearchable the error names the first in this order.
 */
const FREE_TEXT_EXAMPLES = [
  ['given_name', '"Jennifer"'],
  ['family_name', '"Doudna"'],
  ['affiliation', '"University of California, Berkeley"'],
  ['keyword', '"CRISPR"'],
  ['grant_number', '5F31MH010500'],
  ['external_id', '56573181000'],
] as const;

const SearchResultSchema = z
  .object({
    orcidId: z.string().describe('ORCID iD (bare format).'),
    orcidUri: z.string().describe('Full ORCID URI.'),
    givenNames: z.string().optional().describe('Given names from the ORCID record.'),
    familyNames: z.string().optional().describe('Family name from the ORCID record.'),
    creditName: z.string().optional().describe('Published credit name, if set.'),
    otherNames: z
      .array(z.string().describe('Alternative name.'))
      .describe('Other names listed on the ORCID record.'),
    institutionNames: z
      .array(z.string().describe('Institution name.'))
      .describe('Affiliated institution names returned inline with each search result.'),
    currentInstitutionNames: z
      .array(z.string().describe('Organization name of an entry ORCID classifies as current.'))
      .optional()
      .describe(
        "Distinct organization names, from ORCID CSV search, of the entries ORCID classifies as current: entries of any affiliation type, education and distinctions included, with no end date or an end date not yet past on the day ORCID last indexed the record (a year or month end date passes when that year or month ends). This cannot establish that the researcher holds the post now: an entry nobody closed has no end date, and an end date can pass after ORCID indexed the record. orcid_get_affiliations gives each entry's dates and lastModifiedDate. A name can also appear in pastInstitutionNames. Empty array when no entry qualifies; omitted when CSV enrichment was unavailable for this row.",
      ),
    pastInstitutionNames: z
      .array(z.string().describe('Organization name of an entry ORCID classifies as past.'))
      .optional()
      .describe(
        'Distinct organization names, from ORCID CSV search, of the remaining entries: any affiliation type whose end date had passed on the day ORCID last indexed the record. Empty array when no entry qualifies; omitted when CSV enrichment was unavailable for this row.',
      ),
  })
  .describe('Expanded search result for one researcher.');

type SearchResult = z.infer<typeof SearchResultSchema>;

/** The page header `format()` renders, ending in the blank line before the first record. */
function renderHeader(page: { rows: number; start: number; nextStart?: number | undefined }) {
  return [
    '## ORCID Search Results',
    `**Returned:** ${page.rows} | **Offset:** ${page.start}`,
    ...(page.nextStart != null ? [`**Next Start:** ${page.nextStart}`] : []),
    '',
  ];
}

/** One result as `format()` renders it, closing blank line included. */
function renderResult(r: SearchResult): string {
  const nameParts = [r.givenNames, r.familyNames].filter(Boolean);
  const displayName = r.creditName ?? (nameParts.length ? nameParts.join(' ') : r.orcidId);
  const lines = [
    `### ${singleLine(displayName)}`,
    `**ORCID iD:** ${r.orcidId}`,
    `**ORCID URI:** ${r.orcidUri}`,
  ];
  if (nameParts.length) lines.push(`**Name:** ${singleLine(nameParts.join(' '))}`);
  if (r.creditName) lines.push(`**Credit Name:** ${singleLine(r.creditName)}`);
  if (r.otherNames.length) {
    lines.push(`**Other Names:** ${r.otherNames.map(singleLine).join(', ')}`);
  }
  if (r.institutionNames.length) {
    lines.push(`**Institutions:** ${r.institutionNames.map(singleLine).join('; ')}`);
  }
  if (r.currentInstitutionNames !== undefined) {
    lines.push(
      `**Current Institutions:** ${r.currentInstitutionNames.length > 0 ? r.currentInstitutionNames.map(singleLine).join('; ') : 'none'}`,
    );
  }
  if (r.pastInstitutionNames !== undefined) {
    lines.push(
      `**Past Institutions:** ${r.pastInstitutionNames.length > 0 ? r.pastInstitutionNames.map(singleLine).join('; ') : 'none'}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** True when `err` represents caller cancellation on `signal`. */
function isAbortError(err: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (err instanceof Error && err.name === 'AbortError');
}

/**
 * Build a Solr query string from structured search parameters. Blank values contribute no
 * clause, so an all-blank input compiles to `''` — which the input schema rejects before the
 * handler runs. A value ORCID cannot search still compiles; the handler rejects it. With
 * `spelling` `'typed'`, every name, affiliation, and keyword matches only as typed, in its own
 * field (#117), and a DOI exactly as the caller supplied it (#121): no added spelling at all.
 */
function buildSolrQuery(
  input: {
    given_name?: string | undefined;
    family_name?: string | undefined;
    affiliation?: string | undefined;
    keyword?: string | undefined;
    ror_id?: string | undefined;
    doi?: string | undefined;
    pmid?: string | undefined;
    grant_number?: string | undefined;
    external_id?: string | undefined;
    peer_review_issn?: string | undefined;
    query?: string | undefined;
  },
  spelling: Spelling = 'all',
): string {
  const clauses: string[] = [];
  // A DOI that is nothing but a prefix anchors nothing.
  const doi = input.doi && stripIdentifierPrefix('doi', input.doi) ? input.doi : undefined;
  const pmid = input.pmid && stripIdentifierPrefix('pmid', input.pmid);

  // Escape and quote phrase values so reserved characters stay literal and whitespace cannot
  // split them into extra terms. DOI regex and prefix terms have their own constrained grammars.
  /**
   * A given or family name matches its own field, or the given and family names together on a
   * record whose other name field does not hold it. The full name is the one name field ORCID's
   * index folds, so "Joao" also finds "João" and "D'Souza" finds "D’Souza" (#117); the exclusion
   * keeps out everyone whose other name is the one asked for. Only as typed, it is its own field.
   */
  const nameClause = (field: string, otherField: string, value: string): string => {
    const phrase = `"${escapeSolrValue(value)}"`;
    if (spelling === 'typed') return `${field}:${phrase}`;
    return `(${field}:${phrase} OR (given-and-family-names:${phrase} -${otherField}:${phrase}))`;
  };
  const givenName = input.given_name?.trim();
  if (givenName) {
    // A given name of only initials ("J.", "J. A.", "J.-L.") becomes one prefix term per initial, since
    // the phrase would match only a literal "J." (#53). A bare letter carries no reserved char.
    const words = splitNameWords(givenName);
    clauses.push(
      words.length > 0 && words.every(isInitial)
        ? words.map((initial) => `given-names:${initial.normalize('NFC')}*`).join(' AND ')
        : nameClause('given-names', 'family-name', givenName),
    );
  }
  const familyName = input.family_name?.trim();
  if (familyName) clauses.push(nameClause('family-name', 'given-names', familyName));
  const pushPhrase = (field: string, raw: string | undefined): void => {
    const trimmed = raw?.trim();
    if (trimmed) clauses.push(`${field}:"${escapeSolrValue(trimmed)}"`);
  };
  // These fields hold a value only as the record spells it, so every spelling is searched (#117).
  const pushSpellings = (field: string, raw: string | undefined): void => {
    const trimmed = raw?.trim();
    if (trimmed) clauses.push(`${field}:${phraseSpellings(trimmed, '', spelling)}`);
  };

  pushSpellings('affiliation-org-name', input.affiliation);
  pushSpellings('keyword', input.keyword);
  if (input.ror_id) {
    clauses.push(`ror-org-id:"${escapeSolrValue(normalizeRorId(input.ror_id))}"`);
  }
  if (doi) {
    clauses.push(doiInputClause(doi, spelling));
  }
  if (pmid) {
    clauses.push(`pmid-self:"${escapeSolrValue(pmid)}"`);
  }
  const grant = input.grant_number?.trim();
  if (grant && isGrantNumberPrefix(grant)) {
    clauses.push(`grant-numbers:${grant}`);
  } else {
    pushPhrase('grant-numbers', grant);
  }
  pushPhrase('external-id-reference', input.external_id);
  if (input.peer_review_issn) {
    clauses.push(
      `peer-review-group-id:"${escapeSolrValue(normalizeIssn(input.peer_review_issn))}"`,
    );
  }
  // The raw query joins as one group so a top-level OR keeps its alternatives instead of
  // binding to the structured clause before it (#61) — except when every top-level clause is
  // an exclusion, which ORCID matches only ungrouped. Supplied alone, it is sent verbatim.
  const query = input.query?.trim();
  if (query) {
    clauses.push(clauses.length === 0 || isExclusionOnlyQuery(query) ? query : `(${query})`);
  }

  return clauses.join(' AND ');
}

/**
 * The fields whose clause carries spelling variants, in input order: accent and apostrophe
 * variants (#117), and for `doi` the escaped spellings of its punctuation (#121).
 */
const SPELLED_FIELDS = ['given_name', 'family_name', 'affiliation', 'keyword', 'doi'] as const;

/**
 * The notice for a search sent only as typed (#117), naming each field whose clause that
 * narrows; `''` when none does.
 */
function typedOnlyFieldsNotice(input: Parameters<typeof buildSolrQuery>[0]): string {
  const fields = SPELLED_FIELDS.filter((field) => {
    const alone = { [field]: input[field] };
    return buildSolrQuery(alone) !== buildSolrQuery(alone, 'typed');
  });
  return typedOnlyNotice(
    fields.filter((field) => field !== 'doi'),
    fields.includes('doi') ? 'doi' : undefined,
  );
}

export const orcidSearchResearchers = tool('orcid_search_researchers', {
  title: 'Search ORCID Researchers',
  description:
    'Search the ORCID registry using structured field parameters or raw Solr syntax. Provide at least one non-blank search field; all provided structured params are ANDed together. The `query` field adds raw Solr syntax, ANDed with the structured params as one group. Returns ORCID iDs with inline name and institution data, including separate current and past institution names on non-empty pages — no follow-up profile fetches needed for basic disambiguation. For ranked disambiguation of an ambiguous author name, use orcid_resolve_researcher instead. Continue a page from nextStart; the ORCID Public API pages only the first 10,000 matches, so narrow the query to reach the rest.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z
    .object({
      given_name: z
        .string()
        .optional()
        .describe(
          "Researcher's given name. Matches a phrase in the given names, or in the full name of a record whose family name is not that phrase, where accents and either apostrophe match (Joao finds João); for initials such as J. A. and J.-L., matches one given-name prefix per letter. Blank means unset; a value with no letter, digit, or emoji is rejected.",
        ),
      family_name: z
        .string()
        .optional()
        .describe(
          "Researcher's family (last) name. Matches a phrase in the family name, or in the full name of a record whose given names are not that phrase, where accents and either apostrophe match (Muller finds Müller, D'Souza finds D’Souza). Blank means unset; a value with no letter, digit, or emoji is rejected.",
        ),
      affiliation: z
        .string()
        .optional()
        .describe(
          'Organization name to filter by, as a phrase. A straight or curly apostrophe finds either, and an accented name also finds its unaccented spelling, but an unaccented one finds only unaccented records: type accents as the institution writes them (Université de Montréal). Blank means unset; a value with no letter, digit, or emoji is rejected.',
        ),
      keyword: z
        .string()
        .optional()
        .describe(
          "Keyword to search in the researcher's keyword fields, as a phrase. A straight or curly apostrophe finds either, and an accented keyword also finds its unaccented spelling, but an unaccented one finds only unaccented keywords: type accents as the researcher writes them. Blank means unset; a value with no letter, digit, or emoji is rejected.",
        ),
      // A blank or whitespace-only value from a form client means "unset": it trims to '',
      // which the pattern admits and buildSolrQuery skips. The pattern also admits padding, so
      // the advertised JSON Schema accepts every value the server does.
      ror_id: z
        .string()
        .trim()
        .regex(ROR_ID_INPUT_PATTERN, {
          message: 'Must be a ROR ID: 00cvxb145, ror.org/00cvxb145, or https://ror.org/00cvxb145.',
          abort: true,
        })
        .refine((value) => value === '' || isValidRorId(value), {
          message:
            'The ROR ID is invalid — its check digits do not match. Verify the ID and try again.',
        })
        .optional()
        .describe(
          "ROR organization ID to filter by, bare (00f54p054) or as a ror.org URL (https://ror.org/00f54p054). Matches records where an affiliation (past or present), a peer review, or a research resource names an organization deposited with this ROR ID, so it also returns people who only reviewed for the organization. Entries recorded by GRID ID, Ringgold ID, or name alone are not matched: to find people who worked or studied there, search affiliation with the organization's name in place of ror_id.",
        ),
      doi: z
        .string()
        .regex(
          DOI_INPUT_PATTERN,
          'Provide doi as a complete DOI (10.1126/science.1225829), optionally prefixed by doi: or a doi.org URL; omit it or leave it blank when unknown.',
        )
        .optional()
        .describe(
          'Complete DOI to anchor the search, bare (10.1126/science.1225829), with a doi.org, dx.doi.org, or www.doi.org URL, or with a doi: label. Requires 10., digits, a slash, and a non-whitespace suffix; blank means unset. Returns researchers who have linked this DOI to their ORCID record, matched in any letter case, whether the record holds it bare or as one of those forms, and whether the value or the record writes its punctuation as is, percent-encoded (%3C), or as a character reference (&lt;).',
        ),
      pmid: z
        .string()
        .regex(
          PMID_INPUT_PATTERN,
          'Provide pmid as digits (22745249), optionally prefixed by PMID: or a PubMed URL; omit it or leave it blank when unknown.',
        )
        .optional()
        .describe(
          'Numeric PubMed ID to anchor the search, bare (22745249), as PMID:22745249, or as a pubmed.ncbi.nlm.nih.gov or ncbi.nlm.nih.gov/pubmed URL. Blank means unset; a label or URL without digits is invalid. Returns researchers who have linked this PMID to their ORCID record.',
        ),
      grant_number: z
        .string()
        .optional()
        .describe(
          'Grant or award number on a funding item in the researcher record. Case-insensitive phrase match over whole parts split at separators such as hyphens or slashes: 5F31MH010500 also matches 5F31MH010500-03. For a prefix match within one part, use ASCII letters and digits followed by one star (R01GM* or 5F31MH0105*). Other forms keep phrase matching. Not an exact identifier lookup; pass the same value as grant_number to orcid_get_funding to see the matching award. Blank means unset; a value with no letter, digit, or emoji is rejected.',
        ),
      external_id: z
        .string()
        .optional()
        .describe(
          'Profile external identifier value (such as a Scopus Author ID, ResearcherID, or Loop profile ID; e.g. 56573181000 or K-7015-2017). Matched case-insensitively against external-id-reference across all identifier types; confirm the identifier type with orcid_get_profile. Blank means unset; a value with no letter, digit, or emoji is rejected.',
        ),
      peer_review_issn: z
        .string()
        .trim()
        .regex(ISSN_INPUT_PATTERN, {
          message: 'Must be an ISSN: 1476-4687, 14764687, or issn:1476-4687.',
          abort: true,
        })
        .refine((value) => value === '' || isValidIssn(value), {
          message:
            'The ISSN is invalid — its ISO 3297 check digit does not match. Verify the ISSN and try again.',
        })
        .optional()
        .describe(
          'Journal ISSN to filter for researchers who have recorded peer reviews for that venue (1476-4687, 14764687, or issn:1476-4687; blank means unset). Print and electronic ISSNs are separate filters in ORCID; to match both in one call, pass query as peer-review-group-id:"issn:0028-0836" OR peer-review-group-id:"issn:1476-4687".',
        ),
      query: z
        .string()
        .optional()
        .describe(
          'Raw Solr query string. Sent as written when it is the only field; beside structured params it is ANDed as one parenthesized group, so a top-level OR keeps its alternatives (an exclusion-only query such as -keyword:x is ANDed ungrouped). Supports all ORCID Solr fields and boolean operators.',
        ),
      rows: z
        .number()
        .int()
        .min(1)
        .max(10000)
        .default(20)
        .describe(
          'Results per page. Default 20; a larger value returns at most 1,000 (the most ORCID serves per request) and says so.',
        ),
      start: z
        .number()
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe(
          'Pagination offset (0-based), 0–10,000. The ORCID Public API rejects start > 10,000 for unauthenticated requests.',
        ),
    })
    // A search with nothing to search on would run as a match-all over the whole registry.
    .superRefine((input, ctx) => {
      if (!buildSolrQuery(input)) {
        ctx.addIssue({
          code: 'custom',
          path: [],
          message:
            'Provide at least one non-blank search field: given_name, family_name, affiliation, keyword, ror_id, doi, pmid, grant_number, external_id, peer_review_issn, or query.',
        });
      }
    }),

  output: z.object({
    results: z
      .array(SearchResultSchema)
      .describe('Matching researchers with inline name and institution data.'),
    rows: z
      .number()
      .describe(
        'Number of results returned in this response: the requested rows, fewer only on the last page.',
      ),
    start: z.number().describe('Pagination offset used for this response.'),
    nextStart: z
      .number()
      .optional()
      .describe(
        'Offset to pass as start on the next call to continue paging. Present only when more matches remain below the ORCID Public API 10,000-offset ceiling; omitted at the final reachable page and when this response already includes the last match.',
      ),
  }),

  errors: [
    {
      reason: 'unsearchable_value',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A non-blank given_name, family_name, affiliation, keyword, grant_number, or external_id has no letter, digit, or emoji, so ORCID would ignore it and search on the rest.',
      recovery:
        'Set the named field to a value with at least one letter or digit, or omit it to search by the other fields.',
    },
    {
      reason: 'query_failed',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'ORCID rejects the compiled Solr query — most often malformed raw query syntax.',
      recovery:
        'Check the query field for unbalanced quotes or brackets and unknown Solr field names, or drop it and search with the structured parameters alone.',
    },
  ],

  // Agent-facing context: the query the API received, total match count, and empty-result
  // guidance. Reaches both structuredContent and content[] without a format() entry.
  enrichment: {
    effectiveQuery: z.string().describe('Solr query sent to the ORCID API.'),
    numFound: z.number().describe('Total number of matching records in ORCID (before pagination).'),
    truncated: z
      .boolean()
      .describe(
        "True when numFound exceeds the ORCID Public API's 10,000-offset retrieval ceiling, so some matches cannot be paged to with the current query. Narrow or partition the query to reach them.",
      ),
    notice: z
      .string()
      .optional()
      .describe(
        "Requested/effective rows disclosure, the given_name, family_name, affiliation, keyword, or doi matched only as typed because its accent and apostrophe variants (for doi, the percent-encoded and character-reference spellings of its punctuation) would make the request longer than ORCID accepts, recovery guidance for empty results, past-end pagination, or the 10,000-offset retrieval ceiling, the iDs on this page that ORCID's search index lists under its deactivation placeholder instead of a name (their givenNames and familyNames are omitted; orcid_get_profile shows each record's current state), and current/past institution breakdown unavailability notices.",
      ),
  },

  enrichmentTrailer: {
    effectiveQuery: { label: 'Effective Query' },
    numFound: { label: 'Total Found' },
    truncated: { label: 'Truncated' },
  },

  async handler(input, ctx) {
    // ORCID answers a clause with nothing searchable in it by dropping the clause, so the
    // broader search would come back reported as a match on every field supplied.
    for (const [field, example] of FREE_TEXT_EXAMPLES) {
      const value = input[field]?.trim();
      if (value && !isSearchableValue(toNfc(value))) {
        // Omitting the only field would leave nothing to search, which input validation refuses.
        const hasOtherFields = buildSolrQuery({ ...input, [field]: undefined }) !== '';
        const { message, data } = unsearchableValue(
          field,
          example,
          hasOtherFields ? 'search by the other fields' : undefined,
        );
        throw ctx.fail('unsearchable_value', message, data);
      }
    }

    const service = getOrcidService();
    const rows = Math.min(input.rows, MAX_ROWS);
    // Every spelling searched lengthens the request (#117). When they would make the csv-search
    // request, the longer of the two this call sends, longer than ORCID accepts, each value is
    // sent only as typed and the notice names the fields that narrows.
    const spelled = buildSolrQuery(input);
    const fits = searchFits('csv-search', { q: spelled, rows, start: input.start });
    const effectiveQuery = fits ? spelled : buildSolrQuery(input, 'typed');

    ctx.log.info('orcid_search_researchers', {
      effectiveQuery,
      rows: input.rows,
      start: input.start,
    });

    let response: ExpandedSearchResponse;
    try {
      response = await service.expandedSearch({ q: effectiveQuery, rows, start: input.start }, ctx);
    } catch (err) {
      // Caller cancellation and transient upstream conditions keep their original error so
      // cancellation propagates untouched and retryable signals survive — the service layer
      // has already exhausted its retry budget. Everything else is a request that will not
      // succeed as submitted; the raw `query` passthrough is the usual cause, so route it
      // to the contract's recovery hint.
      if (
        isAbortError(err, ctx.signal) ||
        (err instanceof McpError &&
          (err.code === JsonRpcErrorCode.ServiceUnavailable ||
            err.code === JsonRpcErrorCode.Timeout ||
            err.code === JsonRpcErrorCode.RateLimited))
      ) {
        throw err;
      }
      throw ctx.fail(
        'query_failed',
        `ORCID could not complete the search for query: ${effectiveQuery}`,
        undefined,
        { cause: err },
      );
    }

    const pageRows = response.results.slice(0, rows);
    let csvSplit: Map<string, CsvInstitutionSplit> | undefined;
    let csvNotice: string | undefined;
    if (pageRows.length > 0) {
      try {
        csvSplit = await service.csvSearch({ q: effectiveQuery, rows, start: input.start }, ctx);
      } catch (err) {
        if (isAbortError(err, ctx.signal)) throw err;
        ctx.log.warning(
          'ORCID csv-search enrichment failed; returning primary expanded-search results.',
          { endpoint: 'csv-search' },
        );
        csvNotice =
          'Current and past institution breakdown could not be loaded from ORCID; results include combined institutionNames only.';
      }
    }

    let missingCsvRows = 0;
    const results: SearchResult[] = pageRows.map((r) => {
      const split = csvSplit?.get(r.orcidId);
      if (csvSplit !== undefined && split === undefined) missingCsvRows++;
      return {
        orcidId: r.orcidId,
        orcidUri: `https://orcid.org/${r.orcidId}`,
        ...(r.givenNames && { givenNames: r.givenNames }),
        ...(r.familyNames && { familyNames: r.familyNames }),
        ...(r.creditName && { creditName: r.creditName }),
        otherNames: r.otherNames,
        institutionNames: r.institutionNames,
        ...(split !== undefined && {
          currentInstitutionNames: split.currentInstitutionNames,
          pastInstitutionNames: split.pastInstitutionNames,
        }),
      };
    });
    if (missingCsvRows > 0) {
      csvNotice = `Current and past institution breakdown was unavailable for ${missingCsvRows} of ${pageRows.length} returned ${pageRows.length === 1 ? 'result' : 'results'}; ${missingCsvRows === 1 ? 'that row includes' : 'those rows include'} combined institutionNames only.`;
    }

    const numFound = response.numFound;
    // numFound above the public API's 10,000-offset ceiling means some matches can never
    // be paged to with the current query — a corpus-level truncation, distinct from a
    // per-page row cap.
    const truncated = numFound > MAX_START;
    const resultNotice =
      numFound === 0
        ? joinNotices(
            'No results found. Try fewer constraints, verify spelling, or use the query field with Solr syntax.',
            (input.affiliation?.trim() || input.keyword?.trim()) &&
              'An unaccented affiliation or keyword finds only records that spell it without accents: type accents as the institution or researcher writes them (Université de Montréal).',
            input.ror_id &&
              "ror_id matches only organizations deposited with this ROR ID, so affiliations recorded by GRID ID, Ringgold ID, or name alone are missed: to find people who worked or studied there, search affiliation with the organization's name in place of ror_id.",
          )
        : response.results.length === 0 && input.start > 0 && input.start >= numFound
          ? `Offset ${input.start} exceeds numFound (${numFound}). Reduce start to page through results.`
          : truncated
            ? `ORCID reports ${numFound.toLocaleString('en-US')} matches, but the public API cannot page beyond offset 10,000. Narrow or partition the query with additional structured fields or raw Solr constraints to retrieve the remaining records.`
            : undefined;

    const notice = joinNotices(
      clampNotice('rows', input.rows, rows, 'results'),
      !fits && typedOnlyFieldsNotice(input),
      resultNotice,
      indexedPlaceholderNotice(pageRows.filter((r) => r.namePlaceholder).map((r) => r.orcidId)),
      csvNotice,
    );
    const returned = results.length;
    // Next legal offset: just past the last returned result. Offered only while another
    // page both holds more matches and stays within the 10,000-offset ceiling.
    const endStart = input.start + returned;
    const hasNextPage = endStart < numFound && endStart <= MAX_START;

    ctx.log.info('orcid_search_researchers completed', { numFound, returned });

    ctx.enrich({ effectiveQuery, numFound, truncated });
    if (notice) ctx.enrich.notice(notice);

    return {
      results,
      rows: returned,
      start: input.start,
      ...(hasNextPage && { nextStart: endStart }),
    };
  },

  format: (result) => {
    const lines = [
      ...renderHeader(result),
      ...(result.results.length === 0 ? ['No results.'] : result.results.map(renderResult)),
    ];
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
