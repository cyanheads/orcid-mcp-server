/**
 * @fileoverview orcidResolveResearcher name forms (#53, #116): the exact phrase stays the first
 * query, a "Family, Given" name is reordered before any clause is built, and the relaxed name
 * (byline initials, extra or dropped words, two words reversed), other-names aliases, and a
 * long name's first and last words are reached through later stages that run only when every
 * earlier stage found nothing. Also pins how an initial counts toward nameMatchType.
 * @module tests/tools/resolve-researcher-name-forms.tool.test
 */

import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import type { ExpandedSearchResult } from '@/services/orcid/types.js';

const mockExpandedSearch = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', () => ({
  getOrcidService: () => ({ expandedSearch: mockExpandedSearch }),
}));

type Response = { numFound: number; results: ExpandedSearchResult[] };

const NONE: Response = { numFound: 0, results: [] };

/** The `doi-self` regex clause for the DOI 10.1/x, in any letter case (#84). */
const DOI_CLAUSE = String.raw`doi-self:/(([hH][tT][tT][pP][sS]?\:\/\/)?([dD][xX]\.|[wW][wW][wW]\.)?[dD][oO][iI]\.[oO][rR][gG]\/|[dD][oO][iI]\:)?10\.1(\/|\%2[fF])[xX]/`;
const found = (...results: ExpandedSearchResult[]): Response => ({
  numFound: results.length,
  results,
});

/** Answer each query from `responses`; a query the test did not list fails loudly. */
function route(responses: Record<string, Response>) {
  mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) => {
    const response = responses[q];
    if (!response) throw new Error(`unmocked query: ${q}`);
    return response;
  });
}

/** Every query sent upstream, in order. */
const queriesSent = () => mockExpandedSearch.mock.calls.map(([params]) => params.q as string);

function researcher(
  orcidId: string,
  givenNames: string,
  familyNames: string,
  extra: Partial<ExpandedSearchResult> = {},
): ExpandedSearchResult {
  return {
    orcidId,
    givenNames,
    familyNames,
    otherNames: [],
    emails: [],
    institutionNames: [],
    ...extra,
  };
}

const jenniferDoudna = researcher('0000-0001-9161-999X', 'Jennifer', 'Doudna', {
  institutionNames: ['University of California, Berkeley'],
});
const johnDoudna = researcher('0000-0003-0697-2030', 'John', 'Doudna');
const carberry = researcher('0000-0002-1825-0097', 'Josiah', 'Carberry', {
  otherNames: ['Josiah Stinkney Carberry', 'J. Carberry', 'J. S. Carberry'],
});

function contentText(result: { content: readonly { type: string }[] }): string {
  return result.content
    .flatMap((block) => ('text' in block && typeof block.text === 'string' ? [block.text] : []))
    .join('\n');
}

beforeEach(() => {
  mockExpandedSearch.mockReset();
  mockExpandedSearch.mockRejectedValue(new Error('unmocked fetch'));
});

describe('orcidResolveResearcher — names that resolve as a phrase are unchanged (#4, #53)', () => {
  it.each([
    ['Jennifer Doudna', [jenniferDoudna]],
    [
      'John Smith',
      [
        researcher('0000-0002-0000-0001', 'John', 'Smith'),
        researcher('0000-0002-0000-0002', 'John', 'Smith'),
      ],
    ],
    [
      'Wei Wang',
      [
        researcher('0000-0003-0000-0001', 'Wei', 'Wang'),
        researcher('0000-0003-0000-0002', 'Wei', 'Wang'),
      ],
    ],
  ])(
    '"%s" sends one query, the exact phrase, and returns its candidates',
    async (name, records) => {
      const phrase = `(given-and-family-names:"${name}"^4 OR (credit-name:"${name}" -given-and-family-names:"${name}"))`;
      route({ [phrase]: found(...records) });

      const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
      const result = await orcidResolveResearcher.handler(
        orcidResolveResearcher.input.parse({ name, rows: 20 }),
        ctx,
      );
      const enrichment = getEnrichment(ctx);

      expect(queriesSent()).toEqual([phrase]);
      expect(result.candidates.map((c) => [c.orcidId, c.nameMatchType])).toEqual(
        records.map((r) => [r.orcidId, 'exact']),
      );
      expect(enrichment.queryUsed).toBe(phrase);
      expect(enrichment.primaryQuery).toBe(phrase);
      expect(enrichment.relaxedQuery).toBeUndefined();
    },
  );
});

describe('orcidResolveResearcher — one-word names score both name fields (#109)', () => {
  // Many people with a single name are recorded with it twice ("Suharto Suharto"). Weighting the
  // given and family field puts those records, which grade partial, ahead of the exact matches.
  it.each([
    ['Suharto', 'Suharto'],
    ['Suharto -', String.raw`Suharto \-`],
    ['Chih-Wei', String.raw`Chih\-Wei`],
    ['王伟', '王伟'],
    ['J.', 'J.'],
  ])('"%s" sends the plain two-field phrase', async (name, escaped) => {
    const phrase = `(given-and-family-names:"${escaped}" OR credit-name:"${escaped}")`;
    route({ [phrase]: found(researcher('0000-0002-0000-0001', name, '')) });

    const result = await runToolContract(orcidResolveResearcher, { name });

    expect(queriesSent()).toEqual([phrase]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: phrase,
      candidates: [{ orcidId: '0000-0002-0000-0001', nameMatchType: 'exact' }],
    });
  });
});

