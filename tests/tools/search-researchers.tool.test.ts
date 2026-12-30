/**
 * @fileoverview Tests for orcidSearchResearchers tool.
 * @module tests/tools/search-researchers.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidSearchResearchers } from '@/mcp-server/tools/definitions/search-researchers.tool.js';
import { CSV_SEARCH_COLUMNS } from '@/services/orcid/csv-search.js';
import { credentialsRefused } from '@/services/orcid/orcid-token.js';
import { everySpelling, everyWeight, reachesWords, spelledOut } from '../helpers/search-query.js';

// Mock the ORCID service module so tests don't make real HTTP calls.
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

/** Build a CSV split map matching every row's `institutionNames` as current institutions. */
function csvMapFor(results: readonly { orcidId: string; institutionNames: string[] }[]) {
  return new Map(
    results.map((r) => [
      r.orcidId,
      { currentInstitutionNames: r.institutionNames, pastInstitutionNames: [] as string[] },
    ]),
  );
}

/** Text of every content block the contract runner rendered. */
function contentText(result: { content: readonly { type: string }[] }): string {
  return result.content
    .flatMap((block) => ('text' in block && typeof block.text === 'string' ? [block.text] : []))
    .join('\n');
}

describe('orcidSearchResearchers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['J.-L.', 'given-names:J* AND given-names:L*'],
    ['J.‑L.', 'given-names:J* AND given-names:L*'],
    ['Jean-Laurent', String.raw`given-names:("Jean\-Laurent"^4 OR "JeanLaurent")`],
  ])('searches for given name %j (#100, #144)', async (givenName, givenClause) => {
    const hits = [
      {
        orcidId: '0000-0003-1321-0843',
        givenNames: 'Jean-Laurent',
        familyNames: 'Picard',
        otherNames: [],
        emails: [],
        institutionNames: [],
      },
    ];
    const query = `${givenClause} AND family-name:"Picard"`;
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      spelledOut(q) === query ? { numFound: 1, results: hits } : { numFound: 0, results: [] },
    );
    mockCsvSearch.mockResolvedValueOnce(csvMapFor(hits));

    const result = await runToolContract(orcidSearchResearchers, {
      given_name: givenName,
      family_name: 'Picard',
    });

    const structured = result.structuredContent as { effectiveQuery: string };
    expect(structured.effectiveQuery).toBe(query);
    expect(structured).toMatchObject({
      results: [{ orcidId: '0000-0003-1321-0843', givenNames: 'Jean-Laurent' }],
    });
    expect(contentText(result)).toContain('Jean-Laurent Picard');
  });

  it('returns matching researchers for a name search', async () => {
    const rows = [
      {
        orcidId: '0000-0001-9522-8779',
        givenNames: 'Jennifer',
        familyNames: 'Doudna',
        creditName: undefined,
        otherNames: [],
        emails: [],
        institutionNames: ['UC Berkeley'],
      },
      {
        orcidId: '0000-0002-1825-0097',
        givenNames: 'Josiah',
        familyNames: 'Carberry',
        creditName: undefined,
        otherNames: [],
        emails: [],
        institutionNames: [],
      },
    ];
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 2, results: rows });
    mockCsvSearch.mockResolvedValueOnce(
      new Map([
        [
          '0000-0001-9522-8779',
          { currentInstitutionNames: ['UC Berkeley'], pastInstitutionNames: ['Yale University'] },
        ],
        ['0000-0002-1825-0097', { currentInstitutionNames: [], pastInstitutionNames: [] }],
      ]),
    );

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      family_name: 'Doudna',
      rows: 10,
      start: 0,
    });
    const result = await orcidSearchResearchers.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.numFound).toBe(2);
    expect(result.rows).toBe(2);
    expect(result.start).toBe(0);
    expect(enrichment.effectiveQuery).toBe('family-name:"Doudna"');
    expect(result.results).toHaveLength(2);
    const researcher = result.results[0]!;
    expect(researcher.orcidId).toBe('0000-0001-9522-8779');
    expect(researcher.orcidUri).toBe('https://orcid.org/0000-0001-9522-8779');
    expect(researcher.givenNames).toBe('Jennifer');
    expect(researcher.familyNames).toBe('Doudna');
    expect(researcher.institutionNames).toEqual(['UC Berkeley']);
    expect(researcher.currentInstitutionNames).toEqual(['UC Berkeley']);
    expect(researcher.pastInstitutionNames).toEqual(['Yale University']);
    expect(result.results[1]!.currentInstitutionNames).toEqual([]);
    expect(result.results[1]!.pastInstitutionNames).toEqual([]);
    expect(enrichment.notice).toBeUndefined();
  });

  it('builds an ANDed query from multiple structured params', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      given_name: 'Jennifer',
      family_name: 'Doudna',
      affiliation: 'UC Berkeley',
      keyword: 'CRISPR',
    });
    await orcidSearchResearchers.handler(input, ctx);

    expect(mockExpandedSearch).toHaveBeenCalled();
    const [callParams] = mockExpandedSearch.mock.calls[0]!;
    expect(callParams.q).toContain('given-names:"Jennifer"');
    expect(callParams.q).toContain('family-name:"Doudna"');
    expect(callParams.q).toContain('affiliation-org-name:"UC Berkeley"');
    expect(callParams.q).toContain('keyword:"CRISPR"');
  });

  it('rejects a call with no search field at input validation instead of searching *:* (#34)', () => {
    const parsed = orcidSearchResearchers.input.safeParse({});

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual([]);
    expect(parsed.error?.issues[0]?.message).toMatch(/at least one/i);
  });

  it('accepts `query` on its own and compiles it as the single clause', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 3, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ query: 'grant-numbers:"NE/000393/1"' });
    await orcidSearchResearchers.handler(input, ctx);

    expect(getEnrichment(ctx).effectiveQuery).toBe('grant-numbers:"NE/000393/1"');
  });

  it('adds notice enrichment when no results found', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'XyzNoMatch' });
    await orcidSearchResearchers.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('No results found');
    expect(mockCsvSearch).not.toHaveBeenCalled();
  });

  describe('empty-result advice (#118, #130)', () => {
    const EMPTY =
      'No results found. Try fewer constraints, verify spelling, or use the query field with Solr syntax.';
    const ROR =
      "ror_id matches only organizations deposited with this ROR ID, so affiliations recorded by GRID ID, Ringgold ID, or name alone are missed: to find people who worked or studied there, search affiliation with the organization's name in place of ror_id.";

    it.each([
      [{ family_name: 'Xyzzyqx' }, EMPTY],
      [{ family_name: 'Xyzzyqx', affiliation: '  ', keyword: '' }, EMPTY],
      // Every accented spelling was searched, so no advice about accents.
      [{ affiliation: 'Universite de Montreal' }, EMPTY],
      [{ keyword: "Alzheimer's disease", family_name: 'Xyzzyqx' }, EMPTY],
      [{ ror_id: '04h9pn542', family_name: 'Steinegger' }, `${EMPTY} ${ROR}`],
      [{ ror_id: 'https://ror.org/04h9pn542', affiliation: 'Seoul' }, `${EMPTY} ${ROR}`],
      [{ ror_id: '04h9pn542', keyword: 'proteins' }, `${EMPTY} ${ROR}`],
    ])('a search for %o that matches nothing says: %s', async (input, notice) => {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

      const result = await runToolContract(orcidSearchResearchers, input);

      expect(result.isError).toBeFalsy();
      expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
      expect(contentText(result)).toContain(notice);
    });

    it('adds no advice to a page with results', async () => {
      const hit = {
        orcidId: '0000-0001-8781-9753',
        givenNames: 'Martin',
        familyNames: 'Steinegger',
        otherNames: [],
        emails: [],
        institutionNames: ['Seoul National University'],
      };
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [hit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([hit]));

      const result = await runToolContract(orcidSearchResearchers, {
        ror_id: '04h9pn542',
        affiliation: 'Seoul National University',
        keyword: 'proteins',
      });

      expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
      expect(contentText(result)).not.toContain('unaccented');
      expect(contentText(result)).not.toContain('GRID ID');
    });
  });

  describe('spellings a record holds that the value does not type (#130, #127)', () => {
    const hit = {
      orcidId: '0000-0002-1825-0097',
      givenNames: 'Josiah',
      familyNames: 'Müller',
      otherNames: [],
      emails: [],
      institutionNames: ['Université de Montréal'],
    };

    /** Run the tool and return the query both endpoints received, with the tool's result. */
    async function searched(input: Record<string, unknown>) {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [hit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([hit]));
      const result = await runToolContract(orcidSearchResearchers, input);
      const q = mockExpandedSearch.mock.calls[0]![0].q as string;
      expect(mockCsvSearch.mock.calls[0]![0].q).toBe(q);
      // The letter patterns are sent, never shown.
      const { effectiveQuery } = result.structuredContent as { effectiveQuery: string };
      expect(effectiveQuery).toBe(spelledOut(q));
      expect(effectiveQuery).not.toContain('complexphrase');
      expect(contentText(result)).toContain('**Effective Query:**');
      expect(contentText(result)).not.toContain('complexphrase');
      return { q, result };
    }

    it.each([
      ['given_name', 'given-names', 'Joao', ['joão'], ['joäu']],
      ['family_name', 'family-name', 'Muller', ['müller'], ['möller']],
      [
        'affiliation',
        'affiliation-org-name',
        'Universite Laval',
        ['université', 'laval'],
        ['laval', 'université'],
      ],
      ['keyword', 'keyword', 'genetica', ['genética'], ['genetico']],
    ])(
      '%s searches accented spellings in %s beside the value as typed',
      async (field, orcidField, value, reached, notReached) => {
        const { q, result } = await searched({ [field]: value });

        expect(spelledOut(q)).toBe(`${orcidField}:"${value}"`);
        expect(everyWeight(q)).toBe('^=0.1');
        expect(reachesWords(q, orcidField, ...reached)).toBe(true);
        expect(reachesWords(q, orcidField, ...notReached)).toBe(false);
        expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
      },
    );

    it('ANDs every field in both halves, so an added record never outranks one matched as typed', async () => {
      const pmidClause = String.raw`pmid-self:/ *(([pP][uU][bB][mM][eE][dD] )?[pP][mM][iI][dD]\:? *|[pP][uU][bB][mM][eE][dD]([ \-]?[iI][dD])?\:? *|(https?\:\/\/)?((www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/))?22745249[ .\/]*/`;
      const { q } = await searched({
        given_name: 'Jose',
        family_name: 'Garcia',
        pmid: '22745249',
      });

      expect(spelledOut(q)).toBe(`given-names:"Jose" AND family-name:"Garcia" AND ${pmidClause}`);
      const every = everySpelling(q) ?? '';
      expect(every).toContain(pmidClause);
      expect(reachesWords(every, 'given-names', 'josé')).toBe(true);
      expect(reachesWords(every, 'family-name', 'garcía')).toBe(true);
    });

    it('keeps a raw query ahead of every embedded clause, where its phrase slop still counts', async () => {
      const raw = 'credit-name:"Maria Lopez"~2';
      const { q } = await searched({ family_name: 'Garcia Marquez', query: raw });

      expect(spelledOut(q)).toBe(`family-name:"Garcia Marquez" AND (${raw})`);
      expect(q.split(raw)).toHaveLength(3);
      expect(q.lastIndexOf(raw)).toBeLessThan(q.indexOf('_query_:'));
      expect(reachesWords(q, 'family-name', 'garcía', 'márquez')).toBe(true);
    });

    it.each([
      [{ given_name: 'J. A.' }],
      [{ family_name: '山中 伸弥' }],
      [{ keyword: '12-34' }],
      [{ grant_number: 'R01 GM123' }],
      [{ external_id: 'K-7015-2017' }],
      [{ query: 'family-name:Muller' }],
    ])('adds no accented or character-reference spelling for %o', async (input) => {
      const { q } = await searched(input);

      expect(everySpelling(q)).toBeUndefined();
      expect(q).not.toContain('_query_');
    });

    it('echoes the query without its letter patterns when ORCID rejects it', async () => {
      mockExpandedSearch.mockRejectedValueOnce(new McpError(JsonRpcErrorCode.InvalidParams, '400'));

      const result = await runToolContract(orcidSearchResearchers, {
        family_name: 'Muller',
        query: 'nosuchfield:x',
      });

      expect(everySpelling(mockExpandedSearch.mock.calls[0]![0].q)).toBeDefined();
      expect((result.structuredContent as { error: { message: string } }).error.message).toBe(
        'ORCID could not complete the search for query: family-name:"Muller" AND (nosuchfield:x)',
      );
    });

    it('searches an affiliation as a record holds it with character references (#127)', async () => {
      const { q } = await searched({ affiliation: 'Northwest A & F University' });

      expect(spelledOut(q)).toBe('affiliation-org-name:"Northwest A \\& F University"');
      expect(everySpelling(q)).toContain('"Northwest A \\&amp; F University"');
    });

    it.each(['given_name', 'family_name', 'affiliation', 'keyword'] as const)(
      'describes %s as reaching accented spellings from an unaccented value',
      (field) => {
        const { description } = orcidSearchResearchers.input.shape[field];
        expect(description).toContain('finds every accented spelling');
        expect(description).not.toContain('only unaccented');
      },
    );

    it('uses &apos; (never &#39;) for personal names and character references for keywords (#127, #145)', async () => {
      const { q } = await searched({ family_name: "D'Souza", keyword: 'R&D "lab"' });

      expect(spelledOut(q)).toContain(String.raw`"D\&apos;Souza"`);
      expect(q).not.toContain('#39;');
      expect(everySpelling(q)).toContain(String.raw`keyword:("R\&amp;D \&quot;lab\&quot;")`);
    });
  });

  describe('hyphenated personal names (#144), personal-name &apos; and keyword references (#145), and accents recovery (#137)', () => {
    const sampleHit = {
      orcidId: '0000-0002-4906-0771',
      givenNames: 'Xiaoming',
      familyNames: 'Wang',
      otherNames: [],
      emails: [],
      institutionNames: ['Nankai University'],
    };

    it('characterizes non-personal hyphenated values and joined names remaining single unjoined phrases', async () => {
      for (const [input, expected] of [
        [
          { affiliation: 'Max-Planck-Institute' },
          String.raw`affiliation-org-name:"Max\-Planck\-Institute"`,
        ],
        [{ keyword: 'COVID-19' }, String.raw`keyword:"COVID\-19"`],
        [{ given_name: 'Xiaoming' }, 'given-names:"Xiaoming"'],
      ] as const) {
        mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [sampleHit] });
        mockCsvSearch.mockResolvedValueOnce(csvMapFor([sampleHit]));
        const result = await runToolContract(orcidSearchResearchers, input);
        expect((result.structuredContent as { effectiveQuery: string }).effectiveQuery).toBe(
          expected,
        );
      }
    });

    it('searches joined spellings for hyphenated given_name and family_name with typed boosted ahead (#144)', async () => {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 222, results: [sampleHit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([sampleHit]));
      const r1 = await runToolContract(orcidSearchResearchers, {
        given_name: 'Xiao-Ming',
        family_name: 'Wang',
      });
      const q1 = mockExpandedSearch.mock.calls[0]![0].q as string;
      expect(spelledOut(q1)).toBe(
        String.raw`given-names:("Xiao\-Ming"^4 OR "XiaoMing") AND family-name:"Wang"`,
      );
      expect((r1.structuredContent as { effectiveQuery: string }).effectiveQuery).toBe(
        spelledOut(q1),
      );
      expect(contentText(r1)).toContain('0000-0002-4906-0771');

      mockExpandedSearch.mockResolvedValueOnce({ numFound: 22, results: [sampleHit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([sampleHit]));
      await runToolContract(orcidSearchResearchers, { family_name: 'Al-Mansoor' });
      const q2 = mockExpandedSearch.mock.calls[1]![0].q as string;
      expect(spelledOut(q2)).toBe(String.raw`family-name:("Al\-Mansoor"^4 OR "AlMansoor")`);

      mockExpandedSearch.mockResolvedValueOnce({ numFound: 22, results: [sampleHit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([sampleHit]));
      await runToolContract(orcidSearchResearchers, { given_name: 'Xiao–Ming' });
      const q3 = mockExpandedSearch.mock.calls[2]![0].q as string;
      expect(spelledOut(q3)).toBe('given-names:("Xiao–Ming"^4 OR "XiaoMing")');
    });

    it('searches &apos; for apostrophe personal names, combined dash+apostrophe, and &amp; for keywords (#144, #145)', async () => {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 3, results: [sampleHit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([sampleHit]));
      await runToolContract(orcidSearchResearchers, {
        given_name: 'Audrey',
        family_name: "O'Neill",
      });
      const q1 = mockExpandedSearch.mock.calls[0]![0].q as string;
      expect(spelledOut(q1)).toBe(
        String.raw`given-names:"Audrey" AND family-name:("O'Neill" OR "O’Neill" OR "O\&apos;Neill")`,
      );

      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [sampleHit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([sampleHit]));
      await runToolContract(orcidSearchResearchers, { family_name: "O'Brien-Smith" });
      const q2 = mockExpandedSearch.mock.calls[1]![0].q as string;
      expect(spelledOut(q2)).toBe(
        String.raw`family-name:("O'Brien\-Smith"^4 OR "O’Brien\-Smith"^4 OR "O\&apos;Brien\-Smith"^4 OR "O'BrienSmith" OR "O’BrienSmith" OR "O\&apos;BrienSmith")`,
      );

      mockExpandedSearch.mockResolvedValueOnce({ numFound: 54, results: [sampleHit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([sampleHit]));
      await runToolContract(orcidSearchResearchers, { keyword: 'R&D Management' });
      const q3 = mockExpandedSearch.mock.calls[2]![0].q as string;
      expect(spelledOut(q3)).toBe(String.raw`keyword:"R\&D Management"`);
      expect(everySpelling(q3)).toContain(String.raw`keyword:("R\&amp;D Management")`);
    });

    it('advises shortening the longest value or typing missing accents when every-spelling exceeds URL limit (#137)', async () => {
      const aff =
        'Universidad Nacional de Educación a Distancia Facultad de Ciencias Económicas y Empresariales Departamento de Administración';
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [sampleHit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([sampleHit]));

      const result = await runToolContract(orcidSearchResearchers, { affiliation: aff });
      const expectedNotice =
        'affiliation matched as typed, without accents, and with either apostrophe, but in no other spelling, because adding the rest would make the request longer than ORCID accepts: shorten the longest value so every spelling fits, or type any missing accents.';
      expect((result.structuredContent as { notice?: string }).notice).toBe(expectedNotice);
      expect(contentText(result)).toContain(expectedNotice);
    });
  });

  describe('spelling variants that would exceed ORCID request size (#117)', () => {
    /** The longest search URL the server sends with variants (ORCID refused 7,742 characters). */
    const LIMIT = 7_600;
    /** The csv-search URL a first page of 20 sends for `q`: the longer of the call's two requests. */
    const csvUrlLength = (q: string) =>
      `https://pub.orcid.org/v3.0/csv-search/?${new URLSearchParams({ q, rows: '20', start: '0', fl: CSV_SEARCH_COLUMNS.join(',') })}`
        .length;
    const affiliationOf = (length: number) => `King's ${'a'.repeat(length)}`;
    const spelled = (value: string) =>
      `affiliation-org-name:("${value}" OR "${value.replaceAll("'", '’')}")`;
    const typed = (value: string) => `affiliation-org-name:"${value}"`;
    /** The longest affiliation whose two spellings still fit. */
    let fits = 0;
    while (csvUrlLength(spelled(affiliationOf(fits + 1))) <= LIMIT) fits++;
    const hit = {
      orcidId: '0000-0002-1825-0097',
      givenNames: 'Josiah',
      familyNames: 'Carberry',
      otherNames: [],
      emails: [],
      institutionNames: [],
    };

    const ACCENTS_LEFT_OUT =
      'matched as typed, without accents, and with either apostrophe, but in no other spelling, because adding the rest would make the request longer than ORCID accepts: shorten the longest value so every spelling fits, or type any missing accents.';

    /** Search for `input` and return the query sent and the notice. */
    async function narrowed(input: Record<string, unknown>) {
      mockExpandedSearch.mockReset();
      mockCsvSearch.mockReset();
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [hit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([hit]));
      const result = await runToolContract(orcidSearchResearchers, input);
      const { notice } = result.structuredContent as { notice?: string };
      if (notice) expect(contentText(result)).toContain(notice);
      return { q: mockExpandedSearch.mock.calls[0]![0].q as string, notice };
    }

    it('leaves out only the accented spellings from the first length they do not fit (#130)', async () => {
      const nameOf = (length: number) => `O'Brien ${'e'.repeat(length)}`;
      let longest = 0;
      let first: { q: string; notice?: string | undefined } | undefined;
      for (let length = 1; length < 200 && !first; length++) {
        const sent = await narrowed({ family_name: nameOf(length), given_name: 'J.' });
        if (sent.notice) first = sent;
        else {
          longest = length;
          expect(everySpelling(sent.q)).toBeDefined();
          expect(csvUrlLength(sent.q)).toBeLessThanOrEqual(LIMIT);
        }
      }
      expect(longest).toBeGreaterThan(40);
      expect(first?.q).toBe(
        `given-names:J* AND family-name:("${nameOf(longest + 1)}" OR "${nameOf(longest + 1).replaceAll("'", '’')}" OR "${nameOf(longest + 1).replaceAll("'", '\\&apos;')}")`,
      );
      expect(first?.notice).toBe(`family_name ${ACCENTS_LEFT_OUT}`);
    });

    it('names every field whose accented spellings were left out, and no other', async () => {
      const { q, notice } = await narrowed({
        given_name: 'Jose',
        family_name: '山中',
        affiliation: 'e'.repeat(200),
        keyword: 'genetica',
        doi: '10.1126/science.1225829',
      });

      expect(everySpelling(q)).toBeUndefined();
      expect(notice).toBe(`given_name, affiliation, and keyword ${ACCENTS_LEFT_OUT}`);
    });

    it('leaves the spellings the value gives out only when they do not fit either', async () => {
      const value = affiliationOf(fits);
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [hit] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([hit]));

      const result = await runToolContract(orcidSearchResearchers, { affiliation: value });

      expect(csvUrlLength(spelled(value))).toBeLessThanOrEqual(LIMIT);
      expect(mockExpandedSearch.mock.calls[0]![0].q).toBe(spelled(value));
      expect((result.structuredContent as { notice?: string }).notice).toBe(
        `affiliation ${ACCENTS_LEFT_OUT}`,
      );
    });

    it.each([
      [{}, 'affiliation matched'],
      [{ family_name: "O'Brien" }, 'family_name and affiliation matched'],
      // Initials and a value with no accent or character-reference spellings compile the same either way.
      [{ given_name: 'J.', keyword: '12-34' }, 'affiliation matched'],
      [
        { given_name: 'Josiah', family_name: 'Carberry' },
        'given_name, family_name, and affiliation matched',
      ],
      [
        { given_name: 'José', family_name: "D'Souza", keyword: "Alzheimer's disease" },
        'given_name, family_name, affiliation, and keyword matched',
      ],
    ])(
      'searches one character more only as typed, beside %o, and says so',
      async (beside, fields) => {
        const value = affiliationOf(fits + 1);
        mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [hit] });
        mockCsvSearch.mockResolvedValueOnce(csvMapFor([hit]));

        const result = await runToolContract(orcidSearchResearchers, {
          affiliation: value,
          ...beside,
        });

        const q = mockExpandedSearch.mock.calls[0]![0].q as string;
        expect(q).toContain(typed(value));
        expect(q).not.toContain('’');
        expect(q).not.toContain('given-and-family-names');
        const notice = `${fields} only as typed, without accent, apostrophe, or other spelling variants, because adding them would make the request longer than ORCID accepts.`;
        expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
        expect(contentText(result)).toContain(notice);
      },
    );

    it('sends a value too long even as typed in that one spelling, and fails with query_failed', async () => {
      const value = affiliationOf(LIMIT);
      mockExpandedSearch.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.InvalidParams, 'ORCID returned 400'),
      );

      const result = await runToolContract(orcidSearchResearchers, { affiliation: value });

      expect(mockExpandedSearch.mock.calls[0]![0].q).toBe(typed(value));
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'query_failed' } },
      });
    });

    describe('a DOI whose punctuation spellings would not fit (#121)', () => {
      const DOI_PREFIX = String.raw`(([hH][tT][tT][pP][sS]?\:\/\/)?([dD][xX]\.|[wW][wW][wW]\.)?[dD][oO][iI]\.[oO][rR][gG]\/|[dD][oO][iI]\:)?`;
      /** A DOI of `count` `<` characters, the punctuation ORCID stores in the most spellings. */
      const doiOf = (count: number) => `10.1000/${'<'.repeat(count)}`;
      /** The clause with every stored spelling of the slash and of each `<`. */
      const spelledDoi = (count: number) =>
        String.raw`doi-self:/${DOI_PREFIX}10\.1000(\/|\%2[fF])${String.raw`(\<|\%3[cC]|\&(amp\;)*(lt|\#60)\;)`.repeat(count)}[.,]*/`;
      /** The typed clause: every character as itself. */
      const typedDoi = (count: number) =>
        String.raw`doi-self:/${DOI_PREFIX}10\.1000\/${String.raw`\<`.repeat(count)}[.,]*/`;
      /** The most `<` characters whose spelled clause still fits. */
      let fitsDoi = 0;
      while (csvUrlLength(spelledDoi(fitsDoi + 1)) <= LIMIT) fitsDoi++;
      const DOI_ONLY =
        'doi matched only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts.';

      /** ORCID refuses a request longer than it accepts; anything shorter finds `hit`. */
      function serveUpToLimit() {
        mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) => {
          if (csvUrlLength(q) > LIMIT) {
            throw new McpError(JsonRpcErrorCode.InvalidParams, 'ORCID returned HTTP 400.');
          }
          return { numFound: 1, results: [hit] };
        });
        mockCsvSearch.mockResolvedValue(csvMapFor([hit]));
      }

      it('searches every spelling of a DOI whose request still fits', async () => {
        serveUpToLimit();

        const result = await runToolContract(orcidSearchResearchers, { doi: doiOf(fitsDoi) });

        expect(mockExpandedSearch.mock.calls[0]![0].q).toBe(spelledDoi(fitsDoi));
        expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
      });

      it.each([
        [fitsDoi + 1, {}, DOI_ONLY],
        // 158 characters: ORCID answers this DOI's typed clause.
        [150, {}, DOI_ONLY],
        [
          150,
          { affiliation: "King's College" },
          'affiliation matched only as typed, without accent, apostrophe, or other spelling variants, and doi only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts.',
        ],
      ])(
        'searches a DOI of %i < characters, beside %o, with the typed clause, and says so',
        async (count, beside, notice) => {
          serveUpToLimit();

          const result = await runToolContract(orcidSearchResearchers, {
            doi: doiOf(count),
            ...beside,
          });

          expect(result.isError).toBeFalsy();
          const q = mockExpandedSearch.mock.calls[0]![0].q as string;
          expect(q).toContain(typedDoi(count));
          expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
          expect(contentText(result)).toContain(notice);
        },
      );
    });
  });

  it('adds notice enrichment when pagination overshoots numFound', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 5, results: [] });

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Smith', start: 100 });
    await orcidSearchResearchers.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('Offset 100 exceeds numFound');
    expect(mockCsvSearch).not.toHaveBeenCalled();
  });

  it('surfaces a service error as the query_failed contract, keeping the original as cause', async () => {
    const upstream = new Error('Connection refused');
    mockExpandedSearch.mockRejectedValueOnce(upstream);

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Smith' });
    const err = (await Promise.resolve(orcidSearchResearchers.handler(input, ctx)).catch(
      (e: unknown) => e,
    )) as McpError;

    expect(err).toBeInstanceOf(McpError);
    expect(err.data?.reason).toBe('query_failed');
    expect(err.cause).toBe(upstream);
  });

  it('passes refused client credentials through for the operator, not as query_failed', async () => {
    const refused = credentialsRefused(401, 'the configured client credentials');
    mockExpandedSearch.mockRejectedValueOnce(refused);

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Smith' });
    const err = await Promise.resolve(orcidSearchResearchers.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(err).toBe(refused);
  });

  it('formats output with ORCID IDs and institution info', () => {
    const output = orcidSearchResearchers.output.parse({
      results: [
        {
          orcidId: '0000-0001-9522-8779',
          orcidUri: 'https://orcid.org/0000-0001-9522-8779',
          givenNames: 'Jennifer',
          familyNames: 'Doudna',
          otherNames: ['J. Doudna'],
          institutionNames: ['UC Berkeley'],
        },
      ],
      rows: 1,
      start: 0,
    });

    const blocks = orcidSearchResearchers.format!(output);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.type).toBe('text');
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('0000-0001-9522-8779');
    expect(text).toContain('https://orcid.org/0000-0001-9522-8779');
    expect(text).toContain('Jennifer Doudna');
    expect(text).toContain('UC Berkeley');
  });

  it('rejects start above the ORCID Public API cap of 10,000', () => {
    expect(() =>
      orcidSearchResearchers.input.parse({ family_name: 'Smith', start: 10001 }),
    ).toThrow();
  });

  it('accepts start at the inclusive 10,000 boundary', () => {
    const input = orcidSearchResearchers.input.parse({ family_name: 'Smith', start: 10000 });
    expect(input.start).toBe(10000);
  });

  it('formats empty results', () => {
    const output = orcidSearchResearchers.output.parse({
      results: [],
      rows: 0,
      start: 0,
    });

    const blocks = orcidSearchResearchers.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('No results');
  });

  // #23 — disclosure of the ORCID Public API 10,000-offset retrieval ceiling.
  const stubResults = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      orcidId: `0000-0000-0000-${String(i).padStart(4, '0')}`,
      otherNames: [] as string[],
      emails: [] as string[],
      institutionNames: [] as string[],
    }));

  it('sets truncated false and omits nextStart when all matches fit below the cap', async () => {
    const rows = stubResults(2);
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 2, results: rows });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor(rows));

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Doudna', rows: 20, start: 0 });
    const result = await orcidSearchResearchers.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.truncated).toBe(false);
    expect(result.nextStart).toBeUndefined();
    expect(enrichment.notice).toBeUndefined();
  });

  it('emits nextStart when more matches remain below the cap', async () => {
    const rows = stubResults(20);
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 100, results: rows });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor(rows));

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Smith', rows: 20, start: 0 });
    const result = await orcidSearchResearchers.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(result.nextStart).toBe(20);
    expect(enrichment.truncated).toBe(false);
    expect(enrichment.notice).toBeUndefined();
  });

  it('flags truncated with a ceiling notice and a still-reachable nextStart when numFound exceeds 10,000', async () => {
    const rows = stubResults(20);
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 24043, results: rows });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor(rows));

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({ family_name: 'Smith', rows: 20, start: 0 });
    const result = await orcidSearchResearchers.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.truncated).toBe(true);
    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('10,000');
    expect(enrichment.notice).toMatch(/narrow|partition/i);
    // Below the ceiling, the next page is still reachable.
    expect(result.nextStart).toBe(20);
  });

  it('keeps truncated true but omits nextStart on the final reachable page at start 10,000', async () => {
    const rows = stubResults(20);
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 24043, results: rows });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor(rows));

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      family_name: 'Smith',
      rows: 20,
      start: 10000,
    });
    const result = await orcidSearchResearchers.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(enrichment.truncated).toBe(true);
    expect(result.start).toBe(10000);
    expect(result.nextStart).toBeUndefined();
    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('10,000');
  });

  it('offers nextStart at the inclusive 10,000 boundary when it is the last legal page', async () => {
    const rows = stubResults(20);
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 24043, results: rows });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor(rows));

    const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
    const input = orcidSearchResearchers.input.parse({
      family_name: 'Smith',
      rows: 20,
      start: 9980,
    });
    const result = await orcidSearchResearchers.handler(input, ctx);

    // endStart = 9980 + 20 = 10000 → inclusive boundary, still the last reachable page.
    expect(result.nextStart).toBe(10000);
  });

  it('renders Next Start in the content trailer when nextStart is present', () => {
    const output = orcidSearchResearchers.output.parse({
      results: [],
      rows: 20,
      start: 0,
      nextStart: 20,
    });

    const blocks = orcidSearchResearchers.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('Next Start');
    expect(text).toContain('20');
  });
});

