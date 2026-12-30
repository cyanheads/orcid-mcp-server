/**
 * @fileoverview Security tests: injection attempts, oversized inputs, assertion that no
 * secrets/env values or upstream transport details leak into tool output or error messages,
 * that upstream markup is stripped before it reaches either result surface, and that line
 * breaks in third-party record text cannot open a heading or label in `content[]`.
 * @module tests/tools/security.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidGetAffiliations } from '@/mcp-server/tools/definitions/get-affiliations.tool.js';
import { orcidGetFunding } from '@/mcp-server/tools/definitions/get-funding.tool.js';
import { orcidGetPeerReviews } from '@/mcp-server/tools/definitions/get-peer-reviews.tool.js';
import { orcidGetProfile } from '@/mcp-server/tools/definitions/get-profile.tool.js';
import { orcidGetResearchResources } from '@/mcp-server/tools/definitions/get-research-resources.tool.js';
import { orcidGetWorkDetail } from '@/mcp-server/tools/definitions/get-work-detail.tool.js';
import { orcidGetWorks } from '@/mcp-server/tools/definitions/get-works.tool.js';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import { orcidSearchResearchers } from '@/mcp-server/tools/definitions/search-researchers.tool.js';
import {
  normalizeAffiliationSection,
  normalizeBulkWorks,
  normalizeExpandedSearch,
  normalizeFundings,
  normalizePeerReviewDetail,
  normalizePeerReviews,
  normalizePerson,
  normalizeResearchResources,
  normalizeWorks,
} from '@/services/orcid/normalizers.js';
import { everySpelling, spelledOut } from '../helpers/search-query.js';

const mockExpandedSearch = vi.fn();
const mockCsvSearch = vi.fn();
const mockGetPerson = vi.fn();
const mockGetWorks = vi.fn();
const mockGetWorkDetails = vi.fn();
const mockGetAffiliations = vi.fn();
const mockGetFundings = vi.fn();
const mockGetFundingDetail = vi.fn();
const mockGetPeerReviews = vi.fn();
const mockGetPeerReviewDetail = vi.fn();
const mockGetResearchResources = vi.fn();

it('selected funding renders description as a JSON scalar preserving untrusted line breaks', async () => {
  const description = 'Award\r\n## Forged\n😀 "quoted" \\ end';
  mockGetFundingDetail.mockResolvedValueOnce({
    putCode: 1,
    description,
    grantNumbers: [],
    externalIds: [],
    sources: [],
  });
  const result = await runToolContract(orcidGetFunding, {
    orcid_id: '0000-0002-1825-0097',
    put_code: 1,
  });
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toMatchObject({ funding: [{ description }] });
  const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
  expect(text).toContain(JSON.stringify(description));
  expect(text.split('\n')).not.toContain('## Forged');
});

vi.mock('@/services/orcid/orcid-service.js', async () => {
  const { served } = await import('../helpers/served-record.js');
  const normalizeOrcidId = (id: string) => id.replace(/^https?:\/\/orcid\.org\//, '').trim();
  return {
    getOrcidService: () => ({
      expandedSearch: mockExpandedSearch,
      csvSearch: mockCsvSearch,
      getPerson: served(mockGetPerson, normalizeOrcidId),
      getWorks: served(mockGetWorks, normalizeOrcidId),
      getWorkDetails: served(mockGetWorkDetails, normalizeOrcidId),
      getAffiliations: served(mockGetAffiliations, normalizeOrcidId),
      getFundings: served(mockGetFundings, normalizeOrcidId),
      getFundingDetail: served(mockGetFundingDetail, normalizeOrcidId),
      getPeerReviews: served(mockGetPeerReviews, normalizeOrcidId),
      getPeerReviewDetail: served(mockGetPeerReviewDetail, normalizeOrcidId),
      getResearchResources: served(mockGetResearchResources, normalizeOrcidId),
    }),
    normalizeOrcidId,
  };
});

// An unrouted service call fails loudly; each test layers the responses it expects.
beforeEach(() => {
  for (const mock of [
    mockExpandedSearch,
    mockCsvSearch,
    mockGetPerson,
    mockGetWorks,
    mockGetWorkDetails,
    mockGetAffiliations,
    mockGetFundings,
    mockGetFundingDetail,
    mockGetPeerReviews,
    mockGetPeerReviewDetail,
    mockGetResearchResources,
  ]) {
    mock.mockReset();
    mock.mockRejectedValue(new Error('unmocked fetch'));
  }
});

describe('security: injection attempts are forwarded as query strings, not executed', () => {
  /** The `doi-self` regex clause for the DOI 10.1000/x"OR*:* (#84, #157). */
  const HOSTILE_DOI_CLAUSE = String.raw`doi-self:/(([hH][tT][tT][pP][sS]?\:\/\/)?([dD][xX]\.|[wW][wW][wW]\.)?[dD][oO][iI]\.[oO][rR][gG]\/|[dD][oO][iI]\:)?10\.1000(\/|\%2[fF])[xX]\"[oO][rR]\*(\:|\%3[aA])\*[.,]*/`;

  /** The `pmid-self` anchored regex clause for PMID 123 (#47, #156). */
  const PMID_123_CLAUSE = String.raw`pmid-self:/ *(([pP][uU][bB][mM][eE][dD] )?[pP][mM][iI][dD]\:? *|[pP][uU][bB][mM][eE][dD]([ \-]?[iI][dD])?\:? *|(https?\:\/\/)?((www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/))?123[ .\/]*/`;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('search_researchers: Solr injection in family_name is phrase-quoted, not structurally expanded', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      family_name: 'Smith OR 1=1',
    });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    // The injection is phrase-quoted in the field clause — the OR token is not a
    // structural boolean operator from our side; it is part of the quoted literal.
    expect(callParams.q).toContain('family-name:"Smith OR 1=1"');
  });

  it('search_researchers: raw query field with boolean injection is forwarded unchanged', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      query: 'given-names:Jennifer AND (family-name:Doudna OR family-name:*)',
    });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(callParams.q).toBe('given-names:Jennifer AND (family-name:Doudna OR family-name:*)');
  });

  it('search_researchers: a raw query beside structured fields joins as one group (#61)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      family_name: 'Doudna',
      query: 'given-names:Jennifer OR *:*',
    });
    await orcidSearchResearchers.handler(input, ctx);

    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    // The raw operators stay live, but only inside the group the structured filter scopes.
    expect(spelledOut(callParams.q)).toBe('family-name:"Doudna" AND (given-names:Jennifer OR *:*)');
    expect(everySpelling(callParams.q)?.startsWith('(given-names:Jennifer OR *:*) AND ')).toBe(
      true,
    );
  });

  it('resolve_researcher: injection in name is forwarded as-is to expandedSearch', async () => {
    // Every name stage finds nothing, so each runs once.
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna"; DELETE FROM records --',
    });
    await orcidResolveResearcher.handler(input, ctx);

    // The injected string is wrapped in a Solr field clause on every stage, and its embedded
    // quote is escaped, so the DELETE suffix stays inside the phrase literal. The relaxed and
    // first-and-last stages leave out the `--` ORCID cannot search (#110, #116).
    expect(mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q))).toEqual([
      '(given-and-family-names:"Jennifer Doudna\\"; DELETE FROM records \\-\\-"^4 OR (credit-name:"Jennifer Doudna\\"; DELETE FROM records \\-\\-" -given-and-family-names:"Jennifer Doudna\\"; DELETE FROM records \\-\\-"))',
      '(given-and-family-names:"Jennifer Doudna\\"; DELETE FROM records"~2^4 OR (credit-name:"Jennifer Doudna\\"; DELETE FROM records"~2 -given-and-family-names:"Jennifer Doudna\\"; DELETE FROM records"~2))',
      'other-names:"Jennifer Doudna\\"; DELETE FROM records \\-\\-"',
      '(given-and-family-names:"Jennifer records"~2^4 OR (credit-name:"Jennifer records"~2 -given-and-family-names:"Jennifer records"~2))',
    ]);
  });

  it.each([
    // ORCID can search nothing in `*:*`, so the byline leaves that word out (#110); `J.` already
    // carries a single-letter initial, so `OR` is never split as run-together initials (#155).
    [
      'J. Smith" OR *:*',
      '(given-and-family-names:"Smith\\" OR"~2^4 OR (credit-name:"Smith\\" OR"~2 -given-and-family-names:"Smith\\" OR"~2))',
      [],
    ],
    [
      'J. Smith" OR (x:*)',
      '(given-and-family-names:"Smith\\" OR \\(x\\:\\*\\)"~2^4 OR (credit-name:"Smith\\" OR \\(x\\:\\*\\)"~2 -given-and-family-names:"Smith\\" OR \\(x\\:\\*\\)"~2))',
      // Three words, so the first and last also run alone, still escaped (#116).
      [
        '(given-and-family-names:"Smith\\" \\(x\\:\\*\\)"~2^4 OR (credit-name:"Smith\\" \\(x\\:\\*\\)"~2 -given-and-family-names:"Smith\\" \\(x\\:\\*\\)"~2))',
      ],
    ],
    [
      'J. Smith"',
      '(given-and-family-names:("Smith\\"" AND J*) OR credit-name:("Smith\\"" AND J*))',
      [],
    ],
  ])(
    'resolve_researcher: injection in byline words %j is escaped inside the byline phrase (#53)',
    async (name, byline, lateFallbacks) => {
      mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });

      const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
      await orcidResolveResearcher.handler(orcidResolveResearcher.input.parse({ name }), ctx);

      // Phrase, byline, other names, then any split-initials or first-and-last fallback; only the
      // bare initial letter is left unescaped.
      const queries = mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q));
      expect(queries).toHaveLength(3 + lateFallbacks.length);
      expect(queries[1]).toBe(byline);
      expect(queries.slice(3)).toEqual(lateFallbacks);
    },
  );

  it('resolve_researcher: injection in affiliation is escaped inside the Solr phrase clause', async () => {
    // Every stage returns nothing, so the relaxed and drop-affiliation stages fire too.
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      affiliation: 'UC Berkeley" OR *:*',
    });
    await orcidResolveResearcher.handler(input, ctx);

    // The exact and relaxed names carry the affiliation (#116); the injected quote and operator
    // chars are backslash-escaped inside the phrase in both, so the value cannot break out of its
    // quotes into a structural `OR *:*` clause.
    const withAffiliation = mockExpandedSearch.mock.calls
      .map(([params]) => params.q as string)
      .filter((q) => q.includes('affiliation-org-name:'));
    expect(withAffiliation).toHaveLength(2);
    for (const q of withAffiliation) {
      expect(q).toContain('affiliation-org-name:"UC Berkeley\\" OR \\*\\:\\*"');
      expect(q).not.toContain('affiliation-org-name:"UC Berkeley" OR *:*"');
    }
  });

  it('search_researchers: grant_number with reserved chars is escaped inside its phrase clause', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ grant_number: 'R01" OR *:* (x)' });
    await orcidSearchResearchers.handler(input, ctx);

    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(callParams.q).toBe('grant-numbers:"R01\\" OR \\*\\:\\* \\(x\\)"');
  });

  it('search_researchers: external_id with reserved chars is escaped inside its phrase clause (#92)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ external_id: 'K-7015" OR *:* (x)' });
    await orcidSearchResearchers.handler(input, ctx);

    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(callParams.q).toBe('external-id-reference:"K\\-7015\\" OR \\*\\:\\* \\(x\\)"');
  });

  it('search_researchers: peer_review_issn rejects injection at validation and escapes canonical form (#99)', async () => {
    const rejected = await runToolContract(orcidSearchResearchers, {
      peer_review_issn: 'issn:1476-4687 OR *:*',
    });
    expect(rejected.isError).toBe(true);
    expect(mockExpandedSearch).not.toHaveBeenCalled();

    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ peer_review_issn: 'ISSN:14764687' });
    await orcidSearchResearchers.handler(input, ctx);

    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(callParams.q).toBe('peer-review-group-id:"issn\\:1476\\-4687"');
  });

  it('search_researchers: valid hostile DOI punctuation stays one escaped regex term (#47, #84)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      doi: 'https://doi.org/10.1000/x"OR*:*',
    });
    await orcidSearchResearchers.handler(input, ctx);

    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    // The quote, `*`, and `:` are escaped literals inside the regex, never a phrase or operator.
    expect(callParams.q).toBe(HOSTILE_DOI_CLAUSE);
  });

  it('search_researchers: a numeric PMID stays one anchored regex clause (#47, #156)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ pmid: '123' });
    await orcidSearchResearchers.handler(input, ctx);

    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(callParams.q).toBe(PMID_123_CLAUSE);
  });

  it('resolve_researcher: a valid PMID URL keeps its body in one anchored regex clause (#156)', async () => {
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jane Roe',
      pmid: 'https://pubmed.ncbi.nlm.nih.gov/123/',
    });
    await orcidResolveResearcher.handler(input, ctx);

    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe(
      `(given-and-family-names:"Jane Roe"^4 OR (credit-name:"Jane Roe" -given-and-family-names:"Jane Roe")) AND ${PMID_123_CLAUSE}`,
    );
  });

  it('resolve_researcher: valid hostile DOI punctuation stays escaped at every fallback (#47, #84, #157)', async () => {
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jane Roe',
      doi: '10.1000/x"OR*:*',
    });
    await orcidResolveResearcher.handler(input, ctx);

    expect(mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q))).toEqual([
      `(given-and-family-names:"Jane Roe"^4 OR (credit-name:"Jane Roe" -given-and-family-names:"Jane Roe")) AND ${HOSTILE_DOI_CLAUSE}`,
      `(given-and-family-names:"Jane Roe"~2^4 OR (credit-name:"Jane Roe"~2 -given-and-family-names:"Jane Roe"~2)) AND ${HOSTILE_DOI_CLAUSE}`,
      `other-names:"Jane Roe" AND ${HOSTILE_DOI_CLAUSE}`,
      HOSTILE_DOI_CLAUSE,
    ]);
  });

  it('search_researchers and resolve_researcher: PubMed:/PMID label forms stay anchored and reject injection (#156)', async () => {
    for (const pmid of [
      'PubMed: 123.',
      'PMID 123',
      'PubMed ID: 123',
      'PubMed-ID: 123',
      // URL query/fragment tails are stripped before Solr interpolation, so nothing after `?`/`#` reaches the query.
      'PubMed: 123\r\n## Forged',
      'https://pubmed.ncbi.nlm.nih.gov/123/?q=OR+*:*#forged',
    ]) {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
      const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
      await orcidSearchResearchers.handler(orcidSearchResearchers.input.parse({ pmid }), ctx);
      const [callParams] = mockExpandedSearch.mock.calls.at(-1)!;
      expect(callParams.q).toBe(PMID_123_CLAUSE);
    }

    mockExpandedSearch.mockClear();
    for (const hostile of [
      'PubMed: 123 OR *:*',
      'PMID 123" OR *:*',
      'PubMed: <script>123</script>',
      'PubMed: 123\r\n> Forged',
      'PubMed: ',
      'PMID 123..',
      'PMC3286950',
    ]) {
      const searchRejected = await runToolContract(orcidSearchResearchers, { pmid: hostile });
      expect(searchRejected.isError).toBe(true);
      const resolveRejected = await runToolContract(orcidResolveResearcher, {
        name: 'Jane Roe',
        pmid: hostile,
      });
      expect(resolveRejected.isError).toBe(true);
    }
    expect(mockExpandedSearch).not.toHaveBeenCalled();
  });

  it('doi strips trailing periods/commas while keeping hostile chars escaped and rejects dot/comma-only or injected DOIs (#157)', async () => {
    for (const doi of ['10.1000/x"OR*:*.', 'doi:10.1000/x"OR*:*.,']) {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
      const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
      await orcidSearchResearchers.handler(orcidSearchResearchers.input.parse({ doi }), ctx);
      const [callParams] = mockExpandedSearch.mock.calls.at(-1)!;
      expect(callParams.q).toBe(HOSTILE_DOI_CLAUSE);
    }

    mockExpandedSearch.mockClear();
    for (const rejectedDoi of [
      '10.1000/.',
      '10.1000/..',
      '10.1000/.,',
      'doi:10.1000/..',
      '10.1000/123 OR *:*',
      '10.1000/123\r\n## Forged',
    ]) {
      const searchRejected = await runToolContract(orcidSearchResearchers, { doi: rejectedDoi });
      expect(searchRejected.isError).toBe(true);
      const resolveRejected = await runToolContract(orcidResolveResearcher, {
        name: 'Jane Roe',
        doi: rejectedDoi,
      });
      expect(resolveRejected.isError).toBe(true);
      const worksRejected = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0002-1825-0097',
        dois: [rejectedDoi],
      });
      expect(worksRejected.isError).toBe(true);
    }
    expect(mockExpandedSearch).not.toHaveBeenCalled();
    expect(mockGetWorks).not.toHaveBeenCalled();
  });

  it('search_researchers: affiliation_status rejects invalid values and escapes hostile affiliations in the active field (#158)', async () => {
    for (const badStatus of [
      'current OR *:*',
      'current\r\n## Forged',
      '<script>past</script>',
      'future',
    ]) {
      const rejected = await runToolContract(orcidSearchResearchers, {
        affiliation: 'UC Berkeley',
        affiliation_status: badStatus as unknown as 'any',
      });
      expect(rejected.isError).toBe(true);
    }
    for (const status of ['current', 'past'] as const) {
      const missingAff = await runToolContract(orcidSearchResearchers, {
        family_name: 'Doudna',
        affiliation_status: status,
      });
      expect(missingAff.isError).toBe(true);
    }
    expect(mockExpandedSearch).not.toHaveBeenCalled();

    for (const [status, activeField, inactiveFields] of [
      [
        'current',
        'current-institution-affiliation-name',
        ['affiliation-org-name', 'past-institution-affiliation-name'],
      ],
      [
        'past',
        'past-institution-affiliation-name',
        ['affiliation-org-name', 'current-institution-affiliation-name'],
      ],
    ] as const) {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
      const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
      await orcidSearchResearchers.handler(
        orcidSearchResearchers.input.parse({
          affiliation: 'UC Berkeley" OR *:*',
          affiliation_status: status,
        }),
        ctx,
      );
      const [callParams] = mockExpandedSearch.mock.calls.at(-1)!;
      expect(spelledOut(callParams.q)).toBe(`${activeField}:"UC Berkeley\\" OR \\*\\:\\*"`);
      for (const inactive of inactiveFields) {
        expect(callParams.q).not.toContain(`${inactive}:`);
      }
    }
  });

  it('resolve_researcher: split-initials fallback keeps hostile surnames escaped, colliding or not (#154, #155)', async () => {
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });

    await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'Doudna" JA' }),
      ctx,
    );
    const nonColliding = mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q));
    expect(nonColliding.at(-1)).toBe(
      '(given-and-family-names:("Doudna\\"" AND J*) OR credit-name:("Doudna\\"" AND J*))',
    );

    mockExpandedSearch.mockClear();
    await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'Smith" SA' }),
      ctx,
    );
    const colliding = mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q));
    expect(colliding.slice(-2)).toEqual([
      '(family-name:"Smith\\"" AND given-names:S*)',
      '(credit-name:"Smith\\"" -family-name:"Smith\\"")',
    ]);
  });

  it('get_peer_reviews: issns rejects Solr, HTML, Markdown, check-digit, and oversized injections before I/O (#159)', async () => {
    for (const bad of [
      ['1476-4687 OR *:*'],
      ['issn:1476-4687\r\n## Forged'],
      ['<script>1476-4687</script>'],
      ['1476-4688'],
      Array.from({ length: 101 }, () => '1476-4687'),
    ]) {
      const rejected = await runToolContract(orcidGetPeerReviews, {
        orcid_id: '0000-0002-1825-0097',
        issns: bad,
      });
      expect(rejected.isError).toBe(true);
    }
    expect(mockGetPeerReviews).not.toHaveBeenCalled();
  });

  it('get_works: modified_since rejects Solr, HTML, Markdown, calendar, and offset injections before I/O (#161)', async () => {
    for (const bad of [
      '2026-01-01 OR *:*',
      '2026-01-01\r\n## Forged',
      '<script>2026-01-01</script>',
      '2026-02-30',
      '2026-01-01T25:00:00Z',
      '2026-01-01T00:00:00+00:00',
      '2026-01-01T00:00:00.1234Z',
    ]) {
      const rejected = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0002-1825-0097',
        modified_since: bad,
      });
      expect(rejected.isError).toBe(true);
    }
    expect(mockGetWorks).not.toHaveBeenCalled();
  });
});

