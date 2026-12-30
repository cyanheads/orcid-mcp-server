/**
 * @fileoverview Tests for orcidResolveResearcher tool.
 * @module tests/tools/resolve-researcher.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import { normalizeExpandedSearch } from '@/services/orcid/normalizers.js';
import { credentialsRefused } from '@/services/orcid/orcid-token.js';
import {
  emptyTwoWordSupplement,
  everySpelling,
  everyWeight,
  reachesWords,
  spelledOut,
} from '../helpers/search-query.js';

const mockExpandedSearch = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', () => ({
  getOrcidService: () => ({ expandedSearch: mockExpandedSearch }),
  normalizeOrcidId: (id: string) => id.replace(/^https?:\/\/orcid\.org\//, '').trim(),
}));

beforeEach(() => {
  mockExpandedSearch.mockReset();
  mockExpandedSearch.mockImplementation(emptyTwoWordSupplement);
});

/** The group a `doi-self` clause opens with: its URL and label prefixes, in any letter case. */
const DOI_PREFIX = String.raw`(([hH][tT][tT][pP][sS]?\:\/\/)?([dD][xX]\.|[wW][wW][wW]\.)?[dD][oO][iI]\.[oO][rR][gG]\/|[dD][oO][iI]\:)?`;
/** A DOI's slash in a `doi-self` clause: as itself or percent-encoded (#121). */
const DOI_SLASH = String.raw`(\/|\%2[fF])`;
/** The `doi-self` regex clause for 10.1126/science.1225829, in any letter case (#84, #157). */
const SCIENCE_DOI = String.raw`doi-self:/${DOI_PREFIX}10\.1126${DOI_SLASH}[sS][cC][iI][eE][nN][cC][eE]\.1225829[.,]*/`;
/** The `pmid-self` regex clause for a bare numeric PMID (#156). */
const pmidClause = (digits: string) =>
  String.raw`pmid-self:/ *(([pP][uU][bB][mM][eE][dD] )?[pP][mM][iI][dD]\:? *|[pP][uU][bB][mM][eE][dD]([ \-]?[iI][dD])?\:? *|(https?\:\/\/)?((www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/))?${digits}[ .\/]*/`;
/** The relaxed clause for "Jennifer Doudna": up to two extra words, or the two reversed (#116). */
const DOUDNA_RELAXED =
  '(given-and-family-names:"Jennifer Doudna"~2^4 OR (credit-name:"Jennifer Doudna"~2 -given-and-family-names:"Jennifer Doudna"~2))';

const doudnaResult = {
  orcidId: '0000-0001-9522-8779',
  givenNames: 'Jennifer',
  familyNames: 'Doudna',
  creditName: undefined,
  otherNames: [],
  emails: [],
  institutionNames: ['UC Berkeley', 'Innovative Genomics Institute'],
};

describe('orcidResolveResearcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns a ranked candidate list for an exact name match', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [doudnaResult],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna', rows: 1 });
    const result = await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(result.candidates).toHaveLength(1);
    const candidate = result.candidates[0]!;
    expect(candidate.orcidId).toBe('0000-0001-9522-8779');
    expect(candidate.orcidUri).toBe('https://orcid.org/0000-0001-9522-8779');
    expect(candidate.nameMatchType).toBe('exact');
    expect(candidate.institutionOverlap).toBe(false); // no affiliation provided
    expect(candidate.anchorType).toBe('none');
    expect(enrichment.totalFound).toBe(1);
    expect(enrichment.notice).toBeUndefined();
  });

  it('scores institution overlap correctly', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [doudnaResult],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      affiliation: 'UC Berkeley',
    });
    const result = await orcidResolveResearcher.handler(input, ctx);

    expect(result.candidates[0]!.institutionOverlap).toBe(true);
  });

  it('compares the decoded institution name, as the service normalizes it (#120)', async () => {
    // 0000-0002-1453-7963's institution, as `/expanded-search/` returns it.
    mockExpandedSearch.mockResolvedValueOnce(
      normalizeExpandedSearch({
        'expanded-result': [
          {
            'orcid-id': '0000-0002-1453-7963',
            'given-names': 'Arturo',
            'family-names': 'Castillo Castillo',
            'institution-name': ['Universidad Nacional Aut&#x00F3;noma de M&#x00E9;xico'],
          },
        ],
        'num-found': 1,
      }),
    );

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Arturo Castillo Castillo',
      affiliation: 'Universidad Nacional Autónoma de México',
    });
    const [candidate] = (
      result.structuredContent as {
        candidates: { institutionOverlap: boolean; institutionNames: string[] }[];
      }
    ).candidates;

    expect(candidate?.institutionOverlap).toBe(true);
    expect(candidate?.institutionNames).toEqual(['Universidad Nacional Autónoma de México']);
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('');
    expect(text).toContain('**Institutions:** Universidad Nacional Autónoma de México');
    expect(text).toContain('**Institution Overlap:** Yes');
  });

  it('sets anchorType to doi when doi is provided', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [doudnaResult],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      doi: '10.1126/science.1225829',
    });
    const result = await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(result.candidates[0]!.anchorType).toBe('doi');
    expect(enrichment.queryUsed).toBe(
      `(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna")) AND ${SCIENCE_DOI}`,
    );
  });

  it('falls back to relaxed query when primary returns nothing and affiliation provided', async () => {
    // Primary (with affiliation) returns 0
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
    // The relaxed name with the affiliation returns 0 (#116)
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
    // The exact name without the affiliation returns 1
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      affiliation: 'MIT',
    });
    await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.relaxedQuery).toBeDefined();
    expect(enrichment.relaxedQuery).not.toContain('affiliation-org-name:');
  });

  it('falls back to anchor-only query when name+anchor returns nothing', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] }); // name + doi
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] }); // relaxed name + doi
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] }); // other names + doi
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [doudnaResult],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      doi: '10.1126/science.1225829',
    });
    await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.relaxedQuery).toBe(SCIENCE_DOI);
  });

  it('adds notice enrichment when no candidates found and returns empty list', async () => {
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Extremely Rare Name XYZ' });
    const result = await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(result.candidates).toHaveLength(0);
    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('Extremely Rare Name XYZ');
  });

  it('sorts candidates: exact before partial', async () => {
    // "Jennifer Doudna Lopez" shares two words with "Jennifer Doudna": partial, not exact.
    const partialMatch = {
      orcidId: '0000-0002-1111-2222',
      givenNames: 'Jennifer Doudna',
      familyNames: 'Lopez',
      creditName: undefined,
      otherNames: [],
      emails: [],
      institutionNames: [],
    };
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 2,
      results: [partialMatch, doudnaResult], // partial first in API response
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna' });
    const result = await orcidResolveResearcher.handler(input, ctx);

    expect(result.candidates[0]!.orcidId).toBe('0000-0001-9522-8779'); // exact match first
    expect(result.candidates[0]!.nameMatchType).toBe('exact');
    expect(result.candidates[1]!.nameMatchType).toBe('partial');
  });

  it('phrase-quotes the full name in the primary Solr clause (#4)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna' });
    await orcidResolveResearcher.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    // Name must be phrase-quoted so Solr matches the full name, not individual tokens
    expect(callParams.q).toContain(
      '(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna"))',
    );
    expect(callParams.q).not.toContain('given-and-family-names:Jennifer Doudna');
  });

  it('phrase-quotes multi-word name in the primary Solr clause (#4)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Mary Ann Smith' });
    await orcidResolveResearcher.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe(
      '(given-and-family-names:"Mary Ann Smith"^4 OR (credit-name:"Mary Ann Smith" -given-and-family-names:"Mary Ann Smith"))',
    );
  });

  it('surfaces a service error as the query_failed contract, keeping the original as cause', async () => {
    const upstream = new Error('Connection refused');
    mockExpandedSearch.mockRejectedValueOnce(upstream);

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna' });
    const err = (await Promise.resolve(orcidResolveResearcher.handler(input, ctx)).catch(
      (e: unknown) => e,
    )) as McpError;

    expect(err).toBeInstanceOf(McpError);
    expect(err.data?.reason).toBe('query_failed');
    expect(err.cause).toBe(upstream);
  });

  it('passes refused client credentials through for the operator, not as query_failed', async () => {
    const refused = credentialsRefused(401, 'the configured client credentials');
    mockExpandedSearch.mockRejectedValueOnce(refused);

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna' });
    const err = await Promise.resolve(orcidResolveResearcher.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toBe(refused);
  });

  it('formats candidates with disambiguation signals', () => {
    const output = orcidResolveResearcher.output.parse({
      candidates: [
        {
          orcidId: '0000-0001-9522-8779',
          orcidUri: 'https://orcid.org/0000-0001-9522-8779',
          givenNames: 'Jennifer',
          familyNames: 'Doudna',
          otherNames: [],
          institutionNames: ['UC Berkeley'],
          nameMatchType: 'exact',
          institutionOverlap: true,
          anchorType: 'none',
        },
      ],
    });

    const blocks = orcidResolveResearcher.format!(output);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.type).toBe('text');
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('0000-0001-9522-8779');
    expect(text).toContain('https://orcid.org/0000-0001-9522-8779');
    expect(text).toContain('Jennifer Doudna');
    expect(text).toContain('exact');
    expect(text).toContain('Yes'); // institutionOverlap
    expect(text).toContain('none'); // anchorType
    expect(text).toContain('UC Berkeley');
  });

  it('formats result with no candidates', () => {
    const output = orcidResolveResearcher.output.parse({
      candidates: [],
    });

    const blocks = orcidResolveResearcher.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('No candidates found');
  });
});