describe('orcidSearchResearchers — rendered page shape (characterization)', () => {
  it('renders the header and every record block exactly', () => {
    const output = orcidSearchResearchers.output.parse({
      results: [
        {
          orcidId: '0000-0001-9161-999X',
          orcidUri: 'https://orcid.org/0000-0001-9161-999X',
          givenNames: 'Jennifer',
          familyNames: 'Doudna',
          creditName: 'Jennifer A. Doudna',
          otherNames: ['J. A. Doudna', 'Jennifer Anne Doudna'],
          institutionNames: ['University of California, Berkeley', 'Gladstone Institutes'],
        },
        {
          orcidId: '0000-0002-1825-0097',
          orcidUri: 'https://orcid.org/0000-0002-1825-0097',
          otherNames: [],
          institutionNames: [],
        },
      ],
      rows: 2,
      start: 40,
      nextStart: 42,
    });

    const blocks = orcidSearchResearchers.format!(output);
    expect(blocks).toEqual([
      {
        type: 'text',
        text: [
          '## ORCID Search Results',
          '**Returned:** 2 | **Offset:** 40',
          '**Next Start:** 42',
          '',
          '### Jennifer A. Doudna',
          '**ORCID iD:** 0000-0001-9161-999X',
          '**ORCID URI:** https://orcid.org/0000-0001-9161-999X',
          '**Name:** Jennifer Doudna',
          '**Credit Name:** Jennifer A. Doudna',
          '**Other Names:** J. A. Doudna, Jennifer Anne Doudna',
          '**Institutions:** University of California, Berkeley; Gladstone Institutes',
          '',
          '### 0000-0002-1825-0097',
          '**ORCID iD:** 0000-0002-1825-0097',
          '**ORCID URI:** https://orcid.org/0000-0002-1825-0097',
          '',
        ].join('\n'),
      },
    ]);
  });

  it('returns an uncut default page with both surfaces intact', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      orcidId: `0000-0000-0001-${String(i).padStart(4, '0')}`,
      givenNames: 'Jane',
      familyNames: 'Smith',
      otherNames: [],
      emails: [],
      institutionNames: ['Example University'],
    }));
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 24, results: rows });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor(rows));

    const result = await runToolContract(orcidSearchResearchers, { family_name: 'Smith' });
    const structured = result.structuredContent as {
      results: unknown[];
      rows: number;
      start: number;
      nextStart?: number;
      numFound: number;
      truncated: boolean;
      notice?: string;
    };

    expect(structured.results).toHaveLength(20);
    expect(structured).toMatchObject({
      rows: 20,
      start: 0,
      nextStart: 20,
      numFound: 24,
      truncated: false,
    });
    expect(structured.notice).toBeUndefined();
    expect(contentText(result)).toContain('**Returned:** 20 | **Offset:** 0\n**Next Start:** 20');
    expect(contentText(result)).toContain('**Total Found:** 24');
  });
});

