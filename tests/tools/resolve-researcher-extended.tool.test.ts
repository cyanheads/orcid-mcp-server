/**
 * @fileoverview Extended coverage for orcidResolveResearcher: pmid anchor, credit name
 * matching, other-name matching, institution overlap matching, error contract, edge cases.
 * @module tests/tools/resolve-researcher-extended.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import type { ExpandedSearchResult } from '@/services/orcid/types.js';
import { spelledOut } from '../helpers/search-query.js';

const mockExpandedSearch = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', () => ({
  getOrcidService: () => ({ expandedSearch: mockExpandedSearch }),
  normalizeOrcidId: (id: string) => id.replace(/^https?:\/\/orcid\.org\//, '').trim(),
}));

// An unrouted search fails loudly; each test layers the responses it expects.
beforeEach(() => {
  mockExpandedSearch.mockReset();
  mockExpandedSearch.mockRejectedValue(new Error('unmocked fetch'));
});

/** The `doi-self` regex clause for 10.1126/science.1225829, in any letter case (#84, #157). */
const SCIENCE_DOI = String.raw`doi-self:/(([hH][tT][tT][pP][sS]?\:\/\/)?([dD][xX]\.|[wW][wW][wW]\.)?[dD][oO][iI]\.[oO][rR][gG]\/|[dD][oO][iI]\:)?10\.1126(\/|\%2[fF])[sS][cC][iI][eE][nN][cC][eE]\.1225829[.,]*/`;
/** The `pmid-self` regex clause for a bare numeric PMID (#156). */
const pmidClause = (digits: string) =>
  String.raw`pmid-self:/ *(([pP][uU][bB][mM][eE][dD] )?[pP][mM][iI][dD]\:? *|[pP][uU][bB][mM][eE][dD]([ \-]?[iI][dD])?\:? *|(https?\:\/\/)?((www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/))?${digits}[ .\/]*/`;

const baseCandidate = {
  orcidId: '0000-0001-9522-8779',
  givenNames: 'Jennifer',
  familyNames: 'Doudna',
  creditName: undefined,
  otherNames: [],
  emails: [],
  institutionNames: ['UC Berkeley', 'Innovative Genomics Institute'],
};

describe('orcidResolveResearcher — pmid anchor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sets anchorType to pmid and includes pmid-self in query when pmid provided', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [baseCandidate],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      pmid: '22745249',
    });
    const result = await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(result.candidates[0]!.anchorType).toBe('pmid');
    expect(enrichment.queryUsed).toContain(pmidClause('22745249'));
  });

  it('falls back to pmid-only query when name+pmid returns nothing', async () => {
    mockExpandedSearch
      .mockResolvedValueOnce({ numFound: 0, results: [] }) // name + pmid returns nothing
      .mockResolvedValueOnce({ numFound: 0, results: [] }) // relaxed name + pmid returns nothing
      .mockResolvedValueOnce({ numFound: 0, results: [] }) // other names + pmid returns nothing
      .mockResolvedValueOnce({ numFound: 1, results: [baseCandidate] }); // pmid-only fallback

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      pmid: '22745249',
    });
    await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.relaxedQuery).toBe(pmidClause('22745249'));
  });
});

describe('orcidResolveResearcher — name match types', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('detects exact match via creditName', async () => {
    const candidateWithCredit = {
      ...baseCandidate,
      creditName: 'Jennifer A. Doudna',
    };
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [candidateWithCredit],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer A. Doudna' });
    const result = await orcidResolveResearcher.handler(input, ctx);

    expect(result.candidates[0]!.nameMatchType).toBe('exact');
  });

  it('detects other-name match when input matches an alternate name', async () => {
    const candidateWithOtherName = {
      ...baseCandidate,
      givenNames: 'Jennifer Anne',
      familyNames: 'Chen',
      otherNames: ['Jennifer Doudna'],
    };
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [candidateWithOtherName],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna' });
    const result = await orcidResolveResearcher.handler(input, ctx);

    expect(result.candidates[0]!.nameMatchType).toBe('other-name');
  });

  it('detects other-name match on an equal other name that word overlap misses', async () => {
    // The input's initial counts only when a name's first word starts with it, and this other
    // name starts with "Doudna", so word overlap finds one word: only equality reaches other-name.
    mockExpandedSearch.mockResolvedValue({
      numFound: 1,
      results: [
        { ...baseCandidate, givenNames: 'Someone', familyNames: 'Else', otherNames: ['Doudna J.'] },
      ],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Doudna J.' });
    const result = await orcidResolveResearcher.handler(input, ctx);

    expect(result.candidates[0]!.nameMatchType).toBe('other-name');
  });

  it.each([
    ["O'Brien Walsh", 'OBrien', 'Walsh'],
    ['J. Doudna', 'J', 'Doudna'],
    ['Jean-Luc Picard', 'Jean-Luc', 'Picard'],
  ])(
    'drops ASCII punctuation on both sides: "%s" is an exact match',
    async (name, given, family) => {
      mockExpandedSearch.mockResolvedValue({
        numFound: 1,
        results: [{ ...baseCandidate, givenNames: given, familyNames: family }],
      });

      const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
      const result = await orcidResolveResearcher.handler(
        orcidResolveResearcher.input.parse({ name }),
        ctx,
      );

      expect(result.candidates[0]!.nameMatchType).toBe('exact');
    },
  );

  it('trims surrounding whitespace from the name before compiling the clause', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [baseCandidate] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: '  Jennifer Doudna \t' }),
      ctx,
    );

    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe(
      '(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna"))',
    );
    expect(result.candidates[0]!.nameMatchType).toBe('exact');
  });

  it('returns none when no tokens match', async () => {
    const unrelatedCandidate = {
      orcidId: '0000-0009-1111-2222',
      givenNames: 'Robert',
      familyNames: 'Smith',
      creditName: undefined,
      otherNames: [],
      emails: [],
      institutionNames: [],
    };
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [unrelatedCandidate],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna' });
    const result = await orcidResolveResearcher.handler(input, ctx);

    expect(result.candidates[0]!.nameMatchType).toBe('none');
  });
});