describe('orcidResolveResearcher — count/query pairing (#15)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reports primaryQuery/primaryTotalFound equal to queryUsed/totalFound when no fallback runs', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 3, results: [doudnaResult] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna' });
    await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.relaxedQuery).toBeUndefined();
    expect(enrichment.queryUsed).toBe(enrichment.primaryQuery);
    expect(enrichment.totalFound).toBe(3);
    expect(enrichment.primaryTotalFound).toBe(3);
  });

  it('pairs queryUsed with totalFound from the final response after a drop-affiliation fallback', async () => {
    // Primary and relaxed (affiliation-constrained) find nothing; the name alone finds records.
    mockExpandedSearch
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockResolvedValueOnce({ numFound: 5, results: [doudnaResult] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      affiliation: 'University of California Berkeley',
    });
    await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    // queryUsed is the query that actually produced totalFound — the relaxed one, not the primary.
    expect(enrichment.queryUsed).not.toContain('affiliation-org-name:');
    expect(enrichment.queryUsed).toBe(enrichment.relaxedQuery);
    expect(enrichment.totalFound).toBe(5); // from the relaxed response, not the primary's 0

    // primary* fields preserve the constrained first attempt's audit trail.
    expect(enrichment.primaryQuery).toContain('affiliation-org-name:');
    expect(enrichment.primaryTotalFound).toBe(0);
  });

  it('keeps queryUsed/totalFound paired through every relaxed stage in sequence', async () => {
    // Stage 0 primary (name + doi + affiliation) → 0
    // Stage 1 relaxed name + doi + affiliation → 0
    // Stage 2 drop-affiliation (name + doi) → 0
    // Stage 3 relaxed name + doi → 0
    // Stage 4 other names (other-names + doi) → 0
    // Stage 5 anchor-only (doi) → 4
    for (let i = 0; i < 5; i++) {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
    }
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 4, results: [doudnaResult] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      affiliation: 'University of California Berkeley',
      doi: '10.1126/science.1225829',
    });
    await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    // Six upstream calls: primary and relaxed with the affiliation, both without it, other
    // names, anchor-only.
    expect(mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q))).toEqual([
      `(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna")) AND ${SCIENCE_DOI} AND affiliation-org-name:"University of California Berkeley"`,
      `${DOUDNA_RELAXED} AND ${SCIENCE_DOI} AND affiliation-org-name:"University of California Berkeley"`,
      `(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna")) AND ${SCIENCE_DOI}`,
      `${DOUDNA_RELAXED} AND ${SCIENCE_DOI}`,
      `other-names:"Jennifer Doudna" AND ${SCIENCE_DOI}`,
      SCIENCE_DOI,
    ]);

    // Effective query is the anchor-only stage that finally matched.
    expect(enrichment.queryUsed).toBe(SCIENCE_DOI);
    expect(enrichment.queryUsed).toBe(enrichment.relaxedQuery);
    expect(enrichment.totalFound).toBe(4); // from the anchor-only response

    // primaryQuery still describes the fully-constrained first attempt.
    expect(enrichment.primaryQuery).toContain('affiliation-org-name:');
    expect(enrichment.primaryQuery).toContain(SCIENCE_DOI);
    expect(enrichment.primaryTotalFound).toBe(0);
  });
});

