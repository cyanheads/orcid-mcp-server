/**
 * @fileoverview orcidResolveResearcher name forms (#53, #116, #131): the exact phrase stays the first
 * query, a "Family, Given" name is reordered before any clause is built, and the relaxed name
 * (byline initials, extra or dropped words, two words reversed), other-names aliases, and a
 * long name's first and last words are reached through later stages that run only when every
 * earlier stage found nothing. A suffix, credential, or title is searched only in the exact phrase.
 * Also pins how an initial counts toward nameMatchType.
 * @module tests/tools/resolve-researcher-name-forms.tool.test
 */

import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import { searchFits } from '@/services/orcid/search-url.js';
import type { ExpandedSearchResult } from '@/services/orcid/types.js';
import { everySpelling, spelledOut } from '../helpers/search-query.js';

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
    const response = responses[spelledOut(q)];
    if (!response) throw new Error(`unmocked query: ${q}`);
    return response;
  });
}

/** The spelled-out half of every query sent upstream, in order. */
const queriesSent = () => mockExpandedSearch.mock.calls.map(([params]) => spelledOut(params.q));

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

/** The exact-phrase clause of a name of two or more words, written as escaped. */
const phraseOf = (...names: [string, ...string[]]) => {
  const either = (field: string) => {
    const each = names.map((name) => `${field}:"${name}"`);
    return each.length > 1 ? `(${each.join(' OR ')})` : each[0];
  };
  const fullName = either('given-and-family-names');
  return `(${fullName}^4 OR (${either('credit-name')} -${fullName}))`;
};

