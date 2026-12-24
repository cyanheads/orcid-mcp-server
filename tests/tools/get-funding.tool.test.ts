/**
 * @fileoverview Tests for orcidGetFunding tool.
 * @module tests/tools/get-funding.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidGetFunding } from '@/mcp-server/tools/definitions/get-funding.tool.js';

const mockGetFundings = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', async () => {
  const { served } = await import('../helpers/served-record.js');
  const normalizeOrcidId = (id: string) => id.replace(/^https?:\/\/orcid\.org\//, '').trim();
  return {
    getOrcidService: () => ({ getFundings: served(mockGetFundings, normalizeOrcidId) }),
    normalizeOrcidId,
  };
});

const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');

const sampleFunding = [
  {
    title: 'CRISPR Development Grant',
    type: 'grant',
    funder: {
      name: 'NIH',
      country: 'US',
      city: 'Bethesda',
      region: 'MD',
      disambiguatedId: 'https://doi.org/10.13039/100000002',
      disambiguationSource: 'FUNDREF',
    },
    startDate: '2015',
    endDate: '2020',
    grantNumbers: ['R01GM123456', 'R01GM789012'],
    externalIds: [
      { type: 'grant_number', value: 'R01GM123456', relationship: 'self' },
      { type: 'grant_number', value: 'R01GM789012', relationship: 'self' },
      {
        type: 'doi',
        value: '10.53354/pc.gr.153695',
        url: 'https://doi.org/10.53354/pc.gr.153695',
        relationship: 'self',
      },
    ],
    url: 'https://grantome.com/grant/NIH/R01-GM123456',
    sources: [{ name: 'Jennifer Doudna', selfAsserted: true }],
  },
];

describe('orcidGetFunding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns funding records with funder details and grant numbers', async () => {
    mockGetFundings.mockResolvedValueOnce(sampleFunding);

    const ctx = createMockContext({ errors: orcidGetFunding.errors });
    const input = orcidGetFunding.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetFunding.handler(input, ctx);

    expect(result.orcidId).toBe('0000-0002-1825-0097');
    expect(result.orcidUri).toBe('https://orcid.org/0000-0002-1825-0097');
    expect(result.fundingCount).toBe(1);
    expect(result.funding).toHaveLength(1);
    const f = result.funding[0];
    assert(f);
    expect(f.title).toBe('CRISPR Development Grant');
    expect(f.type).toBe('grant');
    expect(f.funder?.name).toBe('NIH');
    expect(f.funder?.disambiguatedId).toBe('https://doi.org/10.13039/100000002');
    expect(f.grantNumbers).toEqual(['R01GM123456', 'R01GM789012']);
    expect(f.startDate).toBe('2015');
    expect(f.endDate).toBe('2020');
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('strips ORCID URI prefix', async () => {
    mockGetFundings.mockResolvedValueOnce(sampleFunding);

    const ctx = createMockContext({ errors: orcidGetFunding.errors });
    const input = orcidGetFunding.input.parse({
      orcid_id: 'https://orcid.org/0000-0002-1825-0097',
    });
    const result = await orcidGetFunding.handler(input, ctx);
    expect(result.orcidId).toBe('0000-0002-1825-0097');
  });

  it('adds notice enrichment when no funding records found', async () => {
    mockGetFundings.mockResolvedValueOnce([]);

    const ctx = createMockContext({ errors: orcidGetFunding.errors });
    const input = orcidGetFunding.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetFunding.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(result.fundingCount).toBe(0);
    expect(enrichment.notice).toBe(
      'No funding records found. Funding reaches ORCID from the researcher or from member organizations, and most records carry none. Absence does not imply no funding.',
    );
  });

  it('renders the empty-funding notice as one unescaped quoted line', async () => {
    mockGetFundings.mockResolvedValueOnce([]);

    const result = await runToolContract(orcidGetFunding, { orcid_id: '0000-0002-1825-0097' });

    expect(result.isError).toBeFalsy();
    expect(textOf(result).split('\n\n').at(-1)).toBe(
      '> No funding records found. Funding reaches ORCID from the researcher or from member organizations, and most records carry none. Absence does not imply no funding.',
    );
  });

  it('handles sparse funding record (no funder, no dates)', async () => {
    mockGetFundings.mockResolvedValueOnce([{ grantNumbers: [], externalIds: [], sources: [] }]);

    const ctx = createMockContext({ errors: orcidGetFunding.errors });
    const input = orcidGetFunding.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetFunding.handler(input, ctx);

    expect(result.fundingCount).toBe(1);
    const sparse = result.funding[0];
    assert(sparse);
    expect(sparse.funder).toBeUndefined();
    expect(sparse.grantNumbers).toEqual([]);
    expect(sparse.externalIds).toEqual([]);
  });

  it('propagates non-404 service errors', async () => {
    mockGetFundings.mockRejectedValueOnce(new Error('Timeout'));

    const ctx = createMockContext({ errors: orcidGetFunding.errors });
    const input = orcidGetFunding.input.parse({ orcid_id: '0000-0002-1825-0097' });
    await expect(orcidGetFunding.handler(input, ctx)).rejects.toThrow('Timeout');
  });

  it('rejects malformed ORCID iD at input validation', () => {
    expect(() => orcidGetFunding.input.parse({ orcid_id: 'not-a-valid-orcid' })).toThrow();
    expect(() => orcidGetFunding.input.parse({ orcid_id: '' })).toThrow();
  });

  it('accepts bare and URI forms of a valid ORCID iD', () => {
    expect(() => orcidGetFunding.input.parse({ orcid_id: '0000-0002-1825-0097' })).not.toThrow();
    expect(() =>
      orcidGetFunding.input.parse({ orcid_id: 'https://orcid.org/0000-0002-1825-0097' }),
    ).not.toThrow();
  });

  it('fails with profile_not_found and the contract recovery hint on 404', async () => {
    mockGetFundings.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
    );

    const result = await runToolContract(orcidGetFunding, { orcid_id: '0000-0000-0000-0001' });
    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; data: { reason: string; recovery: { hint: string } } };
    };
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data.reason).toBe('profile_not_found');
    expect(error.data.recovery.hint).toContain('orcid_search_researchers');
  });

  it('formats funding records with all key fields visible', () => {
    const output = orcidGetFunding.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      fundingCount: 1,
      totalCount: 24,
      matchedCount: 1,
      offset: 0,
      truncated: false,
      funding: sampleFunding,
    });

    const blocks = orcidGetFunding.format!(output);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.type).toBe('text');
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('0000-0002-1825-0097');
    expect(text).toContain('https://orcid.org/0000-0002-1825-0097');
    expect(text).toContain('CRISPR Development Grant');
    expect(text).toContain('NIH');
    expect(text).toContain('**Funder Region:** MD');
    expect(text).toContain('https://doi.org/10.13039/100000002');
    expect(text).toContain('FUNDREF');
    expect(text).toContain('R01GM123456');
    expect(text).toContain(
      '**IDs:** grant_number:R01GM123456 [self], grant_number:R01GM789012 [self], doi:10.53354/pc.gr.153695 (https://doi.org/10.53354/pc.gr.153695) [self]',
    );
    expect(text).toContain('2015');
    expect(text).toContain('2020');
    expect(text).toContain(
      '**Total Funding Records:** 24\n**Matched Funding Records:** 1\n**Returned:** 1 (offset 0)\n**Truncated:** No\n',
    );
  });

  it('carries distinct award periods on both result surfaces', async () => {
    mockGetFundings.mockResolvedValueOnce([
      {
        title: 'Dopamine and alpha-2 agonists: Potential anti glaucoma drugs',
        startDate: '1991-08',
        endDate: '1994-07',
        grantNumbers: ['EY06338 NEI'],
        externalIds: [{ type: 'grant_number', value: 'EY06338 NEI' }],
        periods: [
          { startDate: '1985-01' },
          { startDate: '1991-08', endDate: '1994-07' },
          { startDate: '1994-08', endDate: '1998-07' },
        ],
        sources: [{ name: 'David Potter', selfAsserted: true }],
      },
      {
        title: 'Single-version grant',
        startDate: '2001',
        grantNumbers: ['X1'],
        externalIds: [{ type: 'grant_number', value: 'X1' }],
        sources: [],
      },
    ]);

    const result = await runToolContract(orcidGetFunding, { orcid_id: '0000-0002-3489-8176' });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      fundingCount: number;
      funding: { periods?: { startDate?: string; endDate?: string }[] }[];
    };
    expect(structured.fundingCount).toBe(2);
    expect(structured.funding[0]?.periods).toEqual([
      { startDate: '1985-01' },
      { startDate: '1991-08', endDate: '1994-07' },
      { startDate: '1994-08', endDate: '1998-07' },
    ]);
    expect(structured.funding[1]?.periods).toBeUndefined();
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('**Periods:** Start: 1985-01; 1991-08 – 1994-07; 1994-08 – 1998-07');
    expect(text.match(/\*\*Periods:\*\*/g)).toHaveLength(1);
  });

  it('carries every source of the funding item on both result surfaces', async () => {
    mockGetFundings.mockResolvedValueOnce([
      {
        title: 'T32GM008231',
        grantNumbers: ['T32GM008231'],
        externalIds: [{ type: 'grant_number', value: 'T32GM008231' }],
        sources: [
          { name: 'A Researcher', selfAsserted: true },
          { name: 'DimensionsWizard', assertionOriginName: 'A Researcher', selfAsserted: true },
          { name: 'American Cancer Society', selfAsserted: false },
        ],
      },
    ]);

    const result = await runToolContract(orcidGetFunding, { orcid_id: '0000-0003-1566-2229' });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      funding: {
        sources: { name?: string; assertionOriginName?: string; selfAsserted: boolean }[];
      }[];
    };
    expect(structured.funding[0]?.sources).toHaveLength(3);
    expect(structured.funding[0]?.sources[1]).toEqual({
      name: 'DimensionsWizard',
      assertionOriginName: 'A Researcher',
      selfAsserted: true,
    });
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain(
      '**Sources:** A Researcher (self-asserted); A Researcher via DimensionsWizard (self-asserted); American Cancer Society\n',
    );
  });

  it('formats a detail deposit with its subtype after the type and contributors last', () => {
    const output = orcidGetFunding.output.parse({
      orcidId: '0000-0001-9540-6625',
      orcidUri: 'https://orcid.org/0000-0001-9540-6625',
      view: 'detail',
      fundingCount: 1,
      totalCount: 1,
      matchedCount: 1,
      offset: 0,
      truncated: false,
      funding: [
        {
          putCode: 173219,
          title: 'BioCollaborative Life Science Immersion Program',
          type: 'award',
          organizationDefinedType: 'BRIDGE Grant Program',
          funder: { name: 'BIOCOM' },
          startDate: '2013-07',
          endDate: '2014-07',
          grantNumbers: [],
          externalIds: [],
          contributors: [
            { name: 'Sophia D. Espanola', role: 'supported-by' },
            { role: 'lead', orcidId: '0000-0002-1825-0097' },
            { name: 'Name Only' },
          ],
          sources: [{ name: 'Sophia D. Espanola', selfAsserted: true }],
        },
      ],
    });

    const [block] = orcidGetFunding.format!(output);
    expect((block as { text: string }).text).toBe(
      [
        '## Funding for ORCID 0000-0001-9540-6625',
        '**URI:** https://orcid.org/0000-0001-9540-6625',
        '**View:** detail',
        '**Total Funding Records:** 1',
        '**Matched Funding Records:** 1',
        '**Returned:** 1 (offset 0)',
        '**Truncated:** No',
        '',
        '### BioCollaborative Life Science Immersion Program',
        '**Put-code:** 173219',
        '**Type:** award',
        '**Funding subtype:** BRIDGE Grant Program',
        '**Funder:** BIOCOM',
        '**Period:** 2013-07 – 2014-07',
        '**Sources:** Sophia D. Espanola (self-asserted)',
        '',
        '**Contributors:**',
        '- Sophia D. Espanola — supported-by',
        '- (unnamed) — lead [0000-0002-1825-0097]',
        '- Name Only',
        '',
      ].join('\n'),
    );
  });

  it('formats empty funding', () => {
    const output = orcidGetFunding.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      fundingCount: 0,
      totalCount: 24,
      matchedCount: 0,
      offset: 0,
      truncated: false,
      funding: [],
    });

    const blocks = orcidGetFunding.format!(output);
    expect((blocks[0] as { text: string }).text).toBe(
      [
        '## Funding for ORCID 0000-0002-1825-0097',
        '**URI:** https://orcid.org/0000-0002-1825-0097',
        '**View:** summary',
        '**Total Funding Records:** 24',
        '**Matched Funding Records:** 0',
        '**Returned:** 0 (offset 0)',
        '**Truncated:** No',
      ].join('\n'),
    );
  });

  it('formats untitled funding record as (untitled funding) and omits IDs line when externalIds is empty', () => {
    const output = orcidGetFunding.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      fundingCount: 1,
      totalCount: 1,
      matchedCount: 1,
      offset: 0,
      truncated: false,
      funding: [{ grantNumbers: [], externalIds: [], sources: [] }],
    });

    const blocks = orcidGetFunding.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('(untitled funding)');
    expect(text).not.toContain('**IDs:**');
  });

  it('formats translatedTitle right under the funding title with and without language and folds line breaks (#150)', () => {
    const output = orcidGetFunding.output.parse({
      orcidId: '0000-0002-3765-7781',
      orcidUri: 'https://orcid.org/0000-0002-3765-7781',
      fundingCount: 2,
      totalCount: 2,
      matchedCount: 2,
      offset: 0,
      truncated: false,
      funding: [
        {
          putCode: 637355,
          title: 'Entwicklung eines neuartigen Abutmentsystems',
          translatedTitle: {
            value: 'Development of a new\nabutment system',
            language: 'en\n### Forged',
          },
          grantNumbers: [],
          externalIds: [],
          sources: [],
        },
        {
          putCode: 637356,
          title: 'Projekt ohne Sprachcode',
          translatedTitle: { value: 'Project without language code' },
          grantNumbers: [],
          externalIds: [],
          sources: [],
        },
      ],
    });

    const text = (orcidGetFunding.format!(output)[0] as { text: string }).text;
    expect(text).toContain(
      '### Entwicklung eines neuartigen Abutmentsystems\n**Translated Title:** Development of a new abutment system (en ### Forged)\n**Put-code:** 637355',
    );
    expect(text).toContain(
      '### Projekt ohne Sprachcode\n**Translated Title:** Project without language code\n**Put-code:** 637356',
    );
    expect(text).not.toMatch(/^### Forged/m);
  });
});