describe('orcidResolveResearcher — dual DOI+PMID anchor fallback (#19, #88)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('recovers via the PMID anchor when a wrong DOI zeroes the combined query', async () => {
    // Stage 0 combined (name AND doi AND pmid) → 0 because the DOI is wrong.
    // Stage 1 relaxed name AND doi AND pmid → 0.
    // Stage 2 other names (other-names AND doi AND pmid) → 0.
    // Stage 3 single-anchor name union + DOI → 0.
    // Stage 4 single-anchor name union + PMID → 0 (falls through to anchor-only).
    // Stage 5 anchor-only DOI → 0 (still the wrong DOI).
    // Stage 6 anchor-only PMID → 1 (the valid PMID) — must NOT be discarded.
    for (let i = 0; i < 6; i++) {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
    }
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      doi: '10.0000/not-real',
      pmid: '41961593',
      rows: 3,
    });
    const result = await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    // Seven upstream calls: combined primary, relaxed, other names, name+DOI, name+PMID,
    // DOI-only, PMID-only.
    expect(mockExpandedSearch).toHaveBeenCalledTimes(7);
    // The valid PMID anchor produced the candidate and is reported as the anchor used.
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]!.anchorType).toBe('pmid');
    expect(enrichment.queryUsed).toBe(pmidClause('41961593'));
    expect(enrichment.relaxedQuery).toBe(pmidClause('41961593'));
  });

  it('prefers the DOI anchor and never tries PMID-only when DOI-only matches', async () => {
    // Stage 0 combined (name AND doi AND pmid) → 0 because the PMID is wrong.
    // Stage 1 relaxed name AND doi AND pmid → 0.
    // Stage 2 other names (other-names AND doi AND pmid) → 0.
    // Stage 3 single-anchor name union + DOI → 0.
    // Stage 4 single-anchor name union + PMID → 0.
    // Stage 5 anchor-only DOI → matches, so the PMID-only clause is never queried.
    for (let i = 0; i < 5; i++) {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
    }
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 2, results: [doudnaResult] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      doi: '10.1126/science.1225829',
      pmid: '00000000',
    });
    const result = await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(mockExpandedSearch).toHaveBeenCalledTimes(6); // combined, relaxed, other names, name+DOI, name+PMID, DOI-only (PMID-only skipped)
    expect(result.candidates[0]!.anchorType).toBe('doi');
    expect(enrichment.relaxedQuery).toBe(SCIENCE_DOI);
  });

  it('names both DOI and PMID in the empty-result notice when neither anchor finds anything (#88)', async () => {
    // Every stage is empty, the PMID-only one last: no anchor answered, so the notice names
    // both supplied anchors rather than only DOI.
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });
    const notice =
      'No ORCID records found matching "Jennifer Doudna" with the provided DOI and PMID anchors. Verify the DOI and PMID are correct or try without the anchors using orcid_search_researchers.';

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Doudna',
      doi: '10.0000/not-real',
      pmid: '00000000',
    });
    const text = result.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

    // Combined primary, relaxed, other names, name+DOI, name+PMID, DOI-only, PMID-only.
    expect(mockExpandedSearch).toHaveBeenCalledTimes(7);
    expect(result.structuredContent).toMatchObject({
      candidates: [],
      relaxedQuery: pmidClause('00000000'),
      notice,
    });
    expect(text.split('\n').filter((line) => line.startsWith('> '))).toEqual([`> ${notice}`]);
  });
});