describe('orcidResolveResearcher — institution overlap scoring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns false overlap when affiliation consists only of short tokens', async () => {
    // Tokens <= 3 chars are filtered: "UC" (2) and "The" (3) skip
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...baseCandidate, institutionNames: ['UC Berkeley'] }],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      affiliation: 'UC', // all tokens <= 3 chars — no overlap possible
    });
    const result = await orcidResolveResearcher.handler(input, ctx);

    expect(result.candidates[0]!.institutionOverlap).toBe(false);
  });

  it('returns false overlap when affiliation is empty', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [baseCandidate],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      // no affiliation
    });
    const result = await orcidResolveResearcher.handler(input, ctx);

    expect(result.candidates[0]!.institutionOverlap).toBe(false);
  });

  it('returns true overlap for partial institution name match', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...baseCandidate, institutionNames: ['Innovative Genomics Institute'] }],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      affiliation: 'Genomics Institute',
    });
    const result = await orcidResolveResearcher.handler(input, ctx);

    expect(result.candidates[0]!.institutionOverlap).toBe(true);
  });

  it('ignores generic org stopwords so unrelated institutions do not falsely overlap (#20)', async () => {
    // "University of California Berkeley" → distinctive tokens are california/berkeley;
    // "university"/"of" are generic stopwords that must not signal overlap on their own.
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 3,
      results: [
        {
          ...baseCandidate,
          orcidId: '0000-0001-9522-8779',
          institutionNames: ['University of Vermont'],
        },
        {
          ...baseCandidate,
          orcidId: '0000-0002-1111-2222',
          institutionNames: ['Pennsylvania State University'],
        },
        {
          ...baseCandidate,
          orcidId: '0000-0003-3333-4444',
          institutionNames: ['University of Washington'],
        },
      ],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Bob Smith',
      affiliation: 'University of California Berkeley',
      rows: 10,
    });
    const result = await orcidResolveResearcher.handler(input, ctx);

    for (const candidate of result.candidates) {
      expect(candidate.institutionOverlap).toBe(false);
    }
  });

  it('still reports overlap on a distinctive token match after stopword filtering (#20)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...baseCandidate, institutionNames: ['University of California Berkeley'] }],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Bob Smith',
      affiliation: 'University of California Berkeley',
      rows: 10,
    });
    const result = await orcidResolveResearcher.handler(input, ctx);

    // 'california'/'berkeley' are distinctive and present in the candidate institution.
    expect(result.candidates[0]!.institutionOverlap).toBe(true);
  });
});

describe('orcidResolveResearcher — Solr value escaping (#18)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('escapes embedded quotes in the name phrase clause', async () => {
    // The phrase finds nothing, so every later name stage follows.
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jean "Bob" Smith' });
    await orcidResolveResearcher.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    // Embedded quotes are escaped so they cannot break out of the phrase into a raw clause.
    expect(spelledOut(callParams.q)).toBe(
      '(given-and-family-names:"Jean \\"Bob\\" Smith"^4 OR (credit-name:"Jean \\"Bob\\" Smith" -given-and-family-names:"Jean \\"Bob\\" Smith"))',
    );
  });

  it('escapes reserved characters in the affiliation phrase clause', async () => {
    // Primary (with affiliation) returns nothing, so every later stage fires.
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jane Roe',
      affiliation: 'Foo & Bar (Institute)',
    });
    await orcidResolveResearcher.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(callParams.q).toContain('affiliation-org-name:"Foo \\& Bar \\(Institute\\)"');
  });

  it('anchors the DOI as one regex term with its punctuation escaped (#84)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [baseCandidate] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      doi: '10.1126/science.1225829',
    });
    await orcidResolveResearcher.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(spelledOut(callParams.q)).toBe(
      `(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna")) AND ${SCIENCE_DOI}`,
    );
  });
});

describe('orcidResolveResearcher — empty-result notice content', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('notice for doi anchor references DOI in message', async () => {
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      doi: '10.1126/science.9999999',
    });
    await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('DOI');
  });

  it('notice for pmid anchor references PMID in message', async () => {
    mockExpandedSearch.mockResolvedValue({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      pmid: '00000000',
    });
    await orcidResolveResearcher.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('PMID');
  });
});

describe('orcidResolveResearcher — sorting with institution overlap tiebreak', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('within exact-match tier, institution overlap comes first', async () => {
    const exactNoOverlap = {
      orcidId: '0000-0009-8888-7777',
      givenNames: 'Jennifer',
      familyNames: 'Doudna',
      creditName: undefined,
      otherNames: [],
      emails: [],
      institutionNames: ['MIT'],
    };
    const exactWithOverlap = {
      ...baseCandidate,
      institutionNames: ['UC Berkeley'],
    };
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 2,
      results: [exactNoOverlap, exactWithOverlap], // overlap candidate second in response
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      affiliation: 'Berkeley',
    });
    const result = await orcidResolveResearcher.handler(input, ctx);

    // Both are exact matches; overlap one should sort first
    expect(result.candidates[0]!.orcidId).toBe('0000-0001-9522-8779'); // UC Berkeley match
    expect(result.candidates[0]!.institutionOverlap).toBe(true);
    expect(result.candidates[1]!.institutionOverlap).toBe(false);
  });
});