describe('orcidGetFunding grant_number filter (#114)', () => {
  const ORCID_ID = '0000-0003-4028-424X';
  const group = (putCode: number, ...grantNumbers: string[]) => ({
    putCode,
    grantNumbers,
    externalIds: grantNumbers.map((value) => ({ type: 'grant_number', value })),
    sources: [],
  });
  const record = [
    group(1),
    group(2, '1R43DK077393-01'),
    group(3, 'R43DK077393'),
    group(4, 'SFRH/BD/12345/2006', '1R43GM083380-01'),
  ];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['a whole part, in any letter case', '1r43dk077393', [2]],
    ['a padded value', ' 1R43DK077393-01\n', [2]],
    ['a part found only inside longer ones', 'R43DK077393', [3]],
    ['a prefix within a part', '1R43*', [2, 4]],
    ['parts split at separators', 'sfrh bd', [4]],
    ["the second of a group's numbers", '1R43GM083380', [4]],
    ['a run across two numbers of one group', '2006 1R43GM083380', []],
    ['no value', undefined, [1, 2, 3, 4]],
    ['an empty value', '', [1, 2, 3, 4]],
    ['a blank value', ' \t\n', [1, 2, 3, 4]],
  ])('returns the groups matching %s, in the order ORCID lists them', async (_, value, codes) => {
    mockGetFundings.mockResolvedValueOnce(record);

    const result = await runToolContract(orcidGetFunding, {
      orcid_id: ORCID_ID,
      grant_number: value,
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      fundingCount: number;
      totalCount: number;
      notice?: string;
      funding: { putCode: number }[];
    };
    expect(structured.funding.map((f) => f.putCode)).toEqual(codes);
    expect(structured).toMatchObject({
      fundingCount: codes.length,
      matchedCount: codes.length,
      totalCount: 4,
    });
    expect(structured.notice === undefined).toBe(codes.length > 0);
    const text = textOf(result);
    expect(text).toContain(
      `**Total Funding Records:** 4\n**Matched Funding Records:** ${codes.length}\n**Returned:** ${codes.length} (offset 0)\n**Truncated:** No\n`,
    );
    expect([...text.matchAll(/^\*\*Put-code:\*\* (\d+)$/gm)].map((m) => Number(m[1]))).toEqual(
      codes,
    );
  });

  it('names the value as sent and the total when nothing matches', async () => {
    mockGetFundings.mockResolvedValueOnce(record);

    const result = await runToolContract(orcidGetFunding, {
      orcid_id: ORCID_ID,
      grant_number: 'SFRH_BD*',
    });

    const notice =
      'No funding group on this record lists a grant number matching "SFRH_BD*" (totalCount 4). An award can be deposited without its number, so omit grant_number and page through every group before ruling it out.';
    expect(result.structuredContent).toMatchObject({ fundingCount: 0, funding: [], notice });
    expect(textOf(result).split('\n\n').at(-1)).toBe(`> ${notice.replace('BD*', 'BD\\*')}`);
  });

  it('pages the matches, not the record, and names both counts (#124)', async () => {
    mockGetFundings.mockResolvedValueOnce(record);

    const result = await runToolContract(orcidGetFunding, {
      orcid_id: ORCID_ID,
      grant_number: '1R43*',
      limit: 1,
      offset: 1,
    });

    expect(result.structuredContent).toMatchObject({
      fundingCount: 1,
      matchedCount: 2,
      totalCount: 4,
      offset: 1,
      truncated: false,
      funding: [{ putCode: 4 }],
    });
    expect(result.structuredContent).not.toHaveProperty('nextOffset');
    expect(result.structuredContent).not.toHaveProperty('notice');
  });

  it.each([undefined, '1R43DK077393'])(
    'keeps the no-funding notice for a record with none, with grant_number %j',
    async (grant_number) => {
      mockGetFundings.mockResolvedValueOnce([]);

      const result = await runToolContract(orcidGetFunding, { orcid_id: ORCID_ID, grant_number });

      expect(result.structuredContent).toMatchObject({
        fundingCount: 0,
        totalCount: 0,
        notice:
          'No funding records found. Funding reaches ORCID from the researcher or from member organizations, and most records carry none. Absence does not imply no funding.',
      });
    },
  );
});

