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
      doi: `${PERCENT_DOI}.`,
      query: `orcid:0000-0002-6059-7182 OR family-name:"${'q'.repeat(6750)}"`,
      rows: 1,
    });
    expect(result.isError).not.toBe(true);
    const [q] = sent();
    expect(q).toBeDefined();
    expect(q).toContain(TYPED_LT);
    expect(q).not.toContain(DECODED_LT);
    expect(q).toContain('[.,]*/');
    expect(q).not.toContain('2\\-[uU]\\.[.,]*/');
    const notice = (result.structuredContent as { notice?: string }).notice ?? '';
    expect(
      notice.startsWith(
        'doi matched only as typed, without the other spellings of its punctuation',
      ),
    ).toBe(true);
  });

  it('degrades pmid to bare digits under MAX_SEARCH_URL_LENGTH and discloses bare-only matching (#156)', async () => {
    const textOf = (res: { content: { type: string; text?: string }[] }) =>
      res.content.map((b) => b.text ?? '').join('\n');

    // PMID alone narrowed beside a long raw query.
    const pmidOnly = await runToolContract(orcidSearchResearchers, {
      pmid: '24891478',
      query: `family-name:"${'q'.repeat(7350)}"`,
      rows: 1,
    });
    expect(pmidOnly.isError).not.toBe(true);
    expect(sent()[0]).toContain('pmid-self:"24891478"');
    expect(sent()[0]).not.toContain('pmid-self:/');
    const pmidOnlyNotice = (pmidOnly.structuredContent as { notice?: string }).notice ?? '';
    expect(pmidOnlyNotice).toContain(
      'pmid matched only as a bare number, without label, URL, or space variants, because adding those variants would make the request longer than ORCID accepts.',
    );
    expect(pmidOnlyNotice).not.toMatch(/accent|apostrophe/i);
    expect(textOf(pmidOnly)).toContain(pmidOnlyNotice);

    // Accented text + DOI + PMID all narrowed together.
    expandedSearch.mockClear();
    const allThree = await runToolContract(orcidSearchResearchers, {
      affiliation: "King's College",
      doi: PERCENT_DOI,
      pmid: 'PubMed: 23822820',
      query: `family-name:"${'q'.repeat(6650)}"`,
      rows: 1,
    });
    expect(allThree.isError).not.toBe(true);
    expect(sent()[0]).toContain('pmid-self:"23822820"');
    expect(sent()[0]).toContain(TYPED_LT);
    const allThreeNotice = (allThree.structuredContent as { notice?: string }).notice ?? '';
    expect(allThreeNotice).toContain(
      'affiliation matched only as typed, without accent, apostrophe, or other spelling variants, doi only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), and pmid only as a bare number, without label, URL, or space variants, because adding those spellings and variants would make the request longer than ORCID accepts.',
    );
    expect(textOf(allThree)).toContain(allThreeNotice);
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
      'affiliation-org-name',
      (affiliation: string) => runToolContract(orcidSearchResearchers, { affiliation }),
    ],
    [
      'orcid_search_researchers (affiliation_status: current)',
      'csv-search',
      'current-institution-affiliation-name',
      (affiliation: string) =>
        runToolContract(orcidSearchResearchers, { affiliation, affiliation_status: 'current' }),
    ],
    [
      'orcid_search_researchers (affiliation_status: past)',
      'csv-search',
      'past-institution-affiliation-name',
      (affiliation: string) =>
        runToolContract(orcidSearchResearchers, { affiliation, affiliation_status: 'past' }),
    ],
    [
      'orcid_resolve_researcher',
      'expanded-search',
      'affiliation-org-name',
      (affiliation: string) =>
        runToolContract(orcidResolveResearcher, { name: 'J. Doe', affiliation, rows: 20 }),
    ],
  ] as const)(
    '%s drops to the value as typed only when both apostrophe spellings no longer fit',
    async (_name, endpoint, affiliationField, searchFor) => {
      expandedSearch.mockResolvedValue({
        numFound: 1,
        results: [
          { orcidId: '0000-0001-9161-999X', otherNames: [], emails: [], institutionNames: [] },
        ],
      });
      const seen: string[] = [];
      for (let words = 1; words < 1_700; words += 13) {
        const value = `King's ${'eta '.repeat(words)}Lab`;
        expandedSearch.mockClear();
        const result = await searchFor(value);
        const [q = ''] = sent();
        const { notice = '' } = result.structuredContent as { notice?: string };
        const text = result.content
          .map((block) => (block.type === 'text' ? block.text : ''))
          .join('\n');

        const spelled = spelledOut(q).replaceAll(
          `"${value}"`,
          `("${value}" OR "${value.replaceAll("'", '’')}")`,
        );
        const form = everySpelling(q) ? 'every' : q.includes('’') ? 'spelled' : 'typed';
        if (form !== seen.at(-1)) seen.push(form);
        expect(q, `${words} words`).toContain(`${affiliationField}:`);
        if (affiliationField !== 'affiliation-org-name') {
          expect(q, `${words} words`).not.toContain('affiliation-org-name:');
        }
        expect(searchFits(endpoint, { q, rows: 20, start: 0 }), `${words} words`).toBe(true);
        if (form === 'typed') {
          expect(searchFits(endpoint, { q: spelled, rows: 20, start: 0 })).toBe(false);
        }
        expect(notice.includes('but in no other spelling')).toBe(form === 'spelled');
        expect(notice.includes('matched only as typed')).toBe(form === 'typed');
        if (_name.startsWith('orcid_search_researchers')) {
          expect(notice.includes('affiliation matched as typed, without accents')).toBe(
            form === 'spelled',
          );
          expect(notice.includes('affiliation matched only as typed')).toBe(form === 'typed');
        }
        if (notice) expect(text).toContain(notice);
      }
      expect(seen).toEqual(['every', 'spelled', 'typed']);
    },
  );

  it('preserves current/past affiliation field when combined with doi and pmid under typed-only fallback (#158)', async () => {
    const result = await runToolContract(orcidSearchResearchers, {
      affiliation: "King's College",
      affiliation_status: 'current',
      doi: PERCENT_DOI,
      pmid: 'PubMed: 23822820',
      query: `family-name:"${'q'.repeat(6650)}"`,
      rows: 1,
    });
    expect(result.isError).not.toBe(true);
    const [q = ''] = sent();
    expect(q).toContain(`current-institution-affiliation-name:"King's College"`);
    expect(q).not.toContain('affiliation-org-name:');
    expect(q).toContain('pmid-self:"23822820"');
    expect(q).toContain(TYPED_LT);
    const notice = (result.structuredContent as { notice?: string }).notice ?? '';
    expect(notice).toContain(
      'affiliation matched only as typed, without accent, apostrophe, or other spelling variants, doi only as typed',
    );
    expect(result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')).toContain(
      notice,
    );
  });
});

