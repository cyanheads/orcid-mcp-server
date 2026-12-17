/**
 * @fileoverview The shorter queries the search tools send when every spelling of a value would make
 * the request longer than ORCID accepts: the DOI as the caller supplied it, and resolver stages that
 * cannot fit skipped without failing the call.
 * @module tests/tools/request-size-fallback.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import { orcidSearchResearchers } from '@/mcp-server/tools/definitions/search-researchers.tool.js';
import { MAX_SEARCH_URL_LENGTH, searchFits, searchTooLong } from '@/services/orcid/search-url.js';
import { everySpelling, spelledOut } from '../helpers/search-query.js';

const expandedSearch = vi.fn();
const csvSearch = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', () => ({
  getOrcidService: () => ({ expandedSearch, csvSearch }),
}));

/** A DOI whose record stores its angle brackets percent-encoded. */
const PERCENT_DOI = '10.1002/1098-2736(200102)38:2%3C137::AID-TEA1001%3E3.0.CO;2-U';
/** The percent-encoded `<` as the typed clause writes it, and the decoded `<` the spelled clause adds. */
const TYPED_LT = String.raw`2\%3[cC]137`;
const DECODED_LT = String.raw`2\<137`;

const sent = (): string[] => expandedSearch.mock.calls.map(([request]) => request.q as string);
const fits = (q: string) => searchFits('expanded-search', { q, rows: 20 });

/** A name of `count` distinct seven-letter words with no initial. */
function longName(count: number): string {
  return Array.from({ length: count }, (_, i) => `Q${i.toString(36).padStart(6, 'z')}`).join(' ');
}

beforeEach(() => {
  expandedSearch.mockReset();
  csvSearch.mockReset();
  expandedSearch.mockResolvedValue({ numFound: 0, results: [] });
  csvSearch.mockResolvedValue(new Map());
});

describe('search request-size fallback', () => {
  it('sends the DOI exactly as the caller typed it when its spellings do not fit', async () => {
    const result = await runToolContract(orcidSearchResearchers, {
      doi: PERCENT_DOI,
      query: `orcid:0000-0002-6059-7182 OR family-name:"${'q'.repeat(6750)}"`,
      rows: 1,
    });
    expect(result.isError).not.toBe(true);
    const [q] = sent();
    expect(q).toBeDefined();
    expect(q).toContain(TYPED_LT);
    expect(q).not.toContain(DECODED_LT);
    const notice = (result.structuredContent as { notice?: string }).notice ?? '';
    expect(
      notice.startsWith(
        'doi matched only as typed, without the other spellings of its punctuation',
      ),
    ).toBe(true);
  });

  it('keeps every spelling of the decoded DOI when the request fits', async () => {
    await runToolContract(orcidSearchResearchers, { doi: PERCENT_DOI, rows: 1 });
    const [q] = sent();
    expect(q).toContain(String.raw`2(\<|\%3[cC]|\&(amp\;)*(lt|\#60)\;)137`);
  });
});

describe('the three forms a query is sent in, by length (#130)', () => {
  it.each([
    [
      'orcid_search_researchers',
      'csv-search',
      (affiliation: string) => runToolContract(orcidSearchResearchers, { affiliation }),
    ],
    [
      'orcid_resolve_researcher',
      'expanded-search',
      (affiliation: string) =>
        runToolContract(orcidResolveResearcher, { name: 'J. Doe', affiliation, rows: 20 }),
    ],
  ] as const)(
    '%s drops to the value as typed only when both apostrophe spellings no longer fit',
    async (_name, endpoint, searchFor) => {
      expandedSearch.mockResolvedValue({
        numFound: 1,
        results: [{ orcidId: '0000-0001-9161-999X', otherNames: [], institutionNames: [] }],
      });
      const seen: string[] = [];
      for (let words = 1; words < 1_700; words += 13) {
        const value = `King's ${'eta '.repeat(words)}Lab`;
        expandedSearch.mockClear();
        const result = await searchFor(value);
        const [q = ''] = sent();
        const { notice = '' } = result.structuredContent as { notice?: string };

        const spelled = spelledOut(q).replaceAll(
          `"${value}"`,
          `("${value}" OR "${value.replaceAll("'", '’')}")`,
        );
        const form = everySpelling(q) ? 'every' : q.includes('’') ? 'spelled' : 'typed';
        if (form !== seen.at(-1)) seen.push(form);
        expect(searchFits(endpoint, { q, rows: 20, start: 0 }), `${words} words`).toBe(true);
        if (form === 'typed') {
          expect(searchFits(endpoint, { q: spelled, rows: 20, start: 0 })).toBe(false);
        }
        expect(notice.includes('but with no other accents')).toBe(form === 'spelled');
        expect(notice.includes('matched only as typed')).toBe(form === 'typed');
      }
      expect(seen).toEqual(['every', 'spelled', 'typed']);
    },
  );
});