/** The same clause with slop, as the relaxed and first-and-last stages send it. */
const relaxedOf = (name: string, slop = 2) =>
  `(given-and-family-names:"${name}"~${slop}^4 OR (credit-name:"${name}"~${slop} -given-and-family-names:"${name}"~${slop}))`;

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
      const phrase = phraseOf(name);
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
    ['Suharto', 'Suharto', undefined],
    ['Suharto -', String.raw`Suharto \-`, undefined],
    ['Chih-Wei', String.raw`Chih\-Wei`, 'ChihWei'],
    ['王', '王', undefined],
    ['J.', 'J.', undefined],
  ])('"%s" sends the plain two-field phrase', async (name, escaped, joined) => {
    const terms = joined ? `("${escaped}"^4 OR "${joined}")` : `"${escaped}"`;
    const phrase = `(given-and-family-names:${terms} OR credit-name:${terms})`;
    route({ [phrase]: found(researcher('0000-0002-0000-0001', name, '')) });

    const result = await runToolContract(orcidResolveResearcher, { name });

    expect(queriesSent()).toEqual([phrase]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: phrase,
      candidates: [{ orcidId: '0000-0002-0000-0001', nameMatchType: 'exact' }],
    });
  });

  it('"王伟" keeps the unweighted two-field phrase alongside its CJK split (#109, #143)', async () => {
    const phrase =
      '(given-and-family-names:"王伟" OR credit-name:"王伟" OR (family-name:"王" AND given-names:"伟"))';
    route({ [phrase]: found(researcher('0000-0002-0000-0001', '伟', '王')) });

    const result = await runToolContract(orcidResolveResearcher, { name: '王伟' });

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
    expect(text).toContain(`**Query Used:** \`${structured.queryUsed}\``);
    expect(text).toContain(`**Primary Query:** \`${structured.primaryQuery}\``);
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
    expect(contentText(result)).toContain(`**Query Used:** \`${structured.queryUsed}\``);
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
      [phraseOf(name)]: NONE,
      [byline]: found(jenniferDoudna),
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(orcidResolveResearcher.input.parse({ name }), ctx);

    expect(queriesSent()).toEqual([phraseOf(name), byline]);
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
      '(given-and-family-names:"山中 伸"^4 OR (credit-name:"山中 伸" -given-and-family-names:"山中 伸") OR (family-name:"山中" AND given-names:"伸"))',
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
      spelledOut(q) === byline ? found(jenniferDoudna) : NONE,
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
    ['Smith, John, Jr.', phraseOf('John Smith Jr.', 'John Jr. Smith')],
    // A suffix or credential after a comma is searched where records hold it (#136).
    [
      'John F. Smith, Jr',
      '(given-and-family-names:"John F. Smith Jr"^4 OR (credit-name:"John F. Smith Jr" -given-and-family-names:"John F. Smith Jr"))',
    ],
    [
      'Kumar, Sunil, Ph.D.',
      '(given-and-family-names:"Sunil Kumar Ph.D."^4 OR (credit-name:"Sunil Kumar Ph.D." -given-and-family-names:"Sunil Kumar Ph.D."))',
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
    expect(structured).toMatchObject({
      queryUsed: alias,
      relaxedQuery: alias,
      totalFound: 1,
    });
    expect(contentText(result)).toContain(
      '**Family Names:** Carberry\n**Other Names:** Josiah Stinkney Carberry, J. Carberry, J. S. Carberry\n**Name Match:** partial\n',
    );
    expect(contentText(result)).toContain(`**Query Used:** \`${structured.queryUsed}\``);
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

  it('stops at the first stage that satisfies the stop rule', async () => {
    const affiliation = 'affiliation-org-name:"MIT"';
    const exactJSmith = researcher('0000-0001-9448-8470', 'J', 'Smith');
    route({
      [`(given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith")) AND ${affiliation}`]:
        NONE,
      [`(given-and-family-names:("Smith" AND J*) OR credit-name:("Smith" AND J*)) AND ${affiliation}`]:
        NONE,
      '(given-and-family-names:"J. Smith"^4 OR (credit-name:"J. Smith" -given-and-family-names:"J. Smith"))':
        {
          numFound: 87,
          results: [exactJSmith],
        },
    });

    const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
    await orcidResolveResearcher.handler(
      orcidResolveResearcher.input.parse({ name: 'J. Smith', affiliation: 'MIT', rows: 1 }),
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
    mockExpandedSearch.mockResolvedValue(found(candidate));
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
    const exactJ = researcher('0000-0001-0000-0014', 'J', 'Doudna');
    route({
      [phraseOf('J. Doudna')]: found(exactJ),
      '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))': found(
        johnDoudna,
        exactJ,
      ),
    });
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
    [
      'Kim Min-Jun',
      String.raw`(given-and-family-names:("Kim Min\-Jun"~2^16 OR "Kim MinJun"~2^4) OR (credit-name:("Kim Min\-Jun"~2 OR "Kim MinJun"~2^0.25) -given-and-family-names:("Kim Min\-Jun"~2 OR "Kim MinJun"~2)))`,
    ],
    ['山中 伸', relaxedOf('山中 伸')],
  ])('"%s" sends the relaxed clause %s second', async (name, relaxed) => {
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      spelledOut(q) === relaxed ? found(jenniferDoudna) : NONE,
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

describe('orcidResolveResearcher — suffixes, credentials, and titles (#131)', () => {
  /**
   * {@link relaxedOf} for a name typed with suffixes: each of `held`, the name with one suffix kept
   * in each spelling of it (#134), adds its own constant score, so a record holding more of them
   * comes first, and one holding it in the full name before one holding it only in the credit name.
   */
  const relaxedHolding = (name: string, ...held: (string | readonly string[])[]) => {
    const anyOf = (clauses: string[]) =>
      clauses.length > 1 ? `(${clauses.join(' OR ')})` : clauses.join('');
    const scores = held.map((spellings) => {
      const values = typeof spellings === 'string' ? [spellings] : spellings;
      const full = anyOf(values.map((value) => `given-and-family-names:"${value}"~2`));
      const credit = anyOf(values.map((value) => `credit-name:"${value}"~2`));
      return `(${full})^=2000 OR (${credit} -${full})^=1800`;
    });
    return `(${[relaxedOf(name), ...scores].join(' OR ')})`;
  };
  /** Each spelling of a suffix after `words`. */
  const suffixed = (words: string, ...spellings: string[]) =>
    spellings.map((suffix) => `${words} ${suffix}`);
  const otherOf = (name: string) => `other-names:"${name}"`;

  /** The spelled-out query of every search a name runs when nothing matches it. */
  async function chainFor(name: string): Promise<string[]> {
    mockExpandedSearch.mockResolvedValue(NONE);
    await runToolContract(orcidResolveResearcher, { name });
    return queriesSent().map(spelledOut);
  }

  it.each([
    // `Md` is Mohammed, and one name word is never left alone.
    ['Karim Md', 'Karim Md', 'Karim Md'],
    ['Karim MD', 'Karim MD', 'Karim MD'],
    ['Md Karim', 'Md Karim', 'Md Karim'],
    ['Rahman, Md', 'Md Rahman', 'Md Rahman'],
    ['Md. Abdul Karim', 'Md. Abdul Karim', 'Md Abdul Karim', 'Md Karim'],
    ['Abdul Karim Md', 'Abdul Karim Md', 'Abdul Karim Md', 'Abdul Md'],
    ['Dr Smith', 'Dr Smith', 'Dr Smith'],
    ['Ivan IV', 'Ivan IV', 'Ivan IV'],
    ['Jacobs, Jr.', 'Jr. Jacobs', 'Jr Jacobs'],
    // Name words that read like a suffix, credential, or title in another case or place.
    ['Silva Junior', 'Silva Junior', 'Silva Junior'],
    ['Joao Silva Filho', 'Joao Silva Filho', 'Joao Silva Filho', 'Joao Filho'],
    ['Ana Souza Neto', 'Ana Souza Neto', 'Ana Souza Neto', 'Ana Neto'],
    ['Ken Toshitaka Ii', 'Ken Toshitaka Ii', 'Ken Toshitaka Ii', 'Ken Ii'],
    ['Chika Grace Mba', 'Chika Grace Mba', 'Chika Grace Mba', 'Chika Mba'],
    ['Sidi Boubacar Ba', 'Sidi Boubacar Ba', 'Sidi Boubacar Ba', 'Sidi Ba'],
    ['Thu Phuong Do', 'Thu Phuong Do', 'Thu Phuong Do', 'Thu Do'],
    ['Iv Petrov Ivanov', 'Iv Petrov Ivanov', 'Iv Petrov Ivanov', 'Iv Ivanov'],
    ['Sri Lanka Prof', 'Sri Lanka Prof', 'Sri Lanka Prof', 'Sri Prof'],
    ['Sir Theng Yau', 'Sir Theng Yau', 'Sir Theng Yau', 'Sir Yau'],
    ['MS Dhoni Singh', 'MS Dhoni Singh', 'MS Dhoni Singh', 'MS Singh'],
    // A family name before the comma is kept even when it is written as a suffix.
    ['II, Ken Toshitaka', 'Ken Toshitaka II', 'Ken Toshitaka II', 'Ken II'],
    ['Prof, Ion Vasile', 'Ion Vasile Prof', 'Ion Vasile Prof', 'Ion Prof'],
    ['Martin Luther King', 'Martin Luther King', 'Martin Luther King', 'Martin King'],
  ])('searches every word of %j', async (name, exact, relaxed, firstLast?: string) => {
    expect(await chainFor(name)).toEqual([
      phraseOf(exact),
      relaxedOf(relaxed),
      otherOf(exact),
      ...(firstLast ? [relaxedOf(firstLast)] : []),
    ]);
  });

  it('searches every word of "Ma Jr-Wen", including its hyphen-joined form (#131, #144)', async () => {
    expect(await chainFor('Ma Jr-Wen')).toEqual([
      String.raw`(given-and-family-names:("Ma Jr\-Wen"^16 OR "Ma JrWen"^4) OR (credit-name:("Ma Jr\-Wen" OR "Ma JrWen"^0.25) -given-and-family-names:("Ma Jr\-Wen" OR "Ma JrWen")))`,
      String.raw`(given-and-family-names:("Ma Jr\-Wen"~2^16 OR "Ma JrWen"~2^4) OR (credit-name:("Ma Jr\-Wen"~2 OR "Ma JrWen"~2^0.25) -given-and-family-names:("Ma Jr\-Wen"~2 OR "Ma JrWen"~2)))`,
      String.raw`other-names:("Ma Jr\-Wen"^4 OR "Ma JrWen")`,
    ]);
  });

  it.each([
    ['García López, J.R.', 'J.R. García López', 'García López'],
    ['J.R. García López', 'J.R. García López', 'García López'],
    ['D.R. García López', 'D.R. García López', 'García López'],
  ])('reads the initials of %j as initials', async (name, exact, relaxed) => {
    const chain = await chainFor(name);

    expect(chain).toHaveLength(3);
    expect(chain[0]).toContain(`given-and-family-names:"${exact}"^4`);
    expect(chain[1]).toContain(`given-and-family-names:"${relaxed}"~2^4`);
    expect(chain[1]).not.toContain('^=');
    expect(chain[2]).toContain(`"${exact}"`);
  });

  it.each([
    ['Souza Lima, JA', 'JA Souza Lima'],
    ['Jacobs, Jr., WR', 'WR Jacobs'],
    ['Smith Jr., JA', 'JA Smith'],
    ['Van Dyke Jr., WJ', 'WJ Van Dyke'],
    ['Van Dyke, WJ, Jr', 'WJ Van Dyke'],
    ['Smith Jones, Mary, PhD', 'Mary Smith Jones'],
    ['SMITH JONES, MARY, PHD', 'MARY SMITH JONES'],
  ])('keeps the given name of %j', async (name, words) => {
    expect((await chainFor(name))[1]).toContain(relaxedOf(words));
  });

  it('finds Al Mamun, MD as Md Al Mamun in the first search', async () => {
    route({
      [phraseOf('MD Al Mamun')]: found(researcher('0000-0003-0000-0131', 'Md', 'Al Mamun')),
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'Al Mamun, MD' });

    expect(result.structuredContent).toMatchObject({
      candidates: [{ orcidId: '0000-0003-0000-0131', nameMatchType: 'exact' }],
    });
  });

  it('leaves the suffix out of the relaxed search and never searches it as a surname', async () => {
    expect(await chainFor('William R. Jacobs Jr.')).toEqual([
      '(given-and-family-names:"William R. Jacobs Jr."^4 OR (credit-name:"William R. Jacobs Jr." -given-and-family-names:"William R. Jacobs Jr."))',
      '((given-and-family-names:"William Jacobs"~2^4 OR (credit-name:"William Jacobs"~2 -given-and-family-names:"William Jacobs"~2)) OR ((given-and-family-names:"William Jacobs Jr."~2 OR given-and-family-names:"William Jacobs Jnr"~2))^=2000 OR ((credit-name:"William Jacobs Jr."~2 OR credit-name:"William Jacobs Jnr"~2) -(given-and-family-names:"William Jacobs Jr."~2 OR given-and-family-names:"William Jacobs Jnr"~2))^=1800)',
      'other-names:"William R. Jacobs"',
    ]);
  });

  it.each([
    ['William R. Jacobs, Jr.', 'William R. Jacobs Jr.', 'William Jacobs', [['Jr.', 'Jnr']]],
    [
      'Jacobs, William R., Jr.',
      ['William R. Jacobs Jr.', 'William R. Jr. Jacobs'],
      'William Jacobs',
      [['Jr.', 'Jnr']],
    ],
    [
      'Jacobs, Jr., William R.',
      ['William R. Jacobs Jr.', 'William R. Jr. Jacobs'],
      'William Jacobs',
      [['Jr.', 'Jnr']],
    ],
    [
      'Jacobs, William R. Jr.',
      ['William R. Jacobs Jr.', 'William R. Jr. Jacobs'],
      'William Jacobs',
      [['Jr.', 'Jnr']],
    ],
    [
      'JACOBS JR, William R.',
      ['William R. JACOBS JR', 'William R. JR JACOBS'],
      'William JACOBS',
      [['JR', 'Jnr']],
    ],
    [
      'Smith, John A., III',
      ['John A. Smith III', 'John A. III Smith'],
      'John Smith',
      [['III', '3rd']],
    ],
    [
      'Jennifer Doudna, PhD',
      'Jennifer Doudna PhD',
      'Jennifer Doudna',
      [['PhD', 'Ph.D.', 'Ph. D.']],
    ],
    [
      'Jennifer Doudna Ph.D.',
      'Jennifer Doudna Ph.D.',
      'Jennifer Doudna',
      [['Ph.D.', 'PhD', 'Ph. D.']],
    ],
    [
      'Jennifer Doudna, Ph. D.',
      'Jennifer Doudna Ph. D.',
      'Jennifer Doudna',
      [['Ph. D.', 'PhD', 'Ph.D.']],
    ],
    [
      'Jennifer Doudna (PhD)',
      String.raw`Jennifer Doudna \(PhD\)`,
      'Jennifer Doudna',
      [['PhD', 'Ph.D.', 'Ph. D.']],
    ],
    [
      'Doudna, Jennifer, PhD',
      'Jennifer Doudna PhD',
      'Jennifer Doudna',
      [['PhD', 'Ph.D.', 'Ph. D.']],
    ],
    [
      'John Smith, MD PhD',
      'John Smith MD PhD',
      'John Smith',
      [
        ['MD', 'M.D.'],
        ['PhD', 'Ph.D.', 'Ph. D.'],
      ],
    ],
    [
      'John Smith, M.D./Ph.D.',
      'John Smith M.D. Ph.D.',
      'John Smith',
      [['M.D.'], ['Ph.D.', 'PhD', 'Ph. D.']],
    ],
    ['John A. Smith 3rd', 'John A. Smith 3rd', 'John Smith', [['3rd', 'III']]],
    // Beside a recognized credential, other capitals after the name are credentials too.
    ['John Smith, MD, MS', 'John Smith MD MS', 'John Smith', [['MD', 'M.D.'], ['MS']]],
    [
      'John Smith, RN, PhD',
      'John Smith RN PhD',
      'John Smith',
      [['RN'], ['PhD', 'Ph.D.', 'Ph. D.']],
    ],
    [
      'Smith, John, MS, PhD',
      'John Smith MS PhD',
      'John Smith',
      [['MS'], ['PhD', 'Ph.D.', 'Ph. D.']],
    ],
  ])('relaxes %j to its name words', async (name, exact, words, suffixes) => {
    const chain = await chainFor(name);

    expect(chain).toHaveLength(3);
    expect(chain[0]).toBe(phraseOf(...([exact].flat() as [string, ...string[]])));
    expect(chain[1]).toBe(
      relaxedHolding(words, ...suffixes.map((spellings) => suffixed(words, ...spellings))),
    );
  });

  it('relaxes "John Smith MD-PhD" to its name words with hyphen-joined exact and affix clauses (#131, #144)', async () => {
    const chain = await chainFor('John Smith MD-PhD');

    expect(chain).toHaveLength(3);
    expect(chain[0]).toBe(
      String.raw`(given-and-family-names:("John Smith MD\-PhD"^16 OR "John Smith MDPhD"^4) OR (credit-name:("John Smith MD\-PhD" OR "John Smith MDPhD"^0.25) -given-and-family-names:("John Smith MD\-PhD" OR "John Smith MDPhD")))`,
    );
    expect(chain[1]).toContain(
      String.raw`(given-and-family-names:("John Smith MD\-PhD"~2 OR "John Smith MDPhD"~2))^=2000`,
    );
  });

  it.each([
    ['Dr. Jennifer Doudna', 'Dr. Jennifer Doudna', [['Dr', 'Dra']]],
    [
      'Prof. Dr. Jennifer Doudna',
      'Prof. Dr. Jennifer Doudna',
      [
        ['Prof', 'Professor', 'Prof.Dr'],
        ['Dr', 'Dra', 'Prof.Dr'],
      ],
    ],
    [
      'Assoc. Prof.Dr.Jennifer Doudna',
      'Assoc. Prof.Dr.Jennifer Doudna',
      [
        ['Assoc', 'Associate', 'Assoc.Prof', 'Assoc.Prof.Dr'],
        ['Prof', 'Professor', 'Assoc.Prof', 'Assoc.Prof.Dr', 'Prof.Dr'],
        ['Dr', 'Dra', 'Assoc.Prof.Dr', 'Prof.Dr'],
      ],
    ],
    ['Doudna, Dr. Jennifer', 'Dr Jennifer Doudna', [['Dr', 'Dra']]],
    // A title typed before the family name is also searched where 0.4.6 put it, in the family name.
    [
      'Prof. Doudna, Jennifer',
      ['Prof Jennifer Doudna', 'Jennifer Prof. Doudna'],
      [['Prof', 'Professor']],
    ],
    ['Ms Jennifer Doudna', 'Ms Jennifer Doudna', [['Ms']]],
    [
      'Prof. Dr. med. Jennifer Doudna',
      'Prof. Dr. med. Jennifer Doudna',
      [
        ['Prof', 'Professor', 'Prof.Dr', 'Prof.Dr.med'],
        ['Dr', 'Dra', 'Prof.Dr', 'Prof.Dr.med', 'Dr.med'],
        ['med', 'Prof.Dr.med', 'Dr.med'],
      ],
    ],
  ])(
    'relaxes %j to its name words, with records holding the title first',
    async (name, exact, titles) => {
      const words = 'Jennifer Doudna';
      expect(await chainFor(name)).toEqual([
        phraseOf(...([exact].flat() as [string, ...string[]])),
        relaxedHolding(
          words,
          ...titles.map((spellings) => spellings.map((title) => `${title} ${words}`)),
        ),
        otherOf(words),
      ]);
    },
  );

  it.each([
    ['Peter Burton, PhD', ['Peter G', 'Burton PhD']],
    ['Prof. Peter Burton', ['Prof. A.V.S', 'Peter Burton']],
    ['Prof. Peter Burton', ['Prof.', 'A.V.S Peter Burton']],
    ['Peter Burton Jr., MD', ['Peter G', 'Burton Jr']],
  ] as const)(
    'puts the record holding the affix of %j ahead of closer names without it',
    async (name, [given, family]) => {
      const holder = researcher('0000-0001-7903-3670', given, family);
      const others = ['0000-0001-0000-0135', '0000-0001-0000-0136'].map((orcidId) =>
        researcher(orcidId, 'Peter', 'Burton', { institutionNames: ['MIT'] }),
      );
      mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
        spelledOut(q).includes('~2') ? found(...others, holder) : NONE,
      );

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(result.structuredContent).toMatchObject({
        candidates: [
          { orcidId: holder.orcidId, nameMatchType: 'partial' },
          ...others.map(({ orcidId }) => ({ orcidId })),
        ],
      });
    },
  );

  it('does not put an Md (Mohammed) first for a typed MD', async () => {
    const other = researcher('0000-0001-0000-0139', 'Md Karim', 'Rahman');
    const named = researcher('0000-0001-0000-0140', 'Karim', 'Rahman');
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      spelledOut(q).includes('~2') ? found(other, named) : NONE,
    );

    const result = await runToolContract(orcidResolveResearcher, { name: 'Karim Rahman MD' });

    expect(result.structuredContent).toMatchObject({
      candidates: [
        { orcidId: named.orcidId, nameMatchType: 'exact' },
        { orcidId: other.orcidId, nameMatchType: 'partial' },
      ],
    });
  });

  it('never puts a stranger first for sharing only the affix', async () => {
    const stranger = researcher('0000-0001-0000-0137', 'Xiao', 'Li, PhD');
    const burton = researcher('0000-0001-0000-0138', 'Peter', 'Burton');
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      q.startsWith('doi-self') ? found(stranger, burton) : NONE,
    );

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Peter Burton, PhD',
      doi: '10.1/x',
    });

    expect(result.structuredContent).toMatchObject({
      candidates: [
        { orcidId: burton.orcidId, nameMatchType: 'exact' },
        { orcidId: stranger.orcidId, nameMatchType: 'none' },
      ],
    });
  });

  it('scores each of several suffixes and titles a record holds', async () => {
    expect((await chainFor('Dr. John Smith Jr., MD'))[1]).toBe(
      relaxedHolding(
        'John Smith',
        suffixed('John Smith', 'Jr.', 'Jnr'),
        suffixed('John Smith', 'MD', 'M.D.'),
        ['Dr John Smith', 'Dra John Smith'],
      ),
    );
  });

  it('puts the record holding the typed title and credential ahead of closer names holding one', async () => {
    // 0000-0002-9418-1759 is recorded as "Dr. Mohammad Jobair Khan, PhD".
    const both = researcher('0000-0002-9418-1759', 'Dr. Mohammad Jobair', 'Khan, PhD');
    const credit = researcher('0000-0001-0000-0143', 'Mohammad', 'Khan', {
      creditName: 'Dr. Mohammad A. Khan, PhD',
    });
    const title = researcher('0000-0001-0000-0141', 'Dr. Mohammad', 'Khan');
    const credential = researcher('0000-0001-0000-0142', 'Mohammad', 'Khan, PhD');
    const neither = researcher('0000-0001-0000-0144', 'Mohammad', 'Khan');
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      spelledOut(q).includes('~2') ? found(neither, title, credential, both, credit) : NONE,
    );

    const result = await runToolContract(orcidResolveResearcher, { name: 'Dr Mohammad Khan PhD' });

    expect(result.structuredContent).toMatchObject({
      candidates: [
        { orcidId: credit.orcidId, nameMatchType: 'exact' },
        { orcidId: both.orcidId, nameMatchType: 'partial' },
        { orcidId: title.orcidId, nameMatchType: 'exact' },
        { orcidId: credential.orcidId, nameMatchType: 'exact' },
        { orcidId: neither.orcidId, nameMatchType: 'exact' },
      ],
    });
  });

  it('puts the record holding what the typed doctorate is in ahead of closer names holding only Dr.', async () => {
    // 0000-0002-3879-397X is recorded as "Dr. sc. agr. Muhammad Tahir KHAN".
    const whole = researcher('0000-0002-3879-397X', 'Dr. sc. agr. Muhammad Tahir', 'KHAN');
    const title = researcher('0000-0001-0000-0145', 'Dr. Muhammad', 'Khan');
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      spelledOut(q).includes('~2') ? found(title, whole) : NONE,
    );

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Dr. sc. agr. Muhammad Khan',
    });

    expect(result.structuredContent).toMatchObject({
      candidates: [
        { orcidId: whole.orcidId, nameMatchType: 'partial' },
        { orcidId: title.orcidId, nameMatchType: 'exact' },
      ],
    });
  });

  it.each([
    ['Rajesh Kumar Ph.D.', 'Rajesh Kumar', suffixed('Rajesh Kumar', 'Ph.D.', 'PhD', 'Ph. D.')],
    ['Sunil Kumar PhD', 'Sunil Kumar', suffixed('Sunil Kumar', 'PhD', 'Ph.D.', 'Ph. D.')],
    ['Professor Rajesh Kumar', 'Rajesh Kumar', ['Professor Rajesh Kumar', 'Prof Rajesh Kumar']],
    [
      'Dr.med. Hans Weber',
      'Hans Weber',
      ['Dr Hans Weber', 'Dra Hans Weber', 'Dr.med Hans Weber'],
      ['med Hans Weber', 'Dr.med Hans Weber'],
    ],
  ])(
    'ranks the records holding the affixes of %j in any spelling first (#134)',
    async (name, words, ...held) => {
      expect((await chainFor(name))[1]).toBe(relaxedHolding(words, ...held));
    },
  );

  it.each([
    ['Professor Rajesh Kumar', 'Prof. Rajesh', 'Kumar'],
    ['Prof. Rajesh Kumar', 'Prof. Rajesh', 'Kumar'],
    ['Prof. Rajesh Kumar', 'Professor Rajesh', 'Kumar'],
    ['Rajesh Kumar PhD', 'Rajesh', 'Kumar, Ph.D.'],
    ['Rajesh Kumar Ph.D.', 'RAJESH', 'KUMAR, PhD'],
    ['Rajesh Kumar Jnr', 'Rajesh', 'Kumar Jr.'],
    ['Rajesh Kumar III', 'Rajesh', 'Kumar 3rd'],
  ])(
    'puts the record holding the affix of %j as %s %s first, graded exact (#134)',
    async (name, given, family) => {
      const holder = researcher('0000-0001-0000-0146', given, family);
      const others = ['0000-0001-0000-0147', '0000-0001-0000-0148'].map((orcidId) =>
        researcher(orcidId, 'Rajesh', 'Kumar', { institutionNames: ['MIT'] }),
      );
      mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
        spelledOut(q).includes('~2') ? found(...others, holder) : NONE,
      );

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(result.structuredContent).toMatchObject({
        candidates: [
          { orcidId: holder.orcidId, nameMatchType: 'exact' },
          ...others.map(({ orcidId }) => ({ orcidId })),
        ],
      });
      expect(contentText(result).match(/\*\*Name Match:\*\* \S+/)?.[0]).toBe(
        '**Name Match:** exact',
      );
    },
  );

  it('never counts a name word as a spelling of a suffix or title (#134)', async () => {
    const named = researcher('0000-0001-0000-0149', 'Doctor Rajesh', 'Kumar Junior');
    const plain = researcher('0000-0001-0000-0150', 'Rajesh', 'Kumar Jr');
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      spelledOut(q).includes('~2') ? found(named, plain) : NONE,
    );

    const result = await runToolContract(orcidResolveResearcher, { name: 'Dr. Rajesh Kumar Jr.' });

    expect(result.structuredContent).toMatchObject({
      candidates: [{ orcidId: plain.orcidId }, { orcidId: named.orcidId }],
    });
    expect(queriesSent()[1]).not.toMatch(/Doctor|Junior/);
  });

  it('searches the first and last name words, never the suffix, of a longer name', async () => {
    expect(await chainFor('Henry Louis Gates Jr.')).toEqual([
      phraseOf('Henry Louis Gates Jr.'),
      relaxedHolding('Henry Louis Gates', suffixed('Henry Louis Gates', 'Jr.', 'Jnr')),
      otherOf('Henry Louis Gates'),
      relaxedHolding('Henry Gates', suffixed('Henry Gates', 'Jr.', 'Jnr')),
    ]);
  });

  it('reads an initial beside a suffix as a byline, whose initial the suffix cannot supply', async () => {
    expect(await chainFor('J. Smith Jr.')).toEqual([
      phraseOf('J. Smith Jr.'),
      '((given-and-family-names:("Smith" AND J*) OR credit-name:("Smith" AND J*)) OR ((given-and-family-names:"Smith Jr."~2 OR given-and-family-names:"Smith Jnr"~2) AND given-names:J*)^=2000 OR ((credit-name:"Smith Jr."~2 OR credit-name:"Smith Jnr"~2) AND given-names:J* -(given-and-family-names:"Smith Jr."~2 OR given-and-family-names:"Smith Jnr"~2))^=1800)',
      otherOf('J. Smith'),
    ]);
  });

  it.each([
    ['Dr. Susan Eister', phraseOf('Dr. Susan Eister')],
    ['Susan Eister, PhD', phraseOf('Susan Eister PhD')],
  ])('finds the person %j names by another name on the record', async (name, exact) => {
    const janssen = researcher('0000-0003-0000-9291', 'Sue', 'Janssen', {
      otherNames: ['Susan Eister'],
    });
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      q.startsWith(otherOf('Susan Eister')) || spelledOut(q) === otherOf('Susan Eister')
        ? found(janssen)
        : NONE,
    );

    const result = await runToolContract(orcidResolveResearcher, { name });

    expect(spelledOut(queriesSent()[0] ?? '')).toBe(exact);
    expect(result.structuredContent).toMatchObject({
      queryUsed: otherOf('Susan Eister'),
      candidates: [{ orcidId: janssen.orcidId, nameMatchType: 'other-name' }],
    });
  });

  it('grades by the name words in structuredContent and content[]', async () => {
    const mendoza = researcher('0000-0001-0000-4918', 'William Jr', 'Mendoza');
    const jacobs = researcher('0000-0001-0000-0132', 'William', 'Jacobs');
    const suffixed = researcher('0000-0001-0000-0133', 'William R', 'Jacobs Jr');
    mockExpandedSearch.mockResolvedValue(found(mendoza, jacobs, suffixed));

    const result = await runToolContract(orcidResolveResearcher, { name: 'William R. Jacobs Jr.' });

    expect(result.structuredContent).toMatchObject({
      candidates: [
        { orcidId: suffixed.orcidId, nameMatchType: 'exact' },
        { orcidId: jacobs.orcidId, nameMatchType: 'partial' },
        { orcidId: mendoza.orcidId, nameMatchType: 'none' },
      ],
    });
    expect(contentText(result).match(/\*\*Name Match:\*\* \S+/g)).toEqual([
      '**Name Match:** exact',
      '**Name Match:** partial',
      '**Name Match:** none',
    ]);
  });

  it.each([
    // A credential or title says nothing about which person it is.
    ['Jennifer Doudna, PhD', ['Jennifer', 'Doudna'], 'exact'],
    ['Dr. Jennifer Doudna', ['Jennifer', 'Doudna'], 'exact'],
    ['Dr. Jennifer Doudna', ['Dr Jennifer', 'Doudna'], 'exact'],
    ['Jennifer Doudna, PhD', ['Jennifer', 'Doudna Ph.D.'], 'exact'],
    // A record may hold some of them, whichever they are.
    ['Dr. Jennifer Doudna, PhD', ['Dr. Jennifer', 'Doudna'], 'exact'],
    ['Jennifer Doudna, PhD, MD', ['Jennifer', 'Doudna, MD'], 'exact'],
    ['Dr. Jennifer Doudna, PhD', ['Jennifer', 'Dr. rer. nat. Doudna'], 'exact'],
    // A record's Md is Mohammed, not the typed MD, unless the input may give it as the given name.
    ['Jennifer Doudna MD', ['Md Jennifer', 'Doudna'], 'partial'],
    ['Jennifer Doudna MD', ['MD JENNIFER', 'DOUDNA'], 'partial'],
    ['Jennifer Doudna, MD', ['Md Jennifer', 'Doudna'], 'exact'],
    ['Jennifer Doudna, PhD', ['PhD', 'Doudna'], 'none'],
    ['Dr. Jennifer Doudna', ['Dr', 'Doudna'], 'none'],
    // A record without the Jr. may be the father's.
    ['William R. Jacobs, Jr.', ['William R.', 'Jacobs'], 'partial'],
    ['William R. Jacobs, Jr.', ['William R.', 'Jacobs, Jr.'], 'exact'],
    ['William R. Jacobs, Jr., PhD', ['William R.', 'Jacobs Jr'], 'exact'],
    ['William R. Jacobs, Jr.', ['Michael', 'Jacobs, Jr.'], 'none'],
    ['William Jacobs III', ['William', 'Jacobs Jr'], 'partial'],
    // Names holding no suffix, credential, or title grade on every word typed.
    ['Karim Md', ['Md', 'Karim'], 'partial'],
    ['Silva Junior', ['Ana', 'Silva Junior'], 'partial'],
    ['Jennifer Doudna', ['Dr. Jennifer', 'Doudna'], 'partial'],
  ] as const)('%j against a record named %j is %s', async (name, [given, family], expected) => {
    mockExpandedSearch.mockResolvedValue(found(researcher('0000-0001-0000-0134', given, family)));

    const result = await runToolContract(orcidResolveResearcher, { name });

    expect(result.structuredContent).toMatchObject({ candidates: [{ nameMatchType: expected }] });
  });

  it('searches the name words with each anchor, and keeps ranking records that hold the suffix', async () => {
    mockExpandedSearch.mockResolvedValue(NONE);
    await runToolContract(orcidResolveResearcher, {
      name: 'William Jacobs Jr.',
      doi: '10.1/x',
      pmid: '123',
    });

    const union = `(${phraseOf('William Jacobs Jr.')} OR ${relaxedHolding('William Jacobs', suffixed('William Jacobs', 'Jr.', 'Jnr'))} OR ${otherOf('William Jacobs')})`;
    expect(queriesSent().map(spelledOut)).toEqual(
      expect.arrayContaining([`${union} AND ${DOI_CLAUSE}`, `${union} AND pmid-self:"123"`]),
    );
  });

  it('gives up ranking the suffix before any spelling or search, as the name gets longer', async () => {
    const searchesFor = async (name: string) => {
      mockExpandedSearch.mockClear();
      mockExpandedSearch.mockResolvedValue(NONE);
      const result = await runToolContract(orcidResolveResearcher, { name, rows: 20 });
      const { notice = '' } = result.structuredContent as { notice?: string };
      const sent = mockExpandedSearch.mock.calls.map(([params]) => params.q as string);
      return { sent, skipped: notice.includes('skipped') };
    };
    /** The form the relaxed search is sent in: every spelling, the ones typed give, or as typed. */
    const formOf = (q: string) =>
      everySpelling(q) ? 'every' : q.includes('’') ? 'spelled' : 'typed';

    // Both sides of each length where the form changes: 13, 15, 128, 263, and 353 words.
    const lengths = [1, 13, 15, 128, 263, 353].flatMap((at) => [at - 1, at, at + 1]);
    const seen = new Set<string>();
    for (const words of lengths) {
      const name = `Ana O'Shea${' Quinby'.repeat(words)}`;
      const plain = await searchesFor(name);
      const suffixed = await searchesFor(`${name} Jr.`);

      expect(suffixed.skipped, `${words} words`).toBe(plain.skipped);
      expect(suffixed.sent.length, `${words} words`).toBe(plain.sent.length);
      const [, relaxed = ''] = plain.sent;
      const [, ranked = ''] = suffixed.sent;
      if (plain.skipped) {
        seen.add('skipped');
        continue;
      }
      const ranks = ranked.includes('Jr.\\"~2') || ranked.includes('Jr."~2');
      expect(formOf(ranked), `${words} words`).toBe(formOf(relaxed));
      expect(searchFits('expanded-search', { q: ranked, rows: 20 })).toBe(true);
      if (!ranks) expect(ranked).toBe(relaxed);
      seen.add(`${formOf(ranked)}${ranks ? ', ranked' : ''}`);
    }
    expect([...seen]).toEqual([
      'every, ranked',
      'every',
      'spelled, ranked',
      'spelled',
      'typed',
      'skipped',
    ]);
  });

  it.each([
    // Punctuated/ordinal forms never expand to bare capitals that collide with real names (#139).
    ['Karim Rahman M.D.', 'Karim Rahman', ['M.D.']],
    ['Ana Ruiz 2nd', 'Ana Ruiz', ['2nd']],
    ['Ana Ruiz 4th', 'Ana Ruiz', ['4th']],
    ['Chika Grace M.B.A.', 'Chika Grace', ['M.B.A.']],
    ['Thomas Lee Ed.D.', 'Thomas Lee', ['Ed.D.']],
    // Typing the capitals form itself still expands to the safe alternate spelling.
    ['Karim Rahman MD', 'Karim Rahman', ['MD', 'M.D.']],
    ['Ana Ruiz II', 'Ana Ruiz', ['II', '2nd']],
    ['Ana Ruiz IV', 'Ana Ruiz', ['IV', '4th']],
    ['Chika Grace MBA', 'Chika Grace', ['MBA', 'M.B.A.']],
    ['Thomas Lee EdD', 'Thomas Lee', ['EdD', 'Ed.D.']],
  ])(
    'builds the relaxed affix ranking of %j with only safe spellings (#139)',
    async (name, words, spellings) => {
      const expected = relaxedHolding(words, suffixed(words, ...spellings));
      const record = researcher('0000-0001-0000-0155', words.split(' ')[0]!, words.split(' ')[1]!);
      mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
        spelledOut(q) === expected ? found(record) : NONE,
      );

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(queriesSent()[1]).toBe(expected);
      expect(result.structuredContent).toMatchObject({ queryUsed: expected });
      expect(contentText(result)).toContain(`**Query Used:** \`${expected}\``);
    },
  );

  it.each([
    ['Karim Rahman M.D.', 'Karim', 'Rahman MD', 'Karim', 'Rahman'],
    ['Chika Grace M.B.A.', 'Chika', 'Grace MBA', 'Chika', 'Grace'],
    ['Thomas Lee Ed.D.', 'Thomas', 'Lee EdD', 'Thomas', 'Lee'],
    ['Ana Ruiz 2nd', 'Ana', 'Ruiz II', 'Ana', 'Ruiz'],
    ['Ana Ruiz 4th', 'Ana', 'Ruiz IV', 'Ana', 'Ruiz'],
  ])(
    'still sorts a record holding the capitals spelling of %j first and grades it exact (#139)',
    async (name, given, family, plainGiven, plainFamily) => {
      const holder = researcher('0000-0001-0000-0156', given, family);
      const other = researcher('0000-0001-0000-0157', plainGiven, plainFamily, {
        institutionNames: ['MIT'],
      });
      mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
        spelledOut(q).includes('~2') ? found(other, holder) : NONE,
      );

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(result.structuredContent).toMatchObject({
        candidates: [
          { orcidId: holder.orcidId, nameMatchType: 'exact' },
          { orcidId: other.orcidId },
        ],
      });
      expect(contentText(result).match(/\*\*Name Match:\*\* \S+/)?.[0]).toBe(
        '**Name Match:** exact',
      );
    },
  );

  it.each(['Sanchez, Alfredo Jr.', 'Sanchez, Alfredo, Jr.'])(
    '%j searches both family- and given-name generational suffix placements in stage 1 (#140)',
    async (name) => {
      const phrase = phraseOf('Alfredo Sanchez Jr.', 'Alfredo Jr. Sanchez');
      const givenHolder = researcher('0009-0002-6540-5933', 'Alfredo Jr.', 'Sanchez');
      const familyHolder = researcher('0009-0008-2796-7277', 'Alfredo', 'Sanchez Jr');
      route({ [phrase]: found(givenHolder, familyHolder) });

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(queriesSent()).toEqual([phrase]);
      expect(result.structuredContent).toMatchObject({
        queryUsed: phrase,
        primaryQuery: phrase,
        totalFound: 2,
        candidates: [
          { orcidId: givenHolder.orcidId, nameMatchType: 'exact' },
          { orcidId: familyHolder.orcidId, nameMatchType: 'exact' },
        ],
      });
      expect(result.structuredContent).not.toHaveProperty('relaxedQuery');
      expect(contentText(result).match(/\*\*Name Match:\*\* \S+/g)).toEqual([
        '**Name Match:** exact',
        '**Name Match:** exact',
      ]);
    },
  );

  it('"Flores, Rogelio Jr" returns both given- and family-name holders in stage 1, all exact (#140)', async () => {
    const phrase = phraseOf('Rogelio Flores Jr', 'Rogelio Jr Flores');
    const records = [
      researcher('0009-0001-3508-908X', 'Rogelio', 'Flores Jr'),
      researcher('0009-0007-7307-7972', 'Rogelio Jr', 'Flores'),
      researcher('0000-0002-5212-158X', 'Rogelio Jr.', 'Flores'),
    ];
    route({ [phrase]: found(...records) });

    const result = await runToolContract(orcidResolveResearcher, { name: 'Flores, Rogelio Jr' });

    expect(queriesSent()).toEqual([phrase]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: phrase,
      totalFound: 3,
      candidates: records.map((r) => ({ orcidId: r.orcidId, nameMatchType: 'exact' })),
    });
    expect(contentText(result).match(/\*\*Name Match:\*\* \S+/g)).toEqual([
      '**Name Match:** exact',
      '**Name Match:** exact',
      '**Name Match:** exact',
    ]);
  });

  it.each([
    [
      'Reyes, Roberto Jr.',
      phraseOf('Roberto Reyes Jr.', 'Roberto Jr. Reyes'),
      researcher('0009-0004-5585-7498', 'ROBERTO JR', 'REYES'),
    ],
    [
      'Castillo, Constantino III',
      phraseOf('Constantino Castillo III', 'Constantino III Castillo'),
      researcher('0000-0002-2102-3610', 'Constantino III', 'Castillo'),
    ],
  ])(
    '%j resolves its given-name generational suffix holder in stage 1 as exact (#140)',
    async (name, phrase, record) => {
      route({ [phrase]: found(record) });

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(queriesSent()).toEqual([phrase]);
      expect(result.structuredContent).toMatchObject({
        queryUsed: phrase,
        totalFound: 1,
        candidates: [{ orcidId: record.orcidId, nameMatchType: 'exact' }],
      });
      expect(result.structuredContent).not.toHaveProperty('relaxedQuery');
      expect(contentText(result)).toContain('**Name Match:** exact');
    },
  );

  it('"Sanchez, Alfredo Jr., PhD" grades Alfredo Jr. / Sanchez exact and Alfredo / Sanchez partial (#140)', async () => {
    const exactPhrase = phraseOf('Alfredo Sanchez Jr. PhD', 'Alfredo Jr. Sanchez PhD');
    const givenHolder = researcher('0009-0002-6540-5933', 'Alfredo Jr.', 'Sanchez');
    const father = researcher('0009-0000-0000-0001', 'Alfredo', 'Sanchez');
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      spelledOut(q).includes('~2') ? found(father, givenHolder) : NONE,
    );

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Sanchez, Alfredo Jr., PhD',
    });

    expect(queriesSent()[0]).toBe(exactPhrase);
    expect(result.structuredContent).toMatchObject({
      candidates: [
        { orcidId: givenHolder.orcidId, nameMatchType: 'exact' },
        { orcidId: father.orcidId, nameMatchType: 'partial' },
      ],
    });
    expect(contentText(result).match(/\*\*Name Match:\*\* \S+/g)).toEqual([
      '**Name Match:** exact',
      '**Name Match:** partial',
    ]);
  });

  it('grades an alternate generational suffix spelling in given names exact (#140)', async () => {
    const holder = researcher('0009-0002-6540-5933', 'Alfredo Jnr', 'Sanchez');
    mockExpandedSearch.mockImplementation(async ({ q }: { q: string }) =>
      spelledOut(q).includes('~2') ? found(holder) : NONE,
    );

    const result = await runToolContract(orcidResolveResearcher, { name: 'Sanchez, Alfredo Jr.' });

    expect(result.structuredContent).toMatchObject({
      candidates: [{ orcidId: holder.orcidId, nameMatchType: 'exact' }],
    });
  });

  it('"Dr. Ruiz, Ana, Jr." searches given-suffix and title-before-family phrases after typed (#140)', async () => {
    const phrase = phraseOf('Dr Ana Ruiz Jr.', 'Dr Ana Jr. Ruiz', 'Dr. Ruiz, Ana, Jr.');
    route({ [phrase]: found(researcher('0000-0001-0000-0158', 'Dr. Ana Jr.', 'Ruiz')) });

    const result = await runToolContract(orcidResolveResearcher, { name: 'Dr. Ruiz, Ana, Jr.' });

    expect(queriesSent()).toEqual([phrase]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: phrase,
      candidates: [{ orcidId: '0000-0001-0000-0158', nameMatchType: 'exact' }],
    });
  });

  it('drops the second comma-generation phrase before spelling variants on long requests (#140)', async () => {
    const forms: string[] = [];
    for (let words = 880; words <= 960; words += 2) {
      mockExpandedSearch.mockClear();
      mockExpandedSearch.mockResolvedValue(NONE);
      const affiliation = Array.from({ length: words }, (_, i) => `Inst${i}`).join(' ');
      await runToolContract(orcidResolveResearcher, {
        name: 'Sanchez, Alfredo Jr.',
        affiliation,
      });
      const first = (mockExpandedSearch.mock.calls[0]?.[0]?.q as string) ?? '';
      if (!searchFits('expanded-search', { q: first, rows: 5 })) forms.push('too long');
      else if (first.includes('"Alfredo Jr. Sanchez"')) forms.push('both phrases');
      else if (first.includes('"Alfredo Sanchez Jr."')) forms.push('typed phrase');
      else forms.push('neither');
    }
    expect([...new Set(forms)]).toEqual(['both phrases', 'typed phrase', 'too long']);
  });
});

