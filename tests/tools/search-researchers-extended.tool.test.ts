/**
 * @fileoverview Extended coverage for orcidSearchResearchers: additional Solr query
 * clause building, creditName rendering, ror_id/doi/pmid/grant_number fields, DOI/PMID
 * URL forms, and edge cases.
 * @module tests/tools/search-researchers-extended.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidSearchResearchers } from '@/mcp-server/tools/definitions/search-researchers.tool.js';
import { spelledOut } from '../helpers/search-query.js';

const mockExpandedSearch = vi.fn();
const mockCsvSearch = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', () => ({
  getOrcidService: () => ({ expandedSearch: mockExpandedSearch, csvSearch: mockCsvSearch }),
  normalizeOrcidId: (id: string) => id.replace(/^https?:\/\/orcid\.org\//, '').trim(),
}));

// An unrouted search fails loudly; each test layers the responses it expects.
beforeEach(() => {
  mockExpandedSearch.mockReset();
  mockExpandedSearch.mockRejectedValue(new Error('unmocked fetch'));
  mockCsvSearch.mockReset();
  mockCsvSearch.mockRejectedValue(new Error('unmocked csvSearch'));
});

/** Run the handler for `raw` input against an empty upstream and return the compiled query. */
async function compiledQuery(raw: Record<string, unknown>): Promise<string> {
  mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
  const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
  await orcidSearchResearchers.handler(orcidSearchResearchers.input.parse(raw), ctx);
  const [callParams] = mockExpandedSearch.mock.calls.at(-1)!;
  return callParams.q;
}

/** {@link compiledQuery} without the half that matches spellings the values do not give (#130). */
const spelledQuery = async (raw: Record<string, unknown>) => spelledOut(await compiledQuery(raw));

/** The group a `doi-self` clause opens with: its URL and label prefixes, in any letter case. */
const DOI_PREFIX = String.raw`(([hH][tT][tT][pP][sS]?\:\/\/)?([dD][xX]\.|[wW][wW][wW]\.)?[dD][oO][iI]\.[oO][rR][gG]\/|[dD][oO][iI]\:)?`;
/** A DOI's slash in a `doi-self` clause: as itself or percent-encoded (#121). */
const DOI_SLASH = String.raw`(\/|\%2[fF])`;
/** The `doi-self` regex clause for 10.1126/science.1225829, in any letter case (#84, #157). */
const SCIENCE_DOI = String.raw`doi-self:/${DOI_PREFIX}10\.1126${DOI_SLASH}[sS][cC][iI][eE][nN][cC][eE]\.1225829[.,]*/`;
/** The `pmid-self` regex clause for a bare numeric PMID (#156). */
const pmidClause = (digits: string) =>
  String.raw`pmid-self:/ *(([pP][uU][bB][mM][eE][dD] )?[pP][mM][iI][dD]\:? *|[pP][uU][bB][mM][eE][dD]([ \-]?[iI][dD])?\:? *|(https?\:\/\/)?((www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/))?${digits}[ .\/]*/`;
const PMID_22745249 = pmidClause('22745249');

/**
 * The clause a given or family name with no apostrophe and no letter to fold compiles to: one
 * phrase in its own field (#117). `value` is written as escaped.
 */
const givenClause = (value: string) => `given-names:"${value}"`;
const familyClause = (value: string) => `family-name:"${value}"`;
/** The family_name clause for Doudna. */
const DOUDNA = familyClause('Doudna');

/** Whether a compiled `doi-self:/…/` clause matches a deposited DOI string, as Lucene matches a whole term. */
const matchesDeposit = (clause: string, deposit: string) =>
  new RegExp(`^(?:${clause.slice('doi-self:/'.length, -1)})$`).test(deposit);