describe('orcidResolveResearcher — spelling variants that would exceed ORCID request size (#117)', () => {
  /** The longest search URL the server sends with variants (ORCID refused 7,700 characters from Node). */
  const LIMIT = 7_600;
  /** The expanded-search URL every resolver stage sends for `q` with the default 5 rows. */
  const urlLength = (q: string) =>
    `https://pub.orcid.org/v3.0/expanded-search/?${new URLSearchParams({ q, rows: '5' })}`.length;
  const curly = (value: string) => value.replaceAll("'", '’');
  const both = (value: string) => `("${value}" OR "${curly(value)}")`;
  const DOUDNA_PHRASE =
    '(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna"))';
  const affiliationOf = (length: number) => `King's ${'a'.repeat(length)}`;
  const spelledPrimary = (affiliation: string) =>
    `${DOUDNA_PHRASE} AND affiliation-org-name:${both(affiliation)}`;
  /** The longest affiliation whose primary query still fits with both spellings. */
  let fits = 0;
  while (urlLength(spelledPrimary(affiliationOf(fits + 1))) <= LIMIT) fits++;
  const TYPED =
    'matched only as typed, without accent, apostrophe, or other spelling variants, because adding them would make the request longer than ORCID accepts.';
  const noticeLines = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    result.content
      .flatMap((b) => (b.type === 'text' ? b.text.split('\n') : []))
      .filter((line) => line.startsWith('> '));

  it('searches every spelling an affiliation gives when its request still fits', async () => {
    const affiliation = affiliationOf(fits);
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Doudna',
      affiliation,
    });

    expect(mockExpandedSearch.mock.calls[0]![0].q).toBe(spelledPrimary(affiliation));
    expect(result.structuredContent).toMatchObject({
      queryUsed: spelledPrimary(affiliation),
    });
    // The accented spellings (#130) are what no longer fits.
    expect((result.structuredContent as { notice?: string }).notice).toBe(
      'Credit names and the affiliation matched as typed, without accents, and with either apostrophe, but in no other spelling, because adding the rest would make the request longer than ORCID accepts: shorten the longest value so every spelling fits, or type any missing accents.',
    );
  });

  it('searches one character more only as typed and says so', async () => {
    const affiliation = affiliationOf(fits + 1);
    const typed = `${DOUDNA_PHRASE} AND affiliation-org-name:"${affiliation}"`;
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Doudna',
      affiliation,
    });

    expect(mockExpandedSearch.mock.calls[0]![0].q).toBe(typed);
    const notice = `Credit names and the affiliation ${TYPED}`;
    expect(result.structuredContent).toMatchObject({
      queryUsed: typed,
      primaryQuery: typed,
      notice,
    });
    expect(noticeLines(result)).toEqual([`> ${notice}`]);
  });

  it('decides each stage on its own: a later stage that fits keeps every spelling, and the notice names what the earlier ones left out (#135)', async () => {
    const affiliation = affiliationOf(fits + 1);
    mockExpandedSearch
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Doudna',
      affiliation,
    });

    // Both stages that carry the affiliation are narrowed; the exact name alone fits.
    expect(mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q))).toEqual([
      `${DOUDNA_PHRASE} AND affiliation-org-name:"${affiliation}"`,
      `${DOUDNA_RELAXED} AND affiliation-org-name:"${affiliation}"`,
      DOUDNA_PHRASE,
      DOUDNA_RELAXED,
    ]);
    const notice = `In earlier searches that found nothing, credit names and the affiliation ${TYPED}`;
    expect(result.structuredContent).toMatchObject({ queryUsed: DOUDNA_PHRASE, notice });
    expect(noticeLines(result)).toEqual([`> ${notice}`]);
  });

  it('names a value the answering search also narrowed once, in its own part (#135)', async () => {
    const affiliation = affiliationOf(fits + 1);
    const relaxedThere = `${DOUDNA_RELAXED} AND affiliation-org-name:"${affiliation}"`;
    mockExpandedSearch
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Doudna',
      affiliation,
    });

    expect(mockExpandedSearch.mock.calls.map(([params]) => params.q)).toEqual([
      `${DOUDNA_PHRASE} AND affiliation-org-name:"${affiliation}"`,
      relaxedThere,
    ]);
    const notice = `Credit names and the affiliation ${TYPED}`;
    expect(result.structuredContent).toMatchObject({ queryUsed: relaxedThere, notice });
  });

  it('narrows a dual-anchor name union that would not fit to the name as typed, and says so', async () => {
    const pmid = pmidClause('22745249');
    const apos = (value: string) => value.replaceAll("'", '\\&apos;');
    const fullOf = (name: string, suffix = '') =>
      `given-and-family-names:("${name}"${suffix} OR "${apos(name)}"${suffix})`;
    const creditOf = (name: string, suffix = '') =>
      `credit-name:("${name}"${suffix} OR "${curly(name)}"${suffix} OR "${apos(name)}"${suffix})`;
    const phraseOf = (name: string) =>
      `(${fullOf(name)}^4 OR (${creditOf(name)} -${fullOf(name)}))`;
    const relaxedOf = (name: string) =>
      `(${fullOf(name, '~2')}^4 OR (${creditOf(name, '~2')} -${fullOf(name, '~2')}))`;
    const otherOf = (name: string) =>
      `other-names:("${name}" OR "${curly(name)}" OR "${apos(name)}")`;
    const spelledUnion = (name: string) =>
      `(${phraseOf(name)} OR ${relaxedOf(name)} OR ${otherOf(name)}) AND ${SCIENCE_DOI}`;
    // The shortest name whose union with the DOI no longer fits.
    let length = 1;
    while (urlLength(spelledUnion(`O'Brien ${'a'.repeat(length)}`)) <= LIMIT) length++;
    const name = `O'Brien ${'a'.repeat(length)}`;
    const primary = `${phraseOf(name)} AND ${SCIENCE_DOI} AND ${pmid}`;
    const relaxedStage = `${relaxedOf(name)} AND ${SCIENCE_DOI} AND ${pmid}`;
    const otherNamesStage = `${otherOf(name)} AND ${SCIENCE_DOI} AND ${pmid}`;
    expect(urlLength(relaxedStage)).toBeLessThanOrEqual(LIMIT);
    // The DOI as typed, without the escaped spellings of its slash (#121).
    const typedDoi = String.raw`doi-self:/${DOI_PREFIX}10\.1126\/[sS][cC][iI][eE][nN][cC][eE]\.1225829[.,]*/`;
    const typedUnion = `((given-and-family-names:"${name}"^4 OR (credit-name:"${name}" -given-and-family-names:"${name}")) OR (given-and-family-names:"${name}"~2^4 OR (credit-name:"${name}"~2 -given-and-family-names:"${name}"~2)) OR other-names:"${name}") AND ${typedDoi}`;
    mockExpandedSearch
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });

    const result = await runToolContract(orcidResolveResearcher, {
      name,
      doi: '10.1126/science.1225829',
      pmid: '22745249',
    });

    expect(mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q))).toEqual([
      primary,
      relaxedStage,
      otherNamesStage,
      typedUnion,
    ]);
    const notice = `Credit names and other names matched only as typed, without accent, apostrophe, or other spelling variants, and the DOI only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts. No record matched "${name}" with both DOI 10.1126/science.1225829 and PMID 22745249; these candidates matched the name with the DOI anchor.`;
    expect(result.structuredContent).toMatchObject({
      queryUsed: typedUnion,
      notice,
    });
    expect(noticeLines(result)).toEqual([`> ${notice}`]);
  });

  it('sends a value too long even as typed in that one spelling, and fails with query_failed', async () => {
    const affiliation = affiliationOf(LIMIT);
    mockExpandedSearch.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.InvalidParams, 'ORCID returned 400'),
    );

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Doudna',
      affiliation,
    });

    expect(mockExpandedSearch.mock.calls[0]![0].q).toBe(
      `${DOUDNA_PHRASE} AND affiliation-org-name:"${affiliation}"`,
    );
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { data: { reason: 'query_failed' } } });
  });

  describe('a DOI anchor whose punctuation spellings would not fit (#121)', () => {
    /** A 158-character DOI of `<` characters, the punctuation ORCID stores in the most spellings. */
    const LONG_DOI = `10.1000/${'<'.repeat(150)}`;
    /** The typed clause for it: every character as itself. ORCID answers it. */
    const TYPED_DOI = String.raw`doi-self:/${DOI_PREFIX}10\.1000\/${String.raw`\<`.repeat(150)}[.,]*/`;
    const DOI_PUNCTUATION =
      'only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts.';
    const martinJinek = { ...doudnaResult, givenNames: 'Martin', familyNames: 'Jinek' };

    /** ORCID refuses a request longer than it accepts; `answer` serves the rest. */
    function serveUpToLimit(answer: (q: string) => { numFound: number; results: unknown[] }) {
      mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) => {
        if (urlLength(q) > LIMIT) {
          throw new McpError(JsonRpcErrorCode.InvalidParams, 'ORCID returned HTTP 400.');
        }
        return answer(q);
      });
    }

    it.each([
      [
        'Jennifer Doudna',
        DOUDNA_PHRASE,
        `Credit names matched only as typed, without accent, apostrophe, or other spelling variants, and the DOI ${DOI_PUNCTUATION}`,
      ],
      [
        '山中 伸弥',
        '(given-and-family-names:"山中 伸弥"^4 OR (credit-name:"山中 伸弥" -given-and-family-names:"山中 伸弥") OR (family-name:"山中" AND given-names:"伸弥"))',
        `The DOI matched ${DOI_PUNCTUATION}`,
      ],
      [
        "O'Brien",
        `(given-and-family-names:"O'Brien" OR credit-name:"O'Brien")`,
        `Credit names matched only as typed, without accent, apostrophe, or other spelling variants, and the DOI ${DOI_PUNCTUATION}`,
      ],
    ])(
      'sends %j with the typed DOI clause instead of failing, and says so',
      async (name, phrase, notice) => {
        serveUpToLimit(() => ({ numFound: 1, results: [doudnaResult] }));

        const result = await runToolContract(orcidResolveResearcher, {
          name,
          doi: LONG_DOI,
          rows: 1,
        });

        expect(result.isError).toBeFalsy();
        expect(mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q))).toEqual([
          `${phrase} AND ${TYPED_DOI}`,
        ]);
        expect(result.structuredContent).toMatchObject({
          queryUsed: `${phrase} AND ${TYPED_DOI}`,
        });
        expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
        expect(noticeLines(result)).toEqual([`> ${notice}`]);
      },
    );

    it('narrows the DOI-only stage the same way', async () => {
      serveUpToLimit((q) =>
        q === TYPED_DOI ? { numFound: 1, results: [martinJinek] } : { numFound: 0, results: [] },
      );

      const result = await runToolContract(orcidResolveResearcher, {
        name: 'Jennifer Doudna',
        doi: LONG_DOI,
      });

      expect(result.isError).toBeFalsy();
      expect(mockExpandedSearch.mock.calls.at(-1)![0].q).toBe(TYPED_DOI);
      // The name stages narrowed the DOI too; it is named once, in the DOI-only stage's part (#135).
      expect(result.structuredContent).toMatchObject({
        queryUsed: TYPED_DOI,
        notice: `The DOI matched ${DOI_PUNCTUATION} In earlier searches that found nothing, credit names and other names ${TYPED} No record matched "Jennifer Doudna" with DOI ${LONG_DOI}; these candidates were found by the DOI alone.`,
      });
    });

    it('names the DOI that only earlier searches narrowed when the PMID name search answers (#135)', async () => {
      serveUpToLimit((q) =>
        q.includes('pmid-self:') && !q.includes('doi-self:')
          ? { numFound: 1, results: [doudnaResult] }
          : { numFound: 0, results: [] },
      );

      const result = await runToolContract(orcidResolveResearcher, {
        name: 'Jennifer Doudna',
        doi: LONG_DOI,
        pmid: '22745249',
      });

      // The three name stages and the DOI name search, all with the typed DOI (and bare PMID in
      // the combined stages), then the PMID name search in full.
      const queries = mockExpandedSearch.mock.calls.map(([params]) => params.q as string);
      expect(queries.map((q) => q.includes(TYPED_DOI))).toEqual([true, true, true, true, false]);
      expect(queries.slice(0, 3).every((q) => q.includes('pmid-self:"22745249"'))).toBe(true);
      expect(queries.at(-1)).toContain(pmidClause('22745249'));
      expect(everySpelling(queries.at(-1)!)).toBeDefined();
      const notice = `In earlier searches that found nothing, credit names and other names matched only as typed, without accent, apostrophe, or other spelling variants, the DOI only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), and the PMID only as a bare number, without label, URL, or space variants, because adding those spellings and variants would make the request longer than ORCID accepts. No record matched "Jennifer Doudna" with both DOI ${LONG_DOI} and PMID 22745249; these candidates matched the name with the PMID anchor.`;
      expect(result.structuredContent).toMatchObject({
        queryUsed: spelledOut(queries.at(-1)!),
        notice,
      });
      expect(noticeLines(result)).toEqual([`> ${notice}`]);
    });

    it('keeps every spelling of a punctuation-heavy DOI whose request fits', async () => {
      const sici = String.raw`doi-self:/${DOI_PREFIX}10\.1002${DOI_SLASH}(\(|\%28)[sS][iI][cC][iI](\)|\%29)1099\-0844(\(|\%28)199912(\)|\%29)17(\:|\%3[aA])4(\<|\%3[cC]|\&(amp\;)*(lt|\#60)\;)290(\:|\%3[aA])(\:|\%3[aA])[aA][iI][dD]\-[cC][bB][fF]849(\>|\%3[eE]|\&(amp\;)*(gt|\#62)\;)3\.0\.[cC][oO](\;|\%3[bB])2\-[pP][.,]*/`;
      serveUpToLimit(() => ({ numFound: 1, results: [doudnaResult] }));

      const result = await runToolContract(orcidResolveResearcher, {
        name: 'Jennifer Doudna',
        doi: '10.1002/(SICI)1099-0844(199912)17:4<290::AID-CBF849>3.0.CO;2-P',
      });

      expect(spelledOut(mockExpandedSearch.mock.calls[0]![0].q)).toBe(
        `${DOUDNA_PHRASE} AND ${sici}`,
      );
      expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
    });
  });
});