describe('orcidResolveResearcher — characterization of non-byline stop and non-CJK boundaries', () => {
  it.each([
    ['Jennifer A. Doudna', researcher('0000-0001-0000-0201', 'Alice A.', 'Doudna'), 'none'],
    ['David Relman', researcher('0000-0001-0000-0202', 'David A.', 'Relman'), 'partial'],
  ])(
    'non-byline %j still stops on stage 1 in 1 call even when hits are %o (%s)',
    async (name, record, expectedGrade) => {
      route({ [phraseOf(name)]: found(record) });

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(queriesSent()).toEqual([phraseOf(name)]);
      expect(result.structuredContent).toMatchObject({
        queryUsed: phraseOf(name),
        primaryQuery: phraseOf(name),
        totalFound: 1,
        primaryTotalFound: 1,
        candidates: [{ orcidId: record.orcidId, nameMatchType: expectedGrade }],
      });
      expect(result.structuredContent).not.toHaveProperty('relaxedQuery');
    },
  );

  it.each([
    ['王', '(given-and-family-names:"王" OR credit-name:"王")'],
    ['王 Xiaoming', phraseOf('王 Xiaoming')],
    ['J. 山中', phraseOf('J. 山中')],
    ['김 민 준', phraseOf('김 민 준')],
  ])('keeps stage 1 unchanged without CJK splits for %j', async (name, expectedQuery) => {
    route({ [expectedQuery]: found(researcher('0000-0001-0000-0203', 'Other', 'Person')) });
    // For one-surname byline 'J. 山中', also allow a byline call if stage 1 has no exact hits.
    if (name === 'J. 山中') {
      route({
        [expectedQuery]: found(researcher('0000-0001-0000-0203', 'J', '山中')),
        '(given-and-family-names:("山中" AND J*) OR credit-name:("山中" AND J*))': found(
          researcher('0000-0001-0000-0203', 'J', '山中'),
        ),
      });
    }

    await runToolContract(orcidResolveResearcher, { name, rows: 1 });

    expect(queriesSent()[0]).toBe(expectedQuery);
  });

  it.each([
    ['John Smith', researcher('0000-0001-0000-0204', 'JohnSmith', ''), 'none'],
    ['John Smith', researcher('0000-0001-0000-0205', 'Smith', 'John'), 'partial'],
    ['王', researcher('0000-0001-0000-0206', '晓明', '王'), 'partial'],
    ['김', researcher('0000-0001-0000-0207', '민준', '김'), 'partial'],
  ])(
    'keeps non-CJK and 1-char grading unchanged: %j against %o -> %s',
    async (name, candidate, expected) => {
      mockExpandedSearch.mockResolvedValueOnce(found(candidate));

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(result.structuredContent).toMatchObject({
        candidates: [{ orcidId: candidate.orcidId, nameMatchType: expected }],
      });
    },
  );
});