describe('orcidSearchResearchers — Solr clause building', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds ror-org-id clause with quotes for ror_id param', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      ror_id: 'https://ror.org/01an7q238',
    });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    // ROR colons and slashes are Solr-reserved — escaped inside the phrase quote.
    expect(callParams.q).toBe('ror-org-id:"https\\:\\/\\/ror.org\\/01an7q238"');
  });

  it('builds doi-self clause for doi param', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      doi: '10.1126/science.1225829',
    });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    // One regex term: each letter in either case, every other character a literal (#84).
    expect(callParams.q).toBe(SCIENCE_DOI);
  });

  it('builds pmid-self clause for pmid param', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      pmid: '22745249',
    });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(callParams.q).toBe(PMID_22745249);
  });

  it('appends raw query field with AND, as one group, to structured clauses', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      family_name: 'Doudna',
      query: 'email:*berkeley.edu',
    });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe(`${DOUDNA} AND (email:*berkeley.edu)`);
  });

  it('phrase-quotes given_name so multi-word names phrase-match (#9, #117)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ given_name: 'Mary Ann' });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe('given-names:"Mary Ann"');
  });

  it('phrase-quotes family_name so compound surnames phrase-match (#9, #117)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Van Damme' });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe('family-name:"Van Damme"');
  });

  it.each([
    [{ family_name: 'Jose' }, 'family-name:"Jose"'],
    [{ given_name: 'Maria Jose' }, 'given-names:"Maria Jose"'],
    [{ given_name: 'Joao' }, 'given-names:"Joao"'],
    [{ given_name: 'Joa\u0303o' }, 'given-names:("João" OR "Joao")'],
    [{ family_name: 'Müller' }, 'family-name:("Müller" OR "Muller")'],
    [{ family_name: 'Mu\u0308ller' }, 'family-name:("Müller" OR "Muller")'],
    [
      { family_name: "D'Souza" },
      String.raw`family-name:("D'Souza" OR "D’Souza" OR "D\&apos;Souza")`,
    ],
    [
      { family_name: 'D’Souza' },
      String.raw`family-name:("D’Souza" OR "D'Souza" OR "D\&apos;Souza")`,
    ],
  ])(
    'searches %o in its own field only, in every spelling the record may hold (#117)',
    async (input, clause) => {
      const q = await compiledQuery(input);
      expect(spelledOut(q)).toBe(clause);
      expect(q).not.toContain('given-and-family-names');
    },
  );

  it.each([
    [{ affiliation: 'UC Berkeley' }, 'affiliation-org-name:"UC Berkeley"'],
    [
      { affiliation: 'UC Berkeley', affiliation_status: 'any' },
      'affiliation-org-name:"UC Berkeley"',
    ],
    [
      { affiliation: 'UC Berkeley', affiliation_status: 'current' },
      'current-institution-affiliation-name:"UC Berkeley"',
    ],
    [
      { affiliation: 'UC Berkeley', affiliation_status: 'past' },
      'past-institution-affiliation-name:"UC Berkeley"',
    ],
    [
      { affiliation: "King's College London" },
      `affiliation-org-name:("King's College London" OR "King’s College London")`,
    ],
    [
      { affiliation: "King's College London", affiliation_status: 'current' },
      `current-institution-affiliation-name:("King's College London" OR "King’s College London")`,
    ],
    [
      { affiliation: 'Université de Montréal' },
      'affiliation-org-name:("Université de Montréal" OR "Universite de Montreal")',
    ],
    [
      { affiliation: 'Université de Montréal', affiliation_status: 'past' },
      'past-institution-affiliation-name:("Université de Montréal" OR "Universite de Montreal")',
    ],
    [{ keyword: 'CRISPR' }, 'keyword:"CRISPR"'],
    [
      { keyword: 'Alzheimer’s disease' },
      `keyword:("Alzheimer’s disease" OR "Alzheimer's disease")`,
    ],
  ])('searches %o in every spelling the record may hold (#117)', async (input, clause) => {
    expect(await spelledQuery(input)).toBe(clause);
  });

  it.each([
    [{ grant_number: 'ÜBA-2020' }, 'grant-numbers:"ÜBA\\-2020"'],
    [{ external_id: 'K-7015-2017' }, 'external-id-reference:"K\\-7015\\-2017"'],
    [{ query: 'affiliation-org-name:"Universite"' }, 'affiliation-org-name:"Universite"'],
  ])('sends %o in one spelling (#117)', async (input, clause) => {
    expect(await compiledQuery(input)).toBe(clause);
  });

  it('rejects a call whose only params are whitespace-only instead of searching *:* (#34)', () => {
    expect(() =>
      orcidSearchResearchers.input.parse({
        given_name: '   ',
        family_name: '  ',
      }),
    ).toThrow(/at least one/i);
  });

  it('reports affiliation_status superRefine issue on path ["affiliation_status"]', () => {
    const parsed = orcidSearchResearchers.input.safeParse({
      family_name: 'Doudna',
      affiliation_status: 'current',
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: ['affiliation_status'],
            message: 'affiliation_status requires a non-blank affiliation.',
          }),
        ]),
      );
    }
  });

  it('compiles every structured field, in a fixed order, ANDed ahead of the raw query', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      query: 'email:*berkeley.edu',
      peer_review_issn: '1476-4687',
      external_id: 'K-7015-2017',
      grant_number: 'R01GM123456',
      pmid: '22745249',
      doi: '10.1126/science.1225829',
      ror_id: 'https://ror.org/01an7q238',
      keyword: 'CRISPR',
      affiliation: 'UC Berkeley',
      family_name: 'Doudna',
      given_name: 'Jennifer',
    });
    await orcidSearchResearchers.handler(input, ctx);

    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe(
      `${givenClause('Jennifer')} AND ${DOUDNA} AND affiliation-org-name:"UC Berkeley" AND keyword:"CRISPR" AND ror-org-id:"https\\:\\/\\/ror.org\\/01an7q238" AND ${SCIENCE_DOI} AND ${PMID_22745249} AND grant-numbers:"R01GM123456" AND external-id-reference:"K\\-7015\\-2017" AND peer-review-group-id:"issn\\:1476\\-4687" AND (email:*berkeley.edu)`,
    );
  });

  it('skips a blank field supplied alongside a non-blank one (form-client payload)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      given_name: '',
      family_name: '  Doudna  ',
      affiliation: '   ',
      doi: '',
      pmid: '',
      query: '',
    });
    await orcidSearchResearchers.handler(input, ctx);

    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe(DOUDNA);
  });

  it('reaches a mixed-case deposit from the DOI in any letter case (#44, #84)', async () => {
    const q = await compiledQuery({ doi: '10.1371/journal.pmed.0020124' });

    expect(matchesDeposit(q, '10.1371/journal.PMED.0020124')).toBe(true);
    expect(matchesDeposit(q, '10.1371/journal.pmed.0020124')).toBe(true);
    expect(await compiledQuery({ doi: '10.1371/journal.PMED.0020124' })).toBe(q);
  });

  it('passes rows and start to the service call', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 50, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      family_name: 'Smith',
      rows: 50,
      start: 100,
    });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(callParams.rows).toBe(50);
    expect(callParams.start).toBe(100);
  });
});