describe('orcidResolveResearcher — byline initials (#53)', () => {
  it('"J. Doudna" falls through the phrase to the one-word byline clause', async () => {
    const byline = '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))';
    route({
      '(given-and-family-names:"J. Doudna"^4 OR (credit-name:"J. Doudna" -given-and-family-names:"J. Doudna"))':
        NONE,
      [byline]: found(jenniferDoudna, johnDoudna),
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'J. Doudna' });
    const structured = result.structuredContent as {
      candidates: { orcidId: string; nameMatchType: string }[];
      queryUsed: string;
      relaxedQuery?: string;
      totalFound: number;
      primaryQuery: string;
      primaryTotalFound: number;
    };

    expect(result.isError).toBeFalsy();
    expect(queriesSent()).toEqual([
      '(given-and-family-names:"J. Doudna"^4 OR (credit-name:"J. Doudna" -given-and-family-names:"J. Doudna"))',
      byline,
    ]);
    expect(structured.candidates.map((c) => [c.orcidId, c.nameMatchType])).toEqual([
      ['0000-0001-9161-999X', 'partial'],
      ['0000-0003-0697-2030', 'partial'],
    ]);
    expect(structured).toMatchObject({
      queryUsed: byline,
      relaxedQuery: byline,
      totalFound: 2,
      primaryQuery:
        '(given-and-family-names:"J. Doudna"^4 OR (credit-name:"J. Doudna" -given-and-family-names:"J. Doudna"))',
      primaryTotalFound: 0,
    });
    const text = contentText(result);
    // Trailer strings render as code spans, which CommonMark reads back verbatim.
    expect(text).toContain(
      '**Query Used:** `(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))`',
    );
    expect(text).toContain(
      '**Primary Query:** `(given-and-family-names:"J. Doudna"^4 OR (credit-name:"J. Doudna" -given-and-family-names:"J. Doudna"))`',
    );
    expect(text).toContain('**Name Match:** partial');
    expect(text).not.toContain('**Name Match:** exact');
  });

  it('"Jennifer A. Doudna" drops the initial and sends the phrase with slop 2 (#116)', async () => {
    const byline =
      '(given-and-family-names:"Jennifer Doudna"~2^4 OR (credit-name:"Jennifer Doudna"~2 -given-and-family-names:"Jennifer Doudna"~2))';
    route({
      '(given-and-family-names:"Jennifer A. Doudna"^4 OR (credit-name:"Jennifer A. Doudna" -given-and-family-names:"Jennifer A. Doudna"))':
        NONE,
      [byline]: found(jenniferDoudna),
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'Jennifer A. Doudna' });
    const structured = result.structuredContent as {
      candidates: { orcidId: string; nameMatchType: string }[];
      queryUsed: string;
    };

    expect(queriesSent()).toEqual([
      '(given-and-family-names:"Jennifer A. Doudna"^4 OR (credit-name:"Jennifer A. Doudna" -given-and-family-names:"Jennifer A. Doudna"))',
      byline,
    ]);
    expect(structured.candidates.map((c) => [c.orcidId, c.nameMatchType])).toEqual([
      ['0000-0001-9161-999X', 'partial'],
    ]);
    expect(structured.queryUsed).toBe(byline);
    expect(contentText(result)).toContain(
      '**Query Used:** `(given-and-family-names:"Jennifer Doudna"~2^4 OR (credit-name:"Jennifer Doudna"~2 -given-and-family-names:"Jennifer Doudna"~2))`',
    );
  });

  it.each([
    [
      'Jennifer A. B. Doudna',
      '(given-and-family-names:"Jennifer Doudna"~2^4 OR (credit-name:"Jennifer Doudna"~2 -given-and-family-names:"Jennifer Doudna"~2))',
    ],
    ['J. A. Doudna', '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))'],
    ['J.A. Doudna', '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))'],
    ['J Doudna', '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))'],
    ['j. doudna', '(given-and-family-names:("doudna" AND j*) OR credit-name:("doudna" AND j*))'],
    ['Doudna J.', '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))'],
    [
      'Mary A. Ann Smith',
      '(given-and-family-names:"Mary Ann Smith"~2^4 OR (credit-name:"Mary Ann Smith"~2 -given-and-family-names:"Mary Ann Smith"~2))',
    ],
  ])('"%s" compiles the byline stage %s', async (name, byline) => {
    route({
      [`(given-and-family-names:"${name}"^4 OR (credit-name:"${name}" -given-and-family-names:"${name}"))`]:
        NONE,
      [byline]: found(jenniferDoudna),
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(orcidResolveResearcher.input.parse({ name }), ctx);

    expect(queriesSent()).toEqual([
      `(given-and-family-names:"${name}"^4 OR (credit-name:"${name}" -given-and-family-names:"${name}"))`,
      byline,
    ]);
  });

  // A decomposed accented initial is sent in its composed form, and the credit name is also
  // searched without the accent (#117).
  it.each([
    ['É. Durand', '(given-and-family-names:("Durand" AND É*) OR credit-name:("Durand" AND É*))'],
  ])('"%s" compiles the composed phrase, then the byline stage %s', async (name, byline) => {
    const phrase =
      '(given-and-family-names:"É. Durand"^4 OR (credit-name:("É. Durand" OR "E. Durand") -given-and-family-names:"É. Durand"))';
    expect(name).not.toBe(name.normalize('NFC'));
    route({ [phrase]: NONE, [byline]: found(jenniferDoudna) });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(orcidResolveResearcher.input.parse({ name }), ctx);

    expect(queriesSent()).toEqual([phrase, byline]);
  });

  it('runs the byline with the affiliation before dropping the affiliation', async () => {
    const affiliation = 'affiliation-org-name:"University of Cambridge"';
    const bylineWithAffiliation = `(given-and-family-names:("Smith" AND J*) OR credit-name:("Smith" AND J*)) AND ${affiliation}`;
    const smith = researcher('0000-0002-0000-0003', 'John', 'Smith', {
      institutionNames: ['University of Cambridge'],
    });
    route({
      [`(given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith")) AND ${affiliation}`]:
        NONE,
      [bylineWithAffiliation]: found(smith),
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({
        name: 'J. Smith',
        affiliation: 'University of Cambridge',
      }),
      ctx,
    );
    const enrichment = getEnrichment(ctx);

    expect(queriesSent()).toEqual([
      `(given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith")) AND ${affiliation}`,
      bylineWithAffiliation,
    ]);
    expect(result.candidates[0]).toMatchObject({
      orcidId: '0000-0002-0000-0003',
      nameMatchType: 'partial',
      institutionOverlap: true,
    });
    expect(enrichment.queryUsed).toBe(bylineWithAffiliation);
  });

  it('builds no relaxed stage for an initials-only or one-word name (#116)', async () => {
    route({
      '(given-and-family-names:"J. D."^4 OR (credit-name:"J. D." -given-and-family-names:"J. D."))':
        NONE,
      'other-names:"J. D."': NONE,
      '(given-and-family-names:"Suharto" OR credit-name:"Suharto")': NONE,
      'other-names:"Suharto"': NONE,
    });

    for (const name of ['J. D.', 'Suharto']) {
      const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
      await orcidResolveResearcher.handler(orcidResolveResearcher.input.parse({ name }), ctx);
    }

    expect(queriesSent()).toEqual([
      '(given-and-family-names:"J. D."^4 OR (credit-name:"J. D." -given-and-family-names:"J. D."))',
      'other-names:"J. D."',
      '(given-and-family-names:"Suharto" OR credit-name:"Suharto")',
      'other-names:"Suharto"',
    ]);
  });

  it('relaxes a name without initials, then tries its first and last words after other names (#116)', async () => {
    const stages = [
      '(given-and-family-names:"Jennifer Doudna Smith"^4 OR (credit-name:"Jennifer Doudna Smith" -given-and-family-names:"Jennifer Doudna Smith"))',
      '(given-and-family-names:"Jennifer Doudna Smith"~2^4 OR (credit-name:"Jennifer Doudna Smith"~2 -given-and-family-names:"Jennifer Doudna Smith"~2))',
      'other-names:"Jennifer Doudna Smith"',
      '(given-and-family-names:"Jennifer Smith"~2^4 OR (credit-name:"Jennifer Smith"~2 -given-and-family-names:"Jennifer Smith"~2))',
    ];
    route(Object.fromEntries(stages.map((q) => [q, NONE])));

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'Jennifer Doudna Smith' }),
      ctx,
    );

    expect(queriesSent()).toEqual(stages);
  });

  it('treats a one-character CJK given name as a word, not an initial', async () => {
    const stages = [
      '(given-and-family-names:"山中 伸"^4 OR (credit-name:"山中 伸" -given-and-family-names:"山中 伸"))',
      '(given-and-family-names:"山中 伸"~2^4 OR (credit-name:"山中 伸"~2 -given-and-family-names:"山中 伸"~2))',
      'other-names:"山中 伸"',
    ];
    route(Object.fromEntries(stages.map((q) => [q, NONE])));

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: '山中 伸' }),
      ctx,
    );

    // Two words, so a relaxed phrase and no byline prefix term.
    expect(queriesSent()).toEqual(stages);
  });

  it.each([
    ['J. - Doudna', '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))'],
    ['Doudna - J.', '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))'],
    ['Doudna, J. *', '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))'],
    [
      'Jennifer A. – Doudna',
      '(given-and-family-names:"Jennifer Doudna"~2^4 OR (credit-name:"Jennifer Doudna"~2 -given-and-family-names:"Jennifer Doudna"~2))',
    ],
    // ORCID searches a symbol such as ★, so it stays in the byline.
    ['J. ★', '(given-and-family-names:("★" AND J*) OR credit-name:("★" AND J*))'],
  ])('"%s" keeps only searchable words in the byline stage %s (#110)', async (name, byline) => {
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      q === byline ? found(jenniferDoudna) : NONE,
    );

    const result = await runToolContract(orcidResolveResearcher, { name });

    expect(queriesSent().slice(1)).toEqual([byline]);
    expect(result.structuredContent).toMatchObject({ queryUsed: byline });
  });

  it.each([
    ['J. -', String.raw`"J. \-"`],
    ['-, J.', String.raw`"J. \-"`],
    ['J.,', '"J.,"'],
    [', J.', '", J."'],
    // The composed ↮ is not a word ORCID searches (#117).
    ['J. \u2194\u0338', '"J. \u21AE"'],
  ])('reads %j as a lone initial: no byline stage searches a bare J* (#110)', async (name, e) => {
    mockExpandedSearch.mockResolvedValue(NONE);

    const result = await runToolContract(orcidResolveResearcher, { name });

    expect(result.isError).toBeFalsy();
    expect(queriesSent()).toEqual([
      `(given-and-family-names:${e} OR credit-name:${e})`,
      `other-names:${e}`,
    ]);
  });
});