describe('orcidResolveResearcher — one-surname bylines do not stop on middle-initial matches (#141)', () => {
  const bylineOf = (surname: string, initial: string) =>
    `(given-and-family-names:("${surname}" AND ${initial}*) OR credit-name:("${surname}" AND ${initial}*))`;

  it('K. Miller + University of Michigan falls through middle-initial hit to paired byline at same scope', async () => {
    const aff = 'affiliation-org-name:"University of Michigan"';
    const bryan = researcher('0000-0002-9792-1011', 'Bryan K.', 'Miller', {
      institutionNames: ['University of Michigan'],
    });
    const kMillers = ['Katherine', 'Keith', 'Karen', 'Kennedy', 'Kevin'].map((given, i) =>
      researcher(`0000-0001-0000-141${i}`, given, 'Miller', {
        institutionNames: ['University of Michigan'],
      }),
    );
    const primary = `${phraseOf('K. Miller')} AND ${aff}`;
    const byline = `${bylineOf('Miller', 'K')} AND ${aff}`;
    route({
      [primary]: { numFound: 1, results: [bryan] },
      [byline]: { numFound: 9, results: kMillers },
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'K. Miller',
      affiliation: 'University of Michigan',
    });

    expect(queriesSent()).toEqual([primary, byline]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: byline,
      relaxedQuery: byline,
      totalFound: 9,
      primaryQuery: primary,
      primaryTotalFound: 1,
      candidates: kMillers.map((r) => ({
        orcidId: r.orcidId,
        nameMatchType: 'partial',
        institutionOverlap: true,
      })),
    });
    const text = contentText(result);
    expect(text).toContain(`**Query Used:** \`${byline}\``);
    expect(text).toContain(`**Primary Total Found:** 1`);
    expect(text).toContain(`**Total Found:** 9`);
    expect(text).not.toContain('**Name Match:** none');
  });

  it('S. Johansson falls through three middle-initial matches to relaxed byline in 2 calls', async () => {
    const middleHits = [
      researcher('0000-0001-0000-1421', 'Trude S', 'Johansson'),
      researcher('0000-0001-0000-1422', 'Roland S', 'Johansson'),
      researcher('0000-0001-0000-1423', 'Gunhild S.', 'Johansson'),
    ];
    const partials = ['Sofia', 'Stefan', 'Sandra', 'Sofie', 'Sanne'].map((given, i) =>
      researcher(`0000-0001-0000-143${i}`, given, 'Johansson'),
    );
    const primary = phraseOf('S. Johansson');
    const byline = bylineOf('Johansson', 'S');
    route({
      [primary]: { numFound: 3, results: middleHits },
      [byline]: { numFound: 150, results: partials },
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'S. Johansson' });

    expect(queriesSent()).toEqual([primary, byline]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: byline,
      relaxedQuery: byline,
      totalFound: 150,
      primaryQuery: primary,
      primaryTotalFound: 3,
      candidates: partials.map((r) => ({ orcidId: r.orcidId, nameMatchType: 'partial' })),
    });
  });

  it('K. Miller (rows: 20) still falls through when stage 1 has a partial hit among 19 nones', async () => {
    const stage1Results = [
      ...Array.from({ length: 9 }, (_, i) =>
        researcher(`0000-0001-0001-000${i}`, `Middle${i} K.`, 'Miller'),
      ),
      researcher('0009-0008-5441-3296', 'Kirsten K', 'Miller'),
      ...Array.from({ length: 10 }, (_, i) =>
        researcher(`0000-0001-0001-001${i}`, `Other${i} K.`, 'Miller'),
      ),
    ];
    const stage2Results = Array.from({ length: 20 }, (_, i) =>
      researcher(`0000-0001-0002-00${String(i).padStart(2, '0')}`, `Karen${i}`, 'Miller'),
    );
    const primary = phraseOf('K. Miller');
    const byline = bylineOf('Miller', 'K');
    route({
      [primary]: { numFound: 35, results: stage1Results },
      [byline]: { numFound: 759, results: stage2Results },
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'K. Miller', rows: 20 });

    expect(queriesSent()).toEqual([primary, byline]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: byline,
      totalFound: 759,
      primaryTotalFound: 35,
      candidates: stage2Results.map((r) => ({ orcidId: r.orcidId, nameMatchType: 'partial' })),
    });
  });

  it('J. Smith (rows: 5) preserves stage-1 exact hit ahead of byline results, dedupes, and slices to effectiveRows', async () => {
    const exactJ = researcher('0000-0001-9448-8470', 'J', 'Smith');
    const stage1Nones = ['Carolyn J', 'David J', 'Alan J', 'Oliver J.'].map((given, i) =>
      researcher(`0000-0001-0003-000${i}`, given, 'Smith'),
    );
    const stage2Partials = ['Julie', 'Jonathan', 'Jodi', 'Jordan', 'Jessica'].map((given, i) =>
      researcher(`0000-0001-0004-000${i}`, given, 'Smith'),
    );
    const primary = phraseOf('J. Smith');
    const byline = bylineOf('Smith', 'J');
    route({
      [primary]: { numFound: 213, results: [exactJ, ...stage1Nones] },
      [byline]: { numFound: 4353, results: stage2Partials },
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'J. Smith', rows: 5 });

    expect(queriesSent()).toEqual([primary, byline]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: byline,
      relaxedQuery: byline,
      totalFound: 4353,
      primaryQuery: primary,
      primaryTotalFound: 213,
      candidates: [
        { orcidId: exactJ.orcidId, nameMatchType: 'exact' },
        ...stage2Partials
          .slice(0, 4)
          .map((r) => ({ orcidId: r.orcidId, nameMatchType: 'partial' })),
      ],
    });
    expect(contentText(result).match(/\*\*Name Match:\*\* \S+/g)).toEqual([
      '**Name Match:** exact',
      '**Name Match:** partial',
      '**Name Match:** partial',
      '**Name Match:** partial',
      '**Name Match:** partial',
    ]);
  });

  it('deduplicates when a preserved stage-1 exact hit also appears in stage 2', async () => {
    const exactJ = researcher('0000-0001-9448-8470', 'J', 'Smith');
    const stage2 = [
      researcher('0000-0001-0004-0001', 'Julie', 'Smith'),
      exactJ,
      researcher('0000-0001-0004-0002', 'Jonathan', 'Smith'),
      researcher('0000-0001-0004-0003', 'Jodi', 'Smith'),
      researcher('0000-0001-0004-0004', 'Jordan', 'Smith'),
    ];
    route({
      [phraseOf('J. Smith')]: {
        numFound: 2,
        results: [exactJ, researcher('0000-0001-0003-0001', 'Alan J', 'Smith')],
      },
      [bylineOf('Smith', 'J')]: { numFound: 50, results: stage2 },
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'J. Smith', rows: 5 });
    const ids = (result.structuredContent as { candidates: { orcidId: string }[] }).candidates.map(
      (c) => c.orcidId,
    );

    expect(ids).toEqual([
      exactJ.orcidId,
      '0000-0001-0004-0001',
      '0000-0001-0004-0002',
      '0000-0001-0004-0003',
      '0000-0001-0004-0004',
    ]);
  });

  it('stops in 1 call when stage 1 already fills effectiveRows with exact-graded candidates', async () => {
    const exacts = Array.from({ length: 5 }, (_, i) =>
      researcher(`0000-0001-0005-000${i}`, 'J', 'Smith'),
    );
    const primary = phraseOf('J. Smith');
    route({ [primary]: { numFound: 12, results: exacts } });

    const result = await runToolContract(orcidResolveResearcher, { name: 'J. Smith', rows: 5 });

    expect(queriesSent()).toEqual([primary]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: primary,
      primaryQuery: primary,
      totalFound: 12,
      primaryTotalFound: 12,
      candidates: exacts.map((r) => ({ orcidId: r.orcidId, nameMatchType: 'exact' })),
    });
    expect(result.structuredContent).not.toHaveProperty('relaxedQuery');
  });

  it.each([
    ['J. A. Smith', phraseOf('J. A. Smith'), bylineOf('Smith', 'J'), 'Julie', 'Smith'],
    ['J.-L. Picard', phraseOf('J.\\-L. Picard'), bylineOf('Picard', 'J'), 'Jean-Luc', 'Picard'],
    ['Smith, K.', phraseOf('K. Smith'), bylineOf('Smith', 'K'), 'Karen', 'Smith'],
    ['J. Doudna', phraseOf('J. Doudna'), bylineOf('Doudna', 'J'), 'Jennifer', 'Doudna'],
  ])(
    'applies the same byline fallthrough rule to %j',
    async (name, primary, byline, given, family) => {
      const middleHit = researcher('0000-0001-0006-0001', 'Middle X.', family);
      const realHit = researcher('0000-0001-0006-0002', given, family);
      route({
        [primary]: { numFound: 1, results: [middleHit] },
        [byline]: { numFound: 10, results: [realHit] },
      });

      const result = await runToolContract(orcidResolveResearcher, { name });

      expect(queriesSent()).toEqual([primary, byline]);
      expect(result.structuredContent).toMatchObject({
        queryUsed: byline,
        totalFound: 10,
        primaryTotalFound: 1,
        candidates: [{ orcidId: realHit.orcidId, nameMatchType: 'partial' }],
      });
    },
  );

  it('merges exact hits when affiliation-dropped exact stage falls through to unaffiliated byline', async () => {
    const aff = 'affiliation-org-name:"Nonexistent College"';
    const exactJ = researcher('0000-0001-9448-8470', 'J', 'Smith');
    const noneHit = researcher('0000-0001-0007-0001', 'Alan J', 'Smith');
    const partialHit = researcher('0000-0001-0007-0002', 'Julie', 'Smith');
    route({
      [`${phraseOf('J. Smith')} AND ${aff}`]: NONE,
      [`${bylineOf('Smith', 'J')} AND ${aff}`]: NONE,
      [phraseOf('J. Smith')]: { numFound: 2, results: [exactJ, noneHit] },
      [bylineOf('Smith', 'J')]: { numFound: 40, results: [partialHit] },
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'J. Smith',
      affiliation: 'Nonexistent College',
    });

    expect(queriesSent()).toEqual([
      `${phraseOf('J. Smith')} AND ${aff}`,
      `${bylineOf('Smith', 'J')} AND ${aff}`,
      phraseOf('J. Smith'),
      bylineOf('Smith', 'J'),
    ]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: bylineOf('Smith', 'J'),
      relaxedQuery: bylineOf('Smith', 'J'),
      totalFound: 40,
      primaryTotalFound: 0,
      candidates: [
        { orcidId: exactJ.orcidId, nameMatchType: 'exact' },
        { orcidId: partialHit.orcidId, nameMatchType: 'partial' },
      ],
    });
  });

  it('keeps stage-1 hits defensively if a mocked byline stage returns zero results', async () => {
    const middleHit = researcher('0000-0001-0008-0001', 'Bryan K.', 'Miller');
    const primary = phraseOf('K. Miller');
    const byline = bylineOf('Miller', 'K');
    route({
      [primary]: { numFound: 1, results: [middleHit] },
      [byline]: NONE,
    });

    const result = await runToolContract(orcidResolveResearcher, { name: 'K. Miller' });

    expect(queriesSent()).toEqual([primary, byline]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: primary,
      totalFound: 1,
      primaryTotalFound: 1,
      candidates: [{ orcidId: middleHit.orcidId, nameMatchType: 'none' }],
    });
    expect(result.structuredContent).not.toHaveProperty('relaxedQuery');
  });

  it('never labels a non-empty narrowed stage 1 as an earlier search that found nothing', async () => {
    // Pick an affiliation length where stage 1 ("K. Miller" exact phrase) drops accented spellings
    // while the slightly shorter stage 2 (("Miller" AND K*)) fits every spelling.
    let boundaryAffiliation = '';
    const primaryBase = phraseOf('K. Miller');
    const bylineBase = bylineOf('Miller', 'K');
    for (let len = 50; len <= 180; len++) {
      const aff = `King's ${'e'.repeat(len)}`;
      mockExpandedSearch.mockReset();
      mockExpandedSearch.mockResolvedValueOnce({
        numFound: 1,
        results: [researcher('0000-0002-9792-1011', 'Bryan K.', 'Miller')],
      });
      mockExpandedSearch.mockResolvedValueOnce({
        numFound: 2,
        results: [researcher('0000-0001-0009-0001', 'Karen', 'Miller')],
      });
      const res = await runToolContract(orcidResolveResearcher, {
        name: 'K. Miller',
        affiliation: aff,
      });
      const [q1 = '', q2 = ''] = mockExpandedSearch.mock.calls.map(([p]) => p.q as string);
      if (
        q1.includes(primaryBase) &&
        q2.includes(bylineBase) &&
        !everySpelling(q1) &&
        everySpelling(q2)
      ) {
        boundaryAffiliation = aff;
        const notice = (res.structuredContent as { notice?: string }).notice ?? '';
        expect(notice).not.toContain('found nothing');
        break;
      }
    }
    expect(boundaryAffiliation).not.toBe('');
  });
});