describe('orcidResolveResearcher — format edge cases', () => {
  it('shows creditName in formatted output when present', () => {
    const output = orcidResolveResearcher.output.parse({
      candidates: [
        {
          orcidId: '0000-0001-9522-8779',
          orcidUri: 'https://orcid.org/0000-0001-9522-8779',
          givenNames: 'Jennifer',
          familyNames: 'Doudna',
          creditName: 'Jennifer A. Doudna',
          otherNames: [],
          institutionNames: ['UC Berkeley'],
          nameMatchType: 'exact',
          institutionOverlap: true,
          anchorType: 'none',
        },
      ],
    });

    const blocks = orcidResolveResearcher.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('Jennifer A. Doudna');
    expect(text).toContain('Credit Name');
  });

  it('shows No when institutionOverlap is false', () => {
    const output = orcidResolveResearcher.output.parse({
      candidates: [
        {
          orcidId: '0000-0001-9522-8779',
          orcidUri: 'https://orcid.org/0000-0001-9522-8779',
          otherNames: [],
          institutionNames: [],
          nameMatchType: 'exact',
          institutionOverlap: false,
          anchorType: 'none',
        },
      ],
    });

    const blocks = orcidResolveResearcher.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('No'); // institutionOverlap: No
  });

  it('shows candidate count in header', () => {
    const output = orcidResolveResearcher.output.parse({
      candidates: [
        {
          orcidId: '0000-0001-9522-8779',
          orcidUri: 'https://orcid.org/0000-0001-9522-8779',
          otherNames: [],
          institutionNames: [],
          nameMatchType: 'exact',
          institutionOverlap: false,
          anchorType: 'doi',
        },
      ],
    });

    const blocks = orcidResolveResearcher.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('Candidates (1)');
  });

  it('lists other names after the credit name, each on the one line (#85)', () => {
    const output = orcidResolveResearcher.output.parse({
      candidates: [
        {
          orcidId: '0000-0002-1825-0097',
          orcidUri: 'https://orcid.org/0000-0002-1825-0097',
          givenNames: 'Josiah',
          familyNames: 'Carberry',
          creditName: 'J. S. Carberry',
          otherNames: ['Josiah Stinkney Carberry', 'J.\r\nCarberry'],
          institutionNames: [],
          nameMatchType: 'partial',
          institutionOverlap: false,
          anchorType: 'none',
        },
      ],
    });

    const text = (orcidResolveResearcher.format!(output)[0] as { text: string }).text;
    expect(text).toContain(
      '**Credit Name:** J. S. Carberry\n**Other Names:** Josiah Stinkney Carberry, J. Carberry\n**Name Match:** partial\n',
    );
  });
});

describe('orcidResolveResearcher — candidate other names (#85)', () => {
  it('relays an empty other-names list as [] and renders no Other Names line', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [baseCandidate] });

    const result = await runToolContract(orcidResolveResearcher, { name: 'Jennifer Doudna' });
    const text = result.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

    expect(result.structuredContent).toMatchObject({ candidates: [{ otherNames: [] }] });
    expect(text).toContain('**Family Names:** Doudna\n**Name Match:** exact\n');
    expect(text).not.toContain('Other Names');
  });

  it('relays every other name verbatim, in record order', async () => {
    // Neither sorted nor reverse-sorted, and the expected list is its own literal, so a sort,
    // a reversal, or an in-place change to the record's array each fails the assertion.
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [
        { ...baseCandidate, otherNames: ['Jennifer Anne Doudna', 'Дудна', 'J. A. Doudna'] },
      ],
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'Jennifer Doudna' });
    const text = result.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

    expect(result.structuredContent).toMatchObject({
      candidates: [
        { nameMatchType: 'exact', otherNames: ['Jennifer Anne Doudna', 'Дудна', 'J. A. Doudna'] },
      ],
    });
    expect(text).toContain('**Other Names:** Jennifer Anne Doudna, Дудна, J. A. Doudna\n');
  });
});

describe('orcidResolveResearcher — institution overlap needs a whole shared name (#27)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function overlapFor(affiliation: string, institution: string): Promise<boolean> {
    // numFound: 1 keeps the handler on the primary query — no relaxed fallback call.
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...baseCandidate, institutionNames: [institution] }],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna', affiliation });
    const result = await orcidResolveResearcher.handler(input, ctx);
    return result.candidates[0]!.institutionOverlap;
  }

  it.each([
    ['University of Washington', 'George Washington University'],
    ['University of Washington', 'Washington State University'],
    ['University of Washington', 'Washington University in St. Louis'],
    ['Miami University', 'University of Miami'],
  ])('does not report overlap for "%s" against "%s"', async (affiliation, institution) => {
    expect(await overlapFor(affiliation, institution)).toBe(false);
  });

  it.each([
    ['University of Washington', 'University of Washington'],
    ['Washington University in St. Louis', 'Washington University'],
    ['Innovative Genomics Institute', 'Innovative Genomics Institute'],
    ['UC Berkeley', 'University of California, Berkeley'],
    // Punctuation splits words, so a hyphenated rendering matches its spaced form.
    ['Max Planck Institute', 'Max-Planck-Institute of Biology'],
  ])('still reports overlap for "%s" against "%s"', async (affiliation, institution) => {
    expect(await overlapFor(affiliation, institution)).toBe(true);
  });

  it('clears the reported case: Howard Eisner at George Washington University', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [
        {
          ...baseCandidate,
          orcidId: '0000-0002-5176-5500',
          givenNames: 'Howard',
          familyNames: 'Eisner',
          institutionNames: ['George Washington University', 'The George Washington University'],
        },
      ],
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Howard Eisner',
      affiliation: 'University of Washington',
      rows: 5,
    });
    const result = await orcidResolveResearcher.handler(input, ctx);

    expect(result.candidates[0]!.institutionOverlap).toBe(false);
  });

  it('documents the residual: a shorter name that is a whole run of a longer one matches', async () => {
    // "Washington University" is a contiguous run of "George Washington University".
    // Anchoring the run would close this, but would also reject "UC Berkeley" against
    // "University of California, Berkeley" — see sharesWholeRun for the reasoning.
    expect(await overlapFor('Washington University', 'George Washington University')).toBe(true);
  });
});

