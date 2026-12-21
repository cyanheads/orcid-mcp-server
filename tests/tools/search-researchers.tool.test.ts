/**
 * @fileoverview Tests for orcidSearchResearchers tool.
 * @module tests/tools/search-researchers.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
    ['Jean-Laurent', String.raw`given-names:"Jean\-Laurent"`],
  ])('searches for given name %j (#100)', async (givenName, givenClause) => {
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
      const { q } = await searched({
        given_name: 'Jose',
        family_name: 'Garcia',
        pmid: '22745249',
      });

      expect(spelledOut(q)).toBe(
        'given-names:"Jose" AND family-name:"Garcia" AND pmid-self:"22745249"',
      );
      const every = everySpelling(q) ?? '';
      expect(every).toContain('pmid-self:"22745249"');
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
      [{ keyword: '山中 伸弥' }],
      [{ grant_number: 'R01 GM123' }],
      [{ external_id: 'K-7015-2017' }],
      [{ query: 'family-name:Muller' }],
    ])('adds no accented spelling for %o', async (input) => {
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

    it('keeps character references out of names and keywords (#127)', async () => {
      const { q } = await searched({ family_name: "D'Souza", keyword: 'R&D "lab"' });

      expect(q).not.toMatch(/amp;|#39;|quot;/);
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
      'matched as typed, without accents, and with either apostrophe, but in no other spelling, because adding the rest would make the request longer than ORCID accepts: type any accents your input leaves out.';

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
        `given-names:J* AND family-name:("${nameOf(longest + 1)}" OR "${nameOf(longest + 1).replaceAll("'", '’')}")`,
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
      // Initials and a value in a script that takes no accent compile the same either way.
      [{ given_name: 'J.', keyword: '山中' }, 'affiliation matched'],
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
        const notice = `${fields} only as typed, without accent or apostrophe variants, because adding them would make the request longer than ORCID accepts.`;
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
        String.raw`doi-self:/${DOI_PREFIX}10\.1000(\/|\%2[fF])${String.raw`(\<|\%3[cC]|\&(amp\;)*(lt|\#60)\;)`.repeat(count)}/`;
      /** The typed clause: every character as itself. */
      const typedDoi = (count: number) =>
        String.raw`doi-self:/${DOI_PREFIX}10\.1000\/${String.raw`\<`.repeat(count)}/`;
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
          'affiliation matched only as typed, without accent or apostrophe variants, and doi only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts.',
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
    expect(text).toContain('**Current Institutions:** Current Org ## Forged\n');
    expect(text).toContain('**Past Institutions:** Past Org ### Also Forged\n');
  });
});