describe('orcidResolveResearcher — CJK family-name-first names (#143)', () => {
  const unspacedCjk = (name: string, ...splits: [string, string][]) => {
    const splitClauses = splits.map(
      ([family, given]) => `(family-name:"${family}" AND given-names:"${given}")`,
    );
    return `(given-and-family-names:"${name}" OR credit-name:"${name}" OR ${splitClauses.join(' OR ')})`;
  };
  const spacedCjk = (family: string, given: string) =>
    `(given-and-family-names:"${family} ${given}"^4 OR (credit-name:"${family} ${given}" -given-and-family-names:"${family} ${given}") OR (family-name:"${family}" AND given-names:"${given}"))`;

  it('unspaced Hangul 최수진 searches both splits in stage 1 and grades records exact', async () => {
    const query = unspacedCjk('최수진', ['최', '수진'], ['최수', '진']);
    const r1 = researcher('0000-0001-8732-3950', '수진', '최');
    const r2 = researcher('0009-0003-9222-1475', '수진', '최');
    route({ [query]: found(r1, r2) });

    const result = await runToolContract(orcidResolveResearcher, { name: '최수진' });

    expect(queriesSent()).toEqual([query]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: query,
      primaryQuery: query,
      totalFound: 2,
      candidates: [
        { orcidId: r1.orcidId, nameMatchType: 'exact' },
        { orcidId: r2.orcidId, nameMatchType: 'exact' },
      ],
    });
    expect(result.structuredContent).not.toHaveProperty('relaxedQuery');
    expect(contentText(result).match(/\*\*Name Match:\*\* \S+/g)).toEqual([
      '**Name Match:** exact',
      '**Name Match:** exact',
    ]);
  });

  it('unspaced Han 長谷川太郎 searches all 4 splits and ranks exact ahead of longer given names', async () => {
    const query = unspacedCjk(
      '長谷川太郎',
      ['長', '谷川太郎'],
      ['長谷', '川太郎'],
      ['長谷川', '太郎'],
      ['長谷川太', '郎'],
    );
    const rintaro = researcher('0000-0001-0010-0001', '麟太郎', '長谷川');
    const kotaro = researcher('0000-0001-0010-0002', '光太郎', '長谷川');
    const taro = researcher('0000-0003-2268-6018', '太郎', '長谷川');
    route({ [query]: found(rintaro, kotaro, taro) });

    const result = await runToolContract(orcidResolveResearcher, { name: '長谷川太郎' });

    expect(queriesSent()).toEqual([query]);
    expect(result.structuredContent).toMatchObject({
      candidates: [
        { orcidId: taro.orcidId, nameMatchType: 'exact' },
        { orcidId: rintaro.orcidId, nameMatchType: 'none' },
        { orcidId: kotaro.orcidId, nameMatchType: 'none' },
      ],
    });
  });

  it('王晓明 and 王 晓明 both return 晓明 / 王 records graded exact ahead of 王晓明 / 王 in 1 call', async () => {
    const dup = researcher('0000-0001-7709-2917', '王晓明', '王');
    const exacts = [
      '0000-0002-1219-4020',
      '0009-0005-6332-2896',
      '0009-0009-7228-4157',
      '0000-0003-4206-6721',
    ].map((id) => researcher(id, '晓明', '王'));

    const unspacedQuery = unspacedCjk('王晓明', ['王', '晓明'], ['王晓', '明']);
    route({ [unspacedQuery]: found(dup, ...exacts) });
    const unspacedResult = await runToolContract(orcidResolveResearcher, { name: '王晓明' });

    expect(queriesSent()).toEqual([unspacedQuery]);
    expect(unspacedResult.structuredContent).toMatchObject({
      candidates: [
        ...exacts.map((r) => ({ orcidId: r.orcidId, nameMatchType: 'exact' })),
        { orcidId: dup.orcidId, nameMatchType: 'partial' },
      ],
    });

    mockExpandedSearch.mockReset();
    const spacedQuery = spacedCjk('王', '晓明');
    route({ [spacedQuery]: found(dup, ...exacts) });
    const spacedResult = await runToolContract(orcidResolveResearcher, { name: '王 晓明' });

    expect(queriesSent()).toEqual([spacedQuery]);
    expect(spacedResult.structuredContent).toMatchObject({
      candidates: [
        ...exacts.map((r) => ({ orcidId: r.orcidId, nameMatchType: 'exact' })),
        { orcidId: dup.orcidId, nameMatchType: 'none' },
      ],
    });
  });

  it.each([
    ['김 민준', spacedCjk('김', '민준')],
    ['민준 김', spacedCjk('민준', '김')],
  ])('%j returns 민준 / 김 graded exact in stage 1', async (name, query) => {
    const rec = researcher('0000-0001-0011-0001', '민준', '김');
    route({ [query]: found(rec) });

    const result = await runToolContract(orcidResolveResearcher, { name });

    expect(queriesSent()).toEqual([query]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: query,
      candidates: [{ orcidId: rec.orcidId, nameMatchType: 'exact' }],
    });
  });

  it.each([
    [
      '佐々木健太',
      unspacedCjk(
        '佐々木健太',
        ['佐', '々木健太'],
        ['佐々', '木健太'],
        ['佐々木', '健太'],
        ['佐々木健', '太'],
      ),
    ],
    [
      'サトー太郎',
      unspacedCjk(
        'サトー太郎',
        ['サ', 'トー太郎'],
        ['サト', 'ー太郎'],
        ['サトー', '太郎'],
        ['サトー太', '郎'],
      ),
    ],
    [
      'さとうたろう',
      unspacedCjk(
        'さとうたろう',
        ['さ', 'とうたろう'],
        ['さと', 'うたろう'],
        ['さとう', 'たろう'],
        ['さとうた', 'ろう'],
        ['さとうたろ', 'う'],
      ),
    ],
    // Surrogate pair (𠮷 = U+20BB7) must split cleanly on Unicode code points, never mid-surrogate.
    ['𠮷野太郎', unspacedCjk('𠮷野太郎', ['𠮷', '野太郎'], ['𠮷野', '太郎'], ['𠮷野太', '郎'])],
  ])('splits %j cleanly on code points', async (name, query) => {
    route({ [query]: found(researcher('0000-0001-0012-0001', '太郎', '𠮷野')) });

    await runToolContract(orcidResolveResearcher, { name });

    expect(queriesSent()).toEqual([query]);
  });

  it('carries CJK splits into affiliation and dual-anchor name union stages', async () => {
    const phrase = unspacedCjk('최수진', ['최', '수진'], ['최수', '진']);
    const aff = 'affiliation-org-name:"Seoul National University"';
    const anchors = `${DOI_CLAUSE} AND pmid-self:"123"`;
    const union = `(${phrase} OR other-names:"최수진")`;
    const stages = [
      `${phrase} AND ${anchors} AND ${aff}`,
      `${phrase} AND ${anchors}`,
      `other-names:"최수진" AND ${anchors}`,
      `${union} AND ${DOI_CLAUSE}`,
    ];
    const rec = researcher('0000-0001-8732-3950', '수진', '최');
    route({
      ...Object.fromEntries(stages.slice(0, -1).map((q) => [q, NONE])),
      [stages[3]!]: found(rec),
    });

    const result = await runToolContract(orcidResolveResearcher, {
      name: '최수진',
      affiliation: 'Seoul National University',
      doi: '10.1/x',
      pmid: '123',
    });

    expect(queriesSent()).toEqual(stages);
    expect(result.structuredContent).toMatchObject({
      queryUsed: stages[3],
      candidates: [{ orcidId: rec.orcidId, nameMatchType: 'exact', anchorType: 'doi' }],
    });
  });

  it.each([
    ['李娜', researcher('0000-0001-0013-0001', '娜娜', '李'), 'none'],
    ['山田太郎', researcher('0000-0001-0013-0002', '奏太郎', '山田'), 'none'],
    ['山中 伸', researcher('0000-0001-0013-0003', '伸弥', '山中'), 'none'],
    [
      '최수진',
      researcher('0000-0001-0013-0004', 'Sujin', 'Choi', { creditName: '최 수진' }),
      'exact',
    ],
    [
      '최 수진',
      researcher('0000-0001-0013-0005', 'Sujin', 'Choi', { creditName: '최수진' }),
      'exact',
    ],
    [
      '최수진',
      researcher('0000-0001-0013-0006', 'Sujin', 'Choi', { otherNames: ['최 수진'] }),
      'other-name',
    ],
    [
      '최 수진',
      researcher('0000-0001-0013-0007', 'Sujin', 'Choi', { otherNames: ['최수진'] }),
      'other-name',
    ],
  ])('grades pure-CJK %j against %o as %s', async (name, candidate, expected) => {
    mockExpandedSearch.mockResolvedValueOnce(found(candidate));

    const result = await runToolContract(orcidResolveResearcher, { name });

    expect(result.structuredContent).toMatchObject({
      candidates: [{ orcidId: candidate.orcidId, nameMatchType: expected }],
    });
  });
});