describe('orcidResolveResearcher — query_failed contract (#31)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('carries reason and a recovery hint naming the input fields on a non-transient failure', async () => {
    // The service's classification of ORCID's 500 Solr query rejection.
    mockExpandedSearch.mockRejectedValueOnce(
      new McpError(
        JsonRpcErrorCode.InvalidParams,
        'ORCID returned HTTP 500 Internal Server Error.',
      ),
    );

    const result = await runToolContract(orcidResolveResearcher, { name: 'Jennifer Doudna' });

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; data: { reason: string; recovery: { hint: string } } };
    };
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    const { data } = error;
    expect(data.reason).toBe('query_failed');
    // This tool has no raw query field — the hint points at the inputs it does have.
    const { hint } = data.recovery;
    expect(hint).toContain('name');
    expect(hint).toContain('doi');
    expect(hint).toContain('pmid');
    expect(hint).toContain('affiliation');
    expect(JSON.stringify(data)).not.toContain('orcid.org');
  });

  it('covers a failure in the anchor-only fallback, not just the primary search', async () => {
    mockExpandedSearch
      .mockResolvedValueOnce({ numFound: 0, results: [] }) // primary: name + doi + affiliation
      .mockResolvedValueOnce({ numFound: 0, results: [] }) // relaxed name + doi + affiliation
      .mockResolvedValueOnce({ numFound: 0, results: [] }) // affiliation dropped
      .mockResolvedValueOnce({ numFound: 0, results: [] }) // relaxed name + doi
      .mockResolvedValueOnce({ numFound: 0, results: [] }) // other names + doi
      .mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.InvalidParams, 'ORCID returned HTTP 400 Bad Request.'),
      ); // anchor-only

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'Jennifer Doudna',
      affiliation: 'UC Berkeley',
      doi: '10.1126/science.1225829',
    });
    const err = (await Promise.resolve(orcidResolveResearcher.handler(input, ctx)).catch(
      (e: unknown) => e,
    )) as McpError;

    expect(mockExpandedSearch).toHaveBeenCalledTimes(6);
    expect(err.data?.reason).toBe('query_failed');
    expect(err.message).toBe(`ORCID could not complete the search for query: ${SCIENCE_DOI}`);
  });

  it('rethrows a transient upstream failure unchanged so the retryable signal survives', async () => {
    const upstream = new McpError(
      JsonRpcErrorCode.ServiceUnavailable,
      'ORCID returned HTTP 503 Service Unavailable.',
      { status: 503, retryAfter: 30 },
    );
    mockExpandedSearch.mockRejectedValueOnce(upstream);

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna' });
    const err = await Promise.resolve(orcidResolveResearcher.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toBe(upstream);
  });

  it.each([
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
  ])('rethrows %s from a fallback stage unchanged, never as query_failed', async (_, upstream) => {
    mockExpandedSearch
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockRejectedValueOnce(upstream);

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({ name: 'J. Doudna' });
    const err = await Promise.resolve(orcidResolveResearcher.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toBe(upstream);
    expect(mockExpandedSearch).toHaveBeenCalledTimes(2);
  });

  it('rethrows caller cancellation (AbortError) untouched instead of wrapping as query_failed', async () => {
    const controller = new AbortController();
    mockExpandedSearch.mockImplementationOnce(async () => {
      controller.abort();
      throw controller.signal.reason;
    });

    const ctx = createMockContext({
      errors: orcidResolveResearcher.errors,
      signal: controller.signal,
    });
    const input = orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna' });
    const err = await Promise.resolve(orcidResolveResearcher.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toBe(controller.signal.reason);
    expect((err as Error).name).toBe('AbortError');
    expect(err).not.toBeInstanceOf(McpError);
  });

  it('rethrows AbortError from a fallback stage without running later stages', async () => {
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    mockExpandedSearch
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockRejectedValueOnce(abortError);

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const input = orcidResolveResearcher.input.parse({
      name: 'J. Doudna',
      doi: '10.1126/science.1225829',
    });
    const err = await Promise.resolve(orcidResolveResearcher.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toBe(abortError);
    expect(mockExpandedSearch).toHaveBeenCalledTimes(2);
  });
});

describe('orcidResolveResearcher — a dash in a name both joins and separates words', () => {
  async function matchTypeFor(
    name: string,
    candidate: Partial<ExpandedSearchResult>,
  ): Promise<string> {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...baseCandidate, otherNames: [], ...candidate }],
    });
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name }),
      ctx,
    );
    return result.candidates[0]!.nameMatchType;
  }

  it.each([
    // A dash reads as a space, on either side and in any dash character.
    ['Jean Pierre Martin', { givenNames: 'Jean-Pierre', familyNames: 'Martin' }, 'exact'],
    ['Jean Pierre Martin', { givenNames: 'Jean–Pierre', familyNames: 'Martin' }, 'exact'],
    ['Jean-Pierre Martin', { givenNames: 'Jean Pierre', familyNames: 'Martin' }, 'exact'],
    // A dash still joins: a concatenated spelling stays an exact match.
    ['Minjun Kim', { givenNames: 'Min-Jun', familyNames: 'Kim' }, 'exact'],
    ['Min-Jun Kim', { givenNames: 'Minjun', familyNames: 'Kim' }, 'exact'],
    // Each part of a dashed record word counts toward a partial match.
    ['Wei Wang', { givenNames: 'Qian-Wei', familyNames: 'Wang' }, 'partial'],
    ['Jennifer Doudna', { givenNames: 'Jennifer Anne', familyNames: 'Doudna-Chen' }, 'partial'],
    // Each part of a dashed input word counts too, as the spaced input's words do.
    ['Jean-Luc Martin', { givenNames: 'Jean Luc', familyNames: 'Martin Carruitero' }, 'partial'],
    ['Jean Luc Martin', { givenNames: 'Jean Luc', familyNames: 'Martin Carruitero' }, 'partial'],
    ['Jean-Luc Martin', { givenNames: 'Paul', familyNames: 'Martin' }, 'none'],
    // Other names read a dash the same way.
    [
      'Jean Pierre Martin',
      { givenNames: 'J.', familyNames: 'Martin', otherNames: ['Jean-Pierre Martin'] },
      'other-name',
    ],
    [
      'Wei Wang',
      { givenNames: 'Qian', familyNames: 'Li', otherNames: ['Qian-Wei Wang'] },
      'other-name',
    ],
    [
      'Jean-Luc Martin',
      { givenNames: 'J.', familyNames: 'Dupont', otherNames: ['Jean Luc Martin Carruitero'] },
      'other-name',
    ],
    // One shared word is still not enough.
    ['Wei Wang', { givenNames: 'Qian-Wei', familyNames: 'Li' }, 'none'],
  ])('"%s" against %o is %s', async (name, candidate, expected) => {
    expect(await matchTypeFor(name, candidate)).toBe(expected);
  });
});

