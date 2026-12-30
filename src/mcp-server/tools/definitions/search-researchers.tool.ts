/**
 * @fileoverview Search the ORCID registry using structured field parameters or
 * raw Solr syntax. Returns ORCID iDs, names, public emails and institutions.
 * @module mcp-server/tools/definitions/search-researchers.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, timeout } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig, loadedServerConfig, type ServerConfig } from '@/config/server-config.js';
import { indexedPlaceholderNotice } from '@/mcp-server/tools/deprecated-id-notice.js';
import { formatSpacedInitials } from '@/mcp-server/tools/name-reading.js';
import {
  accentsLeftOutNotice,
  clampNotice,
  joinNotices,
  typedOnlyNotice,
} from '@/mcp-server/tools/notices.js';
import {
  isAbortError,
  passesThrough,
  queryFailedMessage,
} from '@/mcp-server/tools/search-failure.js';
import { singleLine } from '@/mcp-server/tools/third-party-text.js';
import { unsearchableValue } from '@/mcp-server/tools/unsearchable-value.js';
import {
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
  hasValidDoiSuffix,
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
  pmidSelfClause,
  ROR_ID_INPUT_PATTERN,
  type Spelling,
  splitNameWords,
  stripIdentifierPrefix,
  toNfc,
} from '@/services/orcid/solr-query.js';
import type { CsvInstitutionSplit, ExpandedSearchResponse } from '@/services/orcid/types.js';

/** The ORCID Public API rejects `start` beyond this offset for unauthenticated requests. */
const MAX_START_ANONYMOUS = 10_000;

/** The ORCID Public API rejects `rows` above this; a larger request is clamped with a notice. */
const MAX_ROWS = 1000;

/**
 * Largest `start` offset ORCID Solr accepts without 32-bit signed int overflow on `start + rows`
 * (`2^31 - 1 - MAX_ROWS`), used when Public API client credentials are configured (#147).
 */
const MAX_START_CREDENTIALED = 2_147_483_647 - MAX_ROWS;

/** True when `config` carries ORCID Public API client credentials. */
function hasClientCredentials(config: ServerConfig | undefined): boolean {
  return config?.credentials !== undefined;
}