describe('orcidResolveResearcher — hyphenated personal names (#144) and apostrophe entities (#145)', () => {
  it('Xiao-Ming Wang + Nankai University searches joined spelling in stage 1 with typed ranked ahead of joined and full ahead of credit', async () => {
    const nankai = 'affiliation-org-name:"Nankai University"';
    const expected = String.raw`(given-and-family-names:("Xiao\-Ming Wang"^16 OR "XiaoMing Wang"^4) OR (credit-name:("Xiao\-Ming Wang" OR "XiaoMing Wang"^0.25) -given-and-family-names:("Xiao\-Ming Wang" OR "XiaoMing Wang"))) AND ${nankai}`;
    const r1 = researcher('0000-0002-4906-0771', 'Xiaoming', 'Wang', {
      institutionNames: ['Nankai University'],
    });
    const r2 = researcher('0000-0002-8109-3020', 'Xiaoming', 'Wang', {
      institutionNames: ['Jinan University', 'Nankai University'],
    });
    route({ [expected]: found(r1, r2) });

    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Xiao-Ming Wang',
      affiliation: 'Nankai University',
    });

    expect(queriesSent()).toEqual([expected]);
    expect(result.structuredContent).toMatchObject({
      queryUsed: expected,
      primaryQuery: expected,
      totalFound: 2,
      candidates: [
        { orcidId: r1.orcidId, nameMatchType: 'exact', institutionOverlap: true },
        { orcidId: r2.orcidId, nameMatchType: 'exact', institutionOverlap: true },
      ],
    });
    expect(result.structuredContent).not.toHaveProperty('relaxedQuery');
    const text = contentText(result);
    expect(text).toContain('0000-0002-4906-0771');
    expect(text).toContain('**Institution Overlap:** Yes');
  });

  it('expands hyphenated and apostrophe surnames in both exact and paired byline stages (#141, #144, #145)', async () => {
    const smithExact = String.raw`(given-and-family-names:("J. Smith\-Jones"^16 OR "J. SmithJones"^4) OR (credit-name:("J. Smith\-Jones" OR "J. SmithJones"^0.25) -given-and-family-names:("J. Smith\-Jones" OR "J. SmithJones")))`;
    const smithByline = String.raw`(given-and-family-names:(("Smith\-Jones"^4 OR "SmithJones") AND J*) OR credit-name:(("Smith\-Jones"^4 OR "SmithJones") AND J*))`;
    const hit = researcher('0000-0001-0099-0001', 'Jane', 'SmithJones');
    route({
      [smithExact]: NONE,
      [smithByline]: found(hit),
    });

    const r1 = await runToolContract(orcidResolveResearcher, { name: 'J. Smith-Jones' });
    expect(queriesSent()).toEqual([smithExact, smithByline]);
    expect(r1.structuredContent).toMatchObject({
      candidates: [{ orcidId: hit.orcidId, nameMatchType: 'partial' }],
    });

    mockExpandedSearch.mockReset();
    const odonnellExact = String.raw`(given-and-family-names:("J. O'Donnell" OR "J. O\&apos;Donnell")^4 OR (credit-name:("J. O'Donnell" OR "J. O’Donnell" OR "J. O\&apos;Donnell") -given-and-family-names:("J. O'Donnell" OR "J. O\&apos;Donnell")))`;
    const odonnellByline = String.raw`(given-and-family-names:(("O'Donnell" OR "O\&apos;Donnell") AND J*) OR credit-name:(("O'Donnell" OR "O’Donnell" OR "O\&apos;Donnell") AND J*))`;
    const oHit = researcher('0000-0001-0099-0002', 'John', "O'Donnell");
    route({
      [odonnellExact]: NONE,
      [odonnellByline]: found(oHit),
    });

    const r2 = await runToolContract(orcidResolveResearcher, { name: "J. O'Donnell" });
    expect(queriesSent()).toEqual([odonnellExact, odonnellByline]);
    expect(r2.structuredContent).toMatchObject({
      candidates: [{ orcidId: oHit.orcidId, nameMatchType: 'partial' }],
    });
  });

  it('combines dash joining and apostrophe/&apos; spellings across exact, relaxed, other-names, and affix stages (#144, #145)', async () => {
    mockExpandedSearch.mockResolvedValue(NONE);

    await runToolContract(orcidResolveResearcher, { name: "Dr. Jean-Luc O'Neill" });
    const stages = queriesSent();
    // Stage 1 (exact with Dr.)
    expect(stages[0]).toContain(String.raw`"Dr. Jean\-Luc O\&apos;Neill"^16`);
    expect(stages[0]).toContain(String.raw`"Dr. JeanLuc O'Neill"^4`);
    expect(stages[0]).toContain(String.raw`"Dr. JeanLuc O\&apos;Neill"^4`);
    // Stage 2 (relaxed with affix ranking)
    expect(stages[1]).toContain(String.raw`"JeanLuc O\&apos;Neill"~2^4`);
    expect(stages[1]).toContain(String.raw`"Dr JeanLuc O\&apos;Neill"~2`);
    // Stage 3 (other-names)
    expect(stages[2]).toContain(String.raw`"JeanLuc O\&apos;Neill"`);
  });

  it('keeps hyphenated initials and standalone dashes unjoined (#144)', async () => {
    mockExpandedSearch.mockResolvedValue(NONE);
    await runToolContract(orcidResolveResearcher, { name: 'J-L Picard' });
    expect(queriesSent()[0]).not.toContain('JL');

    mockExpandedSearch.mockClear();
    await runToolContract(orcidResolveResearcher, { name: 'Doudna - J.' });
    expect(queriesSent()[0]).not.toContain('DoudnaJ');
  });
});