describe('orcidResolveResearcher — accent-insensitive name matching (#35)', () => {
  async function matchTypeFor(
    name: string,
    candidate: Partial<ExpandedSearchResult>,
  ): Promise<string> {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...baseCandidate, ...candidate }],
    });
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name }),
      ctx,
    );
    return result.candidates[0]!.nameMatchType;
  }

  it.each([
    ['José Baselga', { givenNames: 'Jose', familyNames: 'Baselga' }],
    ['Jose Baselga', { givenNames: 'José', familyNames: 'Baselga' }],
    ['JOSÉ BASELGA', { givenNames: 'josé', familyNames: 'baselga' }],
    // Decomposed input (e + U+0301) folds the same as the precomposed record.
    ['Jose\u0301 Baselga', { givenNames: 'José', familyNames: 'Baselga' }],
  ])('"%s" is an exact match for the equivalent given/family pair', async (name, candidate) => {
    expect(await matchTypeFor(name, candidate)).toBe('exact');
  });

  it('folds the credit name the same way', async () => {
    expect(
      await matchTypeFor('Jose Baselga', {
        givenNames: 'J.',
        familyNames: 'Baselga-Torres',
        creditName: 'José Baselga',
      }),
    ).toBe('exact');
  });

  it('folds every other-name entry the same way', async () => {
    expect(
      await matchTypeFor('Zoe Muller', {
        givenNames: 'Z.',
        familyNames: 'Mueller-Smith',
        otherNames: ['Z. M. Smith', 'Zoë Müller'],
      }),
    ).toBe('other-name');
  });

  it.each([
    ['Soren Brunak', { givenNames: 'Søren', familyNames: 'Brunak' }],
    ['Jorgen Johansen', { givenNames: 'Jørgen', familyNames: 'Johansen' }],
    ['Lukasz Nowak', { givenNames: 'Łukasz', familyNames: 'Nowak' }],
    ['Elvin Mammadov', { givenNames: 'Elvin', familyNames: 'Məmmədov' }],
    ['Thor Bjornsson', { givenNames: 'Þór', familyNames: 'Björnsson' }],
    ['Hans Strasse', { givenNames: 'Hans', familyNames: 'Straße' }],
    ['Søren Brunak', { givenNames: 'Soren', familyNames: 'Brunak' }],
  ])(
    '"%s" is an exact match for a letter NFKD leaves whole, folded as ORCID folds it (#122)',
    async (name, candidate) => {
      expect(await matchTypeFor(name, candidate)).toBe('exact');
    },
  );

  it('ranks a folded exact name first and a longer one as partial (#122)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 3,
      results: [
        {
          ...baseCandidate,
          orcidId: '0000-0001-0000-0001',
          givenNames: 'Tomasz Łukasz',
          familyNames: 'Nowak',
        },
        {
          ...baseCandidate,
          orcidId: '0000-0001-0000-0002',
          givenNames: 'Łukasz',
          familyNames: 'Nowak',
        },
        {
          ...baseCandidate,
          orcidId: '0000-0001-0000-0003',
          givenNames: 'Lukasz',
          familyNames: 'Nowak',
        },
      ],
    });
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'Lukasz Nowak' }),
      ctx,
    );

    expect(result.candidates.map((c) => [c.orcidId, c.nameMatchType])).toEqual([
      ['0000-0001-0000-0002', 'exact'],
      ['0000-0001-0000-0003', 'exact'],
      ['0000-0001-0000-0001', 'partial'],
    ]);
  });

  it('keeps ü apart from ue (#122)', async () => {
    expect(await matchTypeFor('Anna Mueller', { givenNames: 'Anna', familyNames: 'Müller' })).toBe(
      'none',
    );
  });

  it('counts folded tokens toward a partial match', async () => {
    expect(
      await matchTypeFor('José María Baselga', { givenNames: 'Jose', familyNames: 'Baselga' }),
    ).toBe('partial');
  });

  it('keeps the two-token threshold: one shared folded token is still none', async () => {
    expect(await matchTypeFor('José Baselga', { givenNames: 'Jose', familyNames: 'Smith' })).toBe(
      'none',
    );
  });

  it('keeps unrelated accented names at none', async () => {
    expect(
      await matchTypeFor('François Müller', { givenNames: 'Robert', familyNames: 'Smith' }),
    ).toBe('none');
  });

  it.each([
    ['山中 伸弥', { givenNames: 'Robert', familyNames: 'Smith' }, 'none'],
    ['山中 伸弥', { givenNames: 'Robert', familyNames: 'Smith', creditName: '山中 伸弥' }, 'exact'],
    ['김 철수', { givenNames: '철수', familyNames: '김' }, 'exact'],
    ['Ива\u0301нов Пётр', { givenNames: 'Иванов', familyNames: 'Петр' }, 'exact'],
  ])(
    'matches non-Latin "%s" on its own letters rather than folding it to nothing',
    async (name, candidate, expected) => {
      expect(await matchTypeFor(name, candidate)).toBe(expected);
    },
  );

  it('never calls a name with no letters or digits an exact match', async () => {
    // ORCID searches a symbol such as ★, but matching folds it to nothing to compare (#110).
    expect(await matchTypeFor('★', { givenNames: 'Robert', familyNames: 'Smith' })).toBe('none');
  });

  it('keeps exact-before-partial ordering after folding', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 2,
      results: [
        {
          ...baseCandidate,
          orcidId: '0000-0002-1111-2222',
          givenNames: 'José María',
          familyNames: 'Baselga',
        },
        {
          ...baseCandidate,
          orcidId: '0000-0001-9522-8779',
          givenNames: 'Jose',
          familyNames: 'Baselga',
        },
      ],
    });
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'José Baselga' }),
      ctx,
    );

    expect(result.candidates.map((c) => [c.orcidId, c.nameMatchType])).toEqual([
      ['0000-0001-9522-8779', 'exact'],
      ['0000-0002-1111-2222', 'partial'],
    ]);
  });
});

describe('orcidResolveResearcher — accent-insensitive institution overlap (#35)', () => {
  async function overlapFor(affiliation: string, institution: string): Promise<boolean> {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...baseCandidate, institutionNames: [institution] }],
    });
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna', affiliation }),
      ctx,
    );
    return result.candidates[0]!.institutionOverlap;
  }

  it.each([
    ['Université de Montréal', 'Universite de Montreal'],
    ['Universite de Montreal', 'Université de Montréal'],
    ['Universität Zürich', 'Universitat Zurich'],
    ['Montréal', 'Université de Montréal'],
    // #122: letters NFKD leaves whole fold as ORCID folds them.
    ['Lodz', 'Łódź'],
    ['Lodz University of Technology', 'Łódź University of Technology'],
    ['Københavns Universitet', 'Kobenhavns Universitet'],
  ])('reports overlap for "%s" against "%s"', async (affiliation, institution) => {
    expect(await overlapFor(affiliation, institution)).toBe(true);
  });

  it.each([
    // Generic-word rejection still holds.
    ['University', 'University of Zürich'],
    // Contiguous-run requirement still holds after folding.
    ['Montréal Université', 'Université de Montréal'],
  ])('does not report overlap for "%s" against "%s"', async (affiliation, institution) => {
    expect(await overlapFor(affiliation, institution)).toBe(false);
  });
});