describe('orcidSearchResearchers — page size (#79)', () => {
  const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

  type Researcher = {
    orcidId: string;
    givenNames?: string;
    familyNames?: string;
    creditName?: string;
    otherNames: string[];
    emails: string[];
    institutionNames: string[];
  };

  /** A registry of `total` researchers whose record size varies with the index. */
  function registry(total: number, nameless = false): Researcher[] {
    return Array.from({ length: total }, (_, i) => ({
      orcidId: `0000-0000-${String(Math.floor(i / 10_000)).padStart(4, '0')}-${String(i % 10_000).padStart(4, '0')}`,
      ...(!nameless && i % 7 !== 0 && { givenNames: `Given${i}` }),
      ...(!nameless && { familyNames: 'Smith' }),
      ...(!nameless && i % 5 === 0 && { creditName: `G. Smith ${i}` }),
      otherNames: !nameless && i % 3 === 0 ? [`Alias ${i}`] : [],
      emails: [],
      institutionNames: nameless
        ? []
        : Array.from({ length: i % 6 }, (_, k) => `Institution ${k} of record ${i}`),
    }));
  }

  /** Serve `records` the way ORCID pages them: a slice at `start` of at most `rows`. */
  function serve(records: Researcher[], numFound = records.length) {
    mockExpandedSearch.mockImplementation(
      async ({ rows, start }: { rows: number; start: number }) => ({
        numFound,
        results: records.slice(start, start + rows),
      }),
    );
    mockCsvSearch.mockImplementation(async ({ rows, start }: { rows: number; start: number }) =>
      csvMapFor(records.slice(start, start + rows)),
    );
  }

  type Page = {
    results: { orcidId: string }[];
    rows: number;
    start: number;
    nextStart?: number;
    numFound: number;
    truncated: boolean;
    notice?: string;
  };

  it('returns rows 1,000 results when numFound exceeds 1,000, and continues at 1,000', async () => {
    const records = registry(2_500);
    serve(records);

    const first = await runToolContract(orcidSearchResearchers, {
      family_name: 'Smith',
      rows: 1000,
    });
    const page1 = first.structuredContent as Page;

    expect(first.isError).toBeFalsy();
    expect(page1).toMatchObject({ rows: 1000, start: 0, nextStart: 1000, numFound: 2_500 });
    expect(page1.truncated).toBe(false);
    expect(page1).not.toHaveProperty('notice');
    expect(page1.results.map((r) => r.orcidId)).toEqual(
      records.slice(0, 1000).map((r) => r.orcidId),
    );
    expect(contentText(first)).toContain(
      '**Returned:** 1000 | **Offset:** 0\n**Next Start:** 1000',
    );
    expect(contentText(first).match(/^### /gm)).toHaveLength(1000);

    const last = await runToolContract(orcidSearchResearchers, {
      family_name: 'Smith',
      rows: 1000,
      start: 2000,
    });
    const page3 = last.structuredContent as Page;
    expect(page3.rows).toBe(500);
    expect(page3).not.toHaveProperty('nextStart');
  });

  it.each([1001, 10000])(
    'asks ORCID for 1,000 rows when %i are requested, with a notice naming both sizes',
    async (rows) => {
      serve(registry(2_500));

      const result = await runToolContract(orcidSearchResearchers, { family_name: 'Smith', rows });
      const page = result.structuredContent as Page;

      expect(mockExpandedSearch.mock.calls.at(-1)?.[0]).toMatchObject({ rows: 1000 });
      const notice = `Requested rows ${rows}; effective cap 1000 results.`;
      expect(page).toMatchObject({ rows: 1000, nextStart: 1000, notice });
      expect(contentText(result)).toContain(`> ${notice}`);
    },
  );

  it('returns an oversized first record inside a full page instead of ending the page at it', async () => {
    serve([
      {
        orcidId: '0000-0000-0000-0001',
        familyNames: 'Smith',
        otherNames: [],
        emails: [],
        // ~85 KB on its own: past the 64,000 bytes that once ended a page after it.
        institutionNames: Array.from(
          { length: 2_500 },
          (_, k) => `Institution number ${k} of many`,
        ),
      },
      ...registry(5),
    ]);

    const result = await runToolContract(orcidSearchResearchers, { family_name: 'Smith' });
    const page = result.structuredContent as Page;

    expect(bytesOf(result.structuredContent)).toBeGreaterThan(64_000);
    expect(page.rows).toBe(6);
    expect(page.results[0]?.orcidId).toBe('0000-0000-0000-0001');
    expect(page).not.toHaveProperty('nextStart');
  });

  it('omits nextStart when the page ends past the 10,000-offset ceiling', async () => {
    const records = registry(11_000);
    serve(records, 24_632);

    const result = await runToolContract(orcidSearchResearchers, {
      family_name: 'Smith',
      rows: 1000,
      start: 9_990,
    });
    const page = result.structuredContent as Page;

    expect(page.rows).toBe(1000);
    expect(page.nextStart).toBeUndefined();
    expect(page.truncated).toBe(true);
    expect(page.notice).toContain('10,000');
  });
});

describe('orcidSearchResearchers — blank input is rejected at the schema (#34)', () => {
  it.each([
    ['no field at all', {}],
    ['only whitespace-only structured fields', { given_name: '   ', family_name: '\t' }],
    ['only a whitespace-only raw query', { query: '  ' }],
    ['only a whitespace-only grant number', { grant_number: ' ' }],
    ['a DOI that is only a URL prefix', { doi: 'https://doi.org/' }],
    ['a PMID that is only a URL prefix', { pmid: 'https://pubmed.ncbi.nlm.nih.gov/' }],
  ])(
    'rejects %s with invalid_arguments and a recovery hint naming the fields',
    async (_, input) => {
      const result = await runToolContract(orcidSearchResearchers, input);

      expect(result.isError).toBe(true);
      const error = (
        result.structuredContent as {
          error: { code: number; data: { reason: string; recovery: { hint: string } } };
        }
      ).error;
      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error.data.reason).toBe('invalid_arguments');
      for (const field of [
        'given_name',
        'family_name',
        'doi',
        'pmid',
        'grant_number',
        'external_id',
        'peer_review_issn',
        'query',
      ]) {
        expect(error.data.recovery.hint).toContain(field);
      }
      expect(contentText(result)).toContain(error.data.recovery.hint);
      expect(contentText(result)).toContain('(reason invalid_arguments)');
      expect(mockExpandedSearch).not.toHaveBeenCalled();
      expect(mockCsvSearch).not.toHaveBeenCalled();
    },
  );

  it('still succeeds for a meaningful query that matches nothing, carrying the empty-result notice', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const result = await runToolContract(orcidSearchResearchers, { family_name: 'Xyzzyqx' });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as { notice?: string; numFound: number };
    expect(structured.numFound).toBe(0);
    expect(structured.notice).toContain('No results found');
    expect(contentText(result)).toContain('No results found');
    expect(mockCsvSearch).not.toHaveBeenCalled();
  });
});