describe('orcidResolveResearcher — "Family, Given" names (#53)', () => {
  it('reorders "Doudna, Jennifer" before the first query and matches it exactly', async () => {
    route({
      '(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna"))':
        found(jenniferDoudna),
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'Doudna, Jennifer' });
    const structured = result.structuredContent as {
      candidates: { orcidId: string; nameMatchType: string }[];
      queryUsed: string;
      primaryQuery: string;
    };

    expect(queriesSent()).toEqual([
      '(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna"))',
    ]);
    expect(structured.candidates.map((c) => [c.orcidId, c.nameMatchType])).toEqual([
      ['0000-0001-9161-999X', 'exact'],
    ]);
    expect(structured.primaryQuery).toBe(
      '(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna"))',
    );
    expect(contentText(result)).toContain('**Name Match:** exact');
  });

  it('reorders a byline comma form before building the byline clause', async () => {
    route({
      '(given-and-family-names:"J. Doudna"^4 OR (credit-name:"J. Doudna" -given-and-family-names:"J. Doudna"))':
        NONE,
      '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))':
        found(jenniferDoudna),
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'Doudna, J.' }),
      ctx,
    );

    expect(queriesSent()).toEqual([
      '(given-and-family-names:"J. Doudna"^4 OR (credit-name:"J. Doudna" -given-and-family-names:"J. Doudna"))',
      '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))',
    ]);
    expect(result.candidates[0]!.nameMatchType).toBe('partial');
  });

  it.each([
    [
      '  Doudna ,  Jennifer  ',
      '(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna"))',
    ],
    [
      'Smith, John, Jr.',
      '(given-and-family-names:"Smith, John, Jr."^4 OR (credit-name:"Smith, John, Jr." -given-and-family-names:"Smith, John, Jr."))',
    ],
    [', Jennifer', '(given-and-family-names:", Jennifer" OR credit-name:", Jennifer")'],
    ['Doudna,', '(given-and-family-names:"Doudna," OR credit-name:"Doudna,")'],
  ])('compiles %j to the first query %s', async (name, phrase) => {
    route({ [phrase]: found(jenniferDoudna) });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(orcidResolveResearcher.input.parse({ name }), ctx);

    expect(queriesSent()).toEqual([phrase]);
  });

  it.each(['Doudna, -', '-, Doudna'])(
    'searches %j by its one searchable side and grades that side (#110)',
    async (name) => {
      mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
        q.startsWith('other-names:') ? NONE : found(jenniferDoudna),
      );

      const result = await runToolContract(orcidResolveResearcher, { name });

      // ORCID ignores the dash inside the phrase, so this finds what "Doudna" finds.
      expect(queriesSent()).toHaveLength(1);
      expect(queriesSent()[0]).toMatch(
        /^\(given-and-family-names:"(?:\\- Doudna|Doudna \\-)" OR credit-name:/,
      );
      expect(result.structuredContent).toMatchObject({
        candidates: [{ orcidId: '0000-0001-9161-999X', nameMatchType: 'partial' }],
      });
    },
  );

  it('echoes the name as the caller wrote it in the empty-result notice', async () => {
    route({
      '(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna"))':
        NONE,
      '(given-and-family-names:"Jennifer Doudna"~2^4 OR (credit-name:"Jennifer Doudna"~2 -given-and-family-names:"Jennifer Doudna"~2))':
        NONE,
      'other-names:"Jennifer Doudna"': NONE,
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'Doudna, Jennifer' }),
      ctx,
    );

    expect(getEnrichment(ctx).notice).toBe(
      'No ORCID records found matching "Doudna, Jennifer". Try a different spelling or use orcid_search_researchers with a broader query.',
    );
  });

  it('quotes the name raw in structuredContent and escapes it only in the content[] notice', async () => {
    mockExpandedSearch.mockResolvedValue(NONE);

    const result = await runToolContract(orcidResolveResearcher, { name: 'Jennifer *Doudna*' });

    expect((result.structuredContent as { notice: string }).notice).toBe(
      'No ORCID records found matching "Jennifer *Doudna*". Try a different spelling or use orcid_search_researchers with a broader query.',
    );
    expect(contentText(result)).toContain(
      '\n> No ORCID records found matching "Jennifer \\*Doudna\\*". Try a different spelling or use orcid_search_researchers with a broader query.',
    );
  });
});