describe('security: oversized inputs are rejected by input validation', () => {
  it('resolve_researcher: name with very long string still passes validation (no max length)', () => {
    const longName = 'A'.repeat(10000);
    // No max length on name — the tool accepts it (the API will handle limits)
    expect(() => orcidResolveResearcher.input.parse({ name: longName })).not.toThrow();
  });

  it('resolve_researcher: empty name is rejected', () => {
    expect(() => orcidResolveResearcher.input.parse({ name: '' })).toThrow();
  });

  it('resolve_researcher: whitespace-only name is rejected', () => {
    expect(() => orcidResolveResearcher.input.parse({ name: '   ' })).toThrow();
    expect(() => orcidResolveResearcher.input.parse({ name: '\t' })).toThrow();
  });

  // Each case carries one search field so only the bound under test decides the outcome.
  it('search_researchers: rows above the hard ceiling 10000 is rejected', () => {
    expect(() =>
      orcidSearchResearchers.input.parse({ family_name: 'Smith', rows: 10001 }),
    ).toThrow();
  });

  it('search_researchers: rows below 1 is rejected', () => {
    expect(() => orcidSearchResearchers.input.parse({ family_name: 'Smith', rows: 0 })).toThrow();
  });

  it('search_researchers: start below 0 is rejected', () => {
    expect(() => orcidSearchResearchers.input.parse({ family_name: 'Smith', start: -1 })).toThrow();
  });

  it('resolve_researcher: rows above the 10,000 hard ceiling is rejected', () => {
    expect(() => orcidResolveResearcher.input.parse({ name: 'Test', rows: 10_001 })).toThrow();
  });

  it('resolve_researcher: rows below 1 is rejected', () => {
    expect(() => orcidResolveResearcher.input.parse({ name: 'Test', rows: 0 })).toThrow();
  });
});