describe('orcidSearchResearchers — current/past institution enrichment (#95)', () => {
  const ROW_PAST_ONLY = {
    orcidId: '0000-0002-9544-0257',
    givenNames: 'Alice',
    familyNames: 'Former',
    otherNames: [],
    emails: [],
    institutionNames: ['Stanford University', 'Colgate University'],
  };
  const ROW_CURRENT_ONLY = {
    orcidId: '0000-0001-9287-145X',
    givenNames: 'Bob',
    familyNames: 'Active',
    otherNames: [],
    emails: [],
    institutionNames: ['Stanford University School of Medicine'],
  };

  it('joins currentInstitutionNames and pastInstitutionNames on both surfaces, rendering empty sides as none', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 2,
      results: [ROW_PAST_ONLY, ROW_CURRENT_ONLY],
    });
    mockCsvSearch.mockResolvedValueOnce(
      new Map([
        [
          ROW_PAST_ONLY.orcidId,
          {
            currentInstitutionNames: [],
            pastInstitutionNames: ['Stanford University', 'Colgate University'],
          },
        ],
        [
          ROW_CURRENT_ONLY.orcidId,
          {
            currentInstitutionNames: ['Stanford University School of Medicine'],
            pastInstitutionNames: [],
          },
        ],
      ]),
    );

    const result = await runToolContract(orcidSearchResearchers, {
      query: 'grant-numbers:R01GM*',
      rows: 2,
    });
    const structured = result.structuredContent as {
      results: {
        orcidId: string;
        institutionNames: string[];
        currentInstitutionNames?: string[];
        pastInstitutionNames?: string[];
      }[];
      notice?: string;
    };
    const text = contentText(result);

    expect(result.isError).toBeFalsy();
    expect(mockCsvSearch).toHaveBeenCalledTimes(1);
    expect(mockCsvSearch.mock.calls[0]?.[0]).toEqual({
      q: 'grant-numbers:R01GM*',
      rows: 2,
      start: 0,
    });
    expect(structured.notice).toBeUndefined();
    expect(structured.results[0]).toMatchObject({
      orcidId: ROW_PAST_ONLY.orcidId,
      institutionNames: ['Stanford University', 'Colgate University'],
      currentInstitutionNames: [],
      pastInstitutionNames: ['Stanford University', 'Colgate University'],
    });
    expect(structured.results[1]).toMatchObject({
      orcidId: ROW_CURRENT_ONLY.orcidId,
      currentInstitutionNames: ['Stanford University School of Medicine'],
      pastInstitutionNames: [],
    });
    expect(text).toContain(
      '**Current Institutions:** none\n**Past Institutions:** Stanford University; Colgate University',
    );
    expect(text).toContain(
      '**Current Institutions:** Stanford University School of Medicine\n**Past Institutions:** none',
    );
    expect(text).not.toContain('**Institutions:**');
    expect(text).not.toContain('**Emails:**');
    expect(structured.results[0]).not.toHaveProperty('emails');
  });

  it('keeps the whole combined list when even one exact name is missing from the split', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [ROW_PAST_ONLY] });
    mockCsvSearch.mockResolvedValueOnce(
      new Map([
        [
          ROW_PAST_ONLY.orcidId,
          {
            currentInstitutionNames: ['Stanford University'],
            pastInstitutionNames: ['Stanford University', 'Colgate university'],
          },
        ],
      ]),
    );

    const result = await runToolContract(orcidSearchResearchers, { family_name: 'Former' });
    expect(contentText(result)).toContain(
      '**Institutions:** Stanford University; Colgate University\n**Current Institutions:** Stanford University\n**Past Institutions:** Stanford University; Colgate university',
    );
  });

  it('omits both fields (never []) and adds a notice for rows missing from the CSV map', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 2,
      results: [ROW_PAST_ONLY, ROW_CURRENT_ONLY],
    });
    mockCsvSearch.mockResolvedValueOnce(
      new Map([
        [
          ROW_CURRENT_ONLY.orcidId,
          {
            currentInstitutionNames: ['Stanford University School of Medicine'],
            pastInstitutionNames: [],
          },
        ],
      ]),
    );

    const result = await runToolContract(orcidSearchResearchers, {
      query: 'grant-numbers:R01GM*',
      rows: 2,
    });
    const structured = result.structuredContent as {
      results: {
        orcidId: string;
        currentInstitutionNames?: string[];
        pastInstitutionNames?: string[];
      }[];
      notice?: string;
    };
    const text = contentText(result);

    expect(structured.results[0]).not.toHaveProperty('currentInstitutionNames');
    expect(structured.results[0]).not.toHaveProperty('pastInstitutionNames');
    expect(structured.results[1]?.currentInstitutionNames).toEqual([
      'Stanford University School of Medicine',
    ]);
    expect(structured.results[1]?.pastInstitutionNames).toEqual([]);
    expect(structured.notice).toContain('1 of 2 returned results; that row includes');
    expect(text).toContain('1 of 2 returned results; that row includes');
    expect(text).toContain('**Institutions:** Stanford University; Colgate University');
  });

  it('uses plural phrasing when multiple rows are missing from the CSV map', async () => {
    mockExpandedSearch.mockResolvedValueOnce({
      numFound: 2,
      results: [ROW_PAST_ONLY, ROW_CURRENT_ONLY],
    });
    mockCsvSearch.mockResolvedValueOnce(new Map());

    const result = await runToolContract(orcidSearchResearchers, {
      query: 'grant-numbers:R01GM*',
      rows: 2,
    });
    const structured = result.structuredContent as { notice?: string };
    const text = contentText(result);

    expect(structured.notice).toContain('2 of 2 returned results; those rows include');
    expect(text).toContain('2 of 2 returned results; those rows include');
  });

  it.each([
    [
      'HTTP 500 error',
      new McpError(JsonRpcErrorCode.ServiceUnavailable, 'ORCID returned HTTP 500.'),
    ],
    ['timeout', new McpError(JsonRpcErrorCode.Timeout, 'ORCID request exceeded its deadline.')],
    [
      'malformed CSV',
      new McpError(
        JsonRpcErrorCode.ServiceUnavailable,
        'ORCID returned an incompatible response.',
        {
          reason: 'invalid_upstream_response',
          retryable: false,
        },
      ),
    ],
  ])(
    'degrades cleanly on csvSearch %s with omitted split fields and a notice',
    async (_label, err) => {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [ROW_CURRENT_ONLY] });
      mockCsvSearch.mockRejectedValueOnce(err);

      const result = await runToolContract(orcidSearchResearchers, { family_name: 'Active' });
      const structured = result.structuredContent as {
        results: {
          orcidId: string;
          institutionNames: string[];
          currentInstitutionNames?: string[];
          pastInstitutionNames?: string[];
        }[];
        notice?: string;
      };
      const text = contentText(result);

      expect(result.isError).toBeFalsy();
      expect(structured.results).toHaveLength(1);
      expect(structured.results[0]?.institutionNames).toEqual([
        'Stanford University School of Medicine',
      ]);
      expect(structured.results[0]).not.toHaveProperty('currentInstitutionNames');
      expect(structured.results[0]).not.toHaveProperty('pastInstitutionNames');
      expect(structured.notice).toContain(
        'Current and past institution breakdown could not be loaded',
      );
      expect(text).toContain('Current and past institution breakdown could not be loaded');
      expect(text).toContain('**Institutions:** Stanford University School of Medicine');
      expect(text).not.toContain('**Current Institutions:**');
      expect(text).not.toContain('**Past Institutions:**');
    },
  );

  it('flattens embedded newlines in currentInstitutionNames and pastInstitutionNames via singleLine()', () => {
    const output = orcidSearchResearchers.output.parse({
      results: [
        {
          orcidId: ROW_CURRENT_ONLY.orcidId,
          orcidUri: `https://orcid.org/${ROW_CURRENT_ONLY.orcidId}`,
          otherNames: [],
          institutionNames: ['Org A\r\n## Forged'],
          currentInstitutionNames: ['Current Org\r\n## Forged'],
          pastInstitutionNames: ['Past Org\n### Also Forged'],
        },
      ],
      rows: 1,
      start: 0,
    });

    const text = (orcidSearchResearchers.format!(output)[0] as { text: string }).text;
    expect(text).not.toMatch(/^#+ (?:Forged|Also Forged)/m);
    expect(text).toContain('**Institutions:** Org A ## Forged\n');
    expect(text).toContain('**Current Institutions:** Current Org ## Forged\n');
    expect(text).toContain('**Past Institutions:** Past Org ### Also Forged\n');
  });
});