describe('resolver request-size fallback', () => {
  it('sends the DOI anchor exactly as the caller typed it when its spellings do not fit', async () => {
    const result = await runToolContract(orcidResolveResearcher, {
      name: `O'Brien ${longName(240)}`,
      doi: `${PERCENT_DOI}.,`,
    });
    expect(result.isError).not.toBe(true);
    const queries = sent();
    expect(queries.length).toBeGreaterThan(0);
    const [primary] = queries;
    expect(primary).toContain(TYPED_LT);
    expect(primary).not.toContain(DECODED_LT);
    expect(primary).toContain('[.,]*/');
    expect(primary).not.toContain('2\\-[uU]\\.[.,]*/');
  });

  it('degrades the PMID anchor to bare digits under MAX_SEARCH_URL_LENGTH without accent wording (#156)', async () => {
    // Non-accentable name + numeric affiliation leaves the PMID as the sole narrowed clause.
    expandedSearch.mockResolvedValueOnce({
      numFound: 1,
      results: [
        { orcidId: '0000-0001-9161-999X', otherNames: [], emails: [], institutionNames: [] },
      ],
    });
    const solo = await runToolContract(orcidResolveResearcher, {
      name: '山中 伸弥',
      affiliation: '1'.repeat(7_180),
      pmid: 'PubMed: 23822820',
    });
    expect(solo.isError).not.toBe(true);
    const [soloPrimary] = sent();
    expect(soloPrimary).toContain('pmid-self:"23822820"');
    expect(soloPrimary).not.toContain('pmid-self:/');
    const soloNotice = (solo.structuredContent as { notice?: string }).notice ?? '';
    expect(soloNotice).toBe(
      'The PMID matched only as a bare number, without label, URL, or space variants, because adding those variants would make the request longer than ORCID accepts.',
    );
    expect(soloNotice).not.toMatch(/accent|apostrophe/i);
    expect(solo.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')).toContain(
      soloNotice,
    );

    // When an earlier combined search also narrows a text field, both are disclosed separately.
    expandedSearch.mockClear();
    const combined = await runToolContract(orcidResolveResearcher, {
      name: '山中 伸弥',
      affiliation: `Inst${'x'.repeat(7_300)}`,
      pmid: 'PubMed: 23822820',
    });
    expect(combined.isError).not.toBe(true);
    const [combinedPrimary] = sent();
    expect(combinedPrimary).toContain('pmid-self:"23822820"');
    expect(combinedPrimary).not.toContain('pmid-self:/');
    const combinedNotice = (combined.structuredContent as { notice?: string }).notice ?? '';
    expect(combinedNotice).toContain(
      'In an earlier search that found nothing, the affiliation matched only as typed, without accent, apostrophe, or other spelling variants, and the PMID only as a bare number, without label, URL, or space variants, because adding those variants would make the request longer than ORCID accepts.',
    );
    expect(combined.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')).toContain(
      'and the PMID only as a bare number, without label, URL, or space variants',
    );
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

  it('gives up the second exact phrase before the request stops fitting', async () => {
    // A title typed before the family name searches two phrases (#136); the second gives way first.
    const second = '"Silke Dr. med. Schwarz"';
    const forms: string[] = [];
    // An affiliation of about 900 to 940 words crosses both limits: the second phrase's, then the typed one's.
    for (let words = 880; words <= 960; words += 2) {
      expandedSearch.mockClear();
      const affiliation = Array.from({ length: words }, (_, i) => `Inst${i}`).join(' ');
      await runToolContract(orcidResolveResearcher, {
        name: 'Dr. med. Schwarz, Silke',
        affiliation,
      });
      // The service refuses a query too long to send; this stub records it instead.
      const [first = ''] = sent();
      if (!fits(first)) forms.push('too long');
      else if (first.includes(second)) forms.push('both phrases');
      else if (first.includes('"Dr med Silke Schwarz"')) forms.push('typed phrase');
      else forms.push('neither');
    }
    // Forms only move forward as the affiliation grows, and each one is reached.
    expect([...new Set(forms)]).toEqual(['both phrases', 'typed phrase', 'too long']);
    const order = ['both phrases', 'typed phrase', 'too long'];
    expect(forms.map((form) => order.indexOf(form))).toEqual(
      forms.map((form) => order.indexOf(form)).toSorted((a, b) => a - b),
    );
  });

  it('drops CJK splits via unranked when they would push the request past MAX_SEARCH_URL_LENGTH (#143)', async () => {
    const forms: string[] = [];
    // Unspaced Han names from 20 to 30 chars cross MAX_SEARCH_URL_LENGTH (7,600) with their splits.
    for (let len = 20; len <= 30; len++) {
      expandedSearch.mockClear();
      const name = '王'.repeat(len);
      await runToolContract(orcidResolveResearcher, { name });
      const [first = ''] = sent();
      expect(fits(first), `${len} chars`).toBe(true);
      forms.push(first.includes('family-name:') ? 'with splits' : 'base only');
    }
    expect([...new Set(forms)]).toEqual(['with splits', 'base only']);
    // Order is strictly monotonic: splits first while they fit, then base phrase alone.
    expect(forms.indexOf('base only')).toBeGreaterThan(0);
    expect(forms.slice(forms.indexOf('base only')).every((f) => f === 'base only')).toBe(true);
  });
});

describe('the spellings of a typed suffix, given up first (#134)', () => {
  it('leaves out the spellings not typed before the ranking and before any accent spelling', async () => {
    /** The relaxed search a name sends, or `undefined` when it was skipped. */
    const relaxedFor = async (name: string) => {
      expandedSearch.mockClear();
      const result = await runToolContract(orcidResolveResearcher, { name, rows: 20 });
      const { notice = '' } = result.structuredContent as { notice?: string };
      return /relaxed name[^.]*skipped/.test(notice) ? undefined : sent()[1];
    };
    const accentsOf = (q: string) =>
      everySpelling(q) ? 'every' : q.includes('’') ? 'spelled' : 'typed';
    /** The form a name of `words` extra words is sent in, checked against the typed-only suffix. */
    const formAt = new Map<number, string>();
    const formOf = async (words: number) => {
      const name = `Ana O'Shea${' Quinby'.repeat(words)}`;
      const spelled = await relaxedFor(`${name} PhD`);
      // `Esq` has the same length as `PhD` and no other spelling, so it is ranked only as typed.
      const typedOnly = await relaxedFor(`${name} Esq`);
      expect(spelled === undefined, `${words} words`).toBe(typedOnly === undefined);
      let form = 'skipped';
      if (spelled !== undefined && typedOnly !== undefined) {
        expect(fits(spelled), `${words} words`).toBe(true);
        expect(accentsOf(spelled), `${words} words`).toBe(accentsOf(typedOnly));
        const affixes = spelled.includes('Ph. D.')
          ? 'every spelling'
          : spelled.includes('PhD')
            ? 'as typed'
            : 'unranked';
        expect(affixes !== 'unranked', `${words} words`).toBe(typedOnly.includes('Esq'));
        if (affixes !== 'every spelling') {
          expect(spelled.replaceAll('PhD', 'Esq'), `${words} words`).toBe(typedOnly);
        }
        form = `${accentsOf(spelled)}, ${affixes}`;
      }
      formAt.set(words, form);
      return form;
    };
    /**
     * Every eighth length, then a bisection of each step where the form changes, so both sides
     * of every boundary are checked without sending one call per length (802 calls timed out
     * under a loaded full suite).
     */
    const STRIDE = 8;
    // Forms only move forward as the name grows, so equal ends mean no form between them.
    const refine = async (lo: number, hi: number): Promise<void> => {
      if (hi - lo <= 1 || formAt.get(lo) === formAt.get(hi)) return;
      const mid = (lo + hi) >> 1;
      await formOf(mid);
      await refine(lo, mid);
      await refine(mid, hi);
    };
    await formOf(0);
    for (let words = STRIDE; words <= 400; words += STRIDE) {
      await formOf(words);
      await refine(words - STRIDE, words);
    }
    const seen: string[] = [];
    for (const words of [...formAt.keys()].sort((a, b) => a - b)) {
      const form = formAt.get(words) as string;
      if (seen.at(-1) !== form) seen.push(form);
    }
    expect(seen).toEqual([
      'every, every spelling',
      'every, as typed',
      'every, unranked',
      'spelled, every spelling',
      'spelled, as typed',
      'spelled, unranked',
      'typed, as typed',
      'typed, unranked',
      'skipped',
    ]);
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