describe('orcidSearchResearchers — format output', () => {
  it('shows creditName as display name when set, prioritized over given+family', () => {
    const output = orcidSearchResearchers.output.parse({
      results: [
        {
          orcidId: '0000-0001-9522-8779',
          orcidUri: 'https://orcid.org/0000-0001-9522-8779',
          givenNames: 'Jennifer',
          familyNames: 'Doudna',
          creditName: 'Jennifer A. Doudna',
          otherNames: [],
          institutionNames: [],
        },
      ],
      rows: 1,
      start: 0,
    });

    const blocks = orcidSearchResearchers.format!(output);
    const text = (blocks[0] as { text: string }).text;
    // The section heading should use creditName
    expect(text).toContain('Jennifer A. Doudna');
    // Credit name also in its own line
    expect(text).toContain('Credit Name');
  });

  it('shows orcidId as display name when no name fields set', () => {
    const output = orcidSearchResearchers.output.parse({
      results: [
        {
          orcidId: '0000-0002-1825-0097',
          orcidUri: 'https://orcid.org/0000-0002-1825-0097',
          otherNames: [],
          institutionNames: [],
        },
      ],
      rows: 1,
      start: 0,
    });

    const blocks = orcidSearchResearchers.format!(output);
    const text = (blocks[0] as { text: string }).text;
    // Fallback: orcidId used as heading
    expect(text).toContain('0000-0002-1825-0097');
  });

  it('shows otherNames when present', () => {
    const output = orcidSearchResearchers.output.parse({
      results: [
        {
          orcidId: '0000-0001-9522-8779',
          orcidUri: 'https://orcid.org/0000-0001-9522-8779',
          givenNames: 'Jennifer',
          familyNames: 'Doudna',
          otherNames: ['J. Doudna', 'J.A. Doudna'],
          institutionNames: [],
        },
      ],
      rows: 1,
      start: 0,
    });

    const blocks = orcidSearchResearchers.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('J. Doudna');
    expect(text).toContain('J.A. Doudna');
  });

  it('shows pagination offset in header', () => {
    const output = orcidSearchResearchers.output.parse({
      results: [],
      rows: 0,
      start: 200,
    });

    const blocks = orcidSearchResearchers.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('200');
  });
});

describe('orcidSearchResearchers — input validation bounds', () => {
  // Every case carries one search field so only the bound under test decides the outcome.
  const field = { family_name: 'Smith' };

  it('accepts rows at minimum boundary (1)', () => {
    expect(() => orcidSearchResearchers.input.parse({ ...field, rows: 1 })).not.toThrow();
  });

  it('accepts rows at maximum boundary (1000)', () => {
    expect(() => orcidSearchResearchers.input.parse({ ...field, rows: 1000 })).not.toThrow();
  });

  it('accepts start at minimum boundary (0)', () => {
    expect(() => orcidSearchResearchers.input.parse({ ...field, start: 0 })).not.toThrow();
  });

  it('defaults rows to 20 when not provided', () => {
    const input = orcidSearchResearchers.input.parse(field);
    expect(input.rows).toBe(20);
  });

  it('defaults start to 0 when not provided', () => {
    const input = orcidSearchResearchers.input.parse(field);
    expect(input.start).toBe(0);
  });
});

describe('orcidSearchResearchers — grant_number filter (#42)', () => {
  it('compiles a trimmed grant prefix as one query term (#107)', async () => {
    expect(await compiledQuery({ grant_number: '  R01gM*  ' })).toBe('grant-numbers:R01gM*');
    expect(
      await spelledQuery({
        grant_number: '5F31MH0105*',
        family_name: 'Doudna',
        query: 'keyword:x OR keyword:y',
      }),
    ).toBe(`${DOUDNA} AND grant-numbers:5F31MH0105* AND (keyword:x OR keyword:y)`);
  });

  it.each([
    { count: 0, start: 0, notice: 'No results found', truncated: false },
    { count: 2, start: 2, notice: 'Offset 2 exceeds numFound (2)', truncated: false },
    { count: 10001, start: 10000, notice: 'cannot page beyond offset 10,000', truncated: true },
  ])('renders a grant-prefix boundary with $count hits at offset $start', async (probe) => {
    const hits = probe.truncated
      ? [{ orcidId: '0000-0002-1665-4768', otherNames: [], emails: [], institutionNames: [] }]
      : [];
    mockExpandedSearch.mockResolvedValueOnce({ numFound: probe.count, results: hits });
    if (hits.length > 0) mockCsvSearch.mockResolvedValueOnce(new Map());
    const result = await runToolContract(orcidSearchResearchers, {
      grant_number: 'R01GM*',
      rows: 1001,
      start: probe.start,
    });

    expect(mockExpandedSearch).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'grant-numbers:R01GM*', rows: 1000, start: probe.start }),
      expect.anything(),
    );
    expect(result.structuredContent).toMatchObject({
      effectiveQuery: 'grant-numbers:R01GM*',
      notice: expect.stringContaining(probe.notice),
      numFound: probe.count,
      truncated: probe.truncated,
    });
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    expect(text).toContain('`grant-numbers:R01GM*`');
    expect(text).toContain(probe.notice);
  });

  it.each([
    ['5F31MH010500-0*', String.raw`grant-numbers:"5F31MH010500\-0\*"`],
    ['NE/000393*', String.raw`grant-numbers:"NE\/000393\*"`],
    ['R01 GM*', String.raw`grant-numbers:"R01 GM\*"`],
    ['R01*GM', String.raw`grant-numbers:"R01\*GM"`],
    ['R01GM**', String.raw`grant-numbers:"R01GM\*\*"`],
    ['R01GM:*', String.raw`grant-numbers:"R01GM\:\*"`],
  ])('keeps nonqualifying starred grants phrase-escaped (%s)', async (grant_number, expected) => {
    expect(await compiledQuery({ grant_number })).toBe(expected);
  });

  it('compiles a phrase-quoted, escaped grant-numbers clause', async () => {
    expect(await compiledQuery({ grant_number: '5F31MH010500-03' })).toBe(
      'grant-numbers:"5F31MH010500\\-03"',
    );
  });

  it('escapes a slash-bearing grant number inside the phrase, never emitting the unquoted form', async () => {
    const q = await compiledQuery({ grant_number: ' NE/000393/1 ' });
    expect(q).toBe('grant-numbers:"NE\\/000393\\/1"');
    expect(q).not.toMatch(/grant-numbers:[^"]/);
  });

  it('ANDs after the identifier anchors and ahead of the raw query', async () => {
    expect(
      await spelledQuery({
        query: 'email:*berkeley.edu',
        grant_number: 'R01GM123456',
        pmid: '22745249',
        family_name: 'Doudna',
      }),
    ).toBe(
      `${DOUDNA} AND ${PMID_22745249} AND grant-numbers:"R01GM123456" AND (email:*berkeley.edu)`,
    );
  });

  it('skips a blank grant_number supplied alongside another field', async () => {
    expect(await spelledQuery({ grant_number: '   ', family_name: 'Doudna' })).toBe(DOUDNA);
  });

  it('returns a structured success with the empty-result notice when no record carries the grant', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const result = await orcidSearchResearchers.handler(
      orcidSearchResearchers.input.parse({ grant_number: 'NO-SUCH-GRANT-0' }),
      ctx,
    );

    expect(result.results).toEqual([]);
    expect(getEnrichment(ctx).notice).toContain('No results found');
  });

  it('describes phrase-match, case-insensitive semantics rather than an exact lookup', () => {
    const description = orcidSearchResearchers.input.shape.grant_number.description ?? '';
    expect(description).toMatch(/phrase/i);
    expect(description).toMatch(/case-insensitive/i);
  });
});