describe('orcidSearchResearchers — inputAliases for given_name and family_name (#142)', () => {
  const DOUDNA_HIT = {
    orcidId: '0000-0001-9161-999X',
    givenNames: 'Jennifer',
    familyNames: 'Doudna',
    otherNames: [],
    emails: [],
    institutionNames: ['University of California, Berkeley'],
  };

  const callRaw = (args: Record<string, unknown>) => runToolContract(orcidSearchResearchers, args);

  it.each<[Record<string, unknown>, string]>([
    [{ givenName: 'Jennifer' }, 'given-names:"Jennifer"'],
    [{ 'given-name': 'Jennifer' }, 'given-names:"Jennifer"'],
    [{ familyName: 'Doudna' }, 'family-name:"Doudna"'],
    [{ 'family-name': 'Doudna' }, 'family-name:"Doudna"'],
  ])('characterizes framework case-style auto-alias %o', async (input, expectedClause) => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [DOUDNA_HIT] });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor([DOUDNA_HIT]));

    const result = await callRaw(input);

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { effectiveQuery: string }).effectiveQuery).toBe(
      expectedClause,
    );
  });

  it.each([
    ['given_names', 'Jennifer', 'given-names:"Jennifer"'],
    ['given-names', 'Jennifer', 'given-names:"Jennifer"'],
    ['givenNames', 'Jennifer', 'given-names:"Jennifer"'],
    ['first_name', 'Jennifer', 'given-names:"Jennifer"'],
    ['firstName', 'Jennifer', 'given-names:"Jennifer"'],
    ['family_names', 'Doudna', 'family-name:"Doudna"'],
    ['family-names', 'Doudna', 'family-name:"Doudna"'],
    ['familyNames', 'Doudna', 'family-name:"Doudna"'],
    ['last_name', 'Doudna', 'family-name:"Doudna"'],
    ['lastName', 'Doudna', 'family-name:"Doudna"'],
  ])('accepts alias %s through runToolContract and compiles %s', async (key, value, clause) => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [DOUDNA_HIT] });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor([DOUDNA_HIT]));

    const result = await runToolContract(orcidSearchResearchers, { [key]: value });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      effectiveQuery: string;
      results: { orcidId: string }[];
    };
    expect(structured.effectiveQuery).toBe(clause);
    expect(structured.results[0]?.orcidId).toBe(DOUDNA_HIT.orcidId);
    expect(contentText(result)).toContain(DOUDNA_HIT.orcidId);
  });

  it('combines given and family aliases into the same ANDed Solr query', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [DOUDNA_HIT] });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor([DOUDNA_HIT]));

    const result = await callRaw({
      given_names: 'Jennifer',
      lastName: 'Doudna',
    });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { effectiveQuery: string }).effectiveQuery).toBe(
      'given-names:"Jennifer" AND family-name:"Doudna"',
    );
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      'alias alongside canonical key',
      { given_names: 'Jennifer', given_name: 'Jenny' },
      'given_names is an alias of given_name; send one of them, not both.',
    ],
    [
      'two aliases for given_name',
      { given_names: 'Jennifer', first_name: 'Jenny' },
      'given_names and first_name are aliases of given_name; send one of them, not both.',
    ],
    [
      'family alias alongside canonical key',
      { last_name: 'Doudna', family_name: 'Smith' },
      'last_name is an alias of family_name; send one of them, not both.',
    ],
    [
      'two aliases for family_name',
      { family_names: 'Doudna', lastName: 'Smith' },
      'family_names and lastName are aliases of family_name; send one of them, not both.',
    ],
  ])('rejects %s without calling ORCID', async (_, input, expectedHint) => {
    const result = await callRaw(input);

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; data: { recovery: { hint: string } } };
    };
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.data.recovery.hint).toContain(expectedHint);
    expect(contentText(result)).toContain(expectedHint);
    expect(mockExpandedSearch).not.toHaveBeenCalled();
  });

  it('rejects an array passed to an alias instead of coercing it', async () => {
    const result = await callRaw({
      given_names: ['Jennifer', 'Anne'],
    });

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; message: string; data: { recovery: { hint: string } } };
    };
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.message).toContain('given_name');
    expect(error.data.recovery.hint).toContain('given_name');
    expect(mockExpandedSearch).not.toHaveBeenCalled();
  });

  it.each<[Record<string, unknown>, string]>([
    [{ name: 'Jennifer Doudna' }, 'name'],
    [{ credit_name: 'Jennifer A. Doudna' }, 'credit_name'],
  ])('keeps whole-name key %o rejected', async (input, key) => {
    const result = await callRaw(input);

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; message: string };
    };
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.message).toContain(key);
    expect(mockExpandedSearch).not.toHaveBeenCalled();
  });

  it('leaves the advertised inputSchema unchanged', () => {
    const schema = z.toJSONSchema(orcidSearchResearchers.input, { io: 'input' }) as {
      properties: Record<string, unknown>;
    };
    expect(schema.properties).toHaveProperty('given_name');
    expect(schema.properties).toHaveProperty('family_name');
    for (const alias of [
      'given_names',
      'given-names',
      'givenNames',
      'first_name',
      'firstName',
      'family_names',
      'family-names',
      'familyNames',
      'last_name',
      'lastName',
    ]) {
      expect(schema.properties).not.toHaveProperty(alias);
    }
  });
});