describe('orcidResolveResearcher — spellings a record holds that the value does not type (#130, #127)', () => {
  const empty = { numFound: 0, results: [] };
  const sent = () => mockExpandedSearch.mock.calls.map(([params]) => params.q as string);

  /** Run the tool with every stage but the last finding nothing, and return the queries sent. */
  async function stages(input: {
    name: string;
    affiliation?: string;
    doi?: string;
    pmid?: string;
  }) {
    mockExpandedSearch.mockResolvedValue(empty);
    const result = await runToolContract(orcidResolveResearcher, input);
    expect(result.isError).toBeFalsy();
    return sent();
  }

  it('searches the affiliation, credit names, and other names in their accented spellings', async () => {
    const queries = await stages({ name: 'Jose Garcia', affiliation: 'Universite Laval' });
    const [primary, relaxedThere, exact, relaxed, otherNames] = queries as [
      string,
      string,
      string,
      string,
      string,
    ];

    expect(queries).toHaveLength(5);
    expect(spelledOut(primary)).toBe(
      '(given-and-family-names:"Jose Garcia"^4 OR (credit-name:"Jose Garcia" -given-and-family-names:"Jose Garcia")) AND affiliation-org-name:"Universite Laval"',
    );
    for (const q of [primary, relaxedThere]) {
      expect(reachesWords(q, 'affiliation-org-name', 'université', 'laval')).toBe(true);
    }
    for (const q of [primary, relaxedThere, exact, relaxed]) {
      expect(reachesWords(q, 'credit-name', 'josé', 'garcía')).toBe(true);
      expect(q).not.toContain('complexphrase inOrder=true}given-and-family-names');
    }
    // Only a relaxed phrase matches two words in the other order.
    expect(reachesWords(exact, 'credit-name', 'garcía', 'josé')).toBe(false);
    expect(reachesWords(relaxed, 'credit-name', 'garcía', 'josé')).toBe(true);
    expect(spelledOut(otherNames)).toBe('other-names:"Jose Garcia"');
    expect(reachesWords(otherNames, 'other-names', 'josé', 'garcía')).toBe(true);
  });

  it('keeps every phrase with a slop ahead of the embedded clauses, which would drop the slop', async () => {
    const [relaxed] = (await stages({ name: 'Jose Garcia' })).slice(1);

    expect(relaxed).toContain('"Jose Garcia"~2');
    expect(relaxed!.lastIndexOf('"Jose Garcia"~2')).toBeLessThan(relaxed!.indexOf('_query_:'));
  });

  it('scores an added record below every other, and an added credit name below an added full name', async () => {
    const [primary] = await stages({ name: 'Jose Garcia', affiliation: 'Universite Laval' });
    const full = 'given-and-family-names:"Jose Garcia"';
    const every = everySpelling(primary!) ?? '';

    expect(everyWeight(primary!)).toBe('^0.0001');
    // The full name keeps its score; a credit name counts a constant 0.1, only without one.
    expect(every.startsWith(`(${full}^4 OR (-${full} _query_:`)).toBe(true);
    expect(every).toContain('^=0.1)) AND ');
    // The affiliation adds no score, so it cannot lift a credit name over a full name.
    expect(every.endsWith('^=0')).toBe(true);
  });

  it.each([
    ['J. Muller', 'credit-name:J*', 'given-and-family-names:("Muller" AND J*)'],
    ['Muller', undefined, 'given-and-family-names:"Muller"'],
  ])('matches the credit name of %j in its accented spellings', async (name, prefix, full) => {
    const queries = await stages({ name });
    const q = queries.find((query) => spelledOut(query).startsWith(`(${full} OR `)) ?? '';
    const every = everySpelling(q) ?? '';

    expect(reachesWords(every, 'credit-name', 'müller')).toBe(true);
    expect(every.startsWith(`(${full} OR (-${full} `)).toBe(true);
    if (prefix) expect(every).toContain(` AND ${prefix})^=0.1`);
  });

  it('adds the accented spellings to the dual-anchor name union, every anchor in both halves', async () => {
    const queries = await stages({
      name: 'Jose Garcia',
      doi: '10.1126/science.1225829',
      pmid: '22745249',
    });
    const pmid = pmidClause('22745249');
    const union = queries.find(
      (q) => everySpelling(q)?.endsWith(`AND ${pmid}`) && !q.includes('doi-self'),
    );

    expect(union).toBeDefined();
    expect(spelledOut(union!).endsWith(`AND ${pmid}`)).toBe(true);
    expect(reachesWords(union!, 'credit-name', 'josé', 'garcía')).toBe(true);
    expect(reachesWords(union!, 'other-names', 'josé', 'garcía')).toBe(true);
  });

  it('adds nothing for a name in another script', async () => {
    for (const q of await stages({ name: '山中 伸弥' })) expect(everySpelling(q)).toBeUndefined();
  });

  it('searches the affiliation, and nothing else, as a record holds it with character references', async () => {
    const queries = await stages({ name: "Ann O'Neil", affiliation: 'Northwest A & F University' });

    expect(everySpelling(queries[0]!)).toContain(
      'affiliation-org-name:("Northwest A \\&amp; F University")',
    );
    expect(queries.join(' ')).not.toContain('#39;');
  });

  it('leaves out only the accented spellings when they alone do not fit, and says so', async () => {
    const affiliation = 'e'.repeat(120);
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...doudnaResult, givenNames: 'Ann', familyNames: "O'Neil" }],
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: "Ann O'Neil",
      rows: 1,
      affiliation,
    });

    const phrase = String.raw`given-and-family-names:("Ann O'Neil" OR "Ann O\&apos;Neil")`;
    expect(sent()).toEqual([
      `(${phrase}^4 OR (credit-name:("Ann O'Neil" OR "Ann O’Neil" OR "Ann O\\&apos;Neil") -${phrase})) AND affiliation-org-name:"${affiliation}"`,
    ]);
    const notice =
      'Credit names and the affiliation matched as typed, without accents, and with either apostrophe, but in no other spelling, because adding the rest would make the request longer than ORCID accepts: shorten the longest value so every spelling fits, or type any missing accents.';
    expect(result.structuredContent).toMatchObject({ queryUsed: sent()[0], notice });
    expect(result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')).toContain(
      `> ${notice}`,
    );
  });

  it('grades a combining accent and an accented institution as their plain letters', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [
        {
          ...doudnaResult,
          givenNames: 'Mehmet',
          familyNames: 'Yi\u0307lmaz',
          institutionNames: ['Bursa Uludağ Üni\u0307versi\u0307tesi\u0307'],
        },
      ],
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Mehmet Yilmaz',
      affiliation: 'Bursa Uludag Universitesi',
    });

    expect(result.structuredContent).toMatchObject({
      candidates: [{ nameMatchType: 'exact', institutionOverlap: true }],
    });
  });

  it('searches &apos; for apostrophe names and grades decoded O&apos;Donnell exact (#145)', async () => {
    mockExpandedSearch.mockResolvedValueOnce(
      normalizeExpandedSearch({
        'expanded-result': [
          {
            'orcid-id': '0000-0002-0003-5495',
            'given-names': 'Emmylu',
            'family-names': 'O&apos;Donnell',
            'institution-name': [],
          },
        ],
        'num-found': 1,
      }),
    );

    const result = await runToolContract(orcidResolveResearcher, { name: "Emmylu O'Donnell" });
    const [q = ''] = sent();
    expect(spelledOut(q)).toContain(String.raw`"Emmylu O\&apos;Donnell"`);
    expect(result.structuredContent).toMatchObject({
      candidates: [
        {
          orcidId: '0000-0002-0003-5495',
          givenNames: 'Emmylu',
          familyNames: "O'Donnell",
          nameMatchType: 'exact',
        },
      ],
    });
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain("**Family Names:** O'Donnell");
    expect(text).toContain('**Name Match:** exact');
  });

  it('gives dual length/accent recovery guidance for already-accented long affiliations (#137)', async () => {
    const aff =
      'Universidad Nacional de Educación a Distancia Facultad de Ciencias Económicas y Empresariales Departamento de Administración';
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Maria Garcia',
      affiliation: aff,
    });
    const expectedNotice =
      'Credit names and the affiliation matched as typed, without accents, and with either apostrophe, but in no other spelling, because adding the rest would make the request longer than ORCID accepts: shorten the longest value so every spelling fits, or type any missing accents.';
    expect((result.structuredContent as { notice?: string }).notice).toBe(expectedNotice);
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain(`> ${expectedNotice}`);
  });
});