describe('orcidSearchResearchers — DOI/PMID URL forms (#44, #84)', () => {
  it.each([
    'https://doi.org/10.5555/12345680',
    'http://doi.org/10.5555/12345680',
    'https://dx.doi.org/10.5555/12345680',
    'HTTPS://WWW.DOI.ORG/10.5555/12345680',
    'doi:10.5555/12345680',
    'DOI:10.5555/12345680',
    'HTTPS://DOI.ORG/10.5555/12345680',
    'doi.org/10.5555/12345680',
    'doi: 10.5555/12345680',
    '  https://doi.org/10.5555/12345680  ',
    '10.5555/12345680.',
    '10.5555/12345680., ',
  ])('compiles %s to the same doi-self clause as the bare DOI', async (doi) => {
    expect(await compiledQuery({ doi })).toBe(await compiledQuery({ doi: '10.5555/12345680' }));
  });

  it('rejects a www DOI URL with no identifier before calling ORCID', async () => {
    const result = await runToolContract(orcidSearchResearchers, { doi: 'https://www.doi.org/' });
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('complete DOI') });
    expect(mockExpandedSearch).not.toHaveBeenCalled();
  });

  it('reaches the mixed-case deposit after stripping an uppercase prefix', async () => {
    const q = await compiledQuery({ doi: 'HTTPS://DOI.ORG/10.1371/journal.PMED.0020124' });

    expect(q).toBe(await compiledQuery({ doi: '10.1371/journal.PMED.0020124' }));
    expect(matchesDeposit(q, '10.1371/journal.PMED.0020124')).toBe(true);
  });

  it('compiles every letter case and URL form of a DOI to one clause', async () => {
    const forms = [
      '10.1088/1361-648X/aab193',
      '10.1088/1361-648x/aab193',
      '10.1088/1361-648X/AAB193',
      'https://doi.org/10.1088/1361-648x/aab193',
    ];
    const clause = String.raw`doi-self:/${DOI_PREFIX}10\.1088${DOI_SLASH}1361\-648[xX]${DOI_SLASH}[aA][aA][bB]193[.,]*/`;

    for (const doi of forms) expect(await compiledQuery({ doi }), doi).toBe(clause);
    for (const deposit of [...forms, 'doi:10.1088/1361-648X/aab193']) {
      expect(matchesDeposit(clause, deposit), deposit).toBe(true);
    }
  });

  it('sends a raw query carrying the clause exactly as written', async () => {
    const clause = await compiledQuery({ doi: '10.1088/1361-648X/aab193' });
    expect(await compiledQuery({ query: clause })).toBe(clause);
    expect(await compiledQuery({ query: `  ${clause} ` })).toBe(clause);
  });

  it.each([
    'https://pubmed.ncbi.nlm.nih.gov/22745249/',
    'https://pubmed.ncbi.nlm.nih.gov/22745249',
    'http://www.ncbi.nlm.nih.gov/pubmed/22745249',
    'https://ncbi.nlm.nih.gov/pubmed/22745249/',
    'HTTPS://PUBMED.NCBI.NLM.NIH.GOV/22745249/',
    'pubmed.ncbi.nlm.nih.gov/22745249/',
    // Copied from a PubMed results page: the URL carries a query string or fragment.
    'https://pubmed.ncbi.nlm.nih.gov/22745249/?from_single_result=22745249',
    'https://pubmed.ncbi.nlm.nih.gov/22745249/#affiliation-1',
    // A citation label, which would otherwise be searched as part of the identifier.
    'PMID: 22745249',
    'pmid:22745249',
    'PMID 22745249',
    'PubMed: 22745249',
    'PubMed ID: 22745249',
    'PubMed-ID: 22745249',
    'PubMed PMID: 22745249',
    '22745249.',
  ])('compiles %s to the same pmid-self clause as the bare PMID', async (pmid) => {
    expect(await compiledQuery({ pmid })).toBe(PMID_22745249);
  });

  it('drops a genuinely blank DOI supplied alongside another field rather than emitting an empty clause', async () => {
    expect(await spelledQuery({ doi: ' \t ', family_name: 'Carberry' })).toBe(
      familyClause('Carberry'),
    );
  });

  it('keeps a hostile DOI inside one regex term and a PMID inside its regex clause (#47, #156)', async () => {
    expect(await spelledQuery({ doi: '10.1000/x"OR*:*', family_name: 'Carberry' })).toBe(
      String.raw`${familyClause('Carberry')} AND doi-self:/${DOI_PREFIX}10\.1000${DOI_SLASH}[xX]\"[oO][rR]\*(\:|\%3[aA])\*[.,]*/`,
    );
    expect(await compiledQuery({ pmid: '22745249' })).toBe(PMID_22745249);
  });
});

