/**
 * @fileoverview Tests for orcidGetWorks tool.
 * @module tests/tools/get-works.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  createMockContext,
  getEnrichment,
  type MockContextLogger,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidGetWorks } from '@/mcp-server/tools/definitions/get-works.tool.js';
import { normalizeWorks } from '@/services/orcid/normalizers.js';
import { DOI_VALUE_PATTERN } from '@/services/orcid/solr-query.js';

const mockGetWorks = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', async () => {
  const { served } = await import('../helpers/served-record.js');
  const normalizeOrcidId = (id: string) => id.replace(/^https?:\/\/orcid\.org\//, '').trim();
  return {
    getOrcidService: () => ({ getWorks: served(mockGetWorks, normalizeOrcidId) }),
    normalizeOrcidId,
  };
});

/** Every value a counter records: the counter's name, then the arguments of its `add`. */
const recordedCounts = vi.hoisted(() => vi.fn());
vi.mock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>()),
  createCounter: (name: string) => ({
    add: (...args: unknown[]) => recordedCounts(name, ...args),
  }),
}));

const sampleWorks = [
  {
    title: 'CRISPR-Cas9 Mechanism',
    workType: 'journal-article',
    publicationDate: '2012-08',
    journalTitle: 'Science',
    url: 'https://doi.org/10.1126/science.1225829',
    externalIds: [{ type: 'doi', value: '10.1126/science.1225829' }],
    sources: [{ name: 'Crossref', selfAsserted: false }],
  },
  {
    title: 'RNA Structure',
    workType: 'journal-article',
    publicationDate: '2014',
    journalTitle: 'Nature',
    externalIds: [
      { type: 'doi', value: '10.1038/nature12345' },
      { type: 'pmid', value: '24567890' },
    ],
    sources: [],
  },
];

/** Prolific record fixture (0000-0001-9161-999X returns 500+ works in production). */
const prolificWorks = Array.from({ length: 60 }, (_, i) => ({
  putCode: 1000 + i,
  title: `Work ${i}`,
  workType: 'journal-article',
  publicationDate: '2020',
  externalIds: [{ type: 'doi', value: `10.1/${i}` }],
  sources: [],
}));

describe('orcidGetWorks sources', () => {
  it('carries every source of the work group on both result surfaces', async () => {
    mockGetWorks.mockResolvedValueOnce([
      {
        putCode: 165310393,
        title: 'Grouped work',
        externalIds: [],
        sources: [
          { name: 'Scopus - Elsevier', assertionOriginName: 'David Ussery', selfAsserted: true },
          {
            name: "Oklahoma State University's Research Information Management System",
            selfAsserted: false,
          },
        ],
      },
      {
        putCode: 2,
        title: 'Researcher-entered, unnamed',
        externalIds: [],
        sources: [{ selfAsserted: true }],
      },
      { putCode: 3, title: 'No source recorded', externalIds: [], sources: [] },
    ]);

    const result = await runToolContract(orcidGetWorks, { orcid_id: '0000-0003-3632-5512' });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      works: {
        sources: { name?: string; assertionOriginName?: string; selfAsserted: boolean }[];
      }[];
    };
    expect(structured.works[0]?.sources).toEqual([
      { name: 'Scopus - Elsevier', assertionOriginName: 'David Ussery', selfAsserted: true },
      {
        name: "Oklahoma State University's Research Information Management System",
        selfAsserted: false,
      },
    ]);
    expect(structured.works[2]?.sources).toEqual([]);
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain(
      "**Sources:** David Ussery via Scopus - Elsevier (self-asserted); Oklahoma State University's Research Information Management System\n",
    );
    expect(text).toContain('**Sources:** (unnamed source) (self-asserted)\n');
    expect(text.match(/\*\*Sources:\*\*/g)).toHaveLength(2);
  });
});

describe('orcidGetWorks deposits (#111)', () => {
  const SCOPUS = {
    name: 'Scopus - Elsevier',
    assertionOriginName: 'David Ussery',
    selfAsserted: true,
  };
  const groupedWorks = [
    {
      putCode: 31,
      title: 'One source, two deposits',
      externalIds: [{ type: 'doi', value: '10.5555/twice' }],
      sources: [SCOPUS],
      deposits: [
        { putCode: 31, source: SCOPUS },
        { putCode: 29, source: SCOPUS },
      ],
    },
    {
      putCode: 41,
      title: 'A deposit with no recorded source',
      externalIds: [],
      sources: [{ name: 'Crossref', selfAsserted: false }],
      deposits: [
        { putCode: 41, source: { name: 'Crossref', selfAsserted: false } },
        { putCode: 40 },
      ],
    },
    {
      putCode: 51,
      title: 'One deposit',
      externalIds: [],
      sources: [{ name: 'Crossref', selfAsserted: false }],
    },
  ];

  it.each([true, false])(
    'lists every deposit of a grouped work, and nothing for a single one, with include_external_ids %s',
    async (include) => {
      mockGetWorks.mockResolvedValueOnce(groupedWorks);
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0003-3632-5512',
        include_external_ids: include,
      });

      expect(result.isError).toBeFalsy();
      const { works } = result.structuredContent as { works: Record<string, unknown>[] };
      expect(works.map((w) => w.putCode)).toEqual([31, 41, 51]);
      expect(works[0]?.deposits).toEqual([
        { putCode: 31, source: SCOPUS },
        { putCode: 29, source: SCOPUS },
      ]);
      expect(works[0]?.sources).toEqual([SCOPUS]);
      expect(works[1]?.deposits).toEqual([
        { putCode: 41, source: { name: 'Crossref', selfAsserted: false } },
        { putCode: 40 },
      ]);
      expect(works[2]).not.toHaveProperty('deposits');
      expect('externalIds' in works[0]!).toBe(include);

      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      expect(text).toContain(
        '**Deposits:** 31 from David Ussery via Scopus - Elsevier (self-asserted); 29 from David Ussery via Scopus - Elsevier (self-asserted)\n',
      );
      expect(text).toContain('**Deposits:** 41 from Crossref; 40\n');
      expect(text.match(/\*\*Deposits:\*\*/g)).toHaveLength(2);
    },
  );
});