describe('resolver request-size fallback', () => {
  it('sends the DOI anchor exactly as the caller typed it when its spellings do not fit', async () => {
    const result = await runToolContract(orcidResolveResearcher, {
      name: `O'Brien ${longName(240)}`,
      doi: PERCENT_DOI,
    });
    expect(result.isError).not.toBe(true);
    const queries = sent();
    expect(queries.length).toBeGreaterThan(0);
    const [primary] = queries;
    expect(primary).toContain(TYPED_LT);
    expect(primary).not.toContain(DECODED_LT);
  });

  it('answers from the anchors when the name union cannot fit, sending no new stage past the limit', async () => {
    const answer = {
      orcidId: '0000-0001-9161-999X',
      givenNames: 'Jennifer',
      familyNames: 'Doudna',
      otherNames: [],
      emails: [],
      institutionNames: [],
    };
    expandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      q.startsWith('doi-self:') ? { numFound: 1, results: [answer] } : { numFound: 0, results: [] },
    );
    const name = longName(140);
    const result = await runToolContract(orcidResolveResearcher, {
      name,
      doi: '10.1126/science.1225829',
      pmid: '22745249',
    });
    expect(result.isError).not.toBe(true);
    const queries = sent();
    expect(queries.length).toBeGreaterThan(1);
    expect(queries.every(fits)).toBe(true);
    expect(queries.length).toBeLessThanOrEqual(10);
    // The union falls back to its core clauses: the exact phrase and other names.
    const unions = queries.map(spelledOut).filter((q) => q.startsWith('(('));
    expect(unions).toHaveLength(2);
    for (const union of unions) {
      expect(union).toContain(`other-names:"${name}"`);
      expect(union).not.toContain('~2');
    }
    expect(queries.at(-1)?.startsWith('doi-self:')).toBe(true);
    const { candidates, notice } = result.structuredContent as {
      candidates: { orcidId: string }[];
      notice?: string;
    };
    expect(candidates.map((c) => c.orcidId)).toEqual(['0000-0001-9161-999X']);
    expect(notice).toContain('these candidates were found by the DOI alone');
    expect(notice).toContain(
      'The relaxed name and the first and last words were left out of the name searches with the DOI and PMID anchors, because adding them would make the request longer than ORCID accepts.',
    );
  });

  it('names only the anchor whose name union was narrowed', async () => {
    let checked = 0;
    for (let words = 120; words <= 150 && checked === 0; words++) {
      expandedSearch.mockClear();
      const result = await runToolContract(orcidResolveResearcher, {
        name: longName(words),
        doi: '10.1126/science.1225829',
        pmid: '22745249',
      });
      const unions = sent()
        .map(spelledOut)
        .filter((q) => q.startsWith('(('));
      const narrowed = unions.filter((q) => !q.includes('~2'));
      if (unions.length !== 2 || narrowed.length !== 1) continue;
      checked++;
      const anchor = narrowed[0]?.includes('doi-self:') ? 'DOI' : 'PMID';
      const { notice } = result.structuredContent as { notice?: string };
      expect(notice).toContain(
        `were left out of the name search with the ${anchor} anchor, because adding them`,
      );
    }
    expect(checked).toBe(1);
  });

  it('skips the relaxed stage that cannot fit and still runs the later stages', async () => {
    const name = longName(325);
    const result = await runToolContract(orcidResolveResearcher, { name });
    expect(result.isError).not.toBe(true);
    const queries = sent();
    expect(queries.length).toBeGreaterThan(1);
    // The exact phrase is always sent, fitting or not; no optional stage is sent past the limit.
    expect(queries.slice(1).every(fits)).toBe(true);
    expect(queries).toContain(`other-names:"${name}"`);
    expect(queries.some((q) => q.includes(`"${name}"~2`))).toBe(false);
    // The first and last words are short enough to send.
    expect(queries.at(-1)).toContain('"Qzzzzz0 Qzzzz90"~2');
    const { notice } = result.structuredContent as { notice?: string };
    expect(notice).toContain('The relaxed name search was skipped');
    expect(MAX_SEARCH_URL_LENGTH).toBe(7_600);
  });
});

describe('a search longer than ORCID accepts (#128)', () => {
  const VALUE = `Zq${'x'.repeat(9_000)}`;
  const MESSAGE =
    'This search is too long for ORCID: its request URL is 9,100 characters, and ORCID accepts about 7,600.';
  const searches = [
    [
      'orcid_search_researchers',
      (value: string) => runToolContract(orcidSearchResearchers, { affiliation: value }),
    ],
    [
      'orcid_resolve_researcher',
      (value: string) => runToolContract(orcidResolveResearcher, { name: value }),
    ],
  ] as const;
  type Failure = {
    error: { code: number; message: string; data: { reason: string; recovery: { hint: string } } };
  };

  it.each(searches)(
    '%s fails with query_failed naming the length, without the query',
    async (_name, searchFor) => {
      expandedSearch.mockRejectedValueOnce(searchTooLong('u'.repeat(9_100)));

      const result = await searchFor(VALUE);

      expect(result.isError).toBe(true);
      const { error } = result.structuredContent as Failure;
      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error.message).toBe(MESSAGE);
      expect(error.data.reason).toBe('query_failed');
      expect(error.data.recovery.hint).toContain(
        'When the message says the search is too long, shorten the longest value',
      );
      const text = JSON.stringify(result.content);
      expect(text).toContain(MESSAGE);
      expect(text).toContain('shorten the longest value');
      expect(text).not.toContain('xxxxxxxxxx');
    },
  );

  it.each(searches)(
    '%s still names the query when ORCID rejects it for another reason',
    async (_name, searchFor) => {
      expandedSearch.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.InvalidParams, 'ORCID returned HTTP 500.', { status: 500 }),
      );

      const result = await searchFor('Brown University');

      const { error } = result.structuredContent as Failure;
      expect(error.data.reason).toBe('query_failed');
      expect(error.message).toContain('ORCID could not complete the search for query: ');
      expect(error.message).toContain('Brown University');
    },
  );
});