describe('orcidResolveResearcher — other-names aliases (#53)', () => {
  it('"Josiah Stinkney Carberry" resolves through the other-names stage', async () => {
    const alias = 'other-names:"Josiah Stinkney Carberry"';
    const relaxed =
      '(given-and-family-names:"Josiah Stinkney Carberry"~2^4 OR (credit-name:"Josiah Stinkney Carberry"~2 -given-and-family-names:"Josiah Stinkney Carberry"~2))';
    route({
      '(given-and-family-names:"Josiah Stinkney Carberry"^4 OR (credit-name:"Josiah Stinkney Carberry" -given-and-family-names:"Josiah Stinkney Carberry"))':
        NONE,
      [relaxed]: NONE,
      [alias]: found(carberry),
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Josiah Stinkney Carberry',
    });
    const structured = result.structuredContent as {
      candidates: { orcidId: string; nameMatchType: string; otherNames: string[] }[];
      queryUsed: string;
      relaxedQuery?: string;
      totalFound: number;
    };

    expect(queriesSent()).toEqual([
      '(given-and-family-names:"Josiah Stinkney Carberry"^4 OR (credit-name:"Josiah Stinkney Carberry" -given-and-family-names:"Josiah Stinkney Carberry"))',
      relaxed,
      alias,
    ]);
    // Given and family names overlap two input words, so the tier is partial, not other-name;
    // the other names that matched are relayed beside it (#85).
    expect(structured.candidates.map((c) => [c.orcidId, c.nameMatchType, c.otherNames])).toEqual([
      [
        '0000-0002-1825-0097',
        'partial',
        ['Josiah Stinkney Carberry', 'J. Carberry', 'J. S. Carberry'],
      ],
    ]);
    expect(structured).toMatchObject({ queryUsed: alias, relaxedQuery: alias, totalFound: 1 });
    expect(contentText(result)).toContain(
      '**Family Names:** Carberry\n**Other Names:** Josiah Stinkney Carberry, J. Carberry, J. S. Carberry\n**Name Match:** partial\n',
    );
    expect(contentText(result)).toContain(`**Query Used:** \`${alias}\``);
  });

  it('keeps every anchor on the other-names stage but no affiliation', async () => {
    const anchors = `${DOI_CLAUSE} AND pmid-self:"123"`;
    const affiliation = 'affiliation-org-name:"Wesleyan University"';
    const phrase =
      '(given-and-family-names:"Josiah Stinkney Carberry"^4 OR (credit-name:"Josiah Stinkney Carberry" -given-and-family-names:"Josiah Stinkney Carberry"))';
    const relaxed =
      '(given-and-family-names:"Josiah Stinkney Carberry"~2^4 OR (credit-name:"Josiah Stinkney Carberry"~2 -given-and-family-names:"Josiah Stinkney Carberry"~2))';
    route({
      [`${phrase} AND ${anchors} AND ${affiliation}`]: NONE,
      [`${relaxed} AND ${anchors} AND ${affiliation}`]: NONE,
      [`${phrase} AND ${anchors}`]: NONE,
      [`${relaxed} AND ${anchors}`]: NONE,
      [`other-names:"Josiah Stinkney Carberry" AND ${anchors}`]: found(carberry),
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({
        name: 'Josiah Stinkney Carberry',
        affiliation: 'Wesleyan University',
        doi: '10.1/x',
        pmid: '123',
      }),
      ctx,
    );

    expect(queriesSent()).toHaveLength(5);
    expect(queriesSent()[4]).toBe(`other-names:"Josiah Stinkney Carberry" AND ${anchors}`);
    expect(result.candidates[0]!.anchorType).toBe('doi');
  });

  it('escapes the name inside the other-names phrase and every relaxed phrase', async () => {
    const stages = [
      '(given-and-family-names:"Jean \\"Bob\\" Smith"^4 OR (credit-name:"Jean \\"Bob\\" Smith" -given-and-family-names:"Jean \\"Bob\\" Smith"))',
      '(given-and-family-names:"Jean \\"Bob\\" Smith"~2^4 OR (credit-name:"Jean \\"Bob\\" Smith"~2 -given-and-family-names:"Jean \\"Bob\\" Smith"~2))',
      'other-names:"Jean \\"Bob\\" Smith"',
      '(given-and-family-names:"Jean Smith"~2^4 OR (credit-name:"Jean Smith"~2 -given-and-family-names:"Jean Smith"~2))',
    ];
    route(Object.fromEntries(stages.map((q) => [q, NONE])));

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'Jean "Bob" Smith' }),
      ctx,
    );

    expect(queriesSent()).toEqual(stages);
  });
});