describe('security: no secrets or env values appear in tool output or error messages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('get_profile: service error message does not expose process.env entries', async () => {
    // Simulate a service error whose message might reference internal config
    mockGetPerson.mockRejectedValueOnce(
      new Error('Connection failed to https://sandbox.orcid.org'),
    );

    const ctx = createMockContext({ errors: orcidGetProfile.errors });
    const input = orcidGetProfile.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const err = await Promise.resolve(orcidGetProfile.handler(input, ctx)).catch((e: unknown) => e);
    if (!(err instanceof Error)) throw new Error('Expected the handler to reject.');

    // The error message is the service's, propagated as-is — but no env-var keys appear
    expect(err.message).not.toMatch(/process\.env\./);
    expect(err.message).not.toMatch(/API_KEY|SECRET|TOKEN|PASSWORD/i);
  });

  it('search_researchers: format output never contains env-var-style strings', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [
        {
          orcidId: '0000-0002-1825-0097',
          givenNames: 'Jennifer',
          familyNames: 'Doudna',
          otherNames: [],
          emails: [],
          institutionNames: ['UC Berkeley'],
        },
      ],
    });
    mockCsvSearch.mockResolvedValueOnce(
      new Map([
        [
          '0000-0002-1825-0097',
          { currentInstitutionNames: ['UC Berkeley'], pastInstitutionNames: [] },
        ],
      ]),
    );

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Doudna' });
    const result = await orcidSearchResearchers.handler(input, ctx);
    const blocks = orcidSearchResearchers.format!(result);
    const text = (blocks[0] as { text: string }).text;

    expect(text).not.toMatch(/process\.env\./);
    expect(text).not.toMatch(/API_KEY|SECRET|TOKEN|PASSWORD/i);
  });

  it('get_works: format output does not include env-var-style strings', () => {
    const output = orcidGetWorks.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      workCount: 1,
      matchedCount: 1,
      returnedCount: 1,
      offset: 0,
      truncated: false,
      typeCounts: [{ count: 1 }],
      works: [
        {
          title: 'A Paper',
          externalIds: [{ type: 'doi', value: '10.1/test' }],
          sources: [],
        },
      ],
    });
    const blocks = orcidGetWorks.format!(output);
    const text = (blocks[0] as { text: string }).text;

    expect(text).not.toMatch(/process\.env\./);
    expect(text).not.toMatch(/API_KEY|SECRET|TOKEN|PASSWORD/i);
  });

  it('get_affiliations: format output does not include env-var-style strings', () => {
    const output = orcidGetAffiliations.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      affiliationCount: 1,
      totalCount: 1,
      typeCounts: [{ type: 'employment', count: 1 }],
      offset: 0,
      truncated: false,
      affiliations: [
        {
          type: 'employment',
          organization: { name: 'UC Berkeley', country: 'US' },
          role: 'Professor',
          startDate: '2002',
          externalIds: [],
          sources: [],
        },
      ],
      requestedTypes: ['employment'],
    });
    const blocks = orcidGetAffiliations.format!(output);
    const text = (blocks[0] as { text: string }).text;

    expect(text).not.toMatch(/API_KEY|SECRET|TOKEN|PASSWORD/i);
  });

  it('get_funding: format output does not include env-var-style strings', () => {
    const output = orcidGetFunding.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      fundingCount: 0,
      totalCount: 0,
      matchedCount: 0,
      offset: 0,
      truncated: false,
      funding: [],
    });
    const blocks = orcidGetFunding.format!(output);
    const text = (blocks[0] as { text: string }).text;

    expect(text).not.toMatch(/API_KEY|SECRET|TOKEN|PASSWORD/i);
  });

  it('get_peer_reviews: format output does not include env-var-style strings', () => {
    const output = orcidGetPeerReviews.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      reviewCount: 0,
      totalCount: 0,
      matchedCount: 0,
      yearCounts: [],
      groupCount: 0,
      groupCounts: [],
      offset: 0,
      truncated: false,
      peerReviews: [],
    });
    const blocks = orcidGetPeerReviews.format!(output);
    const text = (blocks[0] as { text: string }).text;

    expect(text).not.toMatch(/API_KEY|SECRET|TOKEN|PASSWORD/i);
  });

  it('get_work_detail: an exhausted rate limit reaches the client without upstream URL or body', async () => {
    mockGetWorkDetails.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.RateLimited, 'ORCID returned HTTP 429 Too Many Requests.', {
        url: 'https://pub.orcid.org/v3.0/0000-0002-1825-0097/works/1?token=SECRET_TOKEN',
        status: 429,
        body: 'quota for client 203.0.113.7 exceeded',
        retryAfter: 30,
      }),
    );

    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: '0000-0002-1825-0097',
      put_codes: [1],
    });
    const wire = JSON.stringify(result);

    expect(result.isError).toBe(true);
    expect(wire).toContain('rate-limited');
    expect(wire).not.toContain('pub.orcid.org');
    expect(wire).not.toContain('203.0.113.7');
    expect(wire).not.toMatch(/SECRET|TOKEN/);
  });
});