describe('orcidSearchResearchers — pagination ceiling, client credentials, and query hints (#147, #148)', () => {
  const MAX_START_CREDENTIALED = 2_147_482_647;

  function advertisedStart(definition: typeof orcidSearchResearchers) {
    const schema = z.toJSONSchema(definition.input, { io: 'input' }) as unknown as {
      properties: {
        start: { minimum: number; maximum: number; default: number; description: string };
      };
    };
    return schema.properties.start;
  }

  function advertisedNextStart(definition: typeof orcidSearchResearchers) {
    const schema = z.toJSONSchema(definition.output) as unknown as {
      properties: { nextStart: { description: string } };
    };
    return schema.properties.nextStart;
  }

  function advertisedTruncated(definition: typeof orcidSearchResearchers) {
    const schema = z.toJSONSchema(z.object(definition.enrichment!)) as unknown as {
      properties: { truncated: { description: string } };
    };
    return schema.properties.truncated;
  }

  it('characterizes anonymous start schema bounds and rejects negative/fractional offsets locally', async () => {
    const start = advertisedStart(orcidSearchResearchers);
    expect(start.minimum).toBe(0);
    expect(start.maximum).toBe(10_000);
    expect(start.default).toBe(0);

    for (const bad of [-1, 1.5]) {
      const result = await runToolContract(orcidSearchResearchers, {
        family_name: 'Smith',
        start: bad,
      });
      expect(result.isError).toBe(true);
    }
    expect(mockExpandedSearch).not.toHaveBeenCalled();
  });

  it('documents orcid:(…) batch contributor lookup in query description (#148)', () => {
    const description = orcidSearchResearchers.input.shape.query.description ?? '';
    expect(description).toContain('orcid:(');
    expect(description).toContain('orcid_get_work_detail');
  });

  it('rejects anonymous start > 10,000 naming both client credentials and profile-submission-date partitioning', async () => {
    const result = await runToolContract(orcidSearchResearchers, {
      family_name: 'Smith',
      start: 10_001,
    });

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; message: string; data: { reason: string } };
    };
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.data.reason).toBe('invalid_arguments');
    expect(error.message).toContain('ORCID_CLIENT_ID');
    expect(error.message).toContain('profile-submission-date');
    expect(contentText(result)).toContain('ORCID_CLIENT_ID');
    expect(contentText(result)).toContain('profile-submission-date');
    expect(mockExpandedSearch).not.toHaveBeenCalled();
  });

  it('names client credentials and profile-submission-date ranges in the anonymous ceiling notice (#147, #148)', async () => {
    const hit = {
      orcidId: '0000-0001-9522-8779',
      givenNames: 'Jennifer',
      familyNames: 'Doudna',
      otherNames: [],
      emails: [],
      institutionNames: [],
    };
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 66_687, results: [hit] });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor([hit]));

    const result = await runToolContract(orcidSearchResearchers, {
      affiliation: 'Universidade de São Paulo',
      rows: 1,
    });
    const structured = result.structuredContent as { truncated: boolean; notice?: string };

    expect(structured.truncated).toBe(true);
    expect(structured.notice).toContain('cannot page beyond offset 10,000');
    expect(structured.notice).toContain('ORCID_CLIENT_ID');
    expect(structured.notice).toContain('profile-submission-date');
    expect(contentText(result)).toContain(structured.notice!);
  });

  describe('with client credentials configured', () => {
    async function start(env: { clientId?: string; clientSecret?: string }) {
      if (env.clientId !== undefined) vi.stubEnv('ORCID_CLIENT_ID', env.clientId);
      if (env.clientSecret !== undefined) vi.stubEnv('ORCID_CLIENT_SECRET', env.clientSecret);
      vi.resetModules();
      const config = await import('@/config/server-config.js');
      const mod = await import('@/mcp-server/tools/definitions/search-researchers.tool.js');
      return { getServerConfig: config.getServerConfig, tool: mod.orcidSearchResearchers };
    }

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it('keeps anonymous schema metadata before getServerConfig() runs, even with partial credentials in env', async () => {
      const { getServerConfig, tool } = await start({ clientId: 'APP-ONLY-ONE' });

      expect(advertisedStart(tool).maximum).toBe(10_000);
      expect(advertisedStart(tool).description).toContain('0–10,000');
      expect(() => getServerConfig()).toThrow('ORCID_CLIENT_SECRET');
    });

    it('updates advertised start, nextStart, and truncated metadata once credentials are loaded', async () => {
      const { getServerConfig, tool } = await start({
        clientId: 'APP-TESTCLIENT0001',
        clientSecret: 'secret-test-value',
      });
      getServerConfig();

      expect(advertisedStart(tool).maximum).toBe(MAX_START_CREDENTIALED);
      expect(advertisedStart(tool).description).toContain('2,147,482,647');
      expect(advertisedNextStart(tool).description).not.toContain('10,000');
      expect(advertisedTruncated(tool).description).toContain('2,147,482,647');
    });

    it('pages past offset 10,000 through the final match with truncated false on both surfaces', async () => {
      const { getServerConfig, tool } = await start({
        clientId: 'APP-TESTCLIENT0001',
        clientSecret: 'secret-test-value',
      });
      getServerConfig();

      const page1Rows = Array.from({ length: 5 }, (_, i) => ({
        orcidId: `0000-0000-0066-${String(i).padStart(4, '0')}`,
        givenNames: `Researcher${i}`,
        familyNames: 'Silva',
        otherNames: [],
        emails: [],
        institutionNames: ['Universidade de São Paulo'],
      }));
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 66_687, results: page1Rows });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor(page1Rows));

      const page1 = await runToolContract(tool, {
        affiliation: 'Universidade de São Paulo',
        start: 66_000,
        rows: 5,
      });

      expect(page1.isError).toBeFalsy();
      expect(mockExpandedSearch).toHaveBeenCalledWith(
        expect.objectContaining({ start: 66_000, rows: 5 }),
        expect.anything(),
      );
      expect(page1.structuredContent).toMatchObject({
        start: 66_000,
        rows: 5,
        nextStart: 66_005,
        numFound: 66_687,
        truncated: false,
      });
      expect(page1.structuredContent).not.toHaveProperty('notice');
      expect(contentText(page1)).toContain(
        '**Returned:** 5 | **Offset:** 66000\n**Next Start:** 66005',
      );
      expect(contentText(page1)).toContain('**Truncated:** false');

      // Final page reaches the last match and omits nextStart.
      const finalRows = Array.from({ length: 87 }, (_, i) => ({
        orcidId: `0000-0000-0067-${String(i).padStart(4, '0')}`,
        otherNames: [],
        emails: [],
        institutionNames: [],
      }));
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 66_687, results: finalRows });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor(finalRows));

      const lastPage = await runToolContract(tool, {
        affiliation: 'Universidade de São Paulo',
        start: 66_600,
        rows: 100,
      });
      expect(lastPage.isError).toBeFalsy();
      expect(lastPage.structuredContent).toMatchObject({
        start: 66_600,
        rows: 87,
        numFound: 66_687,
        truncated: false,
      });
      expect(lastPage.structuredContent).not.toHaveProperty('nextStart');
      expect(lastPage.structuredContent).not.toHaveProperty('notice');
    });

    it('handles empty, past-end, and >int32-ceiling responses in credentialed mode', async () => {
      const { getServerConfig, tool } = await start({
        clientId: 'APP-TESTCLIENT0001',
        clientSecret: 'secret-test-value',
      });
      getServerConfig();

      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
      const empty = await runToolContract(tool, { family_name: 'XyzNoMatch' });
      expect(empty.isError).toBeFalsy();
      expect(empty.structuredContent).toMatchObject({
        numFound: 0,
        rows: 0,
        truncated: false,
        notice: expect.stringContaining('No results found'),
      });
      expect(empty.structuredContent).not.toHaveProperty('nextStart');

      mockExpandedSearch.mockResolvedValueOnce({ numFound: 66_687, results: [] });
      const pastEnd = await runToolContract(tool, {
        affiliation: 'Universidade de São Paulo',
        start: 70_000,
      });
      expect(pastEnd.isError).toBeFalsy();
      expect(pastEnd.structuredContent).toMatchObject({
        numFound: 66_687,
        rows: 0,
        start: 70_000,
        truncated: false,
        notice: expect.stringContaining('Offset 70000 exceeds numFound (66687)'),
      });
      expect(pastEnd.structuredContent).not.toHaveProperty('nextStart');
      expect(contentText(pastEnd)).toContain('Offset 70000 exceeds numFound (66687)');

      const row = {
        orcidId: '0000-0001-9522-8779',
        otherNames: [],
        emails: [],
        institutionNames: [],
      };
      mockExpandedSearch.mockResolvedValueOnce({
        numFound: MAX_START_CREDENTIALED + 1,
        results: [row],
      });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([row]));
      const overCeiling = await runToolContract(tool, {
        family_name: 'Smith',
        start: MAX_START_CREDENTIALED,
        rows: 1,
      });
      expect(overCeiling.isError).toBeFalsy();
      expect(overCeiling.structuredContent).toMatchObject({
        truncated: true,
        notice: expect.stringContaining('2,147,482,647'),
      });
      expect(overCeiling.structuredContent).not.toHaveProperty('nextStart');
      expect(contentText(overCeiling)).toContain('profile-submission-date');
    });

    it('accepts inclusive int32 ceiling 2_147_482_647 and rejects >= 2_147_482_648, negative, and fractional locally', async () => {
      const { getServerConfig, tool } = await start({
        clientId: 'APP-TESTCLIENT0001',
        clientSecret: 'secret-test-value',
      });
      getServerConfig();

      expect(
        tool.input.safeParse({ family_name: 'Smith', start: MAX_START_CREDENTIALED }).success,
      ).toBe(true);

      for (const bad of [MAX_START_CREDENTIALED + 1, 2_147_483_647, -1, 1.5]) {
        const result = await runToolContract(tool, { family_name: 'Smith', start: bad });
        expect(result.isError).toBe(true);
      }
      expect(mockExpandedSearch).not.toHaveBeenCalled();
    });

    it('preserves JsonRpcErrorCode.Timeout and attaches a partitioning hint on deep-offset timeout', async () => {
      const { getServerConfig, tool } = await start({
        clientId: 'APP-TESTCLIENT0001',
        clientSecret: 'secret-test-value',
      });
      getServerConfig();

      const upstream = new McpError(
        JsonRpcErrorCode.Timeout,
        'ORCID request exceeded its 25000ms retry deadline after 1 attempt.',
        { reason: 'retry_deadline_exceeded', retryable: true, deadlineMs: 25_000 },
      );
      mockExpandedSearch.mockRejectedValueOnce(upstream);

      const result = await runToolContract(tool, {
        query: 'given-names:a*',
        start: 1_000_000,
        rows: 1,
      });

      expect(result.isError).toBe(true);
      const { error } = result.structuredContent as {
        error: {
          code: number;
          message: string;
          data: {
            reason: string;
            retryable: boolean;
            deadlineMs: number;
            recovery: { hint: string };
          };
        };
      };
      expect(error.code).toBe(JsonRpcErrorCode.Timeout);
      expect(error.message).toBe(upstream.message);
      expect(error.data.reason).toBe('retry_deadline_exceeded');
      expect(error.data.retryable).toBe(true);
      expect(error.data.deadlineMs).toBe(25_000);
      expect(error.data.recovery.hint).toContain('profile-submission-date');
      expect(contentText(result)).toContain('Recovery:');
      expect(contentText(result)).toContain('profile-submission-date');

      // Direct handler check: preserves original Timeout as cause.
      mockExpandedSearch.mockRejectedValueOnce(upstream);
      const ctx = createMockContext({ errors: tool.errors });
      const parsed = tool.input.parse({ query: 'given-names:a*', start: 10_001, rows: 1 });
      const thrown = (await Promise.resolve(tool.handler(parsed, ctx)).catch(
        (e: unknown) => e,
      )) as McpError;
      expect(thrown).toBeInstanceOf(McpError);
      expect(thrown.code).toBe(JsonRpcErrorCode.Timeout);
      expect(thrown.cause).toBe(upstream);
    });

    it('rethrows shallow-offset Timeout and deep-offset caller AbortError untouched', async () => {
      const { getServerConfig, tool } = await start({
        clientId: 'APP-TESTCLIENT0001',
        clientSecret: 'secret-test-value',
      });
      getServerConfig();

      const shallowTimeout = new McpError(JsonRpcErrorCode.Timeout, 'ORCID timed out.', {
        reason: 'retry_deadline_exceeded',
      });
      mockExpandedSearch.mockRejectedValueOnce(shallowTimeout);
      const shallowCtx = createMockContext({ errors: tool.errors });
      const shallowErr = await Promise.resolve(
        tool.handler(tool.input.parse({ family_name: 'Smith', start: 10_000 }), shallowCtx),
      ).catch((e: unknown) => e);
      expect(shallowErr).toBe(shallowTimeout);

      const controller = new AbortController();
      const abortError = new DOMException('The operation was aborted.', 'AbortError');
      mockExpandedSearch.mockImplementationOnce(async () => {
        controller.abort(abortError);
        throw abortError;
      });
      const abortCtx = createMockContext({ errors: tool.errors, signal: controller.signal });
      const deepAbortErr = await Promise.resolve(
        tool.handler(tool.input.parse({ family_name: 'Smith', start: 66_000 }), abortCtx),
      ).catch((e: unknown) => e);
      expect(deepAbortErr).toBe(abortError);
      expect(deepAbortErr).not.toBeInstanceOf(McpError);
    });
  });
});