describe('orcidResolveResearcher — folding cost stays linear in name length (#35)', () => {
  /**
   * Best-of-three thread CPU microseconds for classifying one candidate whose every name field is `size`
   * characters of distinct accented, punctuated tokens — the shape that would expose both a
   * backtracking fold and a quadratic token-overlap scan.
   */
  async function timeFor(size: number): Promise<number> {
    const tokens: string[] = [];
    for (let i = 0, length = 0; length < size; i++) {
      const token = `Jé${i.toString(36)}-ö\u0301`;
      tokens.push(token);
      length += token.length + 1;
    }
    const long = tokens.join(' ').slice(0, size);
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i++) {
      mockExpandedSearch.mockResolvedValueOnce({
        numFound: 1,
        results: [
          {
            ...baseCandidate,
            givenNames: long,
            familyNames: long,
            creditName: long,
            otherNames: [long],
            institutionNames: [long],
          },
        ],
      });
      const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
      const input = orcidResolveResearcher.input.parse({ name: long, affiliation: long });
      const start = process.threadCpuUsage();
      await orcidResolveResearcher.handler(input, ctx);
      const used = process.threadCpuUsage(start);
      best = Math.min(best, used.user + used.system);
    }
    return best;
  }

  it('classifies 5k to 320k character names in linear CPU time', async () => {
    const times = new Map<number, number>();
    for (const size of [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000]) {
      const time = await timeFor(size);
      expect(time).toBeLessThan(1_000_000);
      times.set(size, time);
    }

    /**
     * Preserve the 16x-span bound and add a 64x span that rejects quadratic growth.
     * The original 2 ms floor is 2,000 CPU microseconds; scheduling delays are excluded.
     */
    const t5 = Math.max(times.get(5_000)!, 2_000);
    expect(times.get(80_000)! / t5).toBeLessThan(64);
    expect(times.get(320_000)! / t5).toBeLessThan(256);
  }, 30_000);

  it.each([
    ['unspaced CJK', (size: number) => '王'.repeat(size)],
    [
      'two-part spaced CJK',
      (size: number) => `${'王'.repeat(Math.floor(size / 2))} ${'明'.repeat(Math.ceil(size / 2))}`,
    ],
    ['CJK with line breaks', (size: number) => '王晓\r\n'.repeat(Math.floor(size / 4))],
  ])(
    'handles 5k to 320k character %s names in linear CPU time (#143)',
    async (_label, build) => {
      const times = new Map<number, number>();
      for (const size of [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000]) {
        const long = build(size);
        let best = Number.POSITIVE_INFINITY;
        for (let i = 0; i < 3; i++) {
          mockExpandedSearch.mockResolvedValueOnce({
            numFound: 1,
            results: [
              { ...baseCandidate, givenNames: long, familyNames: '王', otherNames: [long] },
            ],
          });
          const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
          const input = orcidResolveResearcher.input.parse({ name: long });
          const start = process.threadCpuUsage();
          await orcidResolveResearcher.handler(input, ctx);
          const used = process.threadCpuUsage(start);
          best = Math.min(best, used.user + used.system);
        }
        expect(best).toBeLessThan(1_000_000);
        times.set(size, best);
      }
      const t5 = Math.max(times.get(5_000)!, 2_000);
      expect(times.get(80_000)! / t5).toBeLessThan(64);
      expect(times.get(320_000)! / t5).toBeLessThan(256);
    },
    30_000,
  );
});

describe('orcidResolveResearcher — generic institution words in other languages (#46)', () => {
  async function overlapFor(affiliation: string, institution: string): Promise<boolean> {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...baseCandidate, institutionNames: [institution] }],
    });
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna', affiliation }),
      ctx,
    );
    return result.candidates[0]!.institutionOverlap;
  }

  // Institution names below are real ORCID affiliation-org-name values.
  it.each([
    ['Universidad de', 'Universidad de Buenos Aires'],
    ['Université', 'Université Laval'],
    ['Universität', 'Universität Bielefeld'],
    ['Institut', 'Institut Pasteur'],
    ['Universidade', 'Universidade Paulista'],
    ['Università degli Studi', 'Università degli Studi di Palermo'],
    ['Universiteit', 'Universiteit Utrecht'],
    ['Instituut voor', 'Instituut voor Tropische Geneeskunde'],
    ['Universitetet', 'Universitetet i Bergen Kjemisk institutt'],
    ['Högskolan', 'Högskolan i Borås'],
    ['Hôpital Universitaire', 'Hôpital Universitaire de Bruxelles'],
    ['Hochschule', 'Hochschule Bochum'],
    ['Ospedale', 'Ospedale Antonio Cardarelli'],
    ['Centro Universitário', 'Centro Universitário FacUnicamps'],
    ['Instituto Nacional', 'Instituto Nacional de Cancerologia'],
  ])('a generic-only "%s" establishes no overlap with "%s"', async (affiliation, institution) => {
    expect(await overlapFor(affiliation, institution)).toBe(false);
  });

  it.each([
    ['Universidad de Chile', 'Universidad de Chile'],
    ['Karolinska Institutet', 'Karolinska Institutet'],
    ['Institut Pasteur', 'Institut Pasteur'],
    ['Universität Zürich', 'Universitat Zurich'],
    // "Pará" is a Brazilian state — a distinguishing name, so it is not a stopword.
    ['Pará', 'Universidade Federal do Pará'],
    // "Dell" folds like the Italian "dell'", but here it names the institution.
    ['Dell', 'University of Texas at Austin Dell Medical School'],
  ])('a distinctive "%s" still overlaps "%s"', async (affiliation, institution) => {
    expect(await overlapFor(affiliation, institution)).toBe(true);
  });

  it('keeps the contiguous-run rule: "Universidad de Chile" does not overlap "Universidad de Buenos Aires"', async () => {
    expect(await overlapFor('Universidad de Chile', 'Universidad de Buenos Aires')).toBe(false);
  });
});