describe('orcidSearchResearchers — ror_id forms (#55)', () => {
  const CANONICAL_CLAUSE = 'ror-org-id:"https\\:\\/\\/ror.org\\/00cvxb145"';

  /** The messages of every issue a parse reports, in order. */
  function issueMessages(raw: Record<string, unknown>): string[] {
    const result = orcidSearchResearchers.input.safeParse(raw);
    return result.success ? [] : result.error.issues.map((issue) => issue.message);
  }

  it.each([
    '00cvxb145',
    'ror.org/00cvxb145',
    'http://ror.org/00cvxb145',
    'https://www.ror.org/00cvxb145/',
    'https://ror.org/00CVXB145',
    ' 00cvxb145 ',
    'https://ror.org/00cvxb145',
  ])('compiles %j to the canonical ror-org-id clause', async (rorId) => {
    expect(await compiledQuery({ ror_id: rorId })).toBe(CANONICAL_CLAUSE);
  });

  it('rejects a shape-valid ID with wrong check digits with only the check-digit message', () => {
    expect(issueMessages({ ror_id: 'https://ror.org/00cvxb146' })).toEqual([
      'The ROR ID is invalid — its check digits do not match. Verify the ID and try again.',
    ]);
  });

  it.each([
    'Stanford University',
    'grid.168010.e',
    'https://ror.org/',
    'HTTPS://ROR.ORG/00cvxb145',
  ])('rejects %j with only the shape message', (rorId) => {
    expect(issueMessages({ ror_id: rorId })).toEqual([
      'Must be a ROR ID: 00cvxb145, ror.org/00cvxb145, or https://ror.org/00cvxb145.',
    ]);
  });

  it.each(['', '   '])('treats ror_id %j beside another field as unset', async (rorId) => {
    expect(await spelledQuery({ ror_id: rorId, family_name: 'Doudna' })).toBe(DOUDNA);
  });

  it('still rejects a blank ror_id supplied alone with the non-blank-field message', () => {
    expect(issueMessages({ ror_id: '' })).toEqual([
      'Provide at least one non-blank search field: given_name, family_name, affiliation, keyword, ror_id, doi, pmid, grant_number, external_id, peer_review_issn, or query.',
    ]);
  });

  it('advertises a ror_id JSON Schema that admits exactly what the server accepts', () => {
    const inputSchema = z.toJSONSchema(orcidSearchResearchers.input) as unknown as {
      properties: { ror_id: { type: string; pattern: string; anyOf?: unknown } };
    };
    const { ror_id: advertised } = inputSchema.properties;
    expect(advertised.type).toBe('string');
    expect(advertised.anyOf).toBeUndefined();
    const pattern = new RegExp(advertised.pattern);

    // Blank, whitespace-only, and padded values are accepted (blank is unset), so the schema
    // a form-based client validates against must admit them too.
    for (const value of ['', '   ', ' 05gq02987 ', '00cvxb145', 'https://www.ror.org/00CVXB145/']) {
      expect(pattern.test(value), value).toBe(true);
      expect(
        orcidSearchResearchers.input.safeParse({ ror_id: value, family_name: 'Doudna' }).success,
      ).toBe(true);
    }
    // The shape rejections stay in the advertised grammar.
    for (const value of [
      'Stanford University',
      'grid.168010.e',
      'https://ror.org/',
      'HTTPS://ROR.ORG/00cvxb145',
    ]) {
      expect(pattern.test(value), value).toBe(false);
    }
  });

  it('runs no upstream search for a rejected ror_id', async () => {
    const result = await runToolContract(orcidSearchResearchers, {
      ror_id: 'https://ror.org/00cvxb146',
    });
    expect(result.isError).toBe(true);
    expect(mockExpandedSearch).not.toHaveBeenCalled();
  });
});

describe('orcidSearchResearchers — raw query grouping (#61)', () => {
  it('groups a top-level OR so its alternatives survive the structured AND', async () => {
    expect(
      await spelledQuery({
        family_name: 'Doudna',
        query: 'given-names:Jennifer OR given-names:John',
      }),
    ).toBe(`${DOUDNA} AND (given-names:Jennifer OR given-names:John)`);
  });

  it('groups an already-parenthesized query again', async () => {
    expect(
      await spelledQuery({
        family_name: 'Doudna',
        query: '(given-names:Jennifer OR given-names:John)',
      }),
    ).toBe(`${DOUDNA} AND ((given-names:Jennifer OR given-names:John))`);
  });

  it.each([
    ['-given-names:John', `${DOUDNA} AND -given-names:John`],
    ['NOT given-names:John', `${DOUDNA} AND NOT given-names:John`],
    ['!given-names:John', `${DOUDNA} AND !given-names:John`],
    [
      '-given-names:John -given-names:"Mary Ann"',
      `${DOUDNA} AND -given-names:John -given-names:"Mary Ann"`,
    ],
    [
      'NOT (given-names:John OR given-names:Jo*)',
      `${DOUDNA} AND NOT (given-names:John OR given-names:Jo*)`,
    ],
  ])('leaves the exclusion-only query %j ungrouped', async (query, expected) => {
    expect(await spelledQuery({ family_name: 'Doudna', query })).toBe(expected);
  });

  it('groups a query that mixes an exclusion with a positive clause', async () => {
    expect(
      await spelledQuery({ family_name: 'Doudna', query: '-given-names:John keyword:crispr' }),
    ).toBe(`${DOUDNA} AND (-given-names:John keyword:crispr)`);
  });

  it('forwards a query supplied alone byte-for-byte', async () => {
    expect(await compiledQuery({ query: 'given-names:Jennifer OR given-names:John' })).toBe(
      'given-names:Jennifer OR given-names:John',
    );
    expect(await compiledQuery({ query: '  -given-names:John  ' })).toBe('-given-names:John');
  });
});