describe('orcidResolveResearcher — the full stage chain (#53, #88)', () => {
  it('runs every stage in order, each only after the earlier ones found nothing', async () => {
    const anchors = `${DOI_CLAUSE} AND pmid-self:"123"`;
    const affiliation = 'affiliation-org-name:"MIT"';
    const nameUnion =
      '((given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith")) OR (given-and-family-names:("Smith" AND J*) OR credit-name:("Smith" AND J*)) OR other-names:"J. Smith")';
    const stages = [
      `(given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith")) AND ${anchors} AND ${affiliation}`,
      `(given-and-family-names:("Smith" AND J*) OR credit-name:("Smith" AND J*)) AND ${anchors} AND ${affiliation}`,
      `(given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith")) AND ${anchors}`,
      `(given-and-family-names:("Smith" AND J*) OR credit-name:("Smith" AND J*)) AND ${anchors}`,
      `other-names:"J. Smith" AND ${anchors}`,
      `${nameUnion} AND ${DOI_CLAUSE}`,
      `${nameUnion} AND pmid-self:"123"`,
      DOI_CLAUSE,
      'pmid-self:"123"',
    ];
    const smith = researcher('0000-0002-0000-0004', 'Jane', 'Smith');
    route({
      ...Object.fromEntries(stages.slice(0, -1).map((q) => [q, NONE])),
      'pmid-self:"123"': { numFound: 7, results: [smith] },
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({
        name: 'J. Smith',
        affiliation: 'MIT',
        doi: '10.1/x',
        pmid: '123',
      }),
      ctx,
    );
    const enrichment = getEnrichment(ctx);

    expect(queriesSent()).toEqual(stages);
    expect(result.candidates[0]).toMatchObject({ anchorType: 'pmid', nameMatchType: 'partial' });
    expect(enrichment).toMatchObject({
      queryUsed: 'pmid-self:"123"',
      relaxedQuery: 'pmid-self:"123"',
      totalFound: 7,
      primaryQuery: stages[0],
      primaryTotalFound: 0,
    });
  });

  it('stops at the first stage that finds a record', async () => {
    const affiliation = 'affiliation-org-name:"MIT"';
    route({
      [`(given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith")) AND ${affiliation}`]:
        NONE,
      [`(given-and-family-names:("Smith" AND J*) OR credit-name:("Smith" AND J*)) AND ${affiliation}`]:
        NONE,
      '(given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith"))':
        {
          numFound: 87,
          results: [johnDoudna],
        },
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'J. Smith', affiliation: 'MIT' }),
      ctx,
    );
    const enrichment = getEnrichment(ctx);

    expect(queriesSent()).toHaveLength(3);
    expect(enrichment).toMatchObject({
      queryUsed:
        '(given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith"))',
      relaxedQuery:
        '(given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith"))',
      totalFound: 87,
    });
  });

  it('reports the first-and-last stage as the last query when nothing matches anywhere', async () => {
    const stages = [
      '(given-and-family-names:"Extremely Rare Name"^4 OR (credit-name:"Extremely Rare Name" -given-and-family-names:"Extremely Rare Name"))',
      '(given-and-family-names:"Extremely Rare Name"~2^4 OR (credit-name:"Extremely Rare Name"~2 -given-and-family-names:"Extremely Rare Name"~2))',
      'other-names:"Extremely Rare Name"',
      '(given-and-family-names:"Extremely Name"~2^4 OR (credit-name:"Extremely Name"~2 -given-and-family-names:"Extremely Name"~2))',
    ];
    route(Object.fromEntries(stages.map((q) => [q, NONE])));

    const result = await runToolContract(orcidResolveResearcher, { name: 'Extremely Rare Name' });
    const structured = result.structuredContent as {
      candidates: unknown[];
      queryUsed: string;
      relaxedQuery?: string;
      totalFound: number;
      primaryTotalFound: number;
      notice?: string;
    };

    expect(queriesSent()).toEqual(stages);
    expect(structured.candidates).toEqual([]);
    expect(structured).toMatchObject({
      queryUsed: stages[3],
      relaxedQuery: stages[3],
      totalFound: 0,
      primaryTotalFound: 0,
    });
    expect(structured.notice).toContain('Extremely Rare Name');
    expect(contentText(result)).toContain('No candidates found.');
  });

  it('searches credit names, other names, and the affiliation in every spelling, in every stage (#117)', async () => {
    const affiliation = `affiliation-org-name:("King's College London" OR "King’s College London")`;
    const phrase =
      '(given-and-family-names:"S. Ørsted"^4 OR (credit-name:("S. Ørsted" OR "S. Orsted") -given-and-family-names:"S. Ørsted"))';
    const byline =
      '(given-and-family-names:("Ørsted" AND S*) OR credit-name:(("Ørsted" OR "Orsted") AND S*))';
    const stages = [
      `${phrase} AND ${affiliation}`,
      `${byline} AND ${affiliation}`,
      phrase,
      byline,
      'other-names:("S. Ørsted" OR "S. Orsted")',
    ];
    route(Object.fromEntries(stages.map((q) => [q, NONE])));

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({
        name: 'S. Ørsted',
        affiliation: "King's College London",
      }),
      ctx,
    );

    expect(queriesSent()).toEqual(stages);
  });

  it.each([
    ['Ørsted', '(given-and-family-names:"Ørsted" OR credit-name:("Ørsted" OR "Orsted"))'],
    [
      'Søren A. Brunak',
      '(given-and-family-names:"Søren Brunak"~2^4 OR (credit-name:("Søren Brunak"~2 OR "Soren Brunak"~2) -given-and-family-names:"Søren Brunak"~2))',
    ],
  ])('spells the credit name of %j, its slop on every phrase (#117)', async (name, clause) => {
    mockExpandedSearch.mockResolvedValue(NONE);

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(orcidResolveResearcher.input.parse({ name }), ctx);

    expect(queriesSent()).toContain(clause);
  });
});