describe('orcidGetFunding paging (#124)', () => {
  const ORCID_ID = '0000-0002-2534-0939';
  // 57 groups, as on the record the issue measured; odd put-codes carry an R01 number.
  const groups = Array.from({ length: 57 }, (_, i) => ({
    putCode: 100 + i,
    grantNumbers: [i % 2 ? `R01GM${100 + i}` : `K99HL${100 + i}`],
    externalIds: [],
    sources: [],
  }));
  const codes = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => 100 + from + i);

  type Page = {
    fundingCount: number;
    matchedCount: number;
    totalCount: number;
    offset: number;
    nextOffset?: number;
    truncated: boolean;
    notice?: string;
    funding: { putCode: number }[];
  };
  const call = async (input: Record<string, unknown>) => {
    const result = await runToolContract(orcidGetFunding, { orcid_id: ORCID_ID, ...input });
    expect(result.isError).toBeFalsy();
    return { page: result.structuredContent as Page, text: textOf(result) };
  };
  const putCodesIn = (text: string) =>
    [...text.matchAll(/^\*\*Put-code:\*\* (\d+)$/gm)].map((m) => Number(m[1]));

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetFundings.mockResolvedValue(groups);
  });

  it('returns the first 25 groups by default and says how many follow, on both surfaces', async () => {
    const { page, text } = await call({});

    expect(page).toMatchObject({
      fundingCount: 25,
      matchedCount: 57,
      totalCount: 57,
      offset: 0,
      nextOffset: 25,
      truncated: true,
    });
    expect(page.funding.map((f) => f.putCode)).toEqual(codes(0, 25));
    expect(page).not.toHaveProperty('notice');
    expect(text).toContain(
      [
        '**Total Funding Records:** 57',
        '**Matched Funding Records:** 57',
        '**Returned:** 25 (offset 0)',
        '**Truncated:** Yes',
        '**Next Offset:** 25',
        '',
      ].join('\n'),
    );
    expect(putCodesIn(text)).toEqual(codes(0, 25));
  });

  it('returns a middle page and a last page holding exactly what they say', async () => {
    const middle = await call({ offset: 25 });
    expect(middle.page).toMatchObject({
      fundingCount: 25,
      offset: 25,
      nextOffset: 50,
      truncated: true,
    });
    expect(putCodesIn(middle.text)).toEqual(codes(25, 50));

    const last = await call({ offset: 50 });
    expect(last.page).toMatchObject({
      fundingCount: 7,
      matchedCount: 57,
      offset: 50,
      truncated: false,
    });
    expect(last.page).not.toHaveProperty('nextOffset');
    expect(last.page.funding.map((f) => f.putCode)).toEqual(codes(50, 57));
    expect(last.text).toContain('**Returned:** 7 (offset 50)\n**Truncated:** No\n');
    expect(last.text).not.toContain('**Next Offset:**');
  });

  it.each([1, 25, 1000])(
    'walks every group once, in the order ORCID lists them, at limit %i',
    async (limit) => {
      const seen: number[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const { page, text } = await call({ limit, offset });
        expect(page.offset).toBe(offset);
        expect(page.fundingCount).toBe(page.funding.length);
        expect(page.fundingCount).toBe(Math.min(limit, 57 - offset));
        expect(page.truncated).toBe(page.nextOffset !== undefined);
        expect(text).toContain(`**Returned:** ${page.fundingCount} (offset ${offset})\n`);
        seen.push(...putCodesIn(text));
        offset = page.nextOffset;
      }
      expect(seen).toEqual(codes(0, 57));
    },
  );

  it.each([
    [
      { offset: 57 },
      'Offset 57 exceeds matchedCount (57). Reduce offset to page through the funding groups.',
      57,
    ],
    [
      { offset: 5000, limit: 1 },
      'Offset 5000 exceeds matchedCount (57). Reduce offset to page through the funding groups.',
      57,
    ],
    [
      { offset: 28, grant_number: 'R01GM*' },
      'Offset 28 exceeds matchedCount (28). Reduce offset to page through the funding groups.',
      28,
    ],
  ])(
    'returns an empty page naming the count for an offset past the end, %j',
    async (input, notice, matchedCount) => {
      const { page, text } = await call(input);

      expect(page).toMatchObject({
        fundingCount: 0,
        matchedCount,
        totalCount: 57,
        truncated: false,
        funding: [],
        notice,
      });
      expect(page).not.toHaveProperty('nextOffset');
      expect(text).toContain(`**Returned:** 0 (offset ${input.offset})\n**Truncated:** No`);
      expect(text.split('\n\n').at(-1)).toBe(`> ${notice}`);
    },
  );

  it('filters by grant_number before it pages', async () => {
    const { page, text } = await call({ grant_number: 'R01GM*', limit: 10, offset: 10 });

    expect(page).toMatchObject({
      fundingCount: 10,
      matchedCount: 28,
      totalCount: 57,
      offset: 10,
      nextOffset: 20,
      truncated: true,
    });
    const odd = codes(0, 57).filter((c) => c % 2 === 1);
    expect(page.funding.map((f) => f.putCode)).toEqual(odd.slice(10, 20));
    expect(text).toContain('**Total Funding Records:** 57\n**Matched Funding Records:** 28\n');
  });

  it('returns 1,000 groups for a larger limit and names both sizes', async () => {
    mockGetFundings.mockResolvedValue(
      Array.from({ length: 1001 }, (_, i) => ({
        putCode: i + 1,
        grantNumbers: [],
        externalIds: [],
        sources: [],
      })),
    );

    const { page, text } = await call({ limit: 10000 });

    expect(page).toMatchObject({ fundingCount: 1000, nextOffset: 1000, truncated: true });
    expect(page.notice).toBe('Requested limit 10000; effective cap 1000 funding groups.');
    expect(text).toContain(page.notice!);
  });
});