describe('orcidSearchResearchers — initials-only given_name (#53)', () => {
  it.each([
    ['J.', 'given-names:J*'],
    ['J', 'given-names:J*'],
    ['j.', 'given-names:j*'],
    [' J. ', 'given-names:J*'],
    ['J. A.', 'given-names:J* AND given-names:A*'],
    ['J.A.', 'given-names:J* AND given-names:A*'],
    // A decomposed accented initial is sent in its composed form.
    ['É.', 'given-names:É*'],
  ])('compiles %j to one prefix term per initial', async (givenName, expected) => {
    expect(await compiledQuery({ given_name: givenName })).toBe(expected);
  });

  it.each([
    ['Mary Ann', givenClause('Mary Ann')],
    ['J. Ann', givenClause('J. Ann')],
    ['Jo', givenClause('Jo')],
    ['伸', givenClause('伸')],
    ['J*', givenClause('J\\*')],
  ])('keeps any other value %j as a phrase (#9, #117)', async (givenName, expected) => {
    expect(await spelledQuery({ given_name: givenName })).toBe(expected);
  });

  it('ANDs the prefix terms ahead of the other structured clauses', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 2,
      results: [
        {
          orcidId: '0000-0001-9161-999X',
          givenNames: 'Jennifer',
          familyNames: 'Doudna',
          otherNames: [],
          emails: [],
          institutionNames: [],
        },
        {
          orcidId: '0000-0003-0697-2030',
          givenNames: 'John',
          familyNames: 'Doudna',
          otherNames: [],
          emails: [],
          institutionNames: [],
        },
      ],
    });
    mockCsvSearch.mockResolvedValueOnce(
      new Map([
        ['0000-0001-9161-999X', { currentInstitutionNames: [], pastInstitutionNames: [] }],
        ['0000-0003-0697-2030', { currentInstitutionNames: [], pastInstitutionNames: [] }],
      ]),
    );

    const result = await runToolContract(orcidSearchResearchers, {
      given_name: 'J.',
      family_name: 'Doudna',
    });
    const structured = result.structuredContent as {
      results: { orcidId: string }[];
      effectiveQuery: string;
    };
    const text = result.content
      .flatMap((block) => ('text' in block && typeof block.text === 'string' ? [block.text] : []))
      .join('\n');

    expect(spelledOut(mockExpandedSearch.mock.calls[0]![0].q)).toBe(`given-names:J* AND ${DOUDNA}`);
    expect(structured.effectiveQuery).toBe(`given-names:J* AND ${DOUDNA}`);
    expect(structured.results.map((r) => r.orcidId)).toEqual([
      '0000-0001-9161-999X',
      '0000-0003-0697-2030',
    ]);
    // Trailer strings render as code spans, which CommonMark reads back verbatim.
    expect(text).toContain(`**Effective Query:** \`${structured.effectiveQuery}\``);
  });

  it('counts an initials-only given_name as a non-blank search field', () => {
    expect(orcidSearchResearchers.input.safeParse({ given_name: 'J.' }).success).toBe(true);
  });
});

describe('orcidSearchResearchers — Solr value escaping (#18)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('escapes an embedded quote in family_name so it cannot break the phrase', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'O"Connor' });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe(familyClause('O\\"Connor'));
  });

  it('escapes a backslash in a structured value', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ keyword: 'a\\b' });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe('keyword:"a\\\\b"');
  });

  it('escapes every punctuation character of a punctuation-heavy DOI', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      doi: '10.1002/(SICI)1099-0844(199912)17:4<290::AID-CBF849>3.0.CO;2-P',
    });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    // Inside a regex, < > . and ; are syntax or may be, so every punctuation character is
    // escaped, and each one a record may store escaped is grouped with those spellings (#121).
    expect(callParams.q).toBe(
      String.raw`doi-self:/${DOI_PREFIX}10\.1002${DOI_SLASH}(\(|\%28)[sS][iI][cC][iI](\)|\%29)1099\-0844(\(|\%28)199912(\)|\%29)17(\:|\%3[aA])4(\<|\%3[cC]|\&(amp\;)*(lt|\#60)\;)290(\:|\%3[aA])(\:|\%3[aA])[aA][iI][dD]\-[cC][bB][fF]849(\>|\%3[eE]|\&(amp\;)*(gt|\#62)\;)3\.0\.[cC][oO](\;|\%3[bB])2\-[pP][.,]*/`,
    );
  });

  it.each([
    '10.1002/(SICI)1099-0844(199912)17:4%3C290::AID-CBF849%3E3.0.CO;2-P',
    'https://doi.org/10.1002/(SICI)1099-0844(199912)17:4&lt;290::AID-CBF849&amp;gt;3.0.CO%3B2-P',
  ])('compiles the escaped DOI %s to the clause of the DOI it decodes to (#121)', async (doi) => {
    expect(await compiledQuery({ doi })).toBe(
      await compiledQuery({
        doi: '10.1002/(SICI)1099-0844(199912)17:4<290::AID-CBF849>3.0.CO;2-P',
      }),
    );
  });

  it('leaves the raw query passthrough unescaped', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      query: 'given-names:Jennifer AND (family-name:Doudna OR family-name:*)',
    });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    // The raw query field is forwarded verbatim — its Solr operators are intentional.
    expect(callParams.q).toBe('given-names:Jennifer AND (family-name:Doudna OR family-name:*)');
  });
});