describe('orcidResolveResearcher — an initial in nameMatchType (#53)', () => {
  async function matchTypeFor(name: string, candidate: ExpandedSearchResult): Promise<string> {
    mockExpandedSearch.mockResolvedValueOnce(found(candidate));
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name }),
      ctx,
    );
    return result.candidates[0]!.nameMatchType;
  }

  it.each([
    // The first initial matches a first given name it starts with — at most partial.
    ['J. Doudna', researcher('0000-0001-0000-0001', 'Jennifer', 'Doudna'), 'partial'],
    ['J. Doudna', researcher('0000-0001-0000-0002', 'John Michael', 'Doudna'), 'partial'],
    ['j. doudna', researcher('0000-0001-0000-0003', 'Jennifer', 'Doudna'), 'partial'],
    ['J. A. Doudna', researcher('0000-0001-0000-0004', 'Jennifer', 'Doudna'), 'partial'],
    ['Doudna, J.', researcher('0000-0001-0000-0005', 'Jennifer', 'Doudna'), 'partial'],
    // Accent-insensitive on both sides.
    ['É. Durand', researcher('0000-0001-0000-0006', 'Etienne', 'Durand'), 'partial'],
    ['E. Durand', researcher('0000-0001-0000-0007', 'Étienne', 'Durand'), 'partial'],
    // A first initial is keyed to the first given name, never a middle initial.
    ['J. Smith', researcher('0000-0001-0000-0008', 'Carolyn J', 'Smith'), 'none'],
    ['J. Smith', researcher('0000-0001-0000-0009', 'Anna', 'Smith'), 'none'],
    // A record that stores the initial itself still matches exactly.
    ['J. Doudna', researcher('0000-0001-0000-0010', 'J', 'Doudna'), 'exact'],
    // The comma form compares as Given Family.
    ['Doudna, Jennifer', researcher('0000-0001-0000-0011', 'Jennifer', 'Doudna'), 'exact'],
    // A one-character CJK given name is a whole word, so it needs an exact token.
    ['山中 伸', researcher('0000-0001-0000-0012', '伸弥', '山中'), 'none'],
    ['J. 山中', researcher('0000-0001-0000-0015', 'Jun', '山中'), 'partial'],
    // Middle and secondary initials never match a first given name or satisfy token overlap (#96).
    ['Alice M. Steinegger', researcher('0000-0001-8781-9753', 'Martin', 'Steinegger'), 'none'],
    ['Alice M. Steinegger', researcher('0000-0001-0000-0016', 'Martin M.', 'Steinegger'), 'none'],
    [
      'Alice M. Steinegger',
      researcher('0000-0001-0000-0017', 'Mary', 'Steinegger', {
        otherNames: ['Alice M. Steinegger'],
      }),
      'other-name',
    ],
    [
      'Alice M. Steinegger',
      researcher('0000-0001-0000-0018', 'Mary', 'Steinegger', {
        otherNames: ['Martin Steinegger'],
      }),
      'none',
    ],
    [
      'Alice M. Steinegger',
      researcher('0000-0001-0000-0019', 'Mary', 'Steinegger', {
        otherNames: ['Martin M. Steinegger'],
      }),
      'none',
    ],
    [
      'Mary A. Steinegger',
      researcher('0000-0001-0000-0020', 'Alice', 'Steinegger', {
        otherNames: ['Mary Steinegger'],
      }),
      'other-name',
    ],
    ['Jennifer A. Doudna', researcher('0000-0001-0000-0021', 'Alice', 'Doudna'), 'none'],
    ['Jennifer A. Doudna', researcher('0000-0001-0000-0022', 'Alice A.', 'Doudna'), 'none'],
    ['Jennifer A. Doudna', researcher('0000-0001-0000-0023', 'Jennifer Anne', 'Doudna'), 'partial'],
    ['Jennifer A. Doudna', researcher('0000-0001-0000-0024', 'Jennifer', 'Doudna'), 'partial'],
    // Leading, comma-reordered, reversed single-surname, multi-initial, and hyphenated-initial forms (#96).
    ['Doudna, J. A.', researcher('0000-0001-0000-0025', 'Jennifer', 'Doudna'), 'partial'],
    ['Doudna, J. A.', researcher('0000-0001-0000-0026', 'Alice A.', 'Doudna'), 'none'],
    ['Doudna J.', researcher('0000-0001-0000-0027', 'Jennifer', 'Doudna'), 'partial'],
    ['Steinegger M.', researcher('0000-0001-0000-0028', 'Martin', 'Steinegger'), 'partial'],
    ['Steinegger M.', researcher('0000-0001-0000-0029', 'Alice M.', 'Steinegger'), 'none'],
    ['M. A. B. Smith', researcher('0000-0001-0000-0030', 'Martin', 'Smith'), 'partial'],
    ['M. A. B. Smith', researcher('0000-0001-0000-0031', 'Alice B.', 'Smith'), 'none'],
    ['J.-L. Picard', researcher('0000-0001-0000-0032', 'Jean-Luc', 'Picard'), 'partial'],
    ['J.-L. Picard', researcher('0000-0001-0000-0033', 'Paul L.', 'Picard'), 'none'],
    // Particles, all-initial names, and a bare single initial (#96).
    ['J. van der Berg', researcher('0000-0001-0000-0034', 'Jan', 'Berg'), 'partial'],
    ['Mary A. van der Berg', researcher('0000-0001-0000-0035', 'Anna', 'Berg'), 'none'],
    ['J. X', researcher('0000-0001-0000-0036', 'John', 'X'), 'partial'],
    ['J.', researcher('0000-0001-0000-0037', 'Jennifer', 'Doudna'), 'none'],
    // Punctuation standing alone is not a word, so it never changes how an initial reads (#110).
    ['J. -', researcher('0000-0001-0000-0038', 'Jennifer', 'Doudna'), 'none'],
    ['J. - Doudna', researcher('0000-0001-0000-0039', 'Jennifer', 'Doudna'), 'partial'],
    ['Doudna - J.', researcher('0000-0001-0000-0040', 'Jennifer', 'Doudna'), 'partial'],
    ['Doudna - J.', researcher('0000-0001-0000-0041', 'Alice J.', 'Doudna'), 'none'],
  ])('"%s" against %o is %s', async (name, candidate, expected) => {
    expect(await matchTypeFor(name, candidate)).toBe(expected);
  });

  it("matches the first initial against an other name's first word in the other-name tier", async () => {
    expect(
      await matchTypeFor(
        'J. Smith',
        researcher('0000-0001-0000-0013', 'Josiah', 'Carberry', { otherNames: ['Joe Smith'] }),
      ),
    ).toBe('other-name');
  });

  it('ranks the byline candidates after an exact match', async () => {
    mockExpandedSearch.mockResolvedValueOnce(
      found(johnDoudna, researcher('0000-0001-0000-0014', 'J', 'Doudna')),
    );
    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    const result = await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'J. Doudna' }),
      ctx,
    );

    expect(result.candidates.map((c) => [c.orcidId, c.nameMatchType])).toEqual([
      ['0000-0001-0000-0014', 'exact'],
      ['0000-0003-0697-2030', 'partial'],
    ]);
  });

  it('grades a middle-initial collision as none across structuredContent and content[] (#96)', async () => {
    const steinegger = researcher('0000-0001-8781-9753', 'Martin', 'Steinegger');
    route({
      [`(given-and-family-names:"Alice M. Steinegger"^4 OR (credit-name:"Alice M. Steinegger" -given-and-family-names:"Alice M. Steinegger")) AND ${DOI_CLAUSE}`]:
        NONE,
      [`(given-and-family-names:"Alice Steinegger"~2^4 OR (credit-name:"Alice Steinegger"~2 -given-and-family-names:"Alice Steinegger"~2)) AND ${DOI_CLAUSE}`]:
        NONE,
      [`other-names:"Alice M. Steinegger" AND ${DOI_CLAUSE}`]: NONE,
      [DOI_CLAUSE]: found(steinegger),
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Alice M. Steinegger',
      doi: '10.1/x',
    });
    const structured = result.structuredContent as {
      candidates: { orcidId: string; nameMatchType: string; anchorType: string }[];
    };

    expect(result.isError).toBeFalsy();
    expect(structured.candidates).toEqual([
      expect.objectContaining({
        orcidId: '0000-0001-8781-9753',
        nameMatchType: 'none',
        anchorType: 'doi',
      }),
    ]);
    expect(contentText(result)).toContain('**Name Match:** none');
  });
});