describe('orcidResolveResearcher — short institution names (#104)', () => {
  it.each([
    ['University of', 'University of'],
    ['Universidad de', 'Universidad de'],
    ['Università di', 'Università di'],
    ['Institut', 'Institut'],
    ['Institut für', 'INSTITUT FÜR'],
    ['MIT', 'MIT Lincoln Laboratory'],
    ['University of Ulm', 'University of Pau'],
    // ORCID searches a symbol such as ★, but an institution name folds it to nothing (#110).
    [' ★ ', ' ★ '],
  ])('preserves no overlap for "%s" against "%s"', async (affiliation, institution) => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...baseCandidate, institutionNames: [institution] }],
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Doudna',
      affiliation,
    });

    expect(result.structuredContent).toMatchObject({ candidates: [{ institutionOverlap: false }] });
    expect(result.content).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining('**Institution Overlap:** No') }),
    );
  });

  it.each([
    ['MIT', 'MIT'],
    ['ETH', 'ETH'],
    ['UC', 'UC'],
    ['University of Ulm', 'University of Ulm'],
    ['UNIVERSITÉ—DE   PAU', 'Université de Pau'],
  ])('matches folded exact names "%s" and "%s"', async (affiliation, institution) => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...baseCandidate, institutionNames: ['Other Institution', institution] }],
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Doudna',
      affiliation,
    });

    expect(result.structuredContent).toMatchObject({ candidates: [{ institutionOverlap: true }] });
    expect(result.content).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining('**Institution Overlap:** Yes') }),
    );
  });
});

describe('orcidResolveResearcher — published credit names (#103)', () => {
  const weiZhang = {
    ...baseCandidate,
    orcidId: '0000-0002-5651-6706',
    givenNames: 'Vera',
    familyNames: 'Zhang',
    creditName: 'Wei Zhang',
    institutionNames: ['Xinjiang University'],
  };

  it('returns given/family and credit-name candidates through one exact stage', async () => {
    const q =
      '(given-and-family-names:"Wei Zhang"^4 OR (credit-name:"Wei Zhang" -given-and-family-names:"Wei Zhang")) AND affiliation-org-name:"Xinjiang University"';
    mockExpandedSearch.mockImplementation(async (params: { q: string }) =>
      spelledOut(params.q) === q
        ? {
            numFound: 2,
            results: [
              {
                ...weiZhang,
                orcidId: '0000-0001-9522-8779',
                givenNames: 'Wei',
                creditName: undefined,
              },
              weiZhang,
            ],
          }
        : {
            numFound: 1,
            results: [
              {
                ...weiZhang,
                orcidId: '0000-0001-9522-8779',
                givenNames: 'Wei',
                creditName: undefined,
              },
            ],
          },
    );

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Wei Zhang',
      affiliation: 'Xinjiang University',
    });

    expect(result.structuredContent).toMatchObject({
      queryUsed: q,
      totalFound: 2,
      candidates: [
        { orcidId: '0000-0001-9522-8779', nameMatchType: 'exact' },
        { orcidId: '0000-0002-5651-6706', nameMatchType: 'exact', creditName: 'Wei Zhang' },
      ],
    });
    expect(result.content).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining('**Credit Name:** Wei Zhang') }),
    );
    expect(mockExpandedSearch).toHaveBeenCalledTimes(1);
  });

  it('keeps the identifier outside each name group and grades the matching credit byline', async () => {
    mockExpandedSearch
      .mockResolvedValueOnce({ numFound: 0, results: [] })
      .mockResolvedValueOnce({ numFound: 1, results: [weiZhang] });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'W. Zhang',
      pmid: '32747819',
    });

    const pmid = pmidClause('32747819');
    const exact = `(given-and-family-names:"W. Zhang"^4 OR (credit-name:"W. Zhang" -given-and-family-names:"W. Zhang")) AND ${pmid}`;
    const byline = `(given-and-family-names:("Zhang" AND W*) OR credit-name:("Zhang" AND W*)) AND ${pmid}`;
    expect(mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q))).toEqual([
      exact,
      byline,
    ]);
    expect(result.structuredContent).toMatchObject({
      primaryQuery: exact,
      primaryTotalFound: 0,
      queryUsed: byline,
      totalFound: 1,
      candidates: [
        { orcidId: '0000-0002-5651-6706', nameMatchType: 'partial', anchorType: 'pmid' },
      ],
    });
    expect(result.structuredContent).not.toHaveProperty('notice');
    expect(result.content).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining('**Name Match:** partial') }),
    );
  });

  it('preserves the middle-initial guard when the candidate has a credit name', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [{ ...weiZhang, creditName: 'Martin M. Steinegger' }],
    });
    const result = await runToolContract(orcidResolveResearcher, { name: 'Alice M. Steinegger' });
    expect(result.structuredContent).toMatchObject({ candidates: [{ nameMatchType: 'none' }] });
  });
});

describe('orcidResolveResearcher — hyphenated initials (#100)', () => {
  it.each([
    ['J.-L. Picard', 'Picard', 'J', 'Jean-Laurent'],
    ['Picard, J.‑L.', 'Picard', 'J', 'Jean-Laurent'],
    ['C.-H. Wang', 'Wang', 'C', 'Chih-Hung'],
  ])(
    'finds a byline match for %j after the exact phrase misses',
    async (name, surname, initial, givenNames) => {
      const expression = `("${surname}" AND ${initial}*)`;
      const query = `(given-and-family-names:${expression} OR credit-name:${expression})`;
      const researcher = { ...baseCandidate, givenNames, familyNames: surname };
      mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
        spelledOut(q) === query
          ? { numFound: 1, results: [researcher] }
          : { numFound: 0, results: [] },
      );

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(result.structuredContent).toMatchObject({
        primaryTotalFound: 0,
        queryUsed: query,
        candidates: [{ givenNames, familyNames: surname, nameMatchType: 'partial' }],
      });
      expect(result.content).toContainEqual(
        expect.objectContaining({ text: expect.stringContaining('**Name Match:** partial') }),
      );
      expect(mockExpandedSearch).toHaveBeenCalledTimes(2);
    },
  );
});