describe('orcidSearchResearchers — query_failed contract (#31)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('carries reason and a recovery hint naming the query field on a non-transient failure', async () => {
    // ORCID answers malformed raw Solr with a 500 naming a Solr exception, which the service
    // classifies as InvalidParams rather than a retryable outage.
    mockExpandedSearch.mockRejectedValueOnce(
      new McpError(
        JsonRpcErrorCode.InvalidParams,
        'ORCID returned HTTP 500 Internal Server Error.',
      ),
    );

    const result = await runToolContract(orcidSearchResearchers, {
      query: 'family-name:[unclosed',
    });

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: {
        code: number;
        message: string;
        data: { reason: string; recovery: { hint: string } };
      };
    };
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    const { data } = error;
    expect(data.reason).toBe('query_failed');
    expect(data.recovery.hint).toContain('query');
    // The submitted query is echoed so the agent can see what it sent.
    expect(error.message).toContain('family-name:[unclosed');
    // Never the upstream endpoint.
    expect(JSON.stringify(data)).not.toContain('orcid.org');
  });

  it.each([
    [
      'an outage',
      new McpError(JsonRpcErrorCode.ServiceUnavailable, 'ORCID returned HTTP 503.', {
        retryAfter: 30,
      }),
    ],
    [
      'the request deadline',
      new McpError(JsonRpcErrorCode.Timeout, 'ORCID request exceeded its 25000ms retry deadline.', {
        reason: 'retry_deadline_exceeded',
      }),
    ],
    [
      'a rate limit',
      new McpError(JsonRpcErrorCode.RateLimited, 'ORCID returned HTTP 429.', { retryAfter: 5 }),
    ],
  ])('rethrows %s unchanged so the retryable signal survives', async (_, upstream) => {
    mockExpandedSearch.mockRejectedValueOnce(upstream);

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Doudna' });
    const err = await Promise.resolve(orcidSearchResearchers.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toBe(upstream);
  });

  it('rethrows caller cancellation (AbortError) from expandedSearch untouched instead of wrapping as query_failed', async () => {
    const controller = new AbortController();
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    mockExpandedSearch.mockImplementationOnce(async () => {
      controller.abort(abortError);
      throw abortError;
    });

    const ctx = createMockContext({
      errors: orcidSearchResearchers.errors,
      signal: controller.signal,
    });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Doudna' });
    const err = await Promise.resolve(orcidSearchResearchers.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toBe(abortError);
    expect(err).not.toBeInstanceOf(McpError);
    expect((err as Error).name).toBe('AbortError');
  });

  it('rethrows caller cancellation (AbortError) from csvSearch untouched instead of degrading', async () => {
    const controller = new AbortController();
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [
        {
          orcidId: '0000-0002-1825-0097',
          givenNames: 'Josiah',
          familyNames: 'Carberry',
          otherNames: [],
          emails: [],
          institutionNames: ['Brown University'],
        },
      ],
    });
    mockCsvSearch.mockImplementationOnce(async () => {
      controller.abort(abortError);
      throw abortError;
    });

    const ctx = createMockContext({
      errors: orcidSearchResearchers.errors,
      signal: controller.signal,
    });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Carberry' });
    const err = await Promise.resolve(orcidSearchResearchers.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toBe(abortError);
    expect(err).not.toBeInstanceOf(McpError);
    expect((err as Error).name).toBe('AbortError');
  });
});

describe('orcidSearchResearchers — external_id filter (#92)', () => {
  it('compiles a numeric Scopus Author ID to a phrase-quoted external-id-reference clause', async () => {
    expect(await compiledQuery({ external_id: '56573181000' })).toBe(
      'external-id-reference:"56573181000"',
    );
  });

  it('trims and escapes hyphens in a ResearcherID inside phrase quotes', async () => {
    expect(await compiledQuery({ external_id: ' K-7015-2017 ' })).toBe(
      'external-id-reference:"K\\-7015\\-2017"',
    );
  });

  it('escapes Lucene reserved characters inside the external-id-reference phrase', async () => {
    expect(await compiledQuery({ external_id: 'ID" OR *:* (x)' })).toBe(
      'external-id-reference:"ID\\" OR \\*\\:\\* \\(x\\)"',
    );
  });

  it('compiles after grant_number and ahead of peer_review_issn and raw query', async () => {
    expect(
      await compiledQuery({
        query: 'email:*berkeley.edu',
        peer_review_issn: '1476-4687',
        external_id: '56573181000',
        grant_number: 'R01GM123456',
      }),
    ).toBe(
      'grant-numbers:"R01GM123456" AND external-id-reference:"56573181000" AND peer-review-group-id:"issn\\:1476\\-4687" AND (email:*berkeley.edu)',
    );
  });

  it.each(['', '   '])('ignores blank external_id %j beside another field', async (externalId) => {
    expect(await spelledQuery({ external_id: externalId, family_name: 'Doudna' })).toBe(DOUDNA);
  });

  it('rejects a blank external_id supplied alone', () => {
    const parsed = orcidSearchResearchers.input.safeParse({ external_id: '  ' });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toContain('external_id');
  });
});

describe('orcidSearchResearchers — peer_review_issn filter (#99)', () => {
  function issueMessages(raw: Record<string, unknown>): string[] {
    const result = orcidSearchResearchers.input.safeParse(raw);
    return result.success ? [] : result.error.issues.map((issue) => issue.message);
  }

  it.each([
    ['1476-4687', 'peer-review-group-id:"issn\\:1476\\-4687"'],
    ['14764687', 'peer-review-group-id:"issn\\:1476\\-4687"'],
    ['ISSN:1476-4687', 'peer-review-group-id:"issn\\:1476\\-4687"'],
    ['issn:14764687', 'peer-review-group-id:"issn\\:1476\\-4687"'],
    [' 2050-084x ', 'peer-review-group-id:"issn\\:2050\\-084X"'],
    ['ISSN:2050084x', 'peer-review-group-id:"issn\\:2050\\-084X"'],
  ])('compiles %j to %s', async (issn, expected) => {
    expect(await compiledQuery({ peer_review_issn: issn })).toBe(expected);
  });

  it('rejects a shape-valid ISSN with a wrong check digit with only the check-digit error', async () => {
    expect(issueMessages({ peer_review_issn: '1476-4688' })).toEqual([
      'The ISSN is invalid — its ISO 3297 check digit does not match. Verify the ISSN and try again.',
    ]);
    const result = await runToolContract(orcidSearchResearchers, { peer_review_issn: '1476-4688' });
    expect(result.isError).toBe(true);
    expect(mockExpandedSearch).not.toHaveBeenCalled();
  });

  it.each(['Nature', 'issn:', '1476-468', '1476 4687', 'issn:1476-4687 OR *:*'])(
    'rejects bad shape %j with only the shape error',
    (issn) => {
      expect(issueMessages({ peer_review_issn: issn })).toEqual([
        'Must be an ISSN: 1476-4687, 14764687, or issn:1476-4687.',
      ]);
    },
  );

  it.each(['', '   '])(
    'treats blank peer_review_issn %j beside another field as unset',
    async (issn) => {
      expect(await spelledQuery({ peer_review_issn: issn, family_name: 'Doudna' })).toBe(DOUDNA);
    },
  );

  it('rejects a blank peer_review_issn supplied alone with the non-blank-field message', () => {
    expect(issueMessages({ peer_review_issn: '' })).toEqual([
      'Provide at least one non-blank search field: given_name, family_name, affiliation, keyword, ror_id, doi, pmid, grant_number, external_id, peer_review_issn, or query.',
    ]);
  });

  it('advertises a flag-free peer_review_issn JSON Schema pattern matching every server-accepted value', () => {
    const inputSchema = z.toJSONSchema(orcidSearchResearchers.input) as unknown as {
      properties: { peer_review_issn: { type: string; pattern: string; anyOf?: unknown } };
    };
    const { peer_review_issn: advertised } = inputSchema.properties;
    expect(advertised.type).toBe('string');
    expect(advertised.anyOf).toBeUndefined();
    const pattern = new RegExp(advertised.pattern);

    for (const value of ['', '   ', ' 2050-084x ', '1476-4687', '14764687', 'ISSN:1476-4687']) {
      expect(pattern.test(value), value).toBe(true);
      expect(
        orcidSearchResearchers.input.safeParse({ peer_review_issn: value, family_name: 'Doudna' })
          .success,
      ).toBe(true);
    }
    for (const value of ['Nature', 'issn:', '1476-468', '1476 4687', 'issn:1476-4687 OR *:*']) {
      expect(pattern.test(value), value).toBe(false);
    }
  });

  it('documents separate print/electronic ISSN filters and the OR raw-query workaround', () => {
    const description = orcidSearchResearchers.input.shape.peer_review_issn.description ?? '';
    expect(description).toMatch(/print and electronic/i);
    expect(description).toContain(
      'peer-review-group-id:"issn:0028-0836" OR peer-review-group-id:"issn:1476-4687"',
    );
  });
});