describe('orcidResolveResearcher — spellings an earlier search left out (#135)', () => {
  const empty = { numFound: 0, results: [] };
  const sent = () => mockExpandedSearch.mock.calls.map(([params]) => params.q as string);
  /** Which spellings each search sent: every one, the typed and apostrophe ones, or as typed. */
  const forms = () =>
    sent()
      .map((q) => (everySpelling(q) ? 'every' : q.includes('’') ? 'spelled' : 'typed'))
      .join(', ');
  /** Whether each search also sent every spelling; a value with no apostrophe has no other form. */
  const everySent = () => sent().map((q) => everySpelling(q) !== undefined);
  const noticeOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    (result.structuredContent as { notice?: string }).notice;
  const noticeLines = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    result.content
      .flatMap((b) => (b.type === 'text' ? b.text.split('\n') : []))
      .filter((line) => line.startsWith('> '));
  const ACCENTS =
    'matched as typed, without accents, and with either apostrophe, but in no other spelling, because adding the rest would make the request longer than ORCID accepts: shorten the longest value so every spelling fits, or type any missing accents.';
  const TYPED =
    'matched only as typed, without accent, apostrophe, or other spelling variants, because adding them would make the request longer than ORCID accepts.';
  const DISTANCIA =
    'Universidad Nacional de Educacion a Distancia Facultad de Ciencias Economicas y Empresariales Departamento de Administracion';
  const BIOMEDICAS =
    'Universidad Nacional Autonoma de Mexico Instituto de Investigaciones Biomedicas';
  const maria = (i: number) => ({
    ...doudnaResult,
    orcidId: `0000-0003-3980-850${i}`,
    givenNames: 'Maria',
    familyNames: 'Garcia',
    institutionNames: [],
  });

  it('names the values both affiliation searches left the accents out of when the exact name answers', async () => {
    expect(DISTANCIA).toHaveLength(124);
    mockExpandedSearch
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({ numFound: 1, results: [maria(1)] });
    mockExpandedSearch.mockResolvedValueOnce(empty);

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Maria Garcia',
      affiliation: DISTANCIA,
    });

    expect(everySent()).toEqual([false, false, true, true]);
    const notice = `In earlier searches that found nothing, credit names and the affiliation ${ACCENTS}`;
    expect(result.structuredContent).toMatchObject({ queryUsed: spelledOut(sent()[2]!), notice });
    expect(noticeLines(result)).toEqual([`> ${notice}`]);
  });

  it('names them for the one search that left them out: the relaxed name at a 79-character affiliation', async () => {
    expect(BIOMEDICAS).toHaveLength(79);
    mockExpandedSearch
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({ numFound: 1, results: [maria(1)] });
    mockExpandedSearch.mockResolvedValueOnce(empty);

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Maria Garcia',
      affiliation: BIOMEDICAS,
    });

    expect(everySent()).toEqual([true, false, true, true]);
    expect(noticeOf(result)).toBe(
      `In an earlier search that found nothing, credit names and the affiliation ${ACCENTS}`,
    );
  });

  it('follows the same rule with no candidates', async () => {
    mockExpandedSearch.mockResolvedValue(empty);

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Maria Qzxgarcia',
      affiliation: DISTANCIA,
    });

    expect(everySent()).toEqual([false, false, true, true, true]);
    const notice = `In earlier searches that found nothing, credit names and the affiliation ${ACCENTS} No ORCID records found matching "Maria Qzxgarcia". Try a different spelling or use orcid_search_researchers with a broader query.`;
    expect(result.structuredContent).toMatchObject({
      candidates: [],
      queryUsed: 'other-names:"Maria Qzxgarcia"',
      notice,
    });
    expect(noticeLines(result)).toEqual([`> ${notice}`]);
  });

  it("keeps 0.4.6's notice when every search fits", async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 8,
      results: [1, 2, 3, 4, 5].map(maria),
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Maria Garcia',
      affiliation: 'Universidad Nacional Autonoma de Mexico',
    });

    expect(everySent()).toEqual([true]);
    expect(noticeOf(result)).toBe(
      'The ranking covers 5 of 8 matching records. Call again with rows: 8 to rank all of them.',
    );
  });

  describe('a value earlier searches sent in different forms', () => {
    /** Every search finds nothing until the first and last words, sent without the affiliation. */
    async function run(middleWords: number, affiliationLength: number) {
      mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
        q.includes('"Ana Lopez"~2') && !q.includes('affiliation-org-name')
          ? { numFound: 1, results: [doudnaResult] }
          : empty,
      );
      return runToolContract(orcidResolveResearcher, {
        name: `Ana O'Shea${' Quinby'.repeat(middleWords)} Lopez`,
        affiliation: `King's ${'e'.repeat(affiliationLength)}`,
      });
    }

    it('names it in the narrowest one, counting only the searches that sent it so', async () => {
      const result = await run(20, 3071);

      expect(forms()).toBe('spelled, typed, spelled, spelled, spelled, every');
      expect(noticeOf(result)).toBe(
        `In an earlier search that found nothing, credit names and the affiliation ${TYPED} In an earlier search that found nothing, other names ${ACCENTS}`,
      );
    });

    it('gives each form its own part, each value once', async () => {
      const result = await run(16, 3450);

      expect(forms()).toBe('typed, typed, spelled, spelled, spelled, every');
      const notice = `In earlier searches that found nothing, credit names and the affiliation ${TYPED} In an earlier search that found nothing, other names ${ACCENTS}`;
      expect(noticeOf(result)).toBe(notice);
      expect(noticeLines(result)).toEqual([`> ${notice}`]);
    });
  });
});