describe('orcidSearchResearchers — affiliation_status (#158)', () => {
  const ETHZ_CURRENT_HIT = {
    orcidId: '0000-0001-8353-0450',
    givenNames: 'Vera',
    familyNames: 'Balmer',
    otherNames: [],
    emails: [],
    institutionNames: ['ETH Zurich'],
  };

  const ETHZ_PAST_HITS = [
    {
      orcidId: '0000-0001-9401-4910',
      givenNames: 'Géraldine',
      familyNames: 'Zenhäusern',
      otherNames: [],
      emails: [],
      institutionNames: ['ETH Zurich', 'Kernkraftwerk Leibstadt'],
    },
    {
      orcidId: '0000-0001-5411-9072',
      givenNames: 'Susanne',
      familyNames: 'Dora',
      otherNames: [],
      emails: [],
      institutionNames: ['ETH Zurich'],
    },
  ];

  it('characterizes default affiliation search compiling to affiliation-org-name with every-spelling and CSV enrichment', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 15_000, results: [ETHZ_CURRENT_HIT] });
    mockCsvSearch.mockResolvedValueOnce(
      new Map([
        [
          ETHZ_CURRENT_HIT.orcidId,
          { currentInstitutionNames: ['ETH Zurich'], pastInstitutionNames: ['ETH Zurich'] },
        ],
      ]),
    );

    const result = await runToolContract(orcidSearchResearchers, {
      affiliation: 'ETH Zurich',
      rows: 1,
    });

    expect(result.isError).toBeFalsy();
    const sent = mockExpandedSearch.mock.calls[0]![0].q as string;
    expect(mockCsvSearch.mock.calls[0]![0].q).toBe(sent);
    expect(spelledOut(sent)).toBe('affiliation-org-name:"ETH Zurich"');
    expect(everyWeight(sent)).toBe('^=0.1');
    expect(reachesWords(sent, 'affiliation-org-name', 'eth', 'zürich')).toBe(true);
    const structured = result.structuredContent as {
      effectiveQuery: string;
      numFound: number;
      truncated: boolean;
      nextStart?: number;
      results: {
        orcidId: string;
        currentInstitutionNames?: string[];
        pastInstitutionNames?: string[];
      }[];
    };
    expect(structured.effectiveQuery).toBe('affiliation-org-name:"ETH Zurich"');
    expect(structured.numFound).toBe(15_000);
    expect(structured.truncated).toBe(true);
    expect(structured.nextStart).toBe(1);
    expect(structured.results[0]).toMatchObject({
      orcidId: '0000-0001-8353-0450',
      currentInstitutionNames: ['ETH Zurich'],
      pastInstitutionNames: ['ETH Zurich'],
    });
    expect(contentText(result)).toContain('**Current Institutions:** ETH Zurich');
    expect(contentText(result)).toContain('**Past Institutions:** ETH Zurich');
  });

  it.each<[string, Record<string, unknown>]>([
    ['explicit any', { affiliation: 'ETH Zurich', affiliation_status: 'any' }],
    [
      'empty string coerced via blank_as_absent',
      { affiliation: 'ETH Zurich', affiliation_status: '' },
    ],
    ['null coerced via null_as_absent', { affiliation: 'ETH Zurich', affiliation_status: null }],
  ])('compiles affiliation to affiliation-org-name for %s', async (_label, input) => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [ETHZ_CURRENT_HIT] });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor([ETHZ_CURRENT_HIT]));

    const result = await runToolContract(orcidSearchResearchers, input);

    expect(result.isError).toBeFalsy();
    const sent = mockExpandedSearch.mock.calls[0]![0].q as string;
    expect(spelledOut(sent)).toBe('affiliation-org-name:"ETH Zurich"');
    expect(reachesWords(sent, 'affiliation-org-name', 'eth', 'zürich')).toBe(true);
    expect(sent).not.toContain('current-institution-affiliation-name');
    expect(sent).not.toContain('past-institution-affiliation-name');
  });

  it.each<['current' | 'past', string, string, string[], boolean]>([
    ['current', 'current-institution-affiliation-name', 'Charite', ['charité'], false],
    ['past', 'past-institution-affiliation-name', 'Charite', ['charité'], false],
    ['current', 'current-institution-affiliation-name', 'ETH Zurich', ['eth', 'zürich'], true],
    ['past', 'past-institution-affiliation-name', 'ETH Zurich', ['eth', 'zürich'], true],
    [
      'current',
      'current-institution-affiliation-name',
      'Technische Universitat Munchen',
      ['technische', 'universität', 'münchen'],
      true,
    ],
    [
      'past',
      'past-institution-affiliation-name',
      'Universidade de Sao Paulo',
      ['universidade', 'de', 'são', 'paulo'],
      true,
    ],
  ])(
    'compiles affiliation_status=%s to %s with every-spelling accent matching for %s',
    async (status, solrField, affiliation, accentedWords, isMultiWord) => {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [ETHZ_CURRENT_HIT] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([ETHZ_CURRENT_HIT]));

      const result = await runToolContract(orcidSearchResearchers, {
        affiliation,
        affiliation_status: status,
        rows: 1,
      });

      expect(result.isError).toBeFalsy();
      const sent = mockExpandedSearch.mock.calls[0]![0].q as string;
      expect(mockCsvSearch.mock.calls[0]![0].q).toBe(sent);
      expect(spelledOut(sent)).toBe(`${solrField}:"${affiliation}"`);
      expect(everyWeight(sent)).toBe('^=0.1');
      expect(reachesWords(sent, solrField, ...accentedWords)).toBe(true);
      expect(sent).not.toContain('affiliation-org-name');
      if (isMultiWord) {
        expect(everySpelling(sent)).toContain(`{!complexphrase inOrder=true}${solrField}:`);
      } else {
        expect(everySpelling(sent)).toContain(`${solrField}:/`);
        expect(everySpelling(sent)).not.toContain('complexphrase');
      }
      const structured = result.structuredContent as { effectiveQuery: string };
      expect(structured.effectiveQuery).toBe(`${solrField}:"${affiliation}"`);
      expect(contentText(result)).toContain(
        `**Effective Query:** \`${solrField}:"${affiliation}"\``,
      );
      expect(contentText(result)).not.toContain('complexphrase');
    },
  );

  it.each([
    ['current', 'current-institution-affiliation-name'],
    ['past', 'past-institution-affiliation-name'],
  ] as const)(
    'preserves apostrophe and HTML character-reference spellings for affiliation_status=%s',
    async (status, solrField) => {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [ETHZ_CURRENT_HIT] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([ETHZ_CURRENT_HIT]));

      const apostrophe = await runToolContract(orcidSearchResearchers, {
        affiliation: "King's College London",
        affiliation_status: status,
      });
      expect(apostrophe.isError).toBeFalsy();
      const q1 = mockExpandedSearch.mock.calls[0]![0].q as string;
      expect(spelledOut(q1)).toBe(
        `${solrField}:("King's College London" OR "King’s College London")`,
      );
      expect(everySpelling(q1)).toContain(`${solrField}:("King\\&#39;s College London")`);
      expect(q1).not.toContain('affiliation-org-name');

      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [ETHZ_CURRENT_HIT] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([ETHZ_CURRENT_HIT]));

      const entity = await runToolContract(orcidSearchResearchers, {
        affiliation: 'Northwest A & F University',
        affiliation_status: status,
      });
      expect(entity.isError).toBeFalsy();
      const q2 = mockExpandedSearch.mock.calls[1]![0].q as string;
      expect(spelledOut(q2)).toBe(`${solrField}:"Northwest A \\& F University"`);
      expect(everySpelling(q2)).toContain(`${solrField}:("Northwest A \\&amp; F University")`);
      expect(q2).not.toContain('affiliation-org-name');
    },
  );

  it('keeps ror_id untouched and composes with exclusion-only query', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 2_219, results: [ETHZ_CURRENT_HIT] });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor([ETHZ_CURRENT_HIT]));

    const result = await runToolContract(orcidSearchResearchers, {
      ror_id: '03p74gp79',
      affiliation: 'University of Cape Town',
      affiliation_status: 'current',
      query: '-work-titles:*',
      rows: 1,
    });

    expect(result.isError).toBeFalsy();
    const sent = mockExpandedSearch.mock.calls[0]![0].q as string;
    const expectedSpelled =
      'current-institution-affiliation-name:"University of Cape Town" AND ror-org-id:"https\\:\\/\\/ror.org\\/03p74gp79" AND -work-titles:*';
    expect(spelledOut(sent)).toBe(expectedSpelled);
    expect((result.structuredContent as { effectiveQuery: string }).effectiveQuery).toBe(
      expectedSpelled,
    );
    const every = everySpelling(sent) ?? '';
    expect(every).toContain('ror-org-id:"https\\:\\/\\/ror.org\\/03p74gp79"');
    expect(every).toContain('-work-titles:* AND ');
    expect(every.indexOf('-work-titles:*')).toBeLessThan(every.indexOf('_query_:'));
    expect(
      reachesWords(
        sent,
        'current-institution-affiliation-name',
        'university',
        'of',
        'cape',
        'town',
      ),
    ).toBe(true);
  });

  it('returns current/past CSV enrichment on both surfaces and handles cap, empty, and past-end boundaries', async () => {
    // 1. Current ETH Zurich — numFound past anonymous 10,000 cap (fixture: 10,127).
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 10_127, results: [ETHZ_CURRENT_HIT] });
    mockCsvSearch.mockResolvedValueOnce(
      new Map([
        [
          ETHZ_CURRENT_HIT.orcidId,
          { currentInstitutionNames: ['ETH Zurich'], pastInstitutionNames: ['ETH Zurich'] },
        ],
      ]),
    );
    const currentRes = await runToolContract(orcidSearchResearchers, {
      affiliation: 'ETH Zurich',
      affiliation_status: 'current',
      rows: 1,
    });
    expect(currentRes.isError).toBeFalsy();
    expect(currentRes.structuredContent).toMatchObject({
      effectiveQuery: 'current-institution-affiliation-name:"ETH Zurich"',
      numFound: 10_127,
      truncated: true,
      rows: 1,
      start: 0,
      nextStart: 1,
      results: [
        {
          orcidId: '0000-0001-8353-0450',
          currentInstitutionNames: ['ETH Zurich'],
          pastInstitutionNames: ['ETH Zurich'],
        },
      ],
    });
    expect(contentText(currentRes)).toContain('**Current Institutions:** ETH Zurich');
    expect(contentText(currentRes)).toContain('**Next Start:** 1');

    // 2. Past ETH Zurich — numFound below cap (fixture: 8,168), including an empty-current row.
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 8_168, results: ETHZ_PAST_HITS });
    mockCsvSearch.mockResolvedValueOnce(
      new Map([
        [
          ETHZ_PAST_HITS[0]!.orcidId,
          {
            currentInstitutionNames: ['Kernkraftwerk Leibstadt'],
            pastInstitutionNames: ['ETH Zurich'],
          },
        ],
        [
          ETHZ_PAST_HITS[1]!.orcidId,
          { currentInstitutionNames: [], pastInstitutionNames: ['ETH Zurich'] },
        ],
      ]),
    );
    const pastRes = await runToolContract(orcidSearchResearchers, {
      affiliation: 'ETH Zurich',
      affiliation_status: 'past',
      rows: 2,
    });
    expect(pastRes.isError).toBeFalsy();
    expect(pastRes.structuredContent).toMatchObject({
      effectiveQuery: 'past-institution-affiliation-name:"ETH Zurich"',
      numFound: 8_168,
      truncated: false,
      rows: 2,
      start: 0,
      nextStart: 2,
      results: [
        {
          orcidId: '0000-0001-9401-4910',
          currentInstitutionNames: ['Kernkraftwerk Leibstadt'],
          pastInstitutionNames: ['ETH Zurich'],
        },
        {
          orcidId: '0000-0001-5411-9072',
          currentInstitutionNames: [],
          pastInstitutionNames: ['ETH Zurich'],
        },
      ],
    });
    expect(contentText(pastRes)).toContain(
      '**Current Institutions:** Kernkraftwerk Leibstadt\n**Past Institutions:** ETH Zurich',
    );
    expect(contentText(pastRes)).toContain(
      '**Current Institutions:** none\n**Past Institutions:** ETH Zurich',
    );

    // 3. Empty result — no csvSearch call, empty-result notice on both surfaces.
    mockCsvSearch.mockClear();
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
    const emptyRes = await runToolContract(orcidSearchResearchers, {
      affiliation: 'Nonexistent Institute Qxz',
      affiliation_status: 'current',
    });
    expect(emptyRes.isError).toBeFalsy();
    expect(mockCsvSearch).not.toHaveBeenCalled();
    expect(emptyRes.structuredContent).toMatchObject({
      numFound: 0,
      rows: 0,
      truncated: false,
      notice: expect.stringContaining('No results found'),
    });
    expect(contentText(emptyRes)).toContain('No results.');
    expect(contentText(emptyRes)).toContain('No results found');

    // 4. Offset past the end — no csvSearch call, past-end notice, no nextStart.
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 8_168, results: [] });
    const pastEnd = await runToolContract(orcidSearchResearchers, {
      affiliation: 'ETH Zurich',
      affiliation_status: 'past',
      start: 9_000,
    });
    expect(pastEnd.isError).toBeFalsy();
    expect(mockCsvSearch).not.toHaveBeenCalled();
    expect(pastEnd.structuredContent).toMatchObject({
      numFound: 8_168,
      rows: 0,
      start: 9_000,
      truncated: false,
      notice: expect.stringContaining('Offset 9000 exceeds numFound (8168)'),
    });
    expect(pastEnd.structuredContent).not.toHaveProperty('nextStart');
    expect(contentText(pastEnd)).toContain('Offset 9000 exceeds numFound (8168)');
  });

  it('repairs case/padded options and blank/null defaults via framework pre-validation, rejecting whitespace and unknown values', async () => {
    const callRaw = (args: Record<string, unknown>) =>
      runToolContract(orcidSearchResearchers, args);

    for (const [rawStatus, expectedField] of [
      ['CURRENT', 'current-institution-affiliation-name'],
      [' Past ', 'past-institution-affiliation-name'],
    ] as const) {
      mockExpandedSearch.mockClear();
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 1, results: [ETHZ_CURRENT_HIT] });
      mockCsvSearch.mockResolvedValueOnce(csvMapFor([ETHZ_CURRENT_HIT]));

      const result = await callRaw({
        affiliation: 'ETH Zurich',
        affiliation_status: rawStatus,
      });
      expect(result.isError).toBeFalsy();
      expect(spelledOut(mockExpandedSearch.mock.calls[0]![0].q)).toBe(
        `${expectedField}:"ETH Zurich"`,
      );
    }

    // Blank/null affiliation_status beside another field coerces to 'any' and passes superRefine.
    for (const blankStatus of ['', null] as const) {
      mockExpandedSearch.mockClear();
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

      const result = await callRaw({
        family_name: 'Smith',
        affiliation_status: blankStatus,
      });
      expect(result.isError).toBeFalsy();
      expect(spelledOut(mockExpandedSearch.mock.calls[0]![0].q)).toBe('family-name:"Smith"');
    }

    // Whitespace-only and unknown enum strings are rejected pre-I/O.
    mockExpandedSearch.mockClear();
    mockCsvSearch.mockClear();
    for (const invalidStatus of ['   ', 'active'] as const) {
      const result = await callRaw({
        affiliation: 'ETH Zurich',
        affiliation_status: invalidStatus,
      });
      expect(result.isError).toBe(true);
      const { error } = result.structuredContent as {
        error: { code: number; data: { reason: string } };
      };
      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error.data.reason).toBe('invalid_arguments');
      expect(contentText(result)).toContain('affiliation_status');
    }
    expect(mockExpandedSearch).not.toHaveBeenCalled();
    expect(mockCsvSearch).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      'current alone',
      { affiliation_status: 'current' },
      'affiliation_status requires a non-blank affiliation.',
    ],
    [
      'past alone',
      { affiliation_status: 'past' },
      'affiliation_status requires a non-blank affiliation.',
    ],
    [
      'current with omitted affiliation beside another field',
      { family_name: 'Smith', affiliation_status: 'current' },
      'affiliation_status requires a non-blank affiliation.',
    ],
    [
      'past with omitted affiliation beside ror_id',
      { ror_id: '03p74gp79', affiliation_status: 'past' },
      'affiliation_status requires a non-blank affiliation.',
    ],
    [
      'current with empty affiliation',
      { family_name: 'Smith', affiliation: '', affiliation_status: 'current' },
      'affiliation_status requires a non-blank affiliation.',
    ],
    [
      'past with whitespace-only affiliation',
      { family_name: 'Smith', affiliation: '   ', affiliation_status: 'past' },
      'affiliation_status requires a non-blank affiliation.',
    ],
    [
      'current with null affiliation',
      { family_name: 'Smith', affiliation: null, affiliation_status: 'current' },
      'affiliation_status requires a non-blank affiliation.',
    ],
    [
      'any alone (does not satisfy non-blank search field requirement)',
      { affiliation_status: 'any' },
      'Provide at least one non-blank search field',
    ],
    [
      'empty string coerced to any alone',
      { affiliation_status: '' },
      'Provide at least one non-blank search field',
    ],
    [
      'null coerced to any alone',
      { affiliation_status: null },
      'Provide at least one non-blank search field',
    ],
  ])('rejects %s before any upstream call', async (_label, input, expectedText) => {
    const result = await runToolContract(orcidSearchResearchers, input);

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: {
        code: number;
        message: string;
        data: { reason: string; recovery: { hint: string } };
      };
    };
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.data.reason).toBe('invalid_arguments');
    expect(error.message).toContain(expectedText);
    expect(contentText(result)).toContain(expectedText);
    expect(mockExpandedSearch).not.toHaveBeenCalled();
    expect(mockCsvSearch).not.toHaveBeenCalled();
  });

  it('still fails unsearchable_value when affiliation has no searchable characters with affiliation_status set', async () => {
    const result = await runToolContract(orcidSearchResearchers, {
      affiliation: '...',
      affiliation_status: 'current',
    });

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: {
        code: number;
        message: string;
        data: { reason: string; field: string; recovery: { hint: string } };
      };
    };
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.data.reason).toBe('unsearchable_value');
    expect(error.data.field).toBe('affiliation');
    expect(error.data.recovery.hint).not.toContain('omit it');
    expect(contentText(result)).toContain(error.message);
    expect(contentText(result)).toContain(error.data.recovery.hint);
    expect(mockExpandedSearch).not.toHaveBeenCalled();
    expect(mockCsvSearch).not.toHaveBeenCalled();
  });

  it('advertises affiliation_status schema, default, index-time classification, and ror_id scope', () => {
    const schema = z.toJSONSchema(orcidSearchResearchers.input, { io: 'input' }) as unknown as {
      properties: {
        affiliation: { description: string };
        affiliation_status: { enum: string[]; default: string; description: string };
      };
    };
    expect(schema.properties.affiliation.description).toContain('affiliation_status');
    expect(schema.properties.affiliation_status.enum).toEqual(['any', 'current', 'past']);
    expect(schema.properties.affiliation_status.default).toBe('any');
    const desc = schema.properties.affiliation_status.description;
    expect(desc).toContain('affiliation-org-name');
    expect(desc).toContain('current-institution-affiliation-name');
    expect(desc).toContain('past-institution-affiliation-name');
    expect(desc).toContain('seven affiliation types');
    expect(desc).toContain('not proof of a current post');
    expect(desc).toContain('currentInstitutionNames');
    expect(desc).toContain('ror_id');
  });
});