describe('orcidSearchResearchers — a value ORCID cannot search (#110)', () => {
  type ErrorEnvelope = {
    code: number;
    message: string;
    data: { reason: string; field: string; recovery: { hint: string } };
  };

  /** Run the production pipeline, requiring `unsearchable_value` and that nothing was sent. */
  async function rejection(input: z.input<typeof orcidSearchResearchers.input>) {
    const result = await runToolContract(orcidSearchResearchers, input);
    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as { error: ErrorEnvelope };
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { reason: 'unsearchable_value' },
    });
    expect(mockExpandedSearch).not.toHaveBeenCalled();
    expect(mockCsvSearch).not.toHaveBeenCalled();
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    return { error, text };
  }

  describe.each([
    ['given_name', '.', '"Jennifer"'],
    ['family_name', '-', '"Doudna"'],
    ['affiliation', '→', '"University of California, Berkeley"'],
    ['keyword', '...', '"CRISPR"'],
    ['grant_number', '*', '5F31MH010500'],
    ['external_id', '_', '56573181000'],
  ] as const)('%s: %j', (field, value, example) => {
    it.each([
      ['alone', {}],
      ['padded, beside an identifier', { [field]: ` ${value} `, pmid: '22745249' }],
      ['beside a raw query', { query: 'family-name:"Steinegger"' }],
      ['beside a blank field only', { ror_id: ' ' }],
    ])('fails %s, naming the field on both surfaces', async (_, beside) => {
      const { error, text } = await rejection({ [field]: value, ...beside });

      expect(error.data.field).toBe(field);
      expect(error.message).toContain(field);
      expect(error.data.recovery.hint).toContain(`Set ${field} to`);
      expect(error.data.recovery.hint).toContain(example);
      // Omitting the only field would leave nothing to search, which input validation refuses.
      const searchable = Object.values(beside).some((other) => other.trim() !== '');
      expect(error.data.recovery.hint.includes('omit it')).toBe(searchable);
      expect(text).toContain(error.message);
      expect(text).toContain(error.data.recovery.hint);
    });
  });

  it('names the first unsearchable field in input order, whatever order the caller sent', async () => {
    const { error } = await rejection({
      external_id: '-',
      grant_number: '*',
      keyword: '...',
      family_name: 'Doudna',
      given_name: '   ',
    });
    expect(error.data.field).toBe('keyword');
  });

  it('passes a lone unsearchable value through input validation, where a blank one stops', () => {
    expect(orcidSearchResearchers.input.safeParse({ keyword: '...' }).success).toBe(true);
    expect(orcidSearchResearchers.input.safeParse({ keyword: '   ' }).success).toBe(false);
  });

  it('checks the composed form the clause sends (#117)', async () => {
    // ↔ is indexed as an emoji, but composed with U+0338 it becomes ↮, which ORCID drops.
    const { error } = await rejection({ keyword: '\u2194\u0338', family_name: 'Steinegger' });
    expect(error.data.field).toBe('keyword');
  });

  it.each([
    [{ given_name: 'J.-L.' }, 'given-names:J* AND given-names:L*'],
    [{ given_name: 'Иван' }, givenClause('Иван')],
    [
      { family_name: "O'Brien" },
      String.raw`family-name:("O'Brien" OR "O’Brien" OR "O\&apos;Brien")`,
    ],
    [{ affiliation: '★' }, 'affiliation-org-name:"★"'],
    [{ affiliation: 'N/A' }, String.raw`affiliation-org-name:"N\/A"`],
    [{ keyword: 'C++' }, String.raw`keyword:"C\+\+"`],
    [{ keyword: '🧬' }, 'keyword:"🧬"'],
    [{ grant_number: 'R01GM*' }, 'grant-numbers:R01GM*'],
    [{ external_id: '中-1' }, String.raw`external-id-reference:"中\-1"`],
    [{ affiliation: 'e\u0301' }, 'affiliation-org-name:("é" OR "e")'],
    // A raw query is the caller's own syntax, sent as written.
    [{ query: 'keyword:"..."' }, 'keyword:"..."'],
  ])('still searches %j', async (input, expected) => {
    expect(await spelledQuery(input)).toBe(expected);
  });
});