describe('orcidGetWorks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns works list with counts, offset, and truncation flags', async () => {
    mockGetWorks.mockResolvedValueOnce(sampleWorks);

    const ctx = createMockContext({ errors: orcidGetWorks.errors });
    const input = orcidGetWorks.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetWorks.handler(input, ctx);

    expect(result.orcidId).toBe('0000-0002-1825-0097');
    expect(result.orcidUri).toBe('https://orcid.org/0000-0002-1825-0097');
    expect(result.workCount).toBe(2);
    expect(result.returnedCount).toBe(2);
    expect(result.offset).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.nextOffset).toBeUndefined();
    expect(result.works).toHaveLength(2);
    // Ordered newest first: RNA Structure (2014) precedes CRISPR-Cas9 Mechanism (2012-08).
    expect(result.works[0]!.title).toBe('RNA Structure');
    expect(result.works[0]!.externalIds?.[0]?.type).toBe('doi');
    expect(result.works[1]!.title).toBe('CRISPR-Cas9 Mechanism');
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('strips ORCID URI prefix', async () => {
    mockGetWorks.mockResolvedValueOnce(sampleWorks);

    const ctx = createMockContext({ errors: orcidGetWorks.errors });
    const input = orcidGetWorks.input.parse({
      orcid_id: 'https://orcid.org/0000-0002-1825-0097',
    });
    const result = await orcidGetWorks.handler(input, ctx);
    expect(result.orcidId).toBe('0000-0002-1825-0097');
  });

  it('slices a prolific record to the default limit and reports truncation', async () => {
    mockGetWorks.mockResolvedValueOnce(prolificWorks);

    const ctx = createMockContext({ errors: orcidGetWorks.errors });
    // 0000-0001-9161-999X is the real prolific record (500+ works in production).
    const input = orcidGetWorks.input.parse({ orcid_id: '0000-0001-9161-999X' });
    const result = await orcidGetWorks.handler(input, ctx);

    expect(result.workCount).toBe(60);
    expect(result.returnedCount).toBe(25); // default limit
    expect(result.offset).toBe(0);
    expect(result.truncated).toBe(true);
    expect(result.nextOffset).toBe(25);
    expect(result.works).toHaveLength(25);
    expect(result.works[0]!.title).toBe('Work 0');
    expect(result.works[24]!.title).toBe('Work 24');
  });

  it('pages the tail with offset and clears truncation on the final page', async () => {
    mockGetWorks.mockResolvedValueOnce(prolificWorks);

    const ctx = createMockContext({ errors: orcidGetWorks.errors });
    const input = orcidGetWorks.input.parse({ orcid_id: '0000-0001-9161-999X', offset: 50 });
    const result = await orcidGetWorks.handler(input, ctx);

    expect(result.workCount).toBe(60);
    expect(result.matchedCount).toBe(60);
    expect(result.returnedCount).toBe(10);
    expect(result.offset).toBe(50);
    expect(result.truncated).toBe(false);
    expect(result.nextOffset).toBeUndefined();
    expect(result.works[0]!.title).toBe('Work 50');
  });

  it('respects an explicit limit smaller than the record', async () => {
    mockGetWorks.mockResolvedValueOnce(sampleWorks);

    const ctx = createMockContext({ errors: orcidGetWorks.errors });
    const input = orcidGetWorks.input.parse({ orcid_id: '0000-0002-1825-0097', limit: 1 });
    const result = await orcidGetWorks.handler(input, ctx);

    expect(result.workCount).toBe(2);
    expect(result.returnedCount).toBe(1);
    expect(result.truncated).toBe(true);
    expect(result.nextOffset).toBe(1);
    expect(result.works).toHaveLength(1);
  });

  it('includes external identifiers by default', async () => {
    mockGetWorks.mockResolvedValueOnce(sampleWorks);

    const ctx = createMockContext({ errors: orcidGetWorks.errors });
    const input = orcidGetWorks.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetWorks.handler(input, ctx);

    expect(result.works[0]!.externalIds).toEqual([
      { type: 'doi', value: '10.1038/nature12345' },
      { type: 'pmid', value: '24567890' },
    ]);
    expect(result.works[1]!.externalIds).toEqual([
      { type: 'doi', value: '10.1126/science.1225829' },
    ]);
  });

  it('omits external identifiers when include_external_ids is false', async () => {
    mockGetWorks.mockResolvedValueOnce(sampleWorks);

    const ctx = createMockContext({ errors: orcidGetWorks.errors });
    const input = orcidGetWorks.input.parse({
      orcid_id: '0000-0002-1825-0097',
      include_external_ids: false,
    });
    const result = await orcidGetWorks.handler(input, ctx);

    expect(result.works[0]!.externalIds).toBeUndefined();
    expect(result.works[0]!.title).toBe('RNA Structure');
    expect(result.works[1]!.externalIds).toBeUndefined();
    expect(result.works[1]!.title).toBe('CRISPR-Cas9 Mechanism');
  });

  it('adds notice enrichment when works list is empty', async () => {
    mockGetWorks.mockResolvedValueOnce([]);

    const ctx = createMockContext({ errors: orcidGetWorks.errors });
    const input = orcidGetWorks.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetWorks.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(result.workCount).toBe(0);
    expect(result.returnedCount).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.works).toEqual([]);
    expect(enrichment.notice).toBe(
      'No works found. They may be set to private, or neither the researcher nor a member organization added any; absence does not mean no publications.',
    );
  });

  it('handles a sparse work entry (no title, no date)', async () => {
    mockGetWorks.mockResolvedValueOnce([{ externalIds: [], sources: [] }]);

    const ctx = createMockContext({ errors: orcidGetWorks.errors });
    const input = orcidGetWorks.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetWorks.handler(input, ctx);

    expect(result.workCount).toBe(1);
    expect(result.works[0]!.title).toBeUndefined();
    expect(result.works[0]!.externalIds).toEqual([]);
  });

  it('propagates non-404 service errors', async () => {
    mockGetWorks.mockRejectedValueOnce(new Error('Upstream timeout'));

    const ctx = createMockContext({ errors: orcidGetWorks.errors });
    const input = orcidGetWorks.input.parse({ orcid_id: '0000-0002-1825-0097' });
    await expect(orcidGetWorks.handler(input, ctx)).rejects.toThrow('Upstream timeout');
  });

  it('rejects malformed ORCID iD at input validation', () => {
    expect(() => orcidGetWorks.input.parse({ orcid_id: 'not-a-valid-orcid' })).toThrow();
    expect(() => orcidGetWorks.input.parse({ orcid_id: '' })).toThrow();
  });

  it('rejects a checksum-invalid ORCID iD before any upstream request', () => {
    // Well-shaped but the ISO 7064 check digit is wrong (correct digit is 1).
    expect(() => orcidGetWorks.input.parse({ orcid_id: '0000-0000-0000-0000' })).toThrow();
    expect(mockGetWorks).not.toHaveBeenCalled();
  });

  it('accepts bare and URI forms of a valid ORCID iD', () => {
    expect(() => orcidGetWorks.input.parse({ orcid_id: '0000-0002-1825-0097' })).not.toThrow();
    expect(() =>
      orcidGetWorks.input.parse({ orcid_id: 'https://orcid.org/0000-0002-1825-0097' }),
    ).not.toThrow();
  });

  it('fails with profile_not_found and the contract recovery hint on 404', async () => {
    mockGetWorks.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
    );

    // Checksum-valid but unregistered iD — passes local validation, 404s upstream.
    const result = await runToolContract(orcidGetWorks, { orcid_id: '0000-0000-0000-0001' });
    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; data: { reason: string; recovery: { hint: string } } };
    };
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data.reason).toBe('profile_not_found');
    expect(error.data.recovery.hint).toContain('orcid_search_researchers');
  });

  it('formats works with counts, truncation, and external IDs', () => {
    const output = orcidGetWorks.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      workCount: 60,
      matchedCount: 40,
      returnedCount: 2,
      offset: 0,
      nextOffset: 2,
      truncated: true,
      typeCounts: [{ workType: 'journal-article', count: 40 }],
      works: sampleWorks,
    });

    const blocks = orcidGetWorks.format!(output);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.type).toBe('text');
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('0000-0002-1825-0097');
    expect(text).toContain('https://orcid.org/0000-0002-1825-0097');
    expect(text).toContain('CRISPR-Cas9 Mechanism');
    expect(text).toContain('journal-article');
    expect(text).toContain('doi:10.1126/science.1225829');
    expect(text).toContain('**Total Works:** 60');
    expect(text).toContain('**Matched Works:** 40');
    expect(text).toContain('**Returned:** 2 (offset 0)');
    expect(text).toContain('**Truncated:** Yes');
    expect(text).toContain('**Next Offset:** 2\n**By Type:** journal-article 40');
  });

  it('formats empty works list', () => {
    const output = orcidGetWorks.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      workCount: 0,
      matchedCount: 0,
      returnedCount: 0,
      offset: 0,
      truncated: false,
      typeCounts: [],
      works: [],
    });

    const blocks = orcidGetWorks.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('**Total Works:** 0');
    expect(text).toContain('**Truncated:** No');
    expect(text).not.toContain('**By Type:**');
  });

  describe('unfiltered responses', () => {
    const textOf = (result: { content: { type: string; text?: string }[] }) =>
      result.content.map((block) => block.text ?? '').join('');

    it('returns a small page byte-identical on both surfaces, matchedCount equal to workCount', async () => {
      mockGetWorks.mockResolvedValueOnce(sampleWorks);

      const result = await runToolContract(orcidGetWorks, { orcid_id: '0000-0002-1825-0097' });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toStrictEqual({
        orcidId: '0000-0002-1825-0097',
        orcidUri: 'https://orcid.org/0000-0002-1825-0097',
        workCount: 2,
        matchedCount: 2,
        returnedCount: 2,
        offset: 0,
        truncated: false,
        typeCounts: [{ workType: 'journal-article', count: 2 }],
        works: [sampleWorks[1], sampleWorks[0]],
      });
      expect(textOf(result)).toMatchInlineSnapshot(`
        "## Works for ORCID 0000-0002-1825-0097
        **URI:** https://orcid.org/0000-0002-1825-0097
        **Total Works:** 2
        **Matched Works:** 2
        **Returned:** 2 (offset 0)
        **Truncated:** No
        **By Type:** journal-article 2

        ### RNA Structure
        **Type:** journal-article
        **Date:** 2014
        **Journal:** Nature
        **IDs:** doi:10.1038/nature12345, pmid:24567890

        ### CRISPR-Cas9 Mechanism
        **Type:** journal-article
        **Date:** 2012-08
        **Journal:** Science
        **URL:** https://doi.org/10.1126/science.1225829
        **IDs:** doi:10.1126/science.1225829
        **Sources:** Crossref
        "
      `);
    });

    it('keeps the default page of a prolific record, its counts, and its continuation', async () => {
      mockGetWorks.mockResolvedValueOnce(prolificWorks);

      const result = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0001-9161-999X',
        include_external_ids: false,
      });
      const structured = result.structuredContent as {
        returnedCount: number;
        nextOffset?: number;
        truncated: boolean;
        works: { externalIds?: unknown }[];
      };

      expect(structured.returnedCount).toBe(25);
      expect(structured.nextOffset).toBe(25);
      expect(structured.truncated).toBe(true);
      expect(structured.works.every((w) => w.externalIds === undefined)).toBe(true);
      expect(result.structuredContent).not.toHaveProperty('notice');
      expect(textOf(result)).toContain('**Returned:** 25 (offset 0)\n**Truncated:** Yes\n');
    });

    it.each([60, 75])(
      'returns an empty page with a past-end notice for offset %i at or past matchedCount',
      async (offset) => {
        mockGetWorks.mockResolvedValueOnce(prolificWorks);

        const result = await runToolContract(orcidGetWorks, {
          orcid_id: '0000-0001-9161-999X',
          offset,
        });

        const notice = `Offset ${offset} exceeds matchedCount (60). Reduce offset to page through the works.`;
        expect(result.structuredContent).toMatchObject({
          workCount: 60,
          matchedCount: 60,
          returnedCount: 0,
          offset,
          truncated: false,
          works: [],
          notice,
        });
        expect(result.structuredContent).not.toHaveProperty('nextOffset');
        expect(textOf(result)).toContain(`> ${notice}`);
      },
    );

    it('keeps the empty-record notice, not a past-end notice, past the end of an empty record', async () => {
      mockGetWorks.mockResolvedValueOnce([]);

      const result = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0001-9161-999X',
        offset: 10,
      });

      expect(result.structuredContent).toMatchObject({
        workCount: 0,
        matchedCount: 0,
        notice:
          'No works found. They may be set to private, or neither the researcher nor a member organization added any; absence does not mean no publications.',
      });
    });
  });

  describe('page size (#79)', () => {
    const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    const textOf = (result: { content: { type: string; text?: string }[] }) =>
      result.content.map((block) => block.text ?? '').join('');

    /** Works sized like the live record's heaviest summaries (~1 KB structured each). */
    const heavyWorks = Array.from({ length: 1200 }, (_, i) => ({
      putCode: 200_000_000 + i,
      title: `Heavy work ${i} ${'é'.repeat(300)}`,
      workType: 'journal-article',
      publicationDate: '2021-03-04',
      journalTitle: 'Proceedings of the National Academy of Sciences of the United States',
      url: `https://doi.org/10.1073/pnas.${i}`,
      externalIds: [
        {
          type: 'doi',
          value: `10.1073/pnas.${i}`,
          url: `https://doi.org/10.1073/pnas.${i}`,
          relationship: 'self',
        },
        { type: 'pmid', value: `${30_000_000 + i}`, relationship: 'self' },
      ],
      sources: [
        { name: 'Scopus - Elsevier', assertionOriginName: 'Jennifer Doudna', selfAsserted: true },
        { name: 'Crossref', selfAsserted: false },
      ],
    }));

    type Page = {
      workCount: number;
      matchedCount: number;
      returnedCount: number;
      offset: number;
      nextOffset?: number;
      truncated: boolean;
      works: { putCode?: number; workType?: string; publicationDate?: string }[];
      notice?: string;
      appliedFilters?: unknown;
    };

    async function page(input: Record<string, unknown>, works: unknown[] = heavyWorks) {
      mockGetWorks.mockResolvedValueOnce(works);
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0001-9161-999X',
        ...input,
      });
      expect(result.isError).toBeFalsy();
      return { result, structured: result.structuredContent as Page };
    }

    it('returns limit 1,000 works of 1,200 whatever their size, and continues at 1,000', async () => {
      const { result, structured } = await page({ limit: 1000 });

      // Far past the 64,000 bytes the page used to stop at.
      expect(bytesOf(result.structuredContent)).toBeGreaterThan(500_000);
      expect(structured).toMatchObject({
        workCount: 1200,
        matchedCount: 1200,
        returnedCount: 1000,
        nextOffset: 1000,
        truncated: true,
      });
      expect(structured.works.map((w) => w.putCode)).toEqual(
        heavyWorks.slice(0, 1000).map((w) => w.putCode),
      );
      expect(structured).not.toHaveProperty('notice');
      const text = textOf(result);
      expect(text).toContain(
        '**Returned:** 1000 (offset 0)\n**Truncated:** Yes\n**Next Offset:** 1000',
      );
      expect(text.match(/^### Heavy work /gm)).toHaveLength(1000);
    });

    it('pages from offset 0 to the end in full pages, yielding every work exactly once and in order', async () => {
      const seen: number[] = [];
      const sizes: number[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const { structured } = await page({ limit: 500, offset });
        expect(structured.offset).toBe(offset);
        seen.push(...structured.works.map((w) => w.putCode!));
        sizes.push(structured.returnedCount);
        if (structured.nextOffset === undefined) expect(structured.truncated).toBe(false);
        offset = structured.nextOffset;
      }

      expect(seen).toEqual(heavyWorks.map((w) => w.putCode));
      expect(sizes).toEqual([500, 500, 200]);
    });

    it('returns an oversized record inside a full page instead of ending the page at it', async () => {
      const oversized = {
        putCode: 99,
        title: 'y'.repeat(70_000),
        publicationDate: '2021-03-04',
        externalIds: [],
        sources: [],
      };
      const works = [...heavyWorks.slice(0, 2), oversized, ...heavyWorks.slice(2, 4)];

      const { structured } = await page({ limit: 1000 }, works);

      expect(structured.works.map((w) => w.putCode)).toEqual(works.map((w) => w.putCode));
      expect(structured.truncated).toBe(false);
      expect(structured).not.toHaveProperty('nextOffset');
      expect(structured).not.toHaveProperty('notice');
    });

    it.each([1001, 10000])(
      'clamps limit %i to 1,000 works with a notice naming both sizes on both surfaces',
      async (limit) => {
        const { result, structured } = await page({ limit });

        const notice = `Requested limit ${limit}; effective cap 1000 works.`;
        expect(structured).toMatchObject({ returnedCount: 1000, nextOffset: 1000, notice });
        expect(textOf(result)).toContain(`> ${notice}`);
      },
    );

    it('rejects a limit above the hard input maximum', () => {
      expect(() =>
        orcidGetWorks.input.parse({ orcid_id: '0000-0001-9161-999X', limit: 10001 }),
      ).toThrow();
      expect(() =>
        orcidGetWorks.input.parse({ orcid_id: '0000-0001-9161-999X', limit: 1000 }),
      ).not.toThrow();
    });
  });

  describe('work type and publication year filters (#81)', () => {
    const textOf = (result: { content: { type: string; text?: string }[] }) =>
      result.content.map((block) => block.text ?? '').join('');

    const TYPES = ['journal-article', 'preprint', 'data-set', 'software', 'book-chapter'];
    const DATES = [
      '2019',
      '2020',
      '2020-06',
      '2021-03-04',
      '2022',
      '2022-12-31',
      '2023',
      undefined,
    ];
    /** 40 works: every type crossed with every date form, undated ones included, in upstream order. */
    const mixedWorks = Array.from({ length: 40 }, (_, i) => {
      const date = DATES[i % DATES.length];
      return {
        putCode: 500 + i,
        title: `Mixed ${i}`,
        workType: TYPES[i % TYPES.length],
        ...(date && { publicationDate: date }),
        externalIds: [],
        sources: [],
      };
    });
    const yearOf = (w: { publicationDate?: string }) =>
      w.publicationDate ? Number(w.publicationDate.slice(0, 4)) : undefined;
    /** Independent expected newest-first order over DATES (`2023` > `2022-12-31` > `2022` > `2021-03-04` > `2020-06` > `2020` > `2019` > undated), ties by input order. */
    const DATE_RANK = new Map<string | undefined, number>([
      ['2023', 0],
      ['2022-12-31', 1],
      ['2022', 2],
      ['2021-03-04', 3],
      ['2020-06', 4],
      ['2020', 5],
      ['2019', 6],
      [undefined, 7],
    ]);
    const newestFirst = <T extends { publicationDate?: string }>(items: readonly T[]) =>
      items.toSorted(
        (a, b) => DATE_RANK.get(a.publicationDate)! - DATE_RANK.get(b.publicationDate)!,
      );

    type Page = {
      workCount: number;
      matchedCount: number;
      returnedCount: number;
      offset: number;
      nextOffset?: number;
      truncated: boolean;
      works: { putCode: number; workType?: string; publicationDate?: string }[];
      notice?: string;
      appliedFilters?: { workTypes?: string[]; yearFrom?: number; yearTo?: number };
    };

    async function page(input: Record<string, unknown>, works: unknown[] = mixedWorks) {
      mockGetWorks.mockResolvedValueOnce(works);
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0001-9161-999X',
        ...input,
      });
      expect(result.isError).toBeFalsy();
      return { result, structured: result.structuredContent as Page };
    }

    it('keeps only the requested work types, counts them, and pages each match once newest first', async () => {
      const wanted = newestFirst(
        mixedWorks.filter((w) => w.workType === 'journal-article' || w.workType === 'preprint'),
      );
      const seen: number[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const { structured } = await page({
          work_types: ['journal-article', 'preprint'],
          limit: 7,
          offset,
        });
        expect(structured.workCount).toBe(40);
        expect(structured.matchedCount).toBe(wanted.length);
        expect(
          structured.works.every((w) => ['journal-article', 'preprint'].includes(w.workType!)),
        ).toBe(true);
        expect(structured.truncated).toBe(structured.nextOffset !== undefined);
        seen.push(...structured.works.map((w) => w.putCode));
        offset = structured.nextOffset;
      }
      expect(seen).toEqual(wanted.map((w) => w.putCode));
    });

    it('echoes the applied type filter on both surfaces and keeps undated works under it', async () => {
      const { result, structured } = await page({ work_types: ['software'] });

      expect(structured.appliedFilters).toEqual({ workTypes: ['software'] });
      expect(structured.works.some((w) => w.publicationDate === undefined)).toBe(true);
      expect(structured).not.toHaveProperty('notice');
      expect(textOf(result)).toContain('**Filters:** work_types: software');
    });

    it('keeps works dated 2020–2022 in YYYY, YYYY-MM, or YYYY-MM-DD form and counts the undated it drops', async () => {
      const { result, structured } = await page({ year_from: 2020, year_to: 2022, limit: 100 });

      const wanted = newestFirst(
        mixedWorks.filter((w) => {
          const year = yearOf(w);
          return year !== undefined && year >= 2020 && year <= 2022;
        }),
      );
      expect(structured.matchedCount).toBe(wanted.length);
      expect(structured.works.map((w) => w.putCode)).toEqual(wanted.map((w) => w.putCode));
      expect(new Set(structured.works.map((w) => w.publicationDate))).toEqual(
        new Set(['2020', '2020-06', '2021-03-04', '2022', '2022-12-31']),
      );
      expect(structured.appliedFilters).toEqual({ yearFrom: 2020, yearTo: 2022 });
      const notice = '5 works without a publication date were left out by the year filter.';
      expect(structured.notice).toBe(notice);
      const text = textOf(result);
      expect(text).toContain(`> ${notice}`);
      expect(text).toContain('**Filters:** year_from: 2020; year_to: 2022');
      expect(text).toContain(`**Matched Works:** ${wanted.length}`);
    });

    it('applies an open-ended year bound and ANDs it with the type filter', async () => {
      const { structured } = await page({ work_types: ['data-set'], year_from: 2022 });

      const wanted = newestFirst(
        mixedWorks.filter((w) => w.workType === 'data-set' && (yearOf(w) ?? 0) >= 2022),
      );
      expect(structured.works.map((w) => w.putCode)).toEqual(wanted.map((w) => w.putCode));
      expect(structured.appliedFilters).toEqual({ workTypes: ['data-set'], yearFrom: 2022 });
    });

    it('treats work_types: [] as no type filter: no echo, matchedCount equals workCount', async () => {
      const { structured } = await page({ work_types: [], limit: 100 });

      expect(structured.matchedCount).toBe(40);
      expect(structured.returnedCount).toBe(40);
      expect(structured).not.toHaveProperty('appliedFilters');
      expect(structured).not.toHaveProperty('notice');
    });

    it('returns zero works and a notice naming the filters and workCount when nothing matches', async () => {
      const { result, structured } = await page({
        work_types: ['patent', 'software'],
        year_from: 1990,
        year_to: 1995,
      });

      expect(structured).toMatchObject({
        workCount: 40,
        matchedCount: 0,
        returnedCount: 0,
        truncated: false,
        works: [],
      });
      expect(structured).not.toHaveProperty('nextOffset');
      // Only the undated works the type filter would keep are counted: one undated software work.
      const notice =
        "1 work without a publication date was left out by the year filter. No works match the filters (work_types: patent, software; year_from: 1990; year_to: 1995) among the record's 40 works. Drop or widen a filter.";
      expect(structured.notice).toBe(notice);
      expect(textOf(result)).toContain(`> ${notice}`);
    });

    it('composes the clamp, filter, and past-end notices in that order into one notice', async () => {
      const { structured } = await page({ year_from: 2023, limit: 1001, offset: 9 });

      expect(structured.matchedCount).toBe(5);
      expect(structured.notice).toBe(
        'Requested limit 1001; effective cap 1000 works. 5 works without a publication date were left out by the year filter. Offset 9 exceeds matchedCount (5). Reduce offset to page through the works.',
      );
    });

    it.each<[Record<string, unknown>, string]>([
      [{ work_types: ['dataset'] }, 'journal-article'],
      [{ year_from: 2023, year_to: 2020 }, 'year_from'],
      [{ year_from: 2020.5 }, 'year_from'],
    ])('rejects %j before any upstream request', async (input, mentioned) => {
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0001-9161-999X',
        ...input,
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(mentioned);
      expect(mockGetWorks).not.toHaveBeenCalled();
    });

    it('accepts differently cased work_types via framework option repair', async () => {
      const { structured } = await page({ work_types: ['Journal-Article' as never] });
      expect(structured.appliedFilters?.workTypes).toEqual(['journal-article']);
      expect(structured.matchedCount).toBeGreaterThan(0);
    });

    it('advertises the 58 ORCID work types as the work_types vocabulary', () => {
      const schema = z.toJSONSchema(orcidGetWorks.input) as unknown as {
        properties: { work_types: { items: { enum: string[] } } };
      };
      const vocabulary = schema.properties.work_types.items.enum;
      expect(vocabulary).toHaveLength(58);
      expect(vocabulary).toEqual(
        expect.arrayContaining(['data-set', 'journal-article', 'undefined']),
      );
      expect(vocabulary).not.toContain('dataset');
    });
  });

  describe('DOI filter (#91)', () => {
    const textOf = (result: { content: { type: string; text?: string }[] }) =>
      result.content.map((block) => block.text ?? '').join('');

    const rawRecord = {
      group: [
        {
          'work-summary': [
            {
              'put-code': 101,
              title: { title: { value: 'Mixed-case JBC review' } },
              type: 'journal-article',
              'publication-date': { year: { value: '2020' } },
              'external-ids': {
                'external-id': [
                  {
                    'external-id-type': 'doi',
                    'external-id-value': '10.1074/jbc.REV120.007034',
                    'external-id-normalized': {
                      value: '10.1074/jbc.rev120.007034',
                      transient: true,
                    },
                    'external-id-relationship': 'self',
                  },
                ],
              },
            },
          ],
        },
        {
          'work-summary': [
            {
              'put-code': 102,
              title: { title: { value: 'URL-prefixed deposit without normalized block' } },
              type: 'preprint',
              'publication-date': { year: { value: '2021' } },
              'external-ids': {
                'external-id': [
                  {
                    'external-id-type': 'doi',
                    'external-id-value': 'https://www.doi.org/10.26502/anu.2644-2833050',
                    'external-id-relationship': 'self',
                  },
                ],
              },
            },
          ],
        },
        {
          'work-summary': [
            {
              'put-code': 103,
              title: { title: { value: 'doi:-prefixed and second DOI on one work' } },
              type: 'journal-article',
              'external-ids': {
                'external-id': [
                  {
                    'external-id-type': 'doi',
                    'external-id-value': 'doi:10.5555/ALPHA.1',
                  },
                  {
                    'external-id-type': 'doi',
                    'external-id-value': '10.5555/BETA.2',
                    'external-id-relationship': 'version-of',
                  },
                ],
              },
            },
          ],
        },
        {
          'external-ids': {
            'external-id': [
              {
                'external-id-type': 'doi',
                'external-id-value': '10.9000/GROUP-ONLY',
                'external-id-normalized': { value: '10.9000/group-only', transient: true },
                'external-id-relationship': 'self',
              },
            ],
          },
          'work-summary': [
            {
              'put-code': 165310276,
              title: { title: { value: 'Book chapter with part-of DOI' } },
              type: 'book-chapter',
              'publication-date': { year: { value: '2018' } },
              'external-ids': {
                'external-id': [
                  {
                    'external-id-type': 'doi',
                    'external-id-value': '10.1007/978-3-319-71135-5_7',
                    'external-id-normalized': {
                      value: '10.1007/978-3-319-71135-5_7',
                      transient: true,
                    },
                    'external-id-relationship': 'part-of',
                  },
                ],
              },
            },
          ],
        },
        {
          'work-summary': [
            {
              'put-code': 105,
              title: { title: { value: 'Undated unrelated work' } },
              type: 'journal-article',
              'external-ids': {
                'external-id': [{ 'external-id-type': 'pmid', 'external-id-value': '12345678' }],
              },
            },
          ],
        },
      ],
    };

    const normalizedWorks = normalizeWorks(rawRecord, '0000-0001-9161-999X');

    type DoiPage = {
      workCount: number;
      matchedCount: number;
      returnedCount: number;
      offset: number;
      nextOffset?: number;
      truncated: boolean;
      works: Array<{ putCode?: number; externalIds?: unknown[]; normalizedDois?: unknown }>;
      appliedFilters?: {
        dois?: string[];
        workTypes?: string[];
        yearFrom?: number;
        yearTo?: number;
      };
      unmatchedDois?: string[];
      notice?: string;
    };

    async function callWorks(
      input: Record<string, unknown>,
      works: unknown[] = normalizedWorks,
    ): Promise<{ result: Awaited<ReturnType<typeof runToolContract>>; structured: DoiPage }> {
      mockGetWorks.mockResolvedValueOnce(works);
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0001-9161-999X',
        ...input,
      });
      expect(result.isError).toBeFalsy();
      return { result, structured: result.structuredContent as DoiPage };
    }

    it('matches mixed-case, URL-prefixed, doi:-prefixed, group-level, and part-of DOIs once each newest first and strips normalizedDois', async () => {
      const { result, structured } = await callWorks({
        dois: [
          'https://doi.org/10.1074/JBC.REV120.007034',
          'http://dx.doi.org/10.26502/ANU.2644-2833050',
          'DOI: 10.5555/alpha.1',
          '10.5555/beta.2',
          'doi:10.1007/978-3-319-71135-5_7',
          '10.9000/GROUP-ONLY',
        ],
      });

      expect(structured.workCount).toBe(5);
      expect(structured.matchedCount).toBe(4);
      // 102 (2021) > 101 (2020) > 165310276 (2018) > 103 (undated).
      expect(structured.works.map((w) => w.putCode)).toEqual([102, 101, 165310276, 103]);
      expect(structured.works.every((w) => !('normalizedDois' in w))).toBe(true);
      expect(structured).not.toHaveProperty('unmatchedDois');
      expect(structured.appliedFilters).toEqual({
        dois: [
          '10.1074/jbc.rev120.007034',
          '10.26502/anu.2644-2833050',
          '10.5555/alpha.1',
          '10.5555/beta.2',
          '10.1007/978-3-319-71135-5_7',
          '10.9000/group-only',
        ],
      });
      const text = textOf(result);
      expect(text).toContain('**Filters:** dois: 10.1074/jbc.rev120.007034');
      expect(text).not.toContain('**Unmatched DOIs:**');
      expect(text).not.toContain('normalizedDois');
    });

    it('deduplicates requested DOIs in first-occurrence order in appliedFilters and unmatchedDois on both surfaces', async () => {
      const { result, structured } = await callWorks({
        dois: [
          'https://doi.org/10.9999/MISSING-A',
          'doi:10.1074/jbc.REV120.007034',
          '10.9999/missing-a',
          'http://dx.doi.org/10.9999/Missing-B',
          'DOI:10.1074/JBC.REV120.007034',
        ],
      });

      expect(structured.works.map((w) => w.putCode)).toEqual([101]);
      expect(structured.appliedFilters).toEqual({
        dois: ['10.9999/missing-a', '10.1074/jbc.rev120.007034', '10.9999/missing-b'],
      });
      expect(structured.unmatchedDois).toEqual(['10.9999/missing-a', '10.9999/missing-b']);
      const text = textOf(result);
      expect(text).toContain(
        '**Filters:** dois: 10.9999/missing-a, 10.1074/jbc.rev120.007034, 10.9999/missing-b',
      );
      expect(text).toContain('**Unmatched DOIs:** 10.9999/missing-a, 10.9999/missing-b');
    });

    it('round-trips a deposited www DOI with its spelling intact on both surfaces (#102)', async () => {
      const { result, structured } = await callWorks({
        dois: ['HTTPS://WWW.DOI.ORG/10.26502/ANU.2644-2833050', '10.26502/anu.2644-2833050'],
      });

      expect(structured.appliedFilters).toEqual({ dois: ['10.26502/anu.2644-2833050'] });
      expect(structured.works.map((work) => work.putCode)).toEqual([102]);
      expect(structured.works[0]?.externalIds).toEqual([
        {
          type: 'doi',
          value: 'https://www.doi.org/10.26502/anu.2644-2833050',
          relationship: 'self',
        },
      ]);
      const text = textOf(result);
      expect(text).toContain('https://www.doi.org/10.26502/anu.2644-2833050');
      expect(text).toContain('**Filters:** dois: 10.26502/anu.2644-2833050');
    });

    describe('escaped DOI punctuation (#121)', () => {
      const SICI = '10.1002/(SICI)1097-4644(20000201)76:2<194::AID-JCB4>3.0.CO;2-U';
      const TEA = '10.1002/1098-2736(200102)38:2<137::AID-TEA1001>3.0.CO;2-U';
      const doiWork = (putCode: number, value: string, normalized?: string) => ({
        'work-summary': [
          {
            'put-code': putCode,
            title: { title: { value: `Work ${putCode}` } },
            type: 'journal-article',
            'external-ids': {
              'external-id': [
                {
                  'external-id-type': 'doi',
                  'external-id-value': value,
                  ...(normalized && {
                    'external-id-normalized': { value: normalized, transient: true },
                  }),
                  'external-id-relationship': 'self',
                },
              ],
            },
          },
        ],
      });
      // Each deposit as a live record holds it, with ORCID's normalized value as ORCID sends it.
      const escapedWorks = normalizeWorks(
        {
          group: [
            doiWork(
              35770906,
              '10.1002/(SICI)1097-4644(20000201)76:2&lt;194::AID-JCB4&gt;3.0.CO;2-U',
              SICI.toLowerCase(),
            ),
            doiWork(
              56462798,
              '10.1002/1098-2736(200102)38:2%3C137::AID-TEA1001%3E3.0.CO;2-U',
              '10.1002/1098-2736(200102)38:2%3c137::aid-tea1001%3e3.0.co;2-u',
            ),
            doiWork(56462689, '10.1177%2F002248718303400302'),
            doiWork(10064584, '10.1207/s15327051hci2001&amp;2_7', '10.1207/s15327051hci2001'),
          ],
        },
        '0000-0001-9161-999X',
      );

      it.each<[string, string, number]>([
        ['the registered DOI', SICI, 35770906],
        [
          'a percent-encoded doi.org URL',
          'https://doi.org/10.1002/(SICI)1097-4644(20000201)76:2%3C194::AID-JCB4%3E3.0.CO;2-U',
          35770906,
        ],
        [
          'an escaped spelling',
          '10.1002/(SICI)1097-4644(20000201)76:2&amp;lt;194::AID-JCB4&gt;3.0.CO;2-U',
          35770906,
        ],
        ['a DOI deposited percent-encoded', TEA, 56462798],
        ['a DOI deposited with an escaped prefix slash', '10.1177/002248718303400302', 56462689],
        ['a DOI typed with an escaped prefix slash', '10.1177%2F002248718303400302', 56462689],
        [
          'a DOI whose normalized value ORCID cut at its ampersand',
          '10.1207/s15327051hci2001&2_7',
          10064584,
        ],
      ])('matches %s', async (_label, doi, putCode) => {
        const { structured } = await callWorks({ dois: [doi] }, escapedWorks);
        expect(structured.matchedCount).toBe(1);
        expect(structured.works.map((w) => w.putCode)).toEqual([putCode]);
        expect(structured).not.toHaveProperty('unmatchedDois');
      });

      it('returns each DOI decoded on both surfaces, and matches it when it is passed back', async () => {
        const { result, structured } = await callWorks({}, escapedWorks);
        const values = structured.works.map(
          (w) => (w.externalIds as { value: string }[] | undefined)?.[0]?.value,
        );
        expect(values).toEqual([
          SICI,
          TEA,
          '10.1177/002248718303400302',
          '10.1207/s15327051hci2001&2_7',
        ]);
        const text = textOf(result);
        for (const value of values) expect(text).toContain(`doi:${value}`);
        expect(text).not.toMatch(/&lt;|&amp;|%3C|%2F/i);

        const again = await callWorks({ dois: values as string[] }, escapedWorks);
        expect(again.structured.matchedCount).toBe(4);
        expect(again.structured).not.toHaveProperty('unmatchedDois');
      });

      it('echoes an escaped request decoded and lists it unmatched decoded', async () => {
        const { result, structured } = await callWorks(
          { dois: ['10.9999/A%3Cb%3E', '10.1000/a%20b'] },
          escapedWorks,
        );
        expect(structured.appliedFilters).toEqual({ dois: ['10.9999/a<b>', '10.1000/a%20b'] });
        expect(structured.unmatchedDois).toEqual(['10.9999/a<b>', '10.1000/a%20b']);
        expect(textOf(result)).toContain('**Unmatched DOIs:** 10.9999/a<b>, 10.1000/a%20b');
      });
    });

    it('matches DOIs via the externalIds fallback when normalizedDois is absent on a work', async () => {
      const worksWithoutNormalized = [
        {
          putCode: 201,
          title: 'Fallback DOI normalization',
          workType: 'journal-article',
          externalIds: [
            { type: 'pmid', value: '12345678' },
            { type: 'doi', value: 'https://www.doi.org/10.5555/FALLBACK.1', relationship: 'self' },
            { type: 'doi', value: 'doi:10.5555/FALLBACK.2', relationship: 'part-of' },
          ],
          sources: [],
        },
      ];

      const { structured } = await callWorks(
        { dois: ['10.5555/fallback.1', '10.5555/missing'] },
        worksWithoutNormalized,
      );

      expect(structured.matchedCount).toBe(1);
      expect(structured.works.map((w) => w.putCode)).toEqual([201]);
      expect(structured.unmatchedDois).toEqual(['10.5555/missing']);
    });

    it('matches DOIs before include_external_ids: false strips externalIds', async () => {
      const { structured } = await callWorks({
        dois: ['https://doi.org/10.1074/JBC.REV120.007034'],
        include_external_ids: false,
      });

      expect(structured.matchedCount).toBe(1);
      expect(structured.works.map((w) => w.putCode)).toEqual([101]);
      expect(structured.works[0]).not.toHaveProperty('externalIds');
      expect(structured.works[0]).not.toHaveProperty('normalizedDois');
    });

    it('evaluates unmatchedDois record-wide, independent of work_types and year bounds, and counts only DOI+type-kept undated works', async () => {
      const { result, structured } = await callWorks({
        dois: [
          '10.1074/jbc.rev120.007034', // journal-article, 2020 (filtered out by year_from: 2021)
          '10.26502/anu.2644-2833050', // preprint, 2021 (filtered out by work_types: ['journal-article'])
          '10.5555/alpha.1', // journal-article, undated (counted as the 1 undated work dropped by year_from)
          '10.9999/absent', // absent from entire record
        ],
        work_types: ['journal-article'],
        year_from: 2021,
      });

      expect(structured.workCount).toBe(5);
      expect(structured.matchedCount).toBe(0);
      expect(structured.works).toEqual([]);
      // Only 10.9999/absent is absent from the record; the other three DOIs exist on the record.
      expect(structured.unmatchedDois).toEqual(['10.9999/absent']);
      // Put-code 105 is also an undated journal-article, but it did not match `dois`, so undated is 1.
      const expectedNotice =
        "1 work without a publication date was left out by the year filter. No works match the filters (dois: 4 distinct DOIs; work_types: journal-article; year_from: 2021) among the record's 5 works. Drop or widen a filter.";
      expect(structured.notice).toBe(expectedNotice);
      const text = textOf(result);
      expect(text).toContain('**Unmatched DOIs:** 10.9999/absent');
      expect(text).toContain(`> ${expectedNotice}`);
      // The filter echo still names each DOI the notice only counts.
      expect(text).toContain(
        '**Filters:** dois: 10.1074/jbc.rev120.007034, 10.26502/anu.2644-2833050, 10.5555/alpha.1, 10.9999/absent; work_types: journal-article; year_from: 2021',
      );
    });

    it('counts distinct DOIs in the no-match notice, whatever their number of spellings (#113)', async () => {
      const { structured } = await callWorks(
        { dois: ['10.9999/ABSENT', 'doi:10.9999/absent', 'https://doi.org/10.9999/Absent'] },
        normalizedWorks.slice(0, 1),
      );

      expect(structured.notice).toBe(
        "No works match the filters (dois: 1 distinct DOI) among the record's 1 work. Drop or widen a filter.",
      );
      expect(structured.appliedFilters).toEqual({ dois: ['10.9999/absent'] });
    });

    it('treats dois: [] as no DOI filter (no appliedFilters.dois, no unmatchedDois)', async () => {
      const { result, structured } = await callWorks({ dois: [] });

      expect(structured.matchedCount).toBe(5);
      expect(structured).not.toHaveProperty('appliedFilters');
      expect(structured).not.toHaveProperty('unmatchedDois');
      expect(textOf(result)).not.toContain('**Unmatched DOIs:**');
    });

    it('reports all requested DOIs in unmatchedDois on an empty record while keeping the empty-record notice', async () => {
      const { result, structured } = await callWorks(
        { dois: ['https://doi.org/10.1/A', 'doi:10.1/B'] },
        [],
      );

      expect(structured.workCount).toBe(0);
      expect(structured.matchedCount).toBe(0);
      expect(structured.appliedFilters).toEqual({ dois: ['10.1/a', '10.1/b'] });
      expect(structured.unmatchedDois).toEqual(['10.1/a', '10.1/b']);
      expect(structured.notice).toBe(
        'No works found. They may be set to private, or neither the researcher nor a member organization added any; absence does not mean no publications.',
      );
      const text = textOf(result);
      expect(text).toContain('**Unmatched DOIs:** 10.1/a, 10.1/b');
      expect(text).toContain('> No works found.');
    });

    it('pages DOI-filtered matches with limit, offset, nextOffset, truncated, and past-end notice', async () => {
      const { structured: page1 } = await callWorks({
        dois: ['10.1074/jbc.rev120.007034', '10.26502/anu.2644-2833050', '10.5555/alpha.1'],
        limit: 2,
        offset: 0,
      });
      expect(page1).toMatchObject({
        workCount: 5,
        matchedCount: 3,
        returnedCount: 2,
        offset: 0,
        nextOffset: 2,
        truncated: true,
      });
      expect(page1.works.map((w) => w.putCode)).toEqual([102, 101]);

      const { structured: page2 } = await callWorks({
        dois: ['10.1074/jbc.rev120.007034', '10.26502/anu.2644-2833050', '10.5555/alpha.1'],
        limit: 2,
        offset: 2,
      });
      expect(page2).toMatchObject({
        matchedCount: 3,
        returnedCount: 1,
        offset: 2,
        truncated: false,
      });
      expect(page2).not.toHaveProperty('nextOffset');
      expect(page2.works.map((w) => w.putCode)).toEqual([103]);

      const { structured: pastEnd } = await callWorks({
        dois: ['10.1074/jbc.rev120.007034'],
        offset: 5,
      });
      expect(pastEnd.notice).toBe(
        'Offset 5 exceeds matchedCount (1). Reduce offset to page through the works.',
      );
    });

    it.each<[string, string[]]>([
      ['empty string', ['']],
      ['whitespace-only', ['   ']],
      ['URL prefix only', ['https://doi.org/']],
      ['doi: prefix only', ['doi:']],
      ['missing slash suffix', ['10.123']],
      ['embedded whitespace', ['10.1/x OR y']],
      ['more than 1,000 items', Array.from({ length: 1001 }, (_, i) => `10.1/${i}`)],
      ['more than 1,000 copies of one DOI', Array(1001).fill('10.1/same')],
    ])('rejects invalid dois (%s) before any upstream call', async (_label, dois) => {
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0001-9161-999X',
        dois,
      });
      expect(result.isError).toBe(true);
      expect(mockGetWorks).not.toHaveBeenCalled();
    });

    it('advertises a flag-free linear items.pattern', () => {
      expect(DOI_VALUE_PATTERN.flags).toBe('');
      const schema = z.toJSONSchema(orcidGetWorks.input) as unknown as {
        properties: { dois: { items: { pattern: string } } };
      };
      expect(schema.properties.dois.items.pattern).toBe(DOI_VALUE_PATTERN.source);
    });

    describe('a list past 100 entries (#113)', () => {
      /** The `dois` property `tools/list` advertises for a definition. */
      function advertisedDois(definition: typeof orcidGetWorks) {
        const schema = z.toJSONSchema(definition.input, { io: 'input' }) as unknown as {
          properties: { dois: { description: string; maxItems: number } };
        };
        return schema.properties.dois;
      }

      const absent = (count: number) =>
        Array.from({ length: count }, (_, i) => `10.9999/absent-${i}`);

      it('answers 101 copies of one DOI as that DOI', async () => {
        const { structured } = await callWorks({
          dois: Array(101).fill('10.1074/JBC.REV120.007034'),
        });

        expect(structured.matchedCount).toBe(1);
        expect(structured.works.map((w) => w.putCode)).toEqual([101]);
        expect(structured.appliedFilters).toEqual({ dois: ['10.1074/jbc.rev120.007034'] });
        expect(structured).not.toHaveProperty('unmatchedDois');
      });

      it.each([101, 1000])(
        'checks all of %i distinct DOIs when only the last matches',
        async (n) => {
          const missing = absent(n - 1);
          const { result, structured } = await callWorks({ dois: [...missing, '10.5555/alpha.1'] });

          expect(mockGetWorks).toHaveBeenCalledTimes(1);
          expect(structured.works.map((w) => w.putCode)).toEqual([103]);
          expect(structured.unmatchedDois).toEqual(missing);
          expect(structured.appliedFilters?.dois).toEqual([...missing, '10.5555/alpha.1']);
          const text = textOf(result);
          expect(text).toContain(`**Filters:** dois: ${missing.join(', ')}, 10.5555/alpha.1`);
          expect(text).toContain(`**Unmatched DOIs:** ${missing.join(', ')}`);
        },
      );

      it('names the bound when 1,001 entries break it, and advertises it', async () => {
        const result = await runToolContract(orcidGetWorks, {
          orcid_id: '0000-0001-9161-999X',
          dois: absent(1001),
        });

        expect(textOf(result)).toContain('Filter by at most 1,000 DOIs per call.');
        expect(advertisedDois(orcidGetWorks).maxItems).toBe(1000);
        expect(advertisedDois(orcidGetWorks).description).toContain('at most 1,000');
      });

      it('names only the bound for an over-long list of malformed entries', async () => {
        const result = await runToolContract(orcidGetWorks, {
          orcid_id: '0000-0001-9161-999X',
          dois: Array(1001).fill('nope'),
        });

        expect(textOf(result)).toContain('Filter by at most 1,000 DOIs per call.');
        expect(textOf(result)).not.toContain('dois.0');
      });

      it.each([
        [101, 1],
        [100, 0],
      ])(
        '%i entries write the log line and count %i time(s), with no DOI in either',
        async (entries, times) => {
          mockGetWorks.mockResolvedValueOnce(normalizedWorks);
          const ctx = createMockContext({ errors: orcidGetWorks.errors });
          const input = orcidGetWorks.input.parse({
            orcid_id: '0000-0001-9161-999X',
            dois: Array(entries).fill('10.9999/absent'),
          });
          await orcidGetWorks.handler(input, ctx);

          const lines = (ctx.log as MockContextLogger).calls.filter((call) =>
            call.msg.includes('dois list over 100 entries'),
          );
          expect(lines).toHaveLength(times);
          expect(JSON.stringify(lines)).not.toContain('10.9999');
          expect(recordedCounts.mock.calls).toEqual(
            Array(times).fill([
              'orcid.extended_limit.calls',
              1,
              { 'mcp.tool.name': 'orcid_get_works' },
            ]),
          );
        },
      );

      describe('under ORCID_CLAMP_LIMITS', () => {
        /** The tool and config modules as a process started with `value` loads them. */
        async function start(value: string) {
          vi.stubEnv('ORCID_CLAMP_LIMITS', value);
          vi.resetModules();
          const config = await import('@/config/server-config.js');
          const works = await import('@/mcp-server/tools/definitions/get-works.tool.js');
          return { getServerConfig: config.getServerConfig, tool: works.orcidGetWorks };
        }

        const call = (tool: typeof orcidGetWorks, dois: string[]) =>
          runToolContract(tool, { orcid_id: '0000-0001-9161-999X', dois });

        afterEach(() => {
          vi.unstubAllEnvs();
          vi.resetModules();
        });

        it('false accepts 100 entries and rejects more before any request, naming 100', async () => {
          const { tool } = await start('false');
          mockGetWorks.mockResolvedValueOnce(normalizedWorks);

          expect((await call(tool, absent(100))).isError).toBeFalsy();
          expect(mockGetWorks).toHaveBeenCalledTimes(1);

          for (const count of [101, 1001]) {
            const result = await call(tool, absent(count));
            expect(result.isError).toBe(true);
            expect(textOf(result)).toContain('Filter by at most 100 DOIs per call.');
            expect(textOf(result)).not.toContain('1,000');
          }
          expect(mockGetWorks).toHaveBeenCalledTimes(1);

          const malformed = await call(tool, [...absent(100), 'nope']);
          expect(textOf(malformed)).toContain('Filter by at most 100 DOIs per call.');
          expect(textOf(malformed)).not.toContain('dois.100');
        });

        it.each([
          ['false', 100, 'at most 100'],
          ['true', 1000, 'at most 1,000'],
        ])('%s advertises %i once the config is loaded', async (value, max, words) => {
          const { getServerConfig, tool } = await start(value);
          getServerConfig();

          expect(advertisedDois(tool).maxItems).toBe(max);
          expect(advertisedDois(tool).description).toContain(`(${words} entries)`);
        });

        it('is not read while the module loads or its schema is built', async () => {
          const { getServerConfig, tool } = await start('neither');

          expect(advertisedDois(tool).maxItems).toBe(1000);
          expect(() => getServerConfig()).toThrow('ORCID_CLAMP_LIMITS');
        });
      });
    });
  });

  it('formats untitled work as (untitled)', () => {
    const output = orcidGetWorks.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      workCount: 1,
      matchedCount: 1,
      returnedCount: 1,
      offset: 0,
      truncated: false,
      typeCounts: [{ count: 1 }],
      works: [{ externalIds: [], sources: [] }],
    });

    const blocks = orcidGetWorks.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('(untitled)');
    expect(text).toContain('**By Type:** (unspecified) 1');
  });

  describe('translatedTitle (#150)', () => {
    it('renders translatedTitle right under the title on both surfaces with and without language and folds line breaks', async () => {
      mockGetWorks.mockResolvedValueOnce([
        {
          putCode: 25058551,
          title: 'Dispositivos de posicionamento de precisão',
          translatedTitle: {
            value: 'Precision positioning\nsystem and devices',
            language: 'pt\n## Forged',
          },
          publicationDate: '2013',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 25058552,
          title: 'Titre français',
          translatedTitle: { value: 'English title without language' },
          publicationDate: '2012',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 25058553,
          title: 'No translation',
          publicationDate: '2011',
          externalIds: [],
          sources: [],
        },
      ]);

      const result = await runToolContract(orcidGetWorks, { orcid_id: '0000-0003-2859-2151' });
      expect(result.isError).toBeFalsy();

      const { works } = result.structuredContent as {
        works: Array<{ translatedTitle?: { value: string; language?: string } }>;
      };
      expect(works[0]?.translatedTitle).toStrictEqual({
        value: 'Precision positioning\nsystem and devices',
        language: 'pt\n## Forged',
      });
      expect(works[1]?.translatedTitle).toStrictEqual({ value: 'English title without language' });
      expect(works[2]).not.toHaveProperty('translatedTitle');

      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      expect(text).toContain(
        '### Dispositivos de posicionamento de precisão\n**Translated Title:** Precision positioning system and devices (pt ## Forged)\n**Put-code:** 25058551',
      );
      expect(text).toContain(
        '### Titre français\n**Translated Title:** English title without language\n**Put-code:** 25058552',
      );
      expect(text.match(/\*\*Translated Title:\*\*/g)).toHaveLength(2);
      expect(text).not.toMatch(/^## Forged/m);
    });
  });

  describe('newest-first ordering (#151)', () => {
    it('sorts out-of-order works newest first across partial-date boundaries, undated last, preserving ties, before limit: 1', async () => {
      const unsorted = [
        {
          putCode: 1,
          title: 'Undated A',
          workType: 'journal-article',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 2,
          title: '2024 year',
          workType: 'journal-article',
          publicationDate: '2024',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 3,
          title: '2024-05 tie A',
          workType: 'preprint',
          publicationDate: '2024-05',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 4,
          title: '2024-05-01',
          workType: 'journal-article',
          publicationDate: '2024-05-01',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 5,
          title: '2024-05 tie B',
          workType: 'preprint',
          publicationDate: '2024-05',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 6,
          title: '2024-04-30',
          workType: 'preprint',
          publicationDate: '2024-04-30',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 7,
          title: '2024-01-01',
          workType: 'journal-article',
          publicationDate: '2024-01-01',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 8,
          title: '2024-01',
          workType: 'journal-article',
          publicationDate: '2024-01',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 9,
          title: '2023-12-31',
          workType: 'journal-article',
          publicationDate: '2023-12-31',
          externalIds: [],
          sources: [],
        },
        {
          putCode: 10,
          title: 'Undated B',
          workType: 'journal-article',
          externalIds: [],
          sources: [],
        },
      ];

      mockGetWorks.mockResolvedValueOnce(unsorted);
      const all = await runToolContract(orcidGetWorks, { orcid_id: '0000-0003-3632-5512' });
      expect(
        (all.structuredContent as { works: { putCode: number }[] }).works.map((w) => w.putCode),
      ).toEqual([4, 3, 5, 6, 7, 8, 2, 9, 1, 10]);

      mockGetWorks.mockResolvedValueOnce(unsorted);
      const latest = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0003-3632-5512',
        limit: 1,
      });
      expect(
        (latest.structuredContent as { works: { putCode: number }[] }).works.map((w) => w.putCode),
      ).toEqual([4]);

      mockGetWorks.mockResolvedValueOnce(unsorted);
      const latestPreprint = await runToolContract(orcidGetWorks, {
        orcid_id: '0000-0003-3632-5512',
        work_types: ['preprint'],
        limit: 1,
      });
      expect(
        (latestPreprint.structuredContent as { works: { putCode: number }[] }).works.map(
          (w) => w.putCode,
        ),
      ).toEqual([3]);
    });

    it('advertises newest-first ordering and partial-date/undated limits in tool and output descriptions', () => {
      expect(orcidGetWorks.description).toContain('newest first by publicationDate');
      expect(orcidGetWorks.description).toContain('limit: 1');
      const outputSchema = z.toJSONSchema(orcidGetWorks.output) as unknown as {
        properties: { works: { description: string } };
      };
      expect(outputSchema.properties.works.description).toContain(
        'newest first by publicationDate',
      );
      expect(outputSchema.properties.works.description).toContain('undated works last');
    });
  });

  describe('lastModifiedDate and modified_since (#161)', () => {
    const ID = '0000-0002-6975-5255';
    const textOf = (result: { content: { type: string; text?: string }[] }) =>
      result.content.map((block) => block.text ?? '').join('');

    const datedWorks = [
      {
        putCode: 10,
        title: 'Boundary work (exact cutoff)',
        workType: 'journal-article',
        publicationDate: '2020',
        lastModifiedDate: '2026-12-25T00:00:00.000Z',
        externalIds: [{ type: 'doi', value: '10.1000/exact' }],
        sources: [],
      },
      {
        putCode: 11,
        title: '1ms before cutoff',
        workType: 'journal-article',
        publicationDate: '2025',
        lastModifiedDate: '2026-12-24T23:59:59.999Z',
        externalIds: [{ type: 'doi', value: '10.1000/before' }],
        sources: [],
      },
      {
        putCode: 12,
        title: 'Undated recent work',
        workType: 'preprint',
        lastModifiedDate: '2026-12-27T08:16:43.309Z',
        externalIds: [{ type: 'doi', value: '10.1000/undated-recent' }],
        sources: [],
      },
      {
        putCode: 13,
        title: 'Fractional timestamp work',
        workType: 'other',
        publicationDate: '2019',
        lastModifiedDate: '2026-12-28T19:21:33.500Z',
        externalIds: [{ type: 'doi', value: '10.1000/frac' }],
        sources: [],
      },
      {
        putCode: 14,
        title: 'Leap day work',
        workType: 'software',
        publicationDate: '2024-02-29',
        lastModifiedDate: '2024-02-29T12:00:00.000Z',
        externalIds: [],
        sources: [],
      },
      {
        putCode: 15,
        title: 'No lastModifiedDate',
        workType: 'journal-article',
        publicationDate: '2026',
        externalIds: [],
        sources: [],
      },
    ];

    it('renders **Last Modified:** right after **Date:** when present and omits it when absent', async () => {
      mockGetWorks.mockResolvedValueOnce([datedWorks[0], datedWorks[2], datedWorks[5]]);

      const result = await runToolContract(orcidGetWorks, { orcid_id: ID });
      expect(result.isError).toBeFalsy();

      const text = textOf(result);
      expect(text).toContain('**Date:** 2020\n**Last Modified:** 2026-12-25T00:00:00.000Z\n');
      expect(text).toContain(
        '### Undated recent work\n**Put-code:** 12\n**Type:** preprint\n**Last Modified:** 2026-12-27T08:16:43.309Z\n',
      );
      expect(text.match(/\*\*Last Modified:\*\*/g)).toHaveLength(2);
    });

    it('filters inclusively on YYYY-MM-DD (as T00:00:00.000Z), preserves newest-first publicationDate sort, echoes filter, and counts missing lastModifiedDate', async () => {
      mockGetWorks.mockResolvedValueOnce(datedWorks);

      const result = await runToolContract(orcidGetWorks, {
        orcid_id: ID,
        modified_since: '2026-12-25',
      });
      expect(result.isError).toBeFalsy();

      const structured = result.structuredContent as {
        workCount: number;
        matchedCount: number;
        typeCounts: Array<{ workType?: string; count: number }>;
        works: Array<{ putCode: number; lastModifiedDate?: string }>;
        appliedFilters?: { modifiedSince?: string };
        notice?: string;
      };
      expect(structured.workCount).toBe(6);
      expect(structured.matchedCount).toBe(3);
      // Publication-date order: 2020 (10) > 2019 (13) > undated (12); 11 (1ms before) excluded.
      expect(structured.works.map((w) => w.putCode)).toEqual([10, 13, 12]);
      expect(structured.typeCounts).toStrictEqual([
        { workType: 'journal-article', count: 1 },
        { workType: 'other', count: 1 },
        { workType: 'preprint', count: 1 },
      ]);
      expect(structured.appliedFilters).toStrictEqual({ modifiedSince: '2026-12-25' });
      expect(structured.notice).toBe(
        '1 work without a last-modified date was left out by the modified_since filter.',
      );

      const text = textOf(result);
      expect(text).toContain('**Filters:** modified_since: 2026-12-25');
      expect(text).toContain(
        '> 1 work without a last-modified date was left out by the modified_since filter.',
      );
    });

    it.each([
      ['2026-12-28T19:21:33.5Z', [13]],
      ['2026-12-28T19:21:33.50Z', [13]],
      ['2026-12-28T19:21:33.500Z', [13]],
      ['2026-12-28T19:21:33.501Z', []],
      ['2026-12-28T19:21:33Z', [13]],
      ['2024-02-29', [11, 14, 10, 13, 12]],
    ])(
      'handles fractional digits, exact boundaries, and leap day for %s',
      async (cutoff, expected) => {
        mockGetWorks.mockResolvedValueOnce(datedWorks);

        const result = await runToolContract(orcidGetWorks, {
          orcid_id: ID,
          modified_since: cutoff,
        });
        expect(result.isError).toBeFalsy();
        const structured = result.structuredContent as {
          works: Array<{ putCode: number }>;
          appliedFilters?: { modifiedSince?: string };
        };
        expect(structured.works.map((w) => w.putCode)).toEqual(expected);
        expect(structured.appliedFilters?.modifiedSince).toBe(cutoff);
      },
    );

    it('treats empty string as unset and trims outer whitespace via framework pre-validation', async () => {
      mockGetWorks.mockResolvedValueOnce(datedWorks);
      const blank = await runToolContract(orcidGetWorks, {
        orcid_id: ID,
        modified_since: '',
      });
      expect(blank.isError).toBeFalsy();
      expect(blank.structuredContent).toMatchObject({ matchedCount: 6 });
      expect(blank.structuredContent).not.toHaveProperty('appliedFilters');

      mockGetWorks.mockResolvedValueOnce(datedWorks);
      const padded = await runToolContract(orcidGetWorks, {
        orcid_id: ID,
        modified_since: '  2026-12-25  ',
      });
      expect(padded.isError).toBeFalsy();
      expect(padded.structuredContent).toMatchObject({
        matchedCount: 3,
        appliedFilters: { modifiedSince: '2026-12-25' },
      });
    });

    it.each(['2026-02-30', '2026-03-01T24:00:00Z'])(
      'reports a single calendar error for %s',
      async (modified_since) => {
        const input = { orcid_id: ID, modified_since };
        const parsed = orcidGetWorks.input.safeParse(input);
        expect(parsed.error?.issues).toMatchObject([{ path: ['modified_since'], code: 'custom' }]);
        const result = await runToolContract(orcidGetWorks, input);
        expect(textOf(result)).toContain('real calendar date');
        expect(textOf(result)).not.toContain('must be a UTC date');
        expect(mockGetWorks).not.toHaveBeenCalled();
      },
    );

    it.each(['not-a-date', '2026-03-01T00:00:00+02:00'])(
      'reports a single format error for %s',
      async (modified_since) => {
        const input = { orcid_id: ID, modified_since };
        const parsed = orcidGetWorks.input.safeParse(input);
        expect(parsed.error?.issues).toMatchObject([
          { path: ['modified_since'], code: 'invalid_format' },
        ]);
        const result = await runToolContract(orcidGetWorks, input);
        expect(textOf(result)).toContain('must be a UTC date');
        expect(textOf(result)).not.toContain('real calendar date');
        expect(mockGetWorks).not.toHaveBeenCalled();
      },
    );

    it.each([
      '2026-02-30',
      '2025-02-29',
      '1900-02-29',
      '2026-13-01',
      '2026-00-10',
      '2026-04-31',
      '2026-12-25T24:00:00Z',
      '2026-12-25T23:59:60Z',
      '2026-12-25T12:00:00+02:00',
      '2026-12-25T12:00:00-05:00',
      '2026-12-25T12:00:00',
      '2026-12-25t12:00:00z',
      '2026-12-28T19:21:33.062123Z',
      '   ',
      'not-a-date',
    ])('rejects invalid modified_since %j before any upstream call', async (bad) => {
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: ID,
        modified_since: bad,
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('modified_since');
      expect(mockGetWorks).not.toHaveBeenCalled();
    });

    it('evaluates definite filter mismatches before missing-date counters so undated and missingLastModified are order-independent', async () => {
      const compositeWorks = [
        // Definite mismatch on modified_since AND undated -> must NOT inflate undated!
        {
          putCode: 1,
          title: 'Old undated',
          workType: 'journal-article',
          lastModifiedDate: '2020-01-01T00:00:00.000Z',
          externalIds: [{ type: 'doi', value: '10.1000/a' }],
          sources: [],
        },
        // Definite mismatch on year_from AND missing lastModifiedDate -> must NOT inflate missingLastModified!
        {
          putCode: 2,
          title: 'Too-old pub without lastModifiedDate',
          workType: 'journal-article',
          publicationDate: '2018',
          externalIds: [{ type: 'doi', value: '10.1000/b' }],
          sources: [],
        },
        // Definite mismatch on work_types AND missing lastModifiedDate -> must NOT inflate missingLastModified!
        {
          putCode: 3,
          title: 'Wrong type without lastModifiedDate',
          workType: 'preprint',
          publicationDate: '2025',
          externalIds: [{ type: 'doi', value: '10.1000/c' }],
          sources: [],
        },
        // Definite mismatch on dois AND missing lastModifiedDate -> must NOT inflate missingLastModified!
        {
          putCode: 4,
          title: 'Wrong DOI without lastModifiedDate',
          workType: 'journal-article',
          publicationDate: '2025',
          externalIds: [{ type: 'doi', value: '10.1000/other' }],
          sources: [],
        },
        // Passes dois, work_types, modified_since, missing publicationDate -> counts toward undated (1)
        {
          putCode: 5,
          title: 'Recent undated matching type & DOI',
          workType: 'journal-article',
          lastModifiedDate: '2026-12-27T00:00:00.000Z',
          externalIds: [{ type: 'doi', value: '10.1000/d' }],
          sources: [],
        },
        // Passes dois, work_types, year_from, missing lastModifiedDate -> counts toward missingLastModified (1)
        {
          putCode: 6,
          title: 'In-range year missing lastModifiedDate',
          workType: 'journal-article',
          publicationDate: '2025',
          externalIds: [{ type: 'doi', value: '10.1000/e' }],
          sources: [],
        },
        // Passes dois & work_types, missing BOTH publicationDate and lastModifiedDate -> counts toward both (2, 2)
        {
          putCode: 7,
          title: 'Missing both dates',
          workType: 'journal-article',
          externalIds: [{ type: 'doi', value: '10.1000/f' }],
          sources: [],
        },
        // Passes all four filters!
        {
          putCode: 8,
          title: 'Matches all filters',
          workType: 'journal-article',
          publicationDate: '2025',
          lastModifiedDate: '2026-12-26T00:00:00.000Z',
          externalIds: [{ type: 'doi', value: '10.1000/g' }],
          sources: [],
        },
      ];

      mockGetWorks.mockResolvedValueOnce(compositeWorks);
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: ID,
        dois: [
          '10.1000/a',
          '10.1000/b',
          '10.1000/c',
          '10.1000/d',
          '10.1000/e',
          '10.1000/f',
          '10.1000/g',
          '10.1000/absent',
        ],
        work_types: ['journal-article'],
        year_from: 2024,
        year_to: 2026,
        modified_since: '2026-12-25',
      });
      expect(result.isError).toBeFalsy();

      const structured = result.structuredContent as {
        matchedCount: number;
        works: Array<{ putCode: number }>;
        unmatchedDois?: string[];
        appliedFilters?: Record<string, unknown>;
        notice?: string;
      };
      expect(structured.matchedCount).toBe(1);
      expect(structured.works.map((w) => w.putCode)).toEqual([8]);
      // Only 10.1000/absent is record-wide missing; 10.1000/a..f exist even though filtered out.
      expect(structured.unmatchedDois).toEqual(['10.1000/absent']);
      expect(structured.notice).toBe(
        '2 works without a publication date were left out by the year filter. 2 works without a last-modified date were left out by the modified_since filter.',
      );
      expect(textOf(result)).toContain('modified_since: 2026-12-25');
    });

    it('includes modified_since in the no-match notice and advertises change-date semantics on lastModifiedDate (#123)', async () => {
      mockGetWorks.mockResolvedValueOnce([datedWorks[1]]);
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: ID,
        modified_since: '2026-12-29',
      });
      expect(result.isError).toBeFalsy();
      expect((result.structuredContent as { notice?: string }).notice).toBe(
        "No works match the filters (modified_since: 2026-12-29) among the record's 1 work. Drop or widen a filter.",
      );

      const outputSchema = z.toJSONSchema(orcidGetWorks.output) as unknown as {
        properties: {
          works: { items: { properties: { lastModifiedDate: { description: string } } } };
        };
      };
      const lmDesc = outputSchema.properties.works.items.properties.lastModifiedDate.description;
      expect(lmDesc).toContain('change date');
      expect(lmDesc).toContain('not a confirmation or publication date');

      const inputSchema = z.toJSONSchema(orcidGetWorks.input, { io: 'input' }) as unknown as {
        properties: { modified_since: { pattern: string } };
      };
      expect(inputSchema.properties.modified_since.pattern).toBe(
        '^\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?Z)?$',
      );
    });
  });

  describe('typeCounts (#162)', () => {
    const ID = '0000-0001-8781-9753';
    const textOf = (result: { content: { type: string; text?: string }[] }) =>
      result.content.map((block) => block.text ?? '').join('');

    const mixedTypes = [
      {
        putCode: 1,
        title: 'W1',
        workType: 'preprint',
        publicationDate: '2025',
        externalIds: [],
        sources: [],
      },
      {
        putCode: 2,
        title: 'W2',
        workType: 'preprint',
        publicationDate: '2024',
        externalIds: [],
        sources: [],
      },
      {
        putCode: 3,
        title: 'W3',
        workType: 'preprint',
        publicationDate: '2023',
        externalIds: [],
        sources: [],
      },
      {
        putCode: 4,
        title: 'W4',
        workType: 'other',
        publicationDate: '2025',
        externalIds: [],
        sources: [],
      },
      {
        putCode: 5,
        title: 'W5',
        workType: 'other',
        publicationDate: '2024',
        externalIds: [],
        sources: [],
      },
      {
        putCode: 6,
        title: 'W6',
        workType: 'conference-paper',
        publicationDate: '2025',
        externalIds: [],
        sources: [],
      },
      {
        putCode: 7,
        title: 'W7',
        workType: 'conference-paper',
        publicationDate: '2024',
        externalIds: [],
        sources: [],
      },
      {
        putCode: 8,
        title: 'W8',
        workType: 'undefined',
        publicationDate: '2025',
        externalIds: [],
        sources: [],
      },
      {
        putCode: 9,
        title: 'W9',
        workType: 'undefined',
        publicationDate: '2024',
        externalIds: [],
        sources: [],
      },
      { putCode: 10, title: 'W10', publicationDate: '2025', externalIds: [], sources: [] },
      { putCode: 11, title: 'W11', publicationDate: '2024', externalIds: [], sources: [] },
    ];

    const expectedCounts = [
      { workType: 'preprint', count: 3 },
      { workType: 'conference-paper', count: 2 },
      { workType: 'other', count: 2 },
      { workType: 'undefined', count: 2 },
      { count: 2 },
    ];

    it('breaks ties by ascending ASCII workType, keeps untyped distinct from literal "undefined" and last, and stays invariant across pages including limit: 1 and past-end offset', async () => {
      for (const pageArgs of [
        {},
        { limit: 1, offset: 0 },
        { limit: 1, offset: 4 },
        { limit: 5, offset: 50 },
      ]) {
        mockGetWorks.mockResolvedValueOnce(mixedTypes);
        const result = await runToolContract(orcidGetWorks, { orcid_id: ID, ...pageArgs });
        expect(result.isError).toBeFalsy();

        const structured = result.structuredContent as {
          matchedCount: number;
          typeCounts: Array<{ workType?: string; count: number }>;
          nextOffset?: number;
        };
        expect(structured.typeCounts).toStrictEqual(expectedCounts);
        expect(structured.typeCounts.at(-1)).not.toHaveProperty('workType');
        expect(structured.typeCounts.reduce((sum, e) => sum + e.count, 0)).toBe(
          structured.matchedCount,
        );

        const text = textOf(result);
        const expectedLine =
          '**By Type:** preprint 3, conference-paper 2, other 2, undefined 2, (unspecified) 2';
        if (structured.nextOffset != null) {
          expect(text).toContain(`**Next Offset:** ${structured.nextOffset}\n${expectedLine}`);
        } else {
          expect(text).toContain(`**Truncated:** No\n${expectedLine}`);
        }
      }
    });

    it('returns empty typeCounts and omits **By Type:** when matchedCount is 0', async () => {
      mockGetWorks.mockResolvedValueOnce(mixedTypes);
      const filteredEmpty = await runToolContract(orcidGetWorks, {
        orcid_id: ID,
        work_types: ['patent'],
      });
      expect(filteredEmpty.isError).toBeFalsy();
      expect((filteredEmpty.structuredContent as { typeCounts: unknown[] }).typeCounts).toEqual([]);
      expect(textOf(filteredEmpty)).not.toContain('**By Type:**');

      mockGetWorks.mockResolvedValueOnce([]);
      const recordEmpty = await runToolContract(orcidGetWorks, { orcid_id: ID });
      expect(recordEmpty.isError).toBeFalsy();
      expect((recordEmpty.structuredContent as { typeCounts: unknown[] }).typeCounts).toEqual([]);
      expect(textOf(recordEmpty)).not.toContain('**By Type:**');
    });

    it('flattens CR/LF newlines inside workType on content[] while keeping structuredContent verbatim', async () => {
      const forgedType = 'journal-article\r\n## Forged';
      mockGetWorks.mockResolvedValueOnce([
        {
          putCode: 99,
          title: 'Newline type work',
          workType: forgedType,
          publicationDate: '2025',
          externalIds: [],
          sources: [],
        },
      ]);

      const result = await runToolContract(orcidGetWorks, { orcid_id: ID });
      expect(result.isError).toBeFalsy();
      const structured = result.structuredContent as {
        typeCounts: Array<{ workType?: string; count: number }>;
        works: Array<{ workType?: string }>;
      };
      expect(structured.typeCounts).toStrictEqual([{ workType: forgedType, count: 1 }]);
      expect(structured.works[0]?.workType).toBe(forgedType);

      const text = textOf(result);
      expect(text).toContain('**By Type:** journal-article ## Forged 1');
      expect(text).toContain('**Type:** journal-article ## Forged');
      expect(text).not.toMatch(/^[ \t]*#+ Forged/m);
    });
  });

  describe('DOI trailing period and comma tolerance (#157)', () => {
    const ID = '0000-0001-9161-999X';

    it('matches clean and trailing-punctuation DOIs in both directions, deduplicates, and preserves deposited externalIds', async () => {
      mockGetWorks.mockResolvedValueOnce([
        {
          putCode: 1,
          title: 'Clean DOI work',
          workType: 'journal-article',
          publicationDate: '2012',
          externalIds: [{ type: 'doi', value: '10.1126/science.1225829', relationship: 'self' }],
          normalizedDois: ['10.1126/science.1225829'],
          sources: [],
        },
        {
          putCode: 2,
          title: 'Deposited trailing-period DOI work',
          workType: 'journal-article',
          publicationDate: '2014',
          externalIds: [
            { type: 'doi', value: '10.1371/journal.ppat.1004429.', relationship: 'self' },
          ],
          normalizedDois: ['10.1371/journal.ppat.1004429'],
          sources: [],
        },
        {
          putCode: 3,
          title: 'Legitimate trailing-period DOI work',
          workType: 'journal-article',
          publicationDate: '2020',
          externalIds: [{ type: 'doi', value: '10.1000/abc.', relationship: 'self' }],
          sources: [],
        },
      ]);

      const result = await runToolContract(orcidGetWorks, {
        orcid_id: ID,
        dois: [
          '10.1126/science.1225829.',
          '10.1126/science.1225829,',
          '10.1126/science.1225829.. ',
          '10.1371/journal.ppat.1004429',
          '10.1000/abc.',
          '10.9999/missing.,',
        ],
      });

      expect(result.isError).toBeFalsy();
      const structured = result.structuredContent as {
        matchedCount: number;
        appliedFilters?: { dois?: string[] };
        unmatchedDois?: string[];
        works: Array<{ putCode: number; externalIds: Array<{ value: string }> }>;
      };
      expect(structured.matchedCount).toBe(3);
      expect(structured.appliedFilters?.dois).toEqual([
        '10.1126/science.1225829',
        '10.1371/journal.ppat.1004429',
        '10.1000/abc',
        '10.9999/missing',
      ]);
      expect(structured.unmatchedDois).toEqual(['10.9999/missing']);
      // Deposited trailing periods on externalIds stay intact as deposited.
      const deposited = structured.works.find((w) => w.putCode === 2);
      expect(deposited?.externalIds[0]?.value).toBe('10.1371/journal.ppat.1004429.');
      const legitimateDot = structured.works.find((w) => w.putCode === 3);
      expect(legitimateDot?.externalIds[0]?.value).toBe('10.1000/abc.');
    });

    it.each([
      '10.1234/.',
      '10.1234/,',
      '10.1234/..',
      '10.1234/.,',
      'doi:10.1234/.',
      '10.1234%2F.',
      '10.1234/&#46;',
      '10.1234/&#44;',
      '10.1234/&#x2e;',
      '10.1234/&#x2c;',
      '10.1234/&period;',
      '10.1234/&#46;&#44;',
      '10.1234/&#46;.',
      '10.1234/&#32;',
      'doi:10.1234/&#46;',
      'https://doi.org/10.1234/&#44;',
      '10.1234%2F&#46;',
    ])('rejects dot/comma-only DOI suffix %j before calling ORCID', async (badDoi) => {
      const callsBefore = mockGetWorks.mock.calls.length;
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: ID,
        dois: [badDoi],
      });
      expect(result.isError).toBe(true);
      expect(mockGetWorks.mock.calls.length).toBe(callsBefore);
    });

    it.each([
      '10.1000/.1',
      '10.1000/a&lt;b&gt;c',
      '10.1000/a&amp;b',
      '10.1000/a&#46;1',
      '10.1000/&#46;1',
      '10.1000/abc&#46;',
      '10.1000/abc%2E',
      '10.1000/abc%2C',
    ])('still accepts valid DOI suffix %j', async (validDoi) => {
      mockGetWorks.mockResolvedValueOnce([]);
      const result = await runToolContract(orcidGetWorks, {
        orcid_id: ID,
        dois: [validDoi],
      });
      expect(result.isError).toBeFalsy();
    });
  });
});