describe('security: upstream markup never reaches either surface as markup (#37)', () => {
  const hostile =
    'Genome <script>alert(1)</script> editing <img src=x onerror="alert(2)"> in <a href="javascript:alert(3)">vivo</a>';

  it('get_works: script, image, and link tags in a deposited title are stripped', async () => {
    mockGetWorks.mockResolvedValueOnce(
      normalizeWorks(
        {
          group: [{ 'work-summary': [{ 'put-code': 1, title: { title: { value: hostile } } }] }],
        },
        '0000-0002-1825-0097',
      ),
    );

    const result = await runToolContract(orcidGetWorks, { orcid_id: '0000-0002-1825-0097' });
    const wire = JSON.stringify(result);

    expect((result.structuredContent as { works: { title?: string }[] }).works[0]?.title).toBe(
      'Genome alert(1) editing in vivo',
    );
    expect(wire).not.toMatch(/<(script|img|a)\b/);
    expect(wire).not.toContain('onerror');
    expect(wire).not.toContain('javascript:');
  });

  it('get_work_detail: the same tags in a deposited abstract are stripped', async () => {
    mockGetWorkDetails.mockResolvedValueOnce(
      normalizeBulkWorks(
        { bulk: [{ work: { 'put-code': 1, 'short-description': hostile } }] },
        '0000-0002-1825-0097',
      ),
    );

    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: '0000-0002-1825-0097',
      put_codes: [1],
    });
    const wire = JSON.stringify(result);

    expect(wire).not.toMatch(/<(script|img|a)\b/);
    expect(wire).not.toContain('onerror');
  });
});