describe('orcidResolveResearcher — extra, dropped, and reordered words (#116)', () => {
  /** The exact-phrase clause of a name of two or more words, written as escaped. */
  const phraseOf = (name: string) =>
    `(given-and-family-names:"${name}"^4 OR (credit-name:"${name}" -given-and-family-names:"${name}"))`;
  /** The same clause with slop, as the relaxed and first-and-last stages send it. */
  const relaxedOf = (name: string, slop = 2) =>
    `(given-and-family-names:"${name}"~${slop}^4 OR (credit-name:"${name}"~${slop} -given-and-family-names:"${name}"~${slop}))`;

  const relman = researcher('0000-0001-8331-1354', 'David A.', 'Relman', {
    institutionNames: ['Stanford University'],
  });
  const shih = researcher('0000-0002-9802-4937', 'David J. H.', 'Shih', {
    institutionNames: ['Broad Institute'],
  });
  const steinegger = researcher('0000-0001-8781-9753', 'Martin', 'Steinegger');
  const doudnaA = researcher('0000-0001-9161-999X', 'Jennifer A.', 'Doudna');

  it.each([
    ['David Relman', 'Stanford University', relman],
    ['David Shih', 'Broad Institute', shih],
  ])(
    '%j at %j: the relaxed name at the institution runs before the exact name anywhere',
    async (name, institution, record) => {
      const affiliation = `affiliation-org-name:"${institution}"`;
      route({
        [`${phraseOf(name)} AND ${affiliation}`]: NONE,
        [`${relaxedOf(name)} AND ${affiliation}`]: found(record),
      });

      const result = await runToolContract(orcidResolveResearcher, {
        name,
        affiliation: institution,
      });

      expect(queriesSent()).toEqual([
        `${phraseOf(name)} AND ${affiliation}`,
        `${relaxedOf(name)} AND ${affiliation}`,
      ]);
      expect(result.structuredContent).toMatchObject({
        queryUsed: `${relaxedOf(name)} AND ${affiliation}`,
        candidates: [
          { orcidId: record.orcidId, nameMatchType: 'partial', institutionOverlap: true },
        ],
      });
      expect(contentText(result)).toContain('**Name Match:** partial');
    },
  );

  it('"Steinegger Martin" finds Martin Steinegger with the two words reversed', async () => {
    route({
      [phraseOf('Steinegger Martin')]: NONE,
      [relaxedOf('Steinegger Martin')]: found(steinegger),
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'Steinegger Martin' });

    expect(queriesSent()).toEqual([phraseOf('Steinegger Martin'), relaxedOf('Steinegger Martin')]);
    expect(result.structuredContent).toMatchObject({
      candidates: [{ orcidId: '0000-0001-8781-9753', nameMatchType: 'partial' }],
    });
  });

  it('answers "David Relman" with a DOI at the relaxed stage, without the anchor-only notice', async () => {
    route({
      [`${phraseOf('David Relman')} AND ${DOI_CLAUSE}`]: NONE,
      [`${relaxedOf('David Relman')} AND ${DOI_CLAUSE}`]: found(relman),
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'David Relman',
      doi: '10.1/x',
    });

    expect(queriesSent()).toHaveLength(2);
    expect(result.structuredContent).toMatchObject({
      candidates: [{ orcidId: '0000-0001-8331-1354', nameMatchType: 'partial', anchorType: 'doi' }],
    });
    expect(result.structuredContent).not.toHaveProperty('notice');
  });

  it('"Jennifer Anne Doudna" at an institution reaches its first and last words only after every other name stage', async () => {
    const affiliation = 'affiliation-org-name:"University of California, Berkeley"';
    const stages = [
      `${phraseOf('Jennifer Anne Doudna')} AND ${affiliation}`,
      `${relaxedOf('Jennifer Anne Doudna')} AND ${affiliation}`,
      phraseOf('Jennifer Anne Doudna'),
      relaxedOf('Jennifer Anne Doudna'),
      'other-names:"Jennifer Anne Doudna"',
      relaxedOf('Jennifer Doudna'),
    ];
    route({
      ...Object.fromEntries(stages.slice(0, -1).map((q) => [q, NONE])),
      [relaxedOf('Jennifer Doudna')]: found(doudnaA),
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Anne Doudna',
      affiliation: 'University of California, Berkeley',
    });

    expect(queriesSent()).toEqual(stages);
    expect(result.structuredContent).toMatchObject({
      queryUsed: relaxedOf('Jennifer Doudna'),
      relaxedQuery: relaxedOf('Jennifer Doudna'),
      candidates: [{ orcidId: '0000-0001-9161-999X', nameMatchType: 'partial' }],
    });
  });

  it.each([
    ['Josiah Stinkney Carberry', carberry],
    [
      'Maria Muzquiz Garcia',
      researcher('0000-0002-8657-6101', 'María', 'Múzquiz García', {
        otherNames: ['Maria Muzquiz Garcia'],
      }),
    ],
  ])(
    '%j still resolves through other names, before its first and last words run',
    async (name, record) => {
      route({
        [phraseOf(name)]: NONE,
        [relaxedOf(name)]: NONE,
        [`other-names:"${name}"`]: found(record),
      });

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(queriesSent()).toEqual([phraseOf(name), relaxedOf(name), `other-names:"${name}"`]);
      expect(result.structuredContent).toMatchObject({
        queryUsed: `other-names:"${name}"`,
        candidates: [{ orcidId: record.orcidId }],
      });
    },
  );

  it.each([
    ['David Relman', relaxedOf('David Relman')],
    ['Jennifer A. Doudna', relaxedOf('Jennifer Doudna')],
    ['Jennifer A. B. C. Doudna', relaxedOf('Jennifer Doudna', 3)],
    ['J. Doudna', '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))'],
    // Reordering reaches only two words: three tokens in the other order need more slop.
    ['Kim Min-Jun', relaxedOf(String.raw`Kim Min\-Jun`)],
    ['山中 伸', relaxedOf('山中 伸')],
  ])('"%s" sends the relaxed clause %s second', async (name, relaxed) => {
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      q === relaxed ? found(jenniferDoudna) : NONE,
    );

    const result = await runToolContract(orcidResolveResearcher, { name });

    expect(queriesSent()).toHaveLength(2);
    expect(queriesSent()[1]).toBe(relaxed);
    expect(result.structuredContent).toMatchObject({ queryUsed: relaxed });
  });

  it('sends at most 10 searches: six name stages, the name with each anchor, and each anchor alone', async () => {
    const anchors = `${DOI_CLAUSE} AND pmid-self:"123"`;
    const affiliation = 'affiliation-org-name:"MIT"';
    const nameUnion = `(${phraseOf('Jennifer Anne Doudna')} OR ${relaxedOf('Jennifer Anne Doudna')} OR other-names:"Jennifer Anne Doudna" OR ${relaxedOf('Jennifer Doudna')})`;
    const stages = [
      `${phraseOf('Jennifer Anne Doudna')} AND ${anchors} AND ${affiliation}`,
      `${relaxedOf('Jennifer Anne Doudna')} AND ${anchors} AND ${affiliation}`,
      `${phraseOf('Jennifer Anne Doudna')} AND ${anchors}`,
      `${relaxedOf('Jennifer Anne Doudna')} AND ${anchors}`,
      `other-names:"Jennifer Anne Doudna" AND ${anchors}`,
      `${relaxedOf('Jennifer Doudna')} AND ${anchors}`,
      `${nameUnion} AND ${DOI_CLAUSE}`,
      `${nameUnion} AND pmid-self:"123"`,
      DOI_CLAUSE,
      'pmid-self:"123"',
    ];
    route(Object.fromEntries(stages.map((q) => [q, NONE])));

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Anne Doudna',
      affiliation: 'MIT',
      doi: '10.1/x',
      pmid: '123',
    });

    expect(queriesSent()).toEqual(stages);
    expect(result.structuredContent).toMatchObject({
      candidates: [],
      relaxedQuery: 'pmid-self:"123"',
    });
  });

  it.each([
    [[jenniferDoudna, doudnaA], 'and 2 of them match the name by nameMatchType.'],
    [[johnDoudna, carberry, doudnaA], 'and 1 of them matches the name by nameMatchType.'],
  ])(
    'counts the anchor-only candidates that match the name, and no longer says no record matched it',
    async (records, count) => {
      const placeholder: ExpandedSearchResult = {
        orcidId: '0000-0002-0000-0060',
        otherNames: [],
        emails: [],
        institutionNames: [],
        namePlaceholder: true,
      };
      route({
        [`${phraseOf('Jennifer Doudna')} AND ${DOI_CLAUSE}`]: NONE,
        [`${relaxedOf('Jennifer Doudna')} AND ${DOI_CLAUSE}`]: NONE,
        [`other-names:"Jennifer Doudna" AND ${DOI_CLAUSE}`]: NONE,
        [DOI_CLAUSE]: found(...records, placeholder),
      });

      const result = await runToolContract(orcidResolveResearcher, {
        name: 'Jennifer Doudna',
        doi: '10.1/x',
        rows: 20,
      });

      const notice = `No name search matched "Jennifer Doudna" with DOI 10.1/x; these candidates were found by the DOI alone, ${count} ORCID's search index lists ORCID iD 0000-0002-0000-0060 under the placeholder name ORCID writes on deactivation, so no name is given for it here; orcid_get_profile shows the record's current state.`;
      expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
      expect(contentText(result)).toContain('No name search matched');
    },
  );
});