describe('orcidResolveResearcher — blank name is rejected at the schema (#34)', () => {
  it.each([
    ['empty', ''],
    ['spaces', '   '],
    ['a tab', '\t'],
  ])(
    'rejects a %s name with invalid_arguments and an actionable recovery hint',
    async (_, name) => {
      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(result.isError).toBe(true);
      const error = (
        result.structuredContent as {
          error: { code: number; data: { reason: string; recovery: { hint: string } } };
        }
      ).error;
      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error.data.reason).toBe('invalid_arguments');
      expect(error.data.recovery.hint).toMatch(/author name/i);
      expect(mockExpandedSearch).not.toHaveBeenCalled();
    },
  );

  it('accepts a name that is non-blank after trimming', () => {
    expect(orcidResolveResearcher.input.parse({ name: ' Doudna ' }).name).toBe(' Doudna ');
  });
});

describe('orcidResolveResearcher — DOI/PMID URL anchors (#44, #84)', () => {
  async function primaryQuery(raw: Record<string, unknown>): Promise<string> {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(orcidResolveResearcher.input.parse(raw), ctx);
    return getEnrichment(ctx).primaryQuery as string;
  }

  it.each([
    'https://doi.org/10.1126/science.1225829',
    'https://dx.doi.org/10.1126/science.1225829',
    'doi:10.1126/science.1225829',
    'Doi:10.1126/science.1225829',
    '10.1126/SCIENCE.1225829',
  ])('anchors %s exactly like the bare DOI', async (doi) => {
    expect(await primaryQuery({ name: 'Jennifer Doudna', doi })).toBe(
      `(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna")) AND ${SCIENCE_DOI}`,
    );
  });

  it('resolves the named researcher from the primary query whatever case the DOI is given in', async () => {
    const jamesBeilstenEdmands = {
      ...doudnaResult,
      orcidId: '0000-0003-1565-5328',
      givenNames: 'James',
      familyNames: 'Beilsten-Edmands',
      institutionNames: [],
    };
    const primary = String.raw`(given-and-family-names:("James Beilsten\-Edmands"^16 OR "James BeilstenEdmands"^4) OR (credit-name:("James Beilsten\-Edmands" OR "James BeilstenEdmands"^0.25) -given-and-family-names:("James Beilsten\-Edmands" OR "James BeilstenEdmands"))) AND doi-self:/${DOI_PREFIX}10\.1088${DOI_SLASH}1361\-648[xX]${DOI_SLASH}[aA][aA][bB]193[.,]*/`;
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) => {
      if (spelledOut(q) !== primary) throw new Error(`unmocked query: ${q}`);
      return { numFound: 1, results: [jamesBeilstenEdmands] };
    });

    for (const doi of [
      '10.1088/1361-648X/aab193',
      '10.1088/1361-648x/aab193',
      '10.1088/1361-648X/aab193.',
      '10.1088/1361-648x/aab193., ',
    ]) {
      mockExpandedSearch.mockClear();
      const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
      const result = await orcidResolveResearcher.handler(
        orcidResolveResearcher.input.parse({ name: 'James Beilsten-Edmands', doi, rows: 1 }),
        ctx,
      );

      expect(mockExpandedSearch).toHaveBeenCalledTimes(1);
      expect(result.candidates.map((c) => [c.orcidId, c.nameMatchType, c.anchorType])).toEqual([
        ['0000-0003-1565-5328', 'exact', 'doi'],
      ]);
      expect(getEnrichment(ctx).queryUsed).toBe(primary);
    }
  });

  it.each([
    'https://pubmed.ncbi.nlm.nih.gov/22745249/',
    'https://www.ncbi.nlm.nih.gov/pubmed/22745249',
    'https://pubmed.ncbi.nlm.nih.gov/22745249/?from_single_result=22745249',
    'PMID: 22745249',
    'PMID 22745249',
    'PubMed: 22745249',
    'PubMed ID: 22745249',
    'PubMed-ID: 22745249',
    'PubMed PMID: 22745249',
    '22745249.',
  ])('anchors %s exactly like the bare PMID', async (pmid) => {
    expect(await primaryQuery({ name: 'Jennifer Doudna', pmid })).toBe(
      `(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna")) AND ${pmidClause('22745249')}`,
    );
  });

  it('keeps a valid PMID anchor inside its own regex clause (#47, #156)', async () => {
    expect(await primaryQuery({ name: 'Jennifer Doudna', pmid: '22745249' })).toBe(
      `(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna")) AND ${pmidClause('22745249')}`,
    );
  });

  it('treats a genuinely blank DOI as no anchor rather than an empty clause', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [doudnaResult] });
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna', doi: ' \t ' }),
      ctx,
    );

    expect(getEnrichment(ctx).primaryQuery).toBe(
      '(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna"))',
    );
    expect(result.candidates[0]!.anchorType).toBe('none');
  });
});