/**
 * Every third-party text field a tool renders carries `\r\n## Forged` through the real
 * normalizer. In `content[]` no line may open with it: inline slots fold the break to a space
 * (` ## Forged`), and blockquoted prose keeps it inside the quote (`> ## Forged`). The counts
 * pin that every injected field actually reached the text, so a field dropped by a fixture
 * typo cannot pass vacuously. `structuredContent` keeps every value verbatim, CR/LF included.
 */
describe('security: third-party text cannot forge structure in content[] (#63)', () => {
  const ID = '0000-0002-1825-0097';
  const FORGED = '\r\n## Forged';
  const forged = (value: string) => `${value}${FORGED}`;

  /** A member-system source asserting on the researcher's behalf, both names forged. */
  const forgedSource = () => ({
    'source-client-id': { uri: 'https://orcid.org/client/APP-1', path: 'APP-1', host: 'orcid.org' },
    'source-name': { value: forged('Member System') },
    'assertion-origin-orcid': { uri: `https://orcid.org/${ID}`, path: ID, host: 'orcid.org' },
    'assertion-origin-name': { value: forged('Josiah Carberry') },
  });

  /** An organization's disambiguated identifier and its source, both forged. */
  const forgedOrgId = () => ({
    'disambiguated-organization-identifier': forged('https://ror.org/05gq02987'),
    'disambiguation-source': forged('ROR'),
  });

  const textOf = (result: { content: { type: string; text?: string }[] }) =>
    result.content.map((block) => block.text ?? '').join('\n');

  /** Occurrences of the raw forged suffix in the serialized structured result. */
  const verbatimCount = (structured: unknown) =>
    JSON.stringify(structured).split(JSON.stringify(FORGED).slice(1, -1)).length - 1;

  function expectContained(text: string, counts: { inline: number; quoted: number }) {
    expect(text).not.toMatch(/^[ \t]*#+ Forged/m);
    expect(text.match(/^> ## Forged$/gm)?.length ?? 0).toBe(counts.quoted);
    expect(text.match(/ ## Forged/g)?.length ?? 0).toBe(counts.inline + counts.quoted);
  }

  it('orcid_get_profile quotes the biography and flattens names, keywords, identifiers, and sources (#160)', async () => {
    mockGetPerson.mockResolvedValueOnce(
      normalizePerson(
        {
          name: {
            'given-names': { value: forged('Josiah') },
            'family-name': { value: forged('Carberry') },
            'credit-name': { value: forged('J. S. Carberry') },
          },
          'other-names': {
            'other-name': [{ content: forged('Josiah Stinkney Carberry') }, { content: 'J. C.' }],
          },
          biography: { content: forged('Josiah Carberry is a fictitious person.') },
          keywords: { keyword: [{ content: forged('psychoceramics') }, { content: 'ionics' }] },
          'researcher-urls': {
            'researcher-url': [
              { 'url-name': forged('Lab'), url: { value: forged('https://example.org') } },
            ],
          },
          'external-identifiers': {
            'external-identifier': [
              {
                'external-id-type': forged('Scopus Author ID'),
                'external-id-value': forged('6603342255'),
                'external-id-url': { value: forged('https://www.scopus.com/a/6603342255') },
                'external-id-relationship': 'self',
                source: forgedSource(),
              },
            ],
          },
        },
        ID,
      ),
    );

    const result = await runToolContract(orcidGetProfile, { orcid_id: ID });
    const text = textOf(result);

    // given, family, credit, one other name, one keyword, url name and url, identifier type,
    // value, url, and identifier source + assertion-origin names
    expectContained(text, { inline: 12, quoted: 1 });
    expect(text).toContain(
      '### Biography\n> Josiah Carberry is a fictitious person.\n> ## Forged\n',
    );
    expect(text).toContain('**Name:** Josiah ## Forged Carberry ## Forged\n');
    expect(text).toContain('**Other Names:** Josiah Stinkney Carberry ## Forged, J. C.\n');
    expect(text).toContain('- **Lab ## Forged:** https://example.org ## Forged\n');
    expect(text).toContain(
      '- **Scopus Author ID ## Forged:** 6603342255 ## Forged (https://www.scopus.com/a/6603342255 ## Forged) [self], source: Josiah Carberry ## Forged via Member System ## Forged (self-asserted)\n',
    );
    expect(verbatimCount(result.structuredContent)).toBe(13);
    expect((result.structuredContent as { familyName?: string }).familyName).toBe(
      'Carberry\r\n## Forged',
    );
    expect(
      (
        result.structuredContent as {
          externalIdentifiers: Array<{
            sources: Array<{ name?: string; assertionOriginName?: string }>;
          }>;
        }
      ).externalIdentifiers[0]?.sources[0],
    ).toMatchObject({
      name: 'Member System\r\n## Forged',
      assertionOriginName: 'Josiah Carberry\r\n## Forged',
    });
  });

  it('orcid_get_works flattens the title, workType, typeCounts, journal, identifier, and source names (#162)', async () => {
    mockGetWorks.mockResolvedValueOnce(
      normalizeWorks(
        {
          group: [
            {
              'work-summary': [
                {
                  'put-code': 1,
                  title: { title: { value: forged('A title') } },
                  type: forged('journal-article'),
                  'journal-title': { value: forged('Journal') },
                  url: { value: forged('https://example.org/work') },
                  'external-ids': {
                    'external-id': [
                      {
                        'external-id-type': 'doi',
                        'external-id-value': forged('10.1/x'),
                        'external-id-url': { value: forged('https://doi.org/10.1/x') },
                        'external-id-relationship': 'self',
                      },
                    ],
                  },
                  source: forgedSource(),
                },
              ],
            },
          ],
        },
        ID,
      ),
    );

    const result = await runToolContract(orcidGetWorks, { orcid_id: ID });
    const text = textOf(result);

    // title, workType (rendered in both By Type and Type), journal, url, identifier value and url,
    // source and origin names
    expectContained(text, { inline: 9, quoted: 0 });
    expect(text).toContain('**By Type:** journal-article ## Forged 1\n');
    expect(text).toContain('### A title ## Forged\n');
    expect(text).toContain('**Type:** journal-article ## Forged\n');
    expect(text).toContain('**URL:** https://example.org/work ## Forged\n');
    expect(text).toContain(
      '**Sources:** Josiah Carberry ## Forged via Member System ## Forged (self-asserted)',
    );
    expect(verbatimCount(result.structuredContent)).toBe(9);
    expect(result.structuredContent).toMatchObject({
      typeCounts: [{ workType: 'journal-article\r\n## Forged', count: 1 }],
      works: [{ workType: 'journal-article\r\n## Forged' }],
    });
  });

  it('orcid_get_work_detail quotes the abstract, flattens inline fields, and fences the citation', async () => {
    const citation = '@article{x,\n```\n## Escaped the fence\n}';
    mockGetWorkDetails.mockResolvedValueOnce(
      normalizeBulkWorks(
        {
          bulk: [
            {
              work: {
                'put-code': 1,
                title: { title: { value: forged('Title') }, subtitle: { value: forged('Sub') } },
                'journal-title': { value: forged('Journal') },
                'short-description': forged('Abstract text.'),
                citation: { 'citation-type': 'bibtex', 'citation-value': citation },
                url: { value: forged('https://example.org/work') },
                'external-ids': {
                  'external-id': [
                    {
                      'external-id-type': 'doi',
                      'external-id-value': forged('10.1/x'),
                      'external-id-url': { value: forged('https://doi.org/10.1/x') },
                    },
                  ],
                },
                contributors: {
                  contributor: [
                    {
                      'credit-name': { value: forged('Josiah Carberry') },
                      'contributor-attributes': { 'contributor-role': 'author' },
                    },
                    { 'credit-name': { value: forged('Second Author') } },
                  ],
                },
                source: forgedSource(),
              },
            },
          ],
        },
        ID,
      ),
    );

    const result = await runToolContract(orcidGetWorkDetail, { orcid_id: ID, put_codes: [1] });
    const text = textOf(result);

    // title, subtitle, journal, url, identifier value and url, two contributors, source and
    // origin names
    expectContained(text, { inline: 10, quoted: 1 });
    expect(text).toContain('## Title ## Forged\n');
    expect(text).toContain('**URL:** https://example.org/work ## Forged\n');
    expect(text).toContain('**Abstract:**\n> Abstract text.\n> ## Forged\n');
    expect(text).toContain('- Josiah Carberry ## Forged — author\n');
    expect(text).toContain(`\n\`\`\`\`\n${citation}\n\`\`\`\``);
    expect(text.split('\n').filter((line) => line === '````')).toHaveLength(2);
    expect(verbatimCount(result.structuredContent)).toBe(11);
  });

  it('orcid_get_affiliations flattens organization, city, region, department, role, externalIds, and sources', async () => {
    mockGetAffiliations.mockResolvedValueOnce(
      normalizeAffiliationSection(
        {
          'affiliation-group': [
            {
              summaries: [
                {
                  'employment-summary': {
                    organization: {
                      name: forged('Brown University'),
                      address: {
                        city: forged('Providence'),
                        region: forged('RI'),
                        country: 'US',
                      },
                      'disambiguated-organization': forgedOrgId(),
                    },
                    'department-name': forged('Psychoceramics'),
                    'role-title': forged('Professor'),
                    url: { value: forged('https://example.org/appointment') },
                    'external-ids': {
                      'external-id': [
                        {
                          'external-id-type': forged('issn'),
                          'external-id-value': forged('1476-4687'),
                          'external-id-url': {
                            value: forged('https://portal.issn.org/1476-4687'),
                          },
                          'external-id-relationship': forged('part-of'),
                        },
                      ],
                    },
                    source: forgedSource(),
                  },
                },
              ],
            },
          ],
        },
        'employment',
        ID,
      ),
    );

    const result = await runToolContract(orcidGetAffiliations, { orcid_id: ID });
    const text = textOf(result);

    // organization, city, region, department, role, org ID and its source, url, externalId
    // (type, value, url, relationship), source and origin names
    expectContained(text, { inline: 14, quoted: 0 });
    expect(text).toContain('**Brown University ## Forged**\n');
    expect(text).toContain('  Region: RI ## Forged\n');
    expect(text).toContain('  Org ID: https://ror.org/05gq02987 ## Forged (ROR ## Forged)\n');
    expect(text).toContain('  URL: https://example.org/appointment ## Forged\n');
    expect(text).toContain(
      '  IDs: issn ## Forged:1476-4687 ## Forged (https://portal.issn.org/1476-4687 ## Forged) [part-of ## Forged]\n',
    );
    expect(verbatimCount(result.structuredContent)).toBe(14);
  });

  it('orcid_get_funding flattens the title, funder, city, region, grant number, externalIds, and sources', async () => {
    mockGetFundings.mockResolvedValueOnce(
      normalizeFundings(
        {
          group: [
            {
              'funding-summary': [
                {
                  title: { title: { value: forged('Grant title') } },
                  type: 'grant',
                  organization: {
                    name: forged('Funder'),
                    address: { city: forged('Bethesda'), region: forged('MD'), country: 'US' },
                    'disambiguated-organization': forgedOrgId(),
                  },
                  'external-ids': {
                    'external-id': [
                      {
                        'external-id-type': 'grant_number',
                        'external-id-value': forged('R01'),
                        'external-id-url': { value: forged('https://example.org/r01') },
                        'external-id-relationship': forged('self'),
                      },
                    ],
                  },
                  url: { value: forged('https://example.org/grant') },
                  source: forgedSource(),
                },
              ],
            },
          ],
        },
        ID,
      ),
    );

    const result = await runToolContract(orcidGetFunding, { orcid_id: ID });
    const text = textOf(result);

    // title, funder, city, region, funder ID and its source, grant number (rendered in both
    // Grant Numbers and IDs), externalId url and relationship, url, source and origin names
    expectContained(text, { inline: 13, quoted: 0 });
    expect(text).toContain('### Grant title ## Forged\n');
    expect(text).toContain('**Funder Region:** MD ## Forged\n');
    expect(text).toContain('**Funder ID:** https://ror.org/05gq02987 ## Forged (ROR ## Forged)\n');
    expect(text).toContain(
      '**IDs:** grant_number:R01 ## Forged (https://example.org/r01 ## Forged) [self ## Forged]\n',
    );
    expect(text).toContain('**URL:** https://example.org/grant ## Forged\n');
    expect(verbatimCount(result.structuredContent)).toBe(13);
  });

  it('orcid_get_funding flattens the source names on its Deposits line (#112)', async () => {
    mockGetFundings.mockResolvedValueOnce(
      normalizeFundings(
        {
          group: [
            {
              'funding-summary': [
                { 'put-code': 1, source: forgedSource() },
                { 'put-code': 2, source: forgedSource() },
              ],
            },
          ],
        },
        ID,
      ),
    );

    const result = await runToolContract(orcidGetFunding, { orcid_id: ID });
    const text = textOf(result);

    // source and origin names, once in sources and once per deposit
    expectContained(text, { inline: 6, quoted: 0 });
    const party = 'Josiah Carberry ## Forged via Member System ## Forged (self-asserted)';
    expect(text).toContain(`**Deposits:** 1 from ${party}; 2 from ${party}\n`);
    expect(verbatimCount(result.structuredContent)).toBe(6);
  });

  it('orcid_get_funding keeps a grant_number it found no match for quoted and escaped (#114)', async () => {
    mockGetFundings.mockResolvedValueOnce([
      { putCode: 1, grantNumbers: ['X1'], externalIds: [], sources: [] },
    ]);
    const value = 'R01\r\n## Forged\n- [x](https://evil.example) <img src=x> *b*';

    const result = await runToolContract(orcidGetFunding, { orcid_id: ID, grant_number: value });

    expect(result.structuredContent).toMatchObject({
      notice: expect.stringContaining(`matching "${value}" (totalCount 1)`),
    });
    const [, notice] = textOf(result).split('**Returned:** 0 (offset 0)\n**Truncated:** No');
    expect(notice?.trim().split('\n')).toEqual([
      '> No funding group on this record lists a grant number matching "R01&#13;\\',
      '> \\## Forged\\',
      expect.stringMatching(
        /^> \\- \\\[x\\\]\(https:\/\/evil\.example\) \\<img src=x> \\\*b\\\*" \(totalCount 1\)\. /,
      ),
    ]);
  });

  it('orcid_get_peer_reviews flattens both heading forms, groupId, externalIds, convening organization, and sources', async () => {
    mockGetPeerReviews.mockResolvedValueOnce(
      normalizePeerReviews(
        {
          group: [
            {
              'external-ids': {
                'external-id': [{ 'external-id-value': forged('issn:1476-4687') }],
              },
              'peer-review-group': [
                {
                  'peer-review-summary': [
                    {
                      'convening-organization': {
                        name: forged('Nature'),
                        address: {
                          city: forged('London'),
                          region: forged('England'),
                          country: 'GB',
                        },
                        'disambiguated-organization': forgedOrgId(),
                      },
                      'external-ids': {
                        'external-id': [
                          {
                            'external-id-type': forged('doi'),
                            'external-id-value': forged('10.1/rev'),
                            'external-id-url': { value: forged('https://doi.org/10.1/rev') },
                            'external-id-relationship': forged('self'),
                          },
                        ],
                      },
                      'review-url': { value: forged('https://example.org/review') },
                      source: forgedSource(),
                    },
                  ],
                },
              ],
            },
            {
              'peer-review-group': [
                {
                  'peer-review-summary': [
                    { 'convening-organization': { name: forged('Review Service') } },
                  ],
                },
              ],
            },
          ],
        },
        ID,
      ),
    );

    const result = await runToolContract(orcidGetPeerReviews, { orcid_id: ID });
    const text = textOf(result);

    // ISSN heading, groupId, convening organization, city, region, org ID and its source,
    // externalId (type, value, url, relationship), url, source and origin names; then the
    // organization heading of the review with no ISSN
    expectContained(text, { inline: 15, quoted: 0 });
    expect(text).toContain('### Journal ISSN 1476-4687 ## Forged\n');
    expect(text).toContain('**Group ID:** issn:1476-4687 ## Forged\n');
    expect(text).toContain('**Convening organization:** Nature ## Forged\n');
    expect(text).toContain('**Org Region:** England ## Forged\n');
    expect(text).toContain(
      '**IDs:** doi ## Forged:10.1/rev ## Forged (https://doi.org/10.1/rev ## Forged) [self ## Forged]\n',
    );
    expect(text).toContain('**URL:** https://example.org/review ## Forged\n');
    expect(text).toContain('**Org ID:** https://ror.org/05gq02987 ## Forged (ROR ## Forged)\n');
    expect(text).toContain('### Review Service ## Forged\n');
    expect(verbatimCount(result.structuredContent)).toBe(15);
  });

  it('orcid_get_peer_reviews detail flattens groupId, externalIds, region, and all five subject fields (#98)', async () => {
    mockGetPeerReviewDetail.mockResolvedValueOnce(
      normalizePeerReviewDetail(
        {
          'put-code': 1,
          'review-group-id': forged('orcid-generated:123'),
          'convening-organization': {
            name: forged('F1000Research'),
            address: { city: forged('London'), region: forged('England'), country: 'GB' },
            'disambiguated-organization': forgedOrgId(),
          },
          'review-identifiers': {
            'external-id': [
              {
                'external-id-type': forged('doi'),
                'external-id-value': forged('10.1/rev'),
                'external-id-url': { value: forged('https://doi.org/10.1/rev') },
                'external-id-relationship': forged('self'),
              },
            ],
          },
          'review-url': { value: forged('https://example.org/review/1') },
          'subject-name': { title: { value: forged('Evaluated Manuscript') } },
          'subject-type': forged('journal-article'),
          'subject-container-name': { value: forged('Open Venue') },
          'subject-external-identifier': {
            'external-id-type': forged('doi'),
            'external-id-value': forged('10.1/subj'),
            'external-id-url': { value: forged('https://doi.org/10.1/subj') },
            'external-id-relationship': forged('self'),
          },
          'subject-url': { value: forged('https://example.org/subject/1') },
          source: forgedSource(),
        },
        ID,
      ),
    );

    const result = await runToolContract(orcidGetPeerReviews, { orcid_id: ID, put_code: 1 });
    const text = textOf(result);

    // groupId (1), convening org (5), review-identifiers (4), review-url (1), source+origin (2),
    // subjectName (1), subjectType (1), subjectContainerName (1), subjectExternalId (4), subjectUrl (1)
    expectContained(text, { inline: 21, quoted: 0 });
    expect(text).toContain('**Group ID:** orcid-generated:123 ## Forged\n');
    expect(text).toContain('**Subject:** Evaluated Manuscript ## Forged\n');
    expect(text).toContain('**Subject Type:** journal-article ## Forged\n');
    expect(text).toContain('**Subject Venue:** Open Venue ## Forged\n');
    expect(text).toContain(
      '**Subject ID:** doi ## Forged:10.1/subj ## Forged (https://doi.org/10.1/subj ## Forged) [self ## Forged]\n',
    );
    expect(text).toContain('**Subject URL:** https://example.org/subject/1 ## Forged\n');
    expect(verbatimCount(result.structuredContent)).toBe(21);
  });

  it('orcid_get_research_resources flattens the title, host, region, identifier, and sources', async () => {
    mockGetResearchResources.mockResolvedValueOnce(
      normalizeResearchResources(
        {
          group: [
            {
              'research-resource-summary': [
                {
                  'put-code': 7001,
                  source: forgedSource(),
                  proposal: {
                    title: { title: { value: forged('Allocation') } },
                    hosts: {
                      organization: [
                        {
                          name: forged('Supercomputing Center'),
                          address: {
                            city: forged('Pittsburgh'),
                            region: forged('PA'),
                            country: 'US',
                          },
                          'disambiguated-organization': forgedOrgId(),
                        },
                      ],
                    },
                    'external-ids': {
                      'external-id': [
                        {
                          'external-id-type': 'uri',
                          'external-id-value': forged('alloc-1'),
                          'external-id-url': { value: forged('https://example.org/alloc-1') },
                        },
                      ],
                    },
                    url: { value: forged('https://example.org/allocation') },
                  },
                },
              ],
            },
          ],
        },
        ID,
      ),
    );

    const result = await runToolContract(orcidGetResearchResources, { orcid_id: ID });
    const text = textOf(result);

    // title, host name, city, and region, host ID and its source, url, identifier value and url,
    // source and origin names
    expectContained(text, { inline: 11, quoted: 0 });
    expect(text).toContain(
      '**Host:** Supercomputing Center ## Forged, Pittsburgh ## Forged, PA ## Forged, US\n',
    );
    expect(text).toContain('**Host ID:** https://ror.org/05gq02987 ## Forged (ROR ## Forged)\n');
    expect(text).toContain('**URL:** https://example.org/allocation ## Forged\n');
    // The proposalHosts array preserves all five raw organization fields alongside the
    // compatible first-host alias; the formatter renders this shared host only once.
    expect(text).toContain('**Proposal hosts:**');
    expect(verbatimCount(result.structuredContent)).toBe(16);
  });

  /** One expanded-search record with every name, address and institution forged. */
  const forgedSearch = () =>
    normalizeExpandedSearch({
      'expanded-result': [
        {
          'orcid-id': ID,
          'given-names': forged('Josiah'),
          'family-names': forged('Carberry'),
          'credit-name': forged('J. S. Carberry'),
          'other-name': [forged('Josiah Stinkney Carberry')],
          email: [forged('Josiah+lab@example.org')],
          'institution-name': [forged('Brown University')],
        },
      ],
      'num-found': 1,
    });

  it('orcid_search_researchers flattens the heading, names, other names, and current/past institutions', async () => {
    mockExpandedSearch.mockResolvedValueOnce(forgedSearch());
    mockCsvSearch.mockResolvedValueOnce(
      new Map([
        [
          ID,
          {
            currentInstitutionNames: [forged('Brown University')],
            pastInstitutionNames: [forged('Yale University')],
          },
        ],
      ]),
    );

    const result = await runToolContract(orcidSearchResearchers, { family_name: 'Carberry' });
    const text = textOf(result);

    // Credit name twice, given and family names, other name, email and the two split lists.
    expectContained(text, { inline: 8, quoted: 0 });
    expect(text).toContain('### J. S. Carberry ## Forged\n');
    expect(text).toContain('**Emails:** Josiah+lab@example.org ## Forged\n');
    expect(text).not.toContain('**Institutions:**');
    expect(text).toContain('**Current Institutions:** Brown University ## Forged\n');
    expect(text).toContain('**Past Institutions:** Yale University ## Forged\n');
    expect(verbatimCount(result.structuredContent)).toBe(8);
  });

  it('orcid_resolve_researcher flattens the heading, names, other names, and institutions', async () => {
    mockExpandedSearch.mockResolvedValue(forgedSearch());

    const result = await runToolContract(orcidResolveResearcher, { name: 'Josiah Carberry' });
    const text = textOf(result);

    // Credit name twice, given and family names, other name, email and combined institutions.
    expectContained(text, { inline: 7, quoted: 0 });
    expect(text).toContain('### 1. J. S. Carberry ## Forged\n');
    expect(text).toContain('**Other Names:** Josiah Stinkney Carberry ## Forged\n');
    expect(text).toContain('**Emails:** Josiah+lab@example.org ## Forged\n');
    expect(verbatimCount(result.structuredContent)).toBe(6);
  });
});