/** Maximum legal `start` offset for `config`; anonymous cap while no config is loaded. */
function maxStartFor(config: ServerConfig | undefined): number {
  return hasClientCredentials(config) ? MAX_START_CREDENTIALED : MAX_START_ANONYMOUS;
}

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
    emails: z
      .array(z.string().describe('Public email address.'))
      .optional()
      .describe(
        'Public addresses in the ORCID search index. Omitted when none are shown. Use orcid_get_profile for verification flags.',
      ),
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
  if (r.emails) lines.push(`**Emails:** ${r.emails.map(singleLine).join('; ')}`);
  // The CSV and expanded searches are separate reads and can disagree for a given row.
  const split =
    r.currentInstitutionNames && r.pastInstitutionNames
      ? new Set([...r.currentInstitutionNames, ...r.pastInstitutionNames])
      : undefined;
  if (r.institutionNames.some((name) => !split?.has(name))) {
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

/** ORCID Solr field compiled from `affiliation` for each `affiliation_status` value (#158). */
const AFFILIATION_STATUS_FIELDS = {
  any: 'affiliation-org-name',
  current: 'current-institution-affiliation-name',
  past: 'past-institution-affiliation-name',
} as const;

type AffiliationStatus = keyof typeof AFFILIATION_STATUS_FIELDS;

/** The search fields the query is built from. */
type SearchFields = {
  given_name?: string | undefined;
  family_name?: string | undefined;
  affiliation?: string | undefined;
  affiliation_status?: AffiliationStatus | undefined;
  keyword?: string | undefined;
  ror_id?: string | undefined;
  doi?: string | undefined;
  pmid?: string | undefined;
  grant_number?: string | undefined;
  external_id?: string | undefined;
  peer_review_issn?: string | undefined;
  query?: string | undefined;
};

/**
 * The inputs ORCID holds only as each record spells them, in input order, each with the ORCID
 * field it is searched in (#117, #158).
 */
function textFieldsFor(input: SearchFields) {
  return [
    ['given_name', 'given-names'],
    ['family_name', 'family-name'],
    ['affiliation', AFFILIATION_STATUS_FIELDS[input.affiliation_status ?? 'any']],
    ['keyword', 'keyword'],
  ] as const;
}

/**
 * The prefix terms for a given name of only initials ("J.", "J. A.", "J.-L."), one per initial,
 * since the phrase would match only a literal "J." (#53); `undefined` for any other value. A bare
 * letter carries no reserved character.
 */
function initialsClause(name: string, field: string, value: string): string | undefined {
  if (name !== 'given_name') return;
  const words = splitNameWords(value);
  return words.length > 0 && words.every(isInitial)
    ? words.map((initial) => `${field}:${initial.normalize('NFC')}*`).join(' AND ')
    : undefined;
}

/** True when a structured text input names a personal-name field (given or family name). */
const isPersonalNameField = (name: string) => name === 'given_name' || name === 'family_name';

/** True when a structured text input may be stored with HTML character references (`&amp;`, etc.). */
const hasReferenceField = (name: string) => name === 'affiliation' || name === 'keyword';

/** One clause per supplied text field, matching the spellings the value itself gives. */
function textClauses(input: SearchFields, spelling: Spelling): string[] {
  return textFieldsFor(input).flatMap(([name, field]) => {
    const value = input[name]?.trim();
    if (!value) return [];
    const options = isPersonalNameField(name)
      ? { personalName: true, joinedWeights: { typed: '^4' } }
      : undefined;
    return [
      initialsClause(name, field, value) ??
        `${field}:${phraseSpellings(value, '', spelling, options)}`,
    ];
  });
}

/** True when a record may hold the text input `name` in a spelling its value does not give. */
function hasMoreSpellings(name: string, field: string, raw: string | undefined): boolean {
  const value = raw?.trim();
  if (!value || initialsClause(name, field, value)) return false;
  return takesAccents(value) || (hasReferenceField(name) && referencePhrases(value) !== undefined);
}

/**
 * {@link textClauses} matching every spelling a record may hold: the accented ones (#130), plain
 * personal-name variants (`&apos;`, hyphen-joined) beside them (#144, #145), and for affiliations
 * and keywords the ones with character references (#127, #145).
 */
function everySpellingClauses(input: SearchFields): string[] {
  return textFieldsFor(input).flatMap(([name, field]) => {
    const value = input[name]?.trim();
    if (!value) return [];
    return [
      initialsClause(name, field, value) ??
        everySpellingClause(field, value, {
          references: hasReferenceField(name),
          personalName: isPersonalNameField(name),
        }),
    ];
  });
}

/** One clause per supplied identifier. */
function identifierClauses(input: SearchFields, spelling: Spelling): string[] {
  const clauses: string[] = [];
  // A DOI that is nothing but a prefix anchors nothing.
  const doi = input.doi && stripIdentifierPrefix('doi', input.doi) ? input.doi : undefined;
  const pmid = input.pmid && stripIdentifierPrefix('pmid', input.pmid);
  // Escape and quote phrase values so reserved characters stay literal and whitespace cannot
  // split them into extra terms. DOI/PMID regex and grant-prefix terms have their own constrained
  // grammars.
  const pushPhrase = (field: string, raw: string | undefined): void => {
    const trimmed = raw?.trim();
    if (trimmed) clauses.push(`${field}:"${escapeSolrValue(trimmed)}"`);
  };

  if (input.ror_id) pushPhrase('ror-org-id', normalizeRorId(input.ror_id));
  if (doi) clauses.push(doiInputClause(doi, spelling));
  if (pmid) clauses.push(pmidSelfClause(pmid, spelling));
  const grant = input.grant_number?.trim();
  if (grant && isGrantNumberPrefix(grant)) {
    clauses.push(`grant-numbers:${grant}`);
  } else {
    pushPhrase('grant-numbers', grant);
  }
  pushPhrase('external-id-reference', input.external_id);
  if (input.peer_review_issn) {
    pushPhrase('peer-review-group-id', normalizeIssn(input.peer_review_issn));
  }
  return clauses;
}

/**
 * The raw `query` as one clause beside others. It joins as one group so a top-level OR keeps its
 * alternatives instead of binding to the structured clause before it (#61) — except when every
 * top-level clause is an exclusion, which ORCID matches only ungrouped.
 */
function rawQueryClause(query: string): string {
  return isExclusionOnlyQuery(query) ? query : `(${query})`;
}

/**
 * Build a Solr query string from structured search parameters. Blank values contribute no
 * clause, so an all-blank input compiles to `''` — which the input schema rejects before the
 * handler runs. A value ORCID cannot search still compiles; the handler rejects it. A raw `query`
 * supplied alone is sent verbatim. With `spelling` `'typed'`, every name, affiliation, and keyword
 * matches only as typed (#117), a DOI matches as the caller supplied it (#121), and a PMID matches
 * only as bare digits (#156): no added spelling or wrapper variants.
 */
function buildSolrQuery(input: SearchFields, spelling: Spelling = 'all'): string {
  const clauses = [...textClauses(input, spelling), ...identifierClauses(input, spelling)];
  const query = input.query?.trim();
  if (query) clauses.push(clauses.length === 0 ? query : rawQueryClause(query));
  return clauses.join(' AND ');
}

/**
 * {@link buildSolrQuery} widened to every spelling a record may hold a text value in (#130, #127):
 * `(<spelled>) OR (<every spelling>)^=0.1`.
 *
 * The two are joined as whole queries, not clause by clause, for two reasons. Every record the
 * first half matches also matches the second, whose constant score then adds the same amount to
 * each, so those records keep their order and stay ahead of the ones only the second half matches;
 * joined clause by clause, a record matching one field as typed and another by accent could
 * outrank them. And ORCID ignores the slop (`"…"~2`) of any phrase that follows an accent clause,
 * so a raw `query`, which may hold one, comes before them in both halves.
 */
function everySpellingQuery(input: SearchFields, spelled: string): string {
  const query = input.query?.trim();
  const clauses = [
    ...identifierClauses(input, 'all'),
    ...(query ? [rawQueryClause(query)] : []),
    ...everySpellingClauses(input),
  ];
  return `(${spelled}) OR (${clauses.join(' AND ')})^=0.1`;
}

/**
 * The query a search sends, the query it reports, and the notice naming each field it narrows.
 * Every spelling searched lengthens the request, so the widest form ORCID accepts is sent: every
 * spelling a record may hold (#130), else the ones the values give (#117), else the values as
 * typed. The every-spelling half is letter patterns a caller has no use for, so the report leaves
 * it out.
 *
 * @param fits - Whether ORCID accepts a request with this query.
 */
function widestQuery(
  input: SearchFields,
  fits: (query: string) => boolean,
): { sent: string; shown: string; notice: string } {
  const spelled = buildSolrQuery(input);
  const fields = textFieldsFor(input);
  const more = fields.filter(([name, field]) => hasMoreSpellings(name, field, input[name]));
  if (fits(spelled)) {
    const every = more.length > 0 ? everySpellingQuery(input, spelled) : spelled;
    return fits(every)
      ? { sent: every, shown: spelled, notice: '' }
      : {
          sent: spelled,
          shown: spelled,
          notice: accentsLeftOutNotice(more.map(([name]) => name)),
        };
  }
  const aloneFor = (
    name: 'given_name' | 'family_name' | 'affiliation' | 'keyword',
  ): SearchFields => {
    switch (name) {
      case 'given_name':
        return { given_name: input.given_name };
      case 'family_name':
        return { family_name: input.family_name };
      case 'affiliation':
        return { affiliation: input.affiliation, affiliation_status: input.affiliation_status };
      case 'keyword':
        return { keyword: input.keyword };
    }
  };
  const narrows = (alone: SearchFields) => buildSolrQuery(alone) !== buildSolrQuery(alone, 'typed');
  const texts = fields.filter((field) => more.includes(field) || narrows(aloneFor(field[0])));
  const typed = buildSolrQuery(input, 'typed');
  return {
    sent: typed,
    shown: typed,
    notice: typedOnlyNotice(
      texts.map(([name]) => name),
      narrows({ doi: input.doi }) ? 'doi' : undefined,
      narrows({ pmid: input.pmid }) ? 'pmid' : undefined,
    ),
  };
}

export const orcidSearchResearchers = tool('orcid_search_researchers', {
  title: 'Search ORCID Researchers',
  description:
    'Search the ORCID registry using structured field parameters or raw Solr syntax. Provide at least one non-blank search field; all provided structured params are ANDed together. The `query` field adds raw Solr syntax, ANDed with the structured params as one group. Returns ORCID iDs with names, public email addresses when available and institution data, including separate current and past institution names on non-empty pages — no follow-up profile fetches needed for basic disambiguation. For ranked disambiguation of an ambiguous author name, use orcid_resolve_researcher instead. Continue a page from nextStart; anonymous ORCID Public API deployments cap paging at offset 10,000 (partition with profile-submission-date ranges or configure client credentials to page past it).',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z
    .object({
      given_name: z
        .string()
        .optional()
        .describe(
          "Researcher's given name, as a phrase in the given names. An unaccented name finds every accented spelling (Joao finds João), an accented one finds itself and its unaccented spelling, a straight or curly apostrophe finds either and records stored with &apos;, and a hyphenated non-initial name also finds the joined spelling (Xiao-Ming finds Xiaoming) with the typed spelling ranked first. For initials such as J. A. and J.-L., matches one given-name prefix per letter. Blank means unset; a value with no letter, digit, or emoji is rejected.",
        ),
      family_name: z
        .string()
        .optional()
        .describe(
          "Researcher's family (last) name, as a phrase in the family name. An unaccented name finds every accented spelling (Muller finds Müller), an accented one finds itself and its unaccented spelling, a straight or curly apostrophe finds either and records stored with &apos; (D'Souza finds D’Souza and O'Neill finds O&apos;Neill), and a hyphenated non-initial name also finds the joined spelling (Al-Mansoor finds Almansoor) with the typed spelling ranked first. Blank means unset; a value with no letter, digit, or emoji is rejected.",
        ),
      affiliation: z
        .string()
        .optional()
        .describe(
          "Organization name to filter by, as a phrase. Searches past and present affiliations by default; set affiliation_status to 'current' or 'past' to narrow to current or former entries (defaults to 'any'). An unaccented name finds every accented spelling (Universite de Montreal finds Université de Montréal), an accented one finds itself and its unaccented spelling, and a straight or curly apostrophe finds either. Blank means unset; a value with no letter, digit, or emoji is rejected.",
        ),
      affiliation_status: z
        .enum(['any', 'current', 'past'])
        .default('any')
        .describe(
          "Limits affiliation to ORCID's current or past affiliation index: 'any' (default) searches past and present affiliations (affiliation-org-name), 'current' searches current-institution-affiliation-name, and 'past' searches past-institution-affiliation-name. Uses ORCID's index-time classification — entries of any of the seven affiliation types (education and distinctions included) with no end date or an end date not yet past on the day ORCID last indexed the record, matching currentInstitutionNames (not proof of a current post, since an entry nobody closed has no end date). Requires a non-blank affiliation when set to 'current' or 'past'; does not affect ror_id.",
        ),
      keyword: z
        .string()
        .optional()
        .describe(
          "Keyword to search in the researcher's keyword fields, as a phrase. An unaccented keyword finds every accented spelling, an accented one finds itself and its unaccented spelling, a straight or curly apostrophe finds either, and punctuation such as & also matches records stored with HTML character references (R&D finds R&amp;D). Blank means unset; a value with no letter, digit, or emoji is rejected.",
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
        .refine(
          (value) =>
            !DOI_INPUT_PATTERN.test(value) || value.trim() === '' || hasValidDoiSuffix(value),
          'Provide doi as a complete DOI (10.1126/science.1225829), optionally prefixed by doi: or a doi.org URL; omit it or leave it blank when unknown.',
        )
        .optional()
        .describe(
          'Complete DOI to anchor the search, bare (10.1126/science.1225829), with a doi.org, dx.doi.org, or www.doi.org URL, or with a doi: label. Requires 10., a registrant of digits and dots, a slash (/ or %2F), and a non-whitespace suffix containing at least one character other than . or ,; trailing periods and commas are ignored, and blank means unset. Returns researchers who have linked this DOI to their ORCID record, matched in any letter case, whether the record holds it bare, with trailing periods or commas, or as one of those forms, and whether the value or the record writes its punctuation as is, percent-encoded (%3C), or as a character reference (&lt;).',
        ),
      pmid: z
        .string()
        .regex(
          PMID_INPUT_PATTERN,
          'Provide pmid as digits (22745249), optionally prefixed by PMID:, PMID, PubMed:, PubMed ID:, PubMed-ID:, PubMed PMID:, or a PubMed URL; omit it or leave it blank when unknown.',
        )
        .optional()
        .describe(
          'Numeric PubMed ID to anchor the search, bare (22745249), with a PMID, PubMed, PubMed ID, PubMed-ID, or PubMed PMID label (with or without colon), or as a pubmed.ncbi.nlm.nih.gov or ncbi.nlm.nih.gov/pubmed URL; an optional trailing period is ignored, and blank means unset. A label or URL without digits is invalid. Returns researchers who have linked this PMID to their ORCID record, whether the record holds it bare, with spaces or trailing punctuation, with one of those labels, or as a PubMed URL.',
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
          'Raw Solr query string. Sent as written when it is the only field; beside structured params it is ANDed as one parenthesized group, so a top-level OR keeps its alternatives (an exclusion-only query such as -work-titles:* or -keyword:x is ANDed ungrouped). Supports all ORCID Solr fields and boolean operators — including presence/absence queries (-work-titles:*, doi-self:*), public email lookup (email:*@example.org, case-sensitive, public addresses only), profile-submission-date / profile-last-modified-date ranges, and orcid:(0000-0001-8781-9753 OR 0000-0002-5263-6487) to batch contributor iDs from orcid_get_work_detail (up to ~300 bare iDs per call).',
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
        .check(({ issues, value }) => {
          const config = getServerConfig();
          const maximum = maxStartFor(config);
          if (value <= maximum) return;
          issues.push({
            code: 'too_big',
            origin: 'number',
            maximum,
            inclusive: true,
            input: value,
            message: hasClientCredentials(config)
              ? `Offset start must be at most ${maximum.toLocaleString('en-US')}.`
              : `Offset start must be at most ${MAX_START_ANONYMOUS.toLocaleString('en-US')} without ORCID client credentials. Configure ORCID_CLIENT_ID and ORCID_CLIENT_SECRET to page past 10,000, or partition the query (for example with profile-submission-date ranges).`,
          });
        })
        .default(0)
        // Getters, so the schema `tools/list` builds after startup states the configured bound.
        // They also run while this module is imported, before any config is loaded.
        .meta({
          get description() {
            return hasClientCredentials(loadedServerConfig())
              ? `Pagination offset (0-based), 0–${MAX_START_CREDENTIALED.toLocaleString('en-US')}. Client credentials are configured, so paging continues past 10,000; very deep offsets can still be slow or time out, in which case partition the query with profile-submission-date ranges.`
              : 'Pagination offset (0-based), 0–10,000. Without ORCID client credentials, the ORCID Public API rejects start > 10,000; configure ORCID_CLIENT_ID and ORCID_CLIENT_SECRET to page deeper or partition the query with profile-submission-date ranges.';
          },
          get maximum() {
            return maxStartFor(loadedServerConfig());
          },
        }),
    })
    // A search with nothing to search on would run as a match-all over the whole registry, and
    // current/past affiliation filtering applies only to `affiliation`.
    .superRefine((input, ctx) => {
      if (input.affiliation_status !== 'any' && !input.affiliation?.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: ['affiliation_status'],
          message: 'affiliation_status requires a non-blank affiliation.',
        });
      }
      if (!buildSolrQuery(input)) {
        ctx.addIssue({
          code: 'custom',
          path: [],
          message:
            'Provide at least one non-blank search field: given_name, family_name, affiliation, keyword, ror_id, doi, pmid, grant_number, external_id, peer_review_issn, or query.',
        });
      }
    }),

  inputAliases: {
    given_names: 'given_name',
    'given-names': 'given_name',
    givenNames: 'given_name',
    first_name: 'given_name',
    firstName: 'given_name',
    family_names: 'family_name',
    'family-names': 'family_name',
    familyNames: 'family_name',
    last_name: 'family_name',
    lastName: 'family_name',
  },

  output: z.object({
    results: z
      .array(SearchResultSchema)
      .describe('Matching researchers with names, public emails and institutions.'),
    rows: z
      .number()
      .describe(
        'Number of results returned in this response: the requested rows, fewer only on the last page.',
      ),
    start: z.number().describe('Pagination offset used for this response.'),
    nextStart: z
      .number()
      .optional()
      .meta({
        get description() {
          return hasClientCredentials(loadedServerConfig())
            ? 'Offset to pass as start on the next call to continue paging. Present whenever more matches remain after this page; omitted when this response already includes the last match.'
            : 'Offset to pass as start on the next call to continue paging. Present only when more matches remain below the anonymous ORCID Public API 10,000-offset ceiling; omitted at the final reachable page and when this response already includes the last match.';
        },
      }),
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
      when: 'ORCID rejects the compiled Solr query — most often malformed raw query syntax — or the search is longer than ORCID accepts.',
      recovery:
        'Check the query field for unbalanced quotes or brackets and unknown Solr field names, or drop it and search with the structured parameters alone. When the message says the search is too long, shorten the longest value or search with fewer fields.',
    },
  ],

  // Agent-facing context: the query the API received, total match count, and empty-result
  // guidance. Reaches both structuredContent and content[] without a format() entry.
  enrichment: {
    effectiveQuery: z
      .string()
      .describe(
        'Solr query sent to the ORCID API. For given_name, family_name, affiliation, and keyword it leaves out the accented and character-reference spellings the search also matched, unless the notice says they were not searched, so numFound can exceed what this query matches alone: page with the same inputs and start.',
      ),
    numFound: z.number().describe('Total number of matching records in ORCID (before pagination).'),
    truncated: z.boolean().meta({
      get description() {
        return hasClientCredentials(loadedServerConfig())
          ? `True only when numFound exceeds ORCID Solr's ${MAX_START_CREDENTIALED.toLocaleString('en-US')}-offset ceiling; false for normal credentialed searches since client credentials lift the anonymous 10,000-offset cap.`
          : "True when numFound exceeds the anonymous ORCID Public API's 10,000-offset retrieval ceiling, so some matches cannot be paged to with the current query. Configure ORCID client credentials or narrow/partition the query (for example with profile-submission-date ranges) to reach them.";
      },
    }),
    notice: z
      .string()
      .optional()
      .describe(
        "Requested/effective rows disclosure, the given_name, family_name, affiliation, or keyword matched without the spellings its value leaves out (accents or character references), or it or the doi matched only as typed or the pmid matched only as a bare number, because its other spellings or variants (for doi, the percent-encoded and character-reference ones of its punctuation; for pmid, label, URL, and space forms) would make the request longer than ORCID accepts, recovery guidance for empty results (including a spaced-initials suggestion when given_name is 2–4 uppercase Latin letters and matches nothing), past-end pagination, or the anonymous 10,000-offset retrieval ceiling, the iDs on this page that ORCID's search index lists under its deactivation placeholder instead of a name (their givenNames and familyNames are omitted; orcid_get_profile shows each record's current state), and current/past institution breakdown unavailability notices.",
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
    // Sized against the csv-search request, the longer of the two this call sends.
    const {
      sent,
      shown: effectiveQuery,
      notice: narrowed,
    } = widestQuery(input, (q) => searchFits('csv-search', { q, rows, start: input.start }));

    ctx.log.info('orcid_search_researchers', {
      effectiveQuery,
      rows: input.rows,
      start: input.start,
    });

    let response: ExpandedSearchResponse;
    try {
      response = await service.expandedSearch({ q: sent, rows, start: input.start }, ctx);
    } catch (err) {
      if (
        !isAbortError(err, ctx.signal) &&
        input.start > MAX_START_ANONYMOUS &&
        err instanceof McpError &&
        err.code === JsonRpcErrorCode.Timeout
      ) {
        throw timeout(
          err.message,
          {
            ...err.data,
            recovery: {
              hint: 'Deep pagination offsets can time out in ORCID Solr. Partition the query with non-overlapping profile-submission-date ranges (for example profile-submission-date:[2019-01-01T00:00:00Z TO 2020-01-01T00:00:00Z}) or add constraints so each slice stays shallow.',
            },
          },
          { cause: err },
        );
      }
      // The raw `query` passthrough is the usual cause of a search ORCID rejects, so the
      // contract's recovery hint leads with it.
      if (passesThrough(err, ctx.signal)) throw err;
      throw ctx.fail('query_failed', queryFailedMessage(err, effectiveQuery), undefined, {
        cause: err,
      });
    }

    const pageRows = response.results.slice(0, rows);
    let csvSplit: Map<string, CsvInstitutionSplit> | undefined;
    let csvNotice: string | undefined;
    if (pageRows.length > 0) {
      try {
        csvSplit = await service.csvSearch({ q: sent, rows, start: input.start }, ctx);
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
        ...(r.emails.length > 0 && { emails: r.emails }),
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

    const config = getServerConfig();
    const credentialed = hasClientCredentials(config);
    const maxStart = maxStartFor(config);
    const numFound = response.numFound;
    // numFound above the active offset ceiling means some matches can never be paged to with
    // the current query — a corpus-level truncation, distinct from a per-page row cap.
    const truncated = numFound > maxStart;
    const trimmedGivenName = input.given_name?.trim();
    const spacedGivenInitials = trimmedGivenName
      ? formatSpacedInitials(trimmedGivenName)
      : undefined;
    const resultNotice =
      numFound === 0
        ? joinNotices(
            'No results found. Try fewer constraints, verify spelling, or use the query field with Solr syntax.',
            input.ror_id &&
              "ror_id matches only organizations deposited with this ROR ID, so affiliations recorded by GRID ID, Ringgold ID, or name alone are missed: to find people who worked or studied there, search affiliation with the organization's name in place of ror_id.",
            spacedGivenInitials &&
              trimmedGivenName &&
              `If given_name "${toNfc(trimmedGivenName)}" is initials, try "${spacedGivenInitials}" instead: ORCID stores initials separately, and given_name searches spaced initials as prefixes.`,
          )
        : response.results.length === 0 && input.start > 0 && input.start >= numFound
          ? `Offset ${input.start} exceeds numFound (${numFound}). Reduce start to page through results.`
          : truncated
            ? credentialed
              ? `ORCID reports ${numFound.toLocaleString('en-US')} matches, beyond the maximum offset ${MAX_START_CREDENTIALED.toLocaleString('en-US')}. Partition the query with non-overlapping profile-submission-date ranges or additional constraints to retrieve the remaining records.`
              : `ORCID reports ${numFound.toLocaleString('en-US')} matches, but unauthenticated Public API requests cannot page beyond offset 10,000. Configure ORCID_CLIENT_ID and ORCID_CLIENT_SECRET to page past 10,000, or partition the query with non-overlapping profile-submission-date ranges (for example profile-submission-date:[2019-01-01T00:00:00Z TO 2020-01-01T00:00:00Z}) or additional constraints.`
            : undefined;

    const notice = joinNotices(
      clampNotice('rows', input.rows, rows, 'results'),
      narrowed,
      resultNotice,
      indexedPlaceholderNotice(pageRows.filter((r) => r.namePlaceholder).map((r) => r.orcidId)),
      csvNotice,
    );
    const returned = results.length;
    // Next legal offset: just past the last returned result. Offered only while another
    // page both holds more matches and stays within the active offset ceiling.
    const endStart = input.start + returned;
    const hasNextPage = endStart < numFound && endStart <= maxStart;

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