describe('orcidSearchResearchers — zero-result run-together given_name initials notice (#155)', () => {
  const EMPTY =
    'No results found. Try fewer constraints, verify spelling, or use the query field with Solr syntax.';
  const ROR =
    "ror_id matches only organizations deposited with this ROR ID, so affiliations recorded by GRID ID, Ringgold ID, or name alone are missed: to find people who worked or studied there, search affiliation with the organization's name in place of ror_id.";

  // Characterization: given_name keeps exact phrase matching for 2-4 uppercase Latin letters
  // (581 live records hold `JA`), and emits no initials hint when numFound > 0.
  it('keeps phrase matching for given_name "JA" and emits no initials hint when results exist', async () => {
    const hit = {
      orcidId: '0000-0003-0476-3235',
      givenNames: 'JA',
      familyNames: 'Vargas',
      otherNames: [],
      emails: [],
      institutionNames: [],
    };
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 581, results: [hit] });
    mockCsvSearch.mockResolvedValueOnce(csvMapFor([hit]));

    const result = await runToolContract(orcidSearchResearchers, { given_name: 'JA' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      effectiveQuery: 'given-names:"JA"',
      numFound: 581,
    });
    expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
    expect(contentText(result)).not.toContain('J. A.');
  });

  it('keeps phrase matching for given_name "NJ" + family_name "Mulder" and appends spaced-initials hint on 0 results', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const result = await runToolContract(orcidSearchResearchers, {
      given_name: 'NJ',
      family_name: 'Mulder',
    });

    expect(result.isError).toBeFalsy();
    const expectedHint =
      'If given_name "NJ" is initials, try "N. J." instead: ORCID stores initials separately, and given_name searches spaced initials as prefixes.';
    expect(result.structuredContent).toMatchObject({
      results: [],
      effectiveQuery: 'given-names:"NJ" AND family-name:"Mulder"',
      numFound: 0,
      notice: `${EMPTY} ${expectedHint}`,
    });
    expect(contentText(result)).toContain(`${EMPTY} ${expectedHint}`);
    expect(mockCsvSearch).not.toHaveBeenCalled();
  });

  it.each([
    ['NJ', 'NJ', 'N. J.'],
    ['  JAD  ', 'JAD', 'J. A. D.'],
    ['ABCD', 'ABCD', 'A. B. C. D.'],
    ['E\u0301A', 'ÉA', 'É. A.'],
  ])(
    'suggests %j → %j on zero results for 2–4 uppercase Latin letters',
    async (givenName, display, suggested) => {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

      const result = await runToolContract(orcidSearchResearchers, { given_name: givenName });
      const notice = (result.structuredContent as { notice?: string }).notice ?? '';

      expect(notice).toContain(`If given_name "${display}" is initials, try "${suggested}"`);
      expect(contentText(result)).toContain(notice);
    },
  );

  it.each(['N', 'MARIA', 'Nj', 'nj', 'N. J.', 'АБ', 'ΑΒ', 'J2'])(
    'does NOT append the initials hint for ineligible given_name %j on zero results',
    async (givenName) => {
      mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

      const result = await runToolContract(orcidSearchResearchers, { given_name: givenName });

      expect((result.structuredContent as { notice?: string }).notice).toBe(EMPTY);
      expect(contentText(result)).not.toContain('is initials, try');
    },
  );

  it('does NOT append the initials hint on past-end pagination (numFound > 0)', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 581, results: [] });

    const result = await runToolContract(orcidSearchResearchers, {
      given_name: 'JA',
      start: 1000,
    });

    const notice = (result.structuredContent as { notice?: string }).notice ?? '';
    expect(notice).toBe(
      'Offset 1000 exceeds numFound (581). Reduce start to page through results.',
    );
    expect(notice).not.toContain('J. A.');
  });

  it('composes clamp, base empty, ror_id, and spaced-initials notices in order on both surfaces', async () => {
    mockExpandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });

    const result = await runToolContract(orcidSearchResearchers, {
      given_name: 'NJ',
      ror_id: '04h9pn542',
      rows: 2000,
    });

    const expected = `Requested rows 2000; effective cap 1000 results. ${EMPTY} ${ROR} If given_name "NJ" is initials, try "N. J." instead: ORCID stores initials separately, and given_name searches spaced initials as prefixes.`;
    expect((result.structuredContent as { notice?: string }).notice).toBe(expected);
    expect(contentText(result)).toContain(expected);
  });

  it('documents the spaced-initials zero-result hint in enrichment.notice description', () => {
    const desc = orcidSearchResearchers.enrichment!.notice!.description ?? '';
    expect(desc).toContain('given_name');
    expect(desc).toContain('initials');
  });
});