describe('orcidResolveResearcher — exact names rank ahead of credit-name doubles (#109)', () => {
  type Person = Pick<ExpandedSearchResult, 'orcidId' | 'givenNames' | 'familyNames' | 'creditName'>;

  const exactNames: Person[] = [
    { orcidId: '0000-0001-0000-0001', givenNames: 'José', familyNames: 'García' },
    { orcidId: '0000-0001-0000-0002', givenNames: 'José', familyNames: 'García' },
  ];
  const creditOnly: Person = {
    orcidId: '0000-0001-0000-0003',
    givenNames: 'Pepe',
    familyNames: 'García',
    creditName: 'José García',
  };
  const compoundSurnames: Person[] = ['Moros', 'Solano', 'Fanjul', 'Coll'].map((second, i) => ({
    orcidId: `0000-0002-0000-000${i}`,
    givenNames: 'José',
    familyNames: `García ${second}`,
    creditName: `José García ${second}`,
  }));
  const corpus = [...compoundSurnames, creditOnly, ...exactNames];

  /**
   * Answer a phrase query the way ORCID's Lucene does: every OR branch a record matches adds its
   * score, a shorter field scores higher, and a credit-name hit outweighs a given/family one
   * because few records publish a credit name.
   */
  function scoreLikeOrcid({ q, rows }: { q: string; rows: number }) {
    const branch = /given-and-family-names:"([^"]+)"(?:\^(\d+))?/.exec(q);
    if (!branch) throw new Error(`unexpected query: ${q}`);
    const [, phrase = '', boost = '1'] = branch;
    const exclusive = q.includes(`-given-and-family-names:"${phrase}"`);
    const hit = (field = '') => (field.includes(phrase) ? 1 / field.split(' ').length : 0);
    const matches = corpus
      .map((person) => {
        const names = hit(`${person.givenNames} ${person.familyNames}`);
        const credit = exclusive && names > 0 ? 0 : hit(person.creditName);
        return { person, score: Number(boost) * names + 3 * credit };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score);
    return {
      numFound: matches.length,
      results: matches.slice(0, rows).map(({ person }) => ({ ...baseCandidate, ...person })),
    };
  }

  it('fills the candidates with exact names first and still finds a credit-name-only record', async () => {
    mockExpandedSearch.mockImplementation(async (params) => scoreLikeOrcid(params));

    const small = await runToolContract(orcidResolveResearcher, { name: 'José García', rows: 2 });
    expect(small.structuredContent).toMatchObject({
      totalFound: corpus.length,
      candidates: exactNames.map(({ orcidId }) => ({ orcidId, nameMatchType: 'exact' })),
    });

    const large = await runToolContract(orcidResolveResearcher, { name: 'José García', rows: 20 });
    const { candidates } = large.structuredContent as {
      candidates: { orcidId: string; nameMatchType: string }[];
    };
    expect(candidates).toHaveLength(corpus.length);
    expect(candidates.filter((c) => c.nameMatchType === 'exact').map((c) => c.orcidId)).toEqual(
      [...exactNames, creditOnly].map((person) => person.orcidId),
    );
  });
});

describe('orcidResolveResearcher — a value ORCID cannot search (#110)', () => {
  /** Run the production pipeline, requiring `unsearchable_value` and that nothing was sent. */
  async function rejection(input: { name: string; affiliation?: string; doi?: string }) {
    const result = await runToolContract(orcidResolveResearcher, input);
    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: {
        code: number;
        message: string;
        data: { reason: string; field: string; recovery: { hint: string } };
      };
    };
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { reason: 'unsearchable_value' },
    });
    expect(mockExpandedSearch).not.toHaveBeenCalled();
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    expect(text).toContain(error.message);
    expect(text).toContain(error.data.recovery.hint);
    return error;
  }

  it.each([
    { name: '—' },
    { name: ' ... ', doi: '10.1038/s41586-021-03819-2' },
    { name: '-, -', affiliation: 'UC Berkeley' },
    // The name is named even when the affiliation is unsearchable too.
    { name: '*', affiliation: '-' },
    // The check reads the composed form the clause sends (#117): ↔ is indexed as an emoji, but
    // composed with U+0338 it is ↮, which ORCID drops.
    { name: '\u2194\u0338' },
  ])('fails on the name of %j and asks for a valid one', async (input) => {
    const error = await rejection(input);

    expect(error.data.field).toBe('name');
    expect(error.message).toMatch(/^name /);
    expect(error.data.recovery.hint).toContain('"Jennifer Doudna"');
    expect(error.data.recovery.hint).not.toMatch(/omit/i);
  });

  it.each([
    [' - ', {}],
    [' - ', { doi: '10.1126/science.1225829' }],
    ['\u2194\u0338', {}],
  ])(
    'fails on the unsearchable affiliation %j beside %j and says to omit it',
    async (affiliation, anchor) => {
      const error = await rejection({ name: 'Jennifer Doudna', affiliation, ...anchor });

      expect(error.data.field).toBe('affiliation');
      expect(error.message).toMatch(/^affiliation /);
      expect(error.data.recovery.hint).toContain('"University of California, Berkeley"');
      expect(error.data.recovery.hint).toContain('omit it');
    },
  );

  it.each([
    ["O'Brien", undefined],
    ['Иванов', '★'],
    ['山中', '   '],
  ])('still searches name %j with affiliation %j', async (name, affiliation) => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [baseCandidate] });
    const result = await runToolContract(orcidResolveResearcher, { name, affiliation });

    expect(result.isError).toBeFalsy();
    const [{ q }] = mockExpandedSearch.mock.calls[0]!;
    expect(q).toContain(
      name === "O'Brien"
        ? String.raw`given-and-family-names:("O'Brien" OR "O\&apos;Brien")`
        : `given-and-family-names:"${name}"`,
    );
    expect(q.includes('affiliation-org-name:"★"')).toBe(affiliation === '★');
    expect(q.includes('affiliation-org-name:')).toBe(affiliation === '★');
  });
});
