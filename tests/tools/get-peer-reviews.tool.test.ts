/**
 * @fileoverview Tests for orcidGetPeerReviews tool.
 * @module tests/tools/get-peer-reviews.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidGetPeerReviews } from '@/mcp-server/tools/definitions/get-peer-reviews.tool.js';
import { ISSN_PATTERN } from '@/services/orcid/solr-query.js';

const mockGetPeerReviews = vi.fn();
const mockGetPeerReviewDetail = vi.fn();
const mockGetPerson = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', async () => {
  const { served } = await import('../helpers/served-record.js');
  const normalizeOrcidId = (id: string) => id.replace(/^https?:\/\/orcid\.org\//, '').trim();
  return {
    getOrcidService: () => ({
      getPeerReviews: served(mockGetPeerReviews, normalizeOrcidId),
      getPeerReviewDetail: served(mockGetPeerReviewDetail, normalizeOrcidId),
      getPerson: served(mockGetPerson, normalizeOrcidId),
    }),
    normalizeOrcidId,
  };
});

const sampleReviews = [
  {
    putCode: 157557,
    reviewerRole: 'reviewer',
    reviewType: 'review',
    completionDate: '2021-03',
    conveningOrganization: {
      name: 'Science',
      city: 'Washington',
      country: 'US',
      disambiguatedId: 'https://ror.org/00abcd',
      disambiguationSource: 'ROR',
    },
    reviewUrl: 'https://publons.com/review/123',
    groupId: 'issn:0036-8075',
    groupIssn: '0036-8075',
    externalIds: [
      {
        type: 'doi',
        value: '10.3410/f.727825233.793536368',
        url: 'https://f1000.com/prime/727825233#eval793536368',
        relationship: 'self',
      },
    ],
    sources: [{ name: 'Web of Science Researcher Profile Sync', selfAsserted: false }],
  },
];

const textOf = (result: { content: { type: string; text?: string }[] }) =>
  result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');

describe('orcidGetPeerReviews', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns peer review records with all fields', async () => {
    mockGetPeerReviews.mockResolvedValueOnce(sampleReviews);

    const ctx = createMockContext({ errors: orcidGetPeerReviews.errors });
    const input = orcidGetPeerReviews.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetPeerReviews.handler(input, ctx);

    expect(result.orcidId).toBe('0000-0002-1825-0097');
    expect(result.orcidUri).toBe('https://orcid.org/0000-0002-1825-0097');
    expect(result.view).toBe('summary');
    expect(result.reviewCount).toBe(1);
    expect(result.totalCount).toBe(1);
    expect(result.matchedCount).toBe(1);
    expect(result.peerReviews).toHaveLength(1);
    const r = result.peerReviews[0];
    assert(r);
    expect(r.putCode).toBe(157557);
    expect(r.reviewerRole).toBe('reviewer');
    expect(r.reviewType).toBe('review');
    expect(r.completionDate).toBe('2021-03');
    expect(r.conveningOrganization?.name).toBe('Science');
    expect(r.reviewUrl).toBe('https://publons.com/review/123');
    expect(r.groupId).toBe('issn:0036-8075');
    expect(r.groupIssn).toBe('0036-8075');
    expect(r.externalIds).toEqual(sampleReviews[0]!.externalIds);
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('strips ORCID URI prefix', async () => {
    mockGetPeerReviews.mockResolvedValueOnce(sampleReviews);

    const ctx = createMockContext({ errors: orcidGetPeerReviews.errors });
    const input = orcidGetPeerReviews.input.parse({
      orcid_id: 'https://orcid.org/0000-0002-1825-0097',
    });
    const result = await orcidGetPeerReviews.handler(input, ctx);
    expect(result.orcidId).toBe('0000-0002-1825-0097');
  });

  it('adds notice enrichment when no peer reviews found', async () => {
    mockGetPeerReviews.mockResolvedValueOnce([]);

    const ctx = createMockContext({ errors: orcidGetPeerReviews.errors });
    const input = orcidGetPeerReviews.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetPeerReviews.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(result.reviewCount).toBe(0);
    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('No peer review records found');
  });

  it('handles sparse review with no optional fields', async () => {
    mockGetPeerReviews.mockResolvedValueOnce([{ externalIds: [], sources: [] }]);

    const ctx = createMockContext({ errors: orcidGetPeerReviews.errors });
    const input = orcidGetPeerReviews.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetPeerReviews.handler(input, ctx);

    const sparse = result.peerReviews[0];
    assert(sparse);
    expect(sparse.putCode).toBeUndefined();
    expect(sparse.reviewerRole).toBeUndefined();
    expect(sparse.conveningOrganization).toBeUndefined();
    expect(sparse.groupId).toBeUndefined();
    expect(sparse.groupIssn).toBeUndefined();
    expect(sparse.externalIds).toEqual([]);
  });

  it('propagates non-404 service errors', async () => {
    mockGetPeerReviews.mockRejectedValueOnce(new Error('Rate limited'));

    const ctx = createMockContext({ errors: orcidGetPeerReviews.errors });
    const input = orcidGetPeerReviews.input.parse({ orcid_id: '0000-0002-1825-0097' });
    await expect(orcidGetPeerReviews.handler(input, ctx)).rejects.toThrow('Rate limited');
  });

  it('rejects malformed ORCID iD at input validation', () => {
    expect(() => orcidGetPeerReviews.input.parse({ orcid_id: 'not-a-valid-orcid' })).toThrow();
    expect(() => orcidGetPeerReviews.input.parse({ orcid_id: '' })).toThrow();
  });

  it('accepts bare and URI forms of a valid ORCID iD', () => {
    expect(() =>
      orcidGetPeerReviews.input.parse({ orcid_id: '0000-0002-1825-0097' }),
    ).not.toThrow();
    expect(() =>
      orcidGetPeerReviews.input.parse({ orcid_id: 'https://orcid.org/0000-0002-1825-0097' }),
    ).not.toThrow();
  });

  it('fails with profile_not_found and the contract recovery hint on 404', async () => {
    mockGetPeerReviews.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
    );

    const result = await runToolContract(orcidGetPeerReviews, { orcid_id: '0000-0000-0000-0001' });
    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; data: { reason: string; recovery: { hint: string } } };
    };
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data.reason).toBe('profile_not_found');
    expect(error.data.recovery.hint).toContain('orcid_search_researchers');
  });

  it('formats peer reviews with all key fields', () => {
    const output = orcidGetPeerReviews.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      reviewCount: 1,
      totalCount: 1,
      matchedCount: 1,
      offset: 0,
      truncated: false,
      peerReviews: sampleReviews,
    });

    const blocks = orcidGetPeerReviews.format!(output);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.type).toBe('text');
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('0000-0002-1825-0097');
    expect(text).toContain('https://orcid.org/0000-0002-1825-0097');
    expect(text).toContain('**View:** summary');
    expect(text).toContain('**Put-code:** 157557');
    expect(text).toContain('**Group ID:** issn:0036-8075');
    expect(text).toContain(
      '**IDs:** doi:10.3410/f.727825233.793536368 (https://f1000.com/prime/727825233#eval793536368) [self]',
    );
    expect(text).toContain('Science');
    expect(text).toContain('reviewer');
    expect(text).toContain('review');
    expect(text).toContain('2021-03');
    expect(text).toContain('0036-8075');
    expect(text).toContain('https://publons.com/review/123');
    expect(text).toContain('**Total Reviews:** 1\n**Matched Reviews:** 1\n');
  });

  it('formats empty peer reviews', () => {
    const output = orcidGetPeerReviews.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      reviewCount: 0,
      totalCount: 0,
      matchedCount: 0,
      offset: 0,
      truncated: false,
      peerReviews: [],
    });

    const blocks = orcidGetPeerReviews.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('**Total Reviews:** 0\n**Matched Reviews:** 0\n');
  });

  describe('review headings', () => {
    /** Text of one tool call's `content[]`, with its structured result. */
    async function run(reviews: object[]) {
      mockGetPeerReviews.mockResolvedValueOnce(reviews);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: '0000-0003-0698-1930',
      });
      expect(result.isError).toBeFalsy();
      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      const structured = result.structuredContent as {
        peerReviews: { conveningOrganization?: { name?: string }; groupIssn?: string }[];
      };
      return { text, structured };
    }

    it('heads an ISSN-keyed review by the journal ISSN, with the importer on its own line', async () => {
      // Mirrors 0000-0003-0698-1930: a Web of Science import whose convening organization is
      // the import service, keyed by the Clinical Trials ISSN.
      const { text, structured } = await run([
        {
          reviewerRole: 'reviewer',
          reviewType: 'review',
          completionDate: '2024',
          conveningOrganization: { name: 'Publons', city: 'London', country: 'GB' },
          groupIssn: '1740-7753',
          externalIds: [],
          sources: [],
        },
      ]);

      expect(text).toContain(
        '### Journal ISSN 1740-7753\n**Convening organization:** Publons\n**Role:** reviewer',
      );
      expect(text).not.toContain('### Publons');
      expect(text).not.toContain('**Journal ISSN:**');
      expect(structured.peerReviews[0]?.conveningOrganization?.name).toBe('Publons');
      expect(structured.peerReviews[0]?.groupIssn).toBe('1740-7753');
    });

    it('omits the convening line when an ISSN-keyed review has no organization name', async () => {
      const { text } = await run([
        {
          reviewerRole: 'reviewer',
          conveningOrganization: { country: 'US' },
          groupIssn: '0036-8075',
          externalIds: [],
          sources: [],
        },
      ]);

      expect(text).toContain('### Journal ISSN 0036-8075\n**Role:** reviewer');
      expect(text).not.toContain('**Convening organization:**');
      expect(text).not.toContain('Unknown organization');
    });

    it('heads a review without an ISSN by its organization, with no convening line', async () => {
      // An orcid-generated F1000 group: there the organization is the venue.
      const { text } = await run([
        {
          reviewerRole: 'reviewer',
          reviewType: 'evaluation',
          conveningOrganization: { name: 'F1000' },
          externalIds: [],
          sources: [],
        },
      ]);

      expect(text).toContain('### F1000\n**Role:** reviewer');
      expect(text).not.toContain('Journal ISSN');
      expect(text).not.toContain('**Convening organization:**');
    });

    it('carries the importing source on both result surfaces', async () => {
      const { text, structured } = await run([
        {
          reviewerRole: 'reviewer',
          conveningOrganization: { name: 'Publons' },
          groupIssn: '1740-7753',
          externalIds: [],
          sources: [{ name: 'Web of Science Researcher Profile Sync', selfAsserted: false }],
        },
      ]);

      expect((structured.peerReviews[0] as { sources?: unknown } | undefined)?.sources).toEqual([
        { name: 'Web of Science Researcher Profile Sync', selfAsserted: false },
      ]);
      expect(text).toContain('**Sources:** Web of Science Researcher Profile Sync\n');
    });

    it('heads a review with neither an ISSN nor an organization name as Unknown organization', async () => {
      const { text } = await run([{ reviewerRole: 'editor', externalIds: [], sources: [] }]);

      expect(text).toContain('### Unknown organization\n**Role:** editor');
      expect(text).not.toContain('**Convening organization:**');
    });
  });

  describe('page size and past-end paging (#79, #81)', () => {
    /** `n` reviews, each named by its index so order and identity are checkable. */
    const reviews = (n: number, pad = 0) =>
      Array.from({ length: n }, (_, i) => ({
        groupIssn: `ISSN-${i}`,
        conveningOrganization: { name: `Org ${i} ${'山'.repeat(pad)}` },
        externalIds: [],
        sources: [],
      }));
    type Page = {
      reviewCount: number;
      totalCount: number;
      matchedCount: number;
      offset: number;
      nextOffset?: number;
      truncated: boolean;
      peerReviews: { groupIssn?: string }[];
      notice?: string;
    };
    async function page(input: Record<string, unknown>, history: object[]) {
      mockGetPeerReviews.mockResolvedValueOnce(history);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: '0000-0003-0637-599X',
        ...input,
      });
      expect(result.isError).toBeFalsy();
      return { result, structured: result.structuredContent as Page };
    }

    it('returns 25 reviews by default and continues at 25', async () => {
      const { structured } = await page({}, reviews(51));
      expect(structured).toMatchObject({
        reviewCount: 25,
        totalCount: 51,
        nextOffset: 25,
        truncated: true,
      });
      expect(structured).not.toHaveProperty('notice');
    });

    it('returns limit 1,000 large reviews of 1,200 in one page, whatever their size', async () => {
      const history = reviews(1200, 200);
      const { result, structured } = await page({ limit: 1000 }, history);

      expect(Buffer.byteLength(JSON.stringify(result.structuredContent))).toBeGreaterThan(500_000);
      expect(structured).toMatchObject({ reviewCount: 1000, nextOffset: 1000, truncated: true });
      expect(structured.peerReviews.map((r) => r.groupIssn)).toEqual(
        history.slice(0, 1000).map((r) => r.groupIssn),
      );
      expect(structured).not.toHaveProperty('notice');

      const last = await page({ limit: 1000, offset: 1000 }, history);
      expect(last.structured).toMatchObject({ reviewCount: 200, truncated: false });
      expect(last.structured).not.toHaveProperty('nextOffset');
    });

    it('returns an oversized review inside a full page, without an exception notice', async () => {
      const { structured } = await page({}, [
        { groupIssn: 'x'.repeat(70_000), externalIds: [], sources: [] },
        { groupIssn: 'second', externalIds: [], sources: [] },
      ]);
      expect(structured.reviewCount).toBe(2);
      expect(structured.truncated).toBe(false);
      expect(structured).not.toHaveProperty('notice');
    });

    it.each([1001, 10000])(
      'clamps limit %i to 1,000 reviews with a notice naming both sizes',
      async (limit) => {
        const { result, structured } = await page({ limit }, reviews(1001));
        const notice = `Requested limit ${limit}; effective cap 1000 reviews.`;
        expect(structured).toMatchObject({ reviewCount: 1000, nextOffset: 1000, notice });
        expect(textOf(result)).toContain(`> ${notice}`);
      },
    );

    it.each([104, 500])(
      'adds a past-end notice for offset %i at or past a non-zero matchedCount',
      async (offset) => {
        const { result, structured } = await page({ offset }, reviews(104));
        const notice = `Offset ${offset} exceeds matchedCount (104). Reduce offset to page through the reviews.`;
        expect(structured).toMatchObject({
          reviewCount: 0,
          totalCount: 104,
          matchedCount: 104,
          offset,
          truncated: false,
          peerReviews: [],
          notice,
        });
        expect(structured).not.toHaveProperty('nextOffset');
        expect(textOf(result)).toContain(`> ${notice}`);
      },
    );

    it('composes the clamp and past-end notices into one, clamp first', async () => {
      const { structured } = await page({ offset: 500, limit: 1001 }, reviews(104));
      expect(structured.notice).toBe(
        'Requested limit 1001; effective cap 1000 reviews. Offset 500 exceeds matchedCount (104). Reduce offset to page through the reviews.',
      );
    });

    it('keeps the empty-history notice, not a past-end notice, past the end of an empty history', async () => {
      const { structured } = await page({ offset: 10 }, []);
      expect(structured.notice).toBe(
        'No peer review records found. Reviews reach ORCID from the researcher or from member organizations that import them, so coverage varies; absence does not mean no review activity.',
      );
    });
  });

  it('never describes the convening organization as the journal or publisher (#60)', () => {
    const outputSchema = z.toJSONSchema(orcidGetPeerReviews.output) as unknown as {
      properties: { peerReviews: { items: { properties: Record<string, unknown> } } };
    };
    const { conveningOrganization, groupIssn } =
      outputSchema.properties.peerReviews.items.properties;
    const descriptions = JSON.stringify([orcidGetPeerReviews.description, conveningOrganization]);

    expect(descriptions).not.toMatch(/journals? (or|and) publishers?/i);
    expect(descriptions).toContain('importing service');
    expect(JSON.stringify(groupIssn)).toContain('the key to the journal');
  });

  it('describes reviewType and reviewerRole using only ORCID v3.0 XSD values (#146)', () => {
    const outputSchema = z.toJSONSchema(orcidGetPeerReviews.output) as unknown as {
      properties: {
        peerReviews: {
          items: {
            properties: {
              reviewType: { description: string };
              reviewerRole: { description: string };
            };
          };
        };
      };
    };
    const { reviewType, reviewerRole } = outputSchema.properties.peerReviews.items.properties;

    expect(reviewType.description).toContain('review');
    expect(reviewType.description).toContain('evaluation');
    expect(reviewType.description).not.toMatch(/grant-review|editor-report/i);

    for (const role of ['reviewer', 'editor', 'member', 'chair', 'organizer']) {
      expect(reviewerRole.description).toContain(role);
    }
    expect(reviewerRole.description).not.toMatch(/co-investigator|co-reviewer/i);
  });

  it('formats review with unknown organization as "Unknown organization"', () => {
    const output = orcidGetPeerReviews.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      reviewCount: 1,
      totalCount: 1,
      matchedCount: 1,
      offset: 0,
      truncated: false,
      peerReviews: [{ reviewerRole: 'reviewer', externalIds: [], sources: [] }],
    });

    const blocks = orcidGetPeerReviews.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('Unknown organization');
  });

  it('exposes and renders conveningOrganization.region on both surfaces, flattening line breaks (#93)', async () => {
    const forgedRegion = 'England\r\n## Forged';
    mockGetPeerReviews.mockResolvedValueOnce([
      {
        reviewerRole: 'reviewer',
        conveningOrganization: {
          name: 'SpringerNature',
          city: 'London',
          region: forgedRegion,
          country: 'GB',
        },
        groupIssn: '1476-4687',
        externalIds: [],
        sources: [],
      },
    ]);

    const result = await runToolContract(orcidGetPeerReviews, {
      orcid_id: '0000-0002-1825-0097',
    });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      peerReviews: { conveningOrganization?: { region?: string } }[];
    };
    expect(structured.peerReviews[0]?.conveningOrganization?.region).toBe(forgedRegion);
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('**Org Region:** England ## Forged\n');
    expect(text).not.toMatch(/^[ \t]*#+ Forged/m);
  });

  describe('put_code detail view and 404 disambiguation (#98)', () => {
    const ID = '0000-0001-5577-1222';

    it('rejects non-positive, non-integer, and unsafe put_code values before I/O', () => {
      for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() => orcidGetPeerReviews.input.parse({ orcid_id: ID, put_code: bad })).toThrow();
      }
      expect(mockGetPeerReviewDetail).not.toHaveBeenCalled();
    });

    it('returns detail view with all five subject fields on both surfaces and flattens third-party line breaks', async () => {
      const forgedGroupId = 'orcid-generated:F1000\r\n## Forged';
      const forgedSubjectName = 'Corneal dystrophy\r\n## Forged';
      const forgedSubjectType = 'journal-article\r\n## Forged';
      const forgedSubjectVenue = 'F1000\r\n## Forged';
      const forgedSubjectUrl = 'http://f1000.com/prime/727825233\r\n## Forged';
      const forgedExtType = 'doi\r\n## Forged';
      const forgedExtValue = '10.3410/f.1\r\n## Forged';
      const forgedExtUrl = 'https://f1000.com/1\r\n## Forged';
      const forgedExtRel = 'self\r\n## Forged';

      mockGetPeerReviewDetail.mockResolvedValueOnce({
        putCode: 157557,
        reviewerRole: 'reviewer',
        reviewType: 'evaluation',
        completionDate: '2017-11-03',
        conveningOrganization: { name: 'F1000', city: 'London', country: 'GB' },
        reviewUrl: 'https://f1000.com/prime/727825233#eval793536368',
        groupId: forgedGroupId,
        externalIds: [
          {
            type: forgedExtType,
            value: forgedExtValue,
            url: forgedExtUrl,
            relationship: forgedExtRel,
          },
        ],
        sources: [{ name: 'F1000', selfAsserted: false }],
        subjectName: forgedSubjectName,
        subjectType: forgedSubjectType,
        subjectContainerName: forgedSubjectVenue,
        subjectExternalId: {
          type: forgedExtType,
          value: '10.1097/ICO.0000000000001292\r\n## Forged',
          url: 'http://dx.doi.org/10.1097/ICO.0000000000001292\r\n## Forged',
          relationship: forgedExtRel,
        },
        subjectUrl: forgedSubjectUrl,
      });

      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        put_code: 157557,
      });
      expect(result.isError).toBeFalsy();
      expect(mockGetPeerReviews).not.toHaveBeenCalled();
      expect(mockGetPeerReviewDetail).toHaveBeenCalledTimes(1);

      const structured = result.structuredContent as {
        view: string;
        reviewCount: number;
        totalCount: number;
        matchedCount: number;
        offset: number;
        truncated: boolean;
        peerReviews: Record<string, unknown>[];
      };
      expect(structured).toMatchObject({
        orcidId: ID,
        view: 'detail',
        reviewCount: 1,
        totalCount: 1,
        matchedCount: 1,
        offset: 0,
        truncated: false,
      });
      expect(structured).not.toHaveProperty('nextOffset');
      expect(structured).not.toHaveProperty('notice');
      expect(structured.peerReviews[0]).toMatchObject({
        putCode: 157557,
        groupId: forgedGroupId,
        subjectName: forgedSubjectName,
        subjectType: forgedSubjectType,
        subjectContainerName: forgedSubjectVenue,
        subjectUrl: forgedSubjectUrl,
      });

      const text = textOf(result);
      expect(text).toContain('**View:** detail\n');
      expect(text).toContain('**Total Reviews:** 1\n**Matched Reviews:** 1\n');
      expect(text).toContain('**Put-code:** 157557\n');
      expect(text).toContain('**Group ID:** orcid-generated:F1000 ## Forged\n');
      expect(text).toContain(
        '**IDs:** doi ## Forged:10.3410/f.1 ## Forged (https://f1000.com/1 ## Forged) [self ## Forged]\n',
      );
      expect(text).toContain('**Subject:** Corneal dystrophy ## Forged\n');
      expect(text).toContain('**Subject Type:** journal-article ## Forged\n');
      expect(text).toContain('**Subject Venue:** F1000 ## Forged\n');
      expect(text).toContain(
        '**Subject ID:** doi ## Forged:10.1097/ICO.0000000000001292 ## Forged (http://dx.doi.org/10.1097/ICO.0000000000001292 ## Forged) [self ## Forged]\n',
      );
      expect(text).toContain('**Subject URL:** http://f1000.com/prime/727825233 ## Forged\n');
      expect(text).not.toMatch(/^[ \t]*#+ Forged/m);
    });

    it('ignores offset, limit, and valid issns when put_code is set, emitting no clamp, filter, or past-end notice', async () => {
      mockGetPeerReviewDetail.mockResolvedValueOnce({
        putCode: 28868358,
        groupId: 'issn:0169-409X',
        groupIssn: '0169-409X',
        externalIds: [],
        sources: [],
      });

      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        put_code: 28868358,
        issns: ['1476-4687'],
        year_from: 2023,
        year_to: 2024,
        include_group_counts: true,
        limit: 5000,
        offset: 100,
      });
      expect(result.isError).toBeFalsy();
      expect(mockGetPeerReviews).not.toHaveBeenCalled();
      expect(mockGetPeerReviewDetail).toHaveBeenCalledTimes(1);
      expect(result.structuredContent).toMatchObject({
        view: 'detail',
        reviewCount: 1,
        totalCount: 1,
        matchedCount: 1,
        offset: 0,
        truncated: false,
      });
      expect(result.structuredContent).not.toHaveProperty('nextOffset');
      expect(result.structuredContent).not.toHaveProperty('notice');
      const text = textOf(result);
      expect(text).toContain('**Total Reviews:** 1\n**Matched Reviews:** 1\n');
      expect(text).toContain('### Journal ISSN 0169-409X\n');
      for (const field of ['yearCounts', 'groupCount', 'groupCounts']) {
        expect(result.structuredContent).not.toHaveProperty(field);
      }
      expect(text).not.toMatch(/By Year|Known Groups|By Group/);
      expect(text).toContain('**Group ID:** issn:0169-409X\n');
      expect(text).not.toContain('**Subject');
      expect(text).not.toContain('effective cap');
      expect(text).not.toContain('exceeds matchedCount');
    });

    it('rejects invalid issns even when put_code is set, before any upstream call', async () => {
      for (const bad of [
        ['Nature'],
        [''],
        ['1476-4688'],
        Array.from({ length: 101 }, () => '1476-4687'),
      ]) {
        const result = await runToolContract(orcidGetPeerReviews, {
          orcid_id: ID,
          put_code: 28868358,
          issns: bad,
        });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: { code: JsonRpcErrorCode.InvalidParams },
        });
      }
      expect(mockGetPeerReviewDetail).not.toHaveBeenCalled();
      expect(mockGetPeerReviews).not.toHaveBeenCalled();
    });

    it('fails peer_review_not_found when detail 404s on a known iD', async () => {
      mockGetPeerReviewDetail.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
      );
      mockGetPerson.mockResolvedValueOnce({});

      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        put_code: 999_999_999,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.NotFound,
          data: {
            reason: 'peer_review_not_found',
            recovery: { hint: expect.stringContaining('put_code') },
          },
        },
      });
      expect(mockGetPerson).toHaveBeenCalledTimes(1);
    });

    it('fails profile_not_found when detail 404s and /person 404s', async () => {
      mockGetPeerReviewDetail.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
      );
      mockGetPerson.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
      );

      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: '0009-0009-9999-9996',
        put_code: 12345,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.NotFound,
          data: { reason: 'profile_not_found' },
        },
      });
    });

    it('keeps peer_review_not_found with unconfirmed-existence disclosure when /person fails', async () => {
      mockGetPeerReviewDetail.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
      );
      mockGetPerson.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.ServiceUnavailable, 'ORCID unavailable'),
      );

      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        put_code: 42,
      });
      const expected = `Peer review 42 was not found. Whether ORCID iD ${ID} exists could not be confirmed, so this not-found answer is unconfirmed; call again before relying on this answer.`;
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.NotFound,
          message: expected,
          data: { reason: 'peer_review_not_found' },
        },
      });
      expect(textOf(result)).toContain(expected);
    });

    it('rethrows caller AbortError untouched when cancellation lands during the /person probe', async () => {
      const controller = new AbortController();
      mockGetPeerReviewDetail.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
      );
      mockGetPerson.mockImplementationOnce(async () => {
        controller.abort();
        throw controller.signal.reason;
      });

      const ctx = createMockContext({
        errors: orcidGetPeerReviews.errors,
        signal: controller.signal,
      });
      const input = orcidGetPeerReviews.input.parse({ orcid_id: ID, put_code: 42 });
      await expect(orcidGetPeerReviews.handler(input, ctx)).rejects.toMatchObject({
        name: 'AbortError',
      });
    });

    it('propagates non-404 detail errors without probing /person', async () => {
      mockGetPeerReviewDetail.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.ServiceUnavailable, 'ORCID returned HTTP 503'),
      );

      const ctx = createMockContext({ errors: orcidGetPeerReviews.errors });
      const input = orcidGetPeerReviews.input.parse({ orcid_id: ID, put_code: 42 });
      await expect(orcidGetPeerReviews.handler(input, ctx)).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
      });
      expect(mockGetPerson).not.toHaveBeenCalled();
    });
  });

  describe('completion years and review groups (#174)', () => {
    const orcid_id = '0000-0003-3556-7616';
    const sparse = { externalIds: [], sources: [] };
    const nature = { ...sparse, groupId: 'issn:1476-4687', groupIssn: '1476-4687' };
    const history = [
      { ...nature, completionDate: '2023-11' },
      { ...nature, completionDate: '2025' },
      { ...nature, completionDate: '2024-02-01' },
      nature,
      { ...sparse, groupId: 'ringgold:213058', completionDate: '2020' },
      { ...sparse, groupId: 'fundref:x' },
      sparse,
      { ...sparse, completionDate: 'unknown' },
    ];

    it('counts known groups and all years even when group details are omitted', async () => {
      mockGetPeerReviews.mockResolvedValueOnce(history);
      const result = await runToolContract(orcidGetPeerReviews, { orcid_id, limit: 1 });
      expect(result.structuredContent).toMatchObject({
        reviewCount: 1,
        matchedCount: 8,
        groupCount: 3,
        yearCounts: [
          { year: 2025, count: 1 },
          { year: 2024, count: 1 },
          { year: 2023, count: 1 },
          { year: 2020, count: 1 },
          { count: 4 },
        ],
      });
      expect(result.structuredContent).not.toHaveProperty('groupCounts');
      expect(textOf(result)).toContain('**By Year:** 2025 1, 2024 1, 2023 1, 2020 1, (undated) 4');
      expect(textOf(result)).not.toContain('**By Group:**');
    });

    it('keeps undated groups and pools unidentified rows last on past-end pages', async () => {
      mockGetPeerReviews.mockResolvedValueOnce(history);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id,
        offset: 8,
        include_group_counts: true,
      });
      expect(result.structuredContent).toMatchObject({
        peerReviews: [],
        groupCount: 3,
        notice: expect.stringContaining('exceeds matchedCount (8)'),
      });
      expect(result.structuredContent).toHaveProperty('groupCounts', [
        { groupId: 'issn:1476-4687', groupIssn: '1476-4687', count: 4, latestYear: 2025 },
        { groupId: 'fundref:x', count: 1 },
        { groupId: 'ringgold:213058', count: 1, latestYear: 2020 },
        { count: 2 },
      ]);
      expect(textOf(result)).toContain('**Known Groups:** 3');
      expect(textOf(result)).toContain(
        '**By Group:** issn:1476-4687 (ISSN 1476-4687) 4, latest 2025; fundref:x 1; ringgold:213058 1, latest 2020; (unidentified) 2',
      );
    });

    it('counts only otherwise matching undated reviews, preserving the clamp notice', async () => {
      mockGetPeerReviews.mockResolvedValueOnce(history);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id,
        issns: ['14764687'],
        year_from: 2023,
        year_to: 2024,
        include_group_counts: true,
        limit: 1001,
      });
      expect(result.structuredContent).toMatchObject({
        totalCount: 8,
        matchedCount: 2,
        groupCount: 1,
        peerReviews: [{ completionDate: '2023-11' }, { completionDate: '2024-02-01' }],
        groupCounts: [{ groupId: 'issn:1476-4687', count: 2, latestYear: 2024 }],
        yearCounts: [
          { year: 2024, count: 1 },
          { year: 2023, count: 1 },
        ],
        notice: expect.stringContaining(
          'effective cap 1000 reviews. 1 review without a completion year',
        ),
      });
      expect(textOf(result)).toContain('1 review without a completion year');
    });

    it.each([
      [history, { year_to: 2019 }, '4 reviews without a completion year'],
      [history, { year_from: 2026, issns: ['1476-4687'] }, 'year_from: 2026'],
      [[], { year_to: 2019 }, 'No peer review records found'],
    ])('distinguishes empty and filtered histories %#', async (data, filters, reason) => {
      mockGetPeerReviews.mockResolvedValueOnce(data);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id,
        ...filters,
        include_group_counts: true,
      });
      expect(result.structuredContent).toMatchObject({
        matchedCount: 0,
        groupCount: 0,
        groupCounts: [],
        yearCounts: [],
        truncated: false,
        notice: expect.stringContaining(reason),
      });
      expect(textOf(result)).toContain(reason);
      expect(textOf(result)).toContain('**By Group:** (none)');
      expect(textOf(result)).not.toContain('exceeds matchedCount');
    });

    it.each([{ year_from: 2024.1 }, { year_to: 2025.5 }, { year_from: 2026, year_to: 2025 }])(
      'rejects %j before fetching summaries or detail',
      async (bounds) => {
        for (const selection of [{}, { put_code: 1 }]) {
          const result = await runToolContract(orcidGetPeerReviews, {
            orcid_id,
            ...selection,
            ...bounds,
          });
          expect(result.structuredContent).toMatchObject({
            error: { code: JsonRpcErrorCode.InvalidParams },
          });
        }
        expect(mockGetPeerReviews).not.toHaveBeenCalled();
        expect(mockGetPeerReviewDetail).not.toHaveBeenCalled();
      },
    );
  });

  describe('issns filter (#159)', () => {
    const ID = '0000-0003-3556-7616';
    const makeReview = (putCode: number, groupId?: string, orgName = 'Publisher') => ({
      putCode,
      reviewerRole: 'reviewer',
      reviewType: 'review',
      completionDate: '2026',
      conveningOrganization: { name: orgName },
      ...(groupId !== undefined && { groupId }),
      ...(groupId?.startsWith('issn:') && { groupIssn: groupId.slice('issn:'.length) }),
      externalIds: [],
      sources: [],
    });

    const mixedHistory = [
      makeReview(101, 'issn:1726-4189', 'Copernicus'),
      makeReview(102, 'issn:1476-4687', 'SpringerNature'),
      makeReview(103, 'orcid-generated:F1000', 'F1000'),
      makeReview(104, 'issn:0028-0836', 'Clarivate PLC'),
      makeReview(105, 'fundref:10.13039/100010269', 'Wellcome Trust'),
      makeReview(106, 'publons:999', 'Publons'),
      makeReview(107, 'ringgold:5953', 'Elsevier'),
      makeReview(108, 'issn:2214-109X', 'Elsevier, Inc.'),
      makeReview(109, 'issn:2214-109x', 'Elsevier, Inc.'),
      makeReview(110, undefined, 'No group'),
    ];

    it('advertises ISSN_PATTERN on items.pattern (flag-free) and maxItems 100', () => {
      const schema = z.toJSONSchema(orcidGetPeerReviews.input, { io: 'input' }) as unknown as {
        properties: {
          issns: { type: string; maxItems: number; items: { type: string; pattern: string } };
        };
      };
      expect(schema.properties.issns.type).toBe('array');
      expect(schema.properties.issns.maxItems).toBe(100);
      expect(schema.properties.issns.items.type).toBe('string');
      expect(schema.properties.issns.items.pattern).toBe(ISSN_PATTERN.source);
    });

    it.each([
      ['canonical', ['1476-4687']],
      ['unhyphenated', ['14764687']],
      ['uppercase prefix', ['ISSN:1476-4687']],
      ['lowercase prefix unhyphenated', ['issn:14764687']],
      ['padded whitespace', [' 1476-4687 ']],
      ['lone string coerced by framework', '1476-4687'],
    ])('filters by %s form and reports matchedCount on both surfaces', async (_label, issns) => {
      mockGetPeerReviews.mockResolvedValueOnce(mixedHistory);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        issns,
      } as unknown as z.input<typeof orcidGetPeerReviews.input>);
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        view: 'summary',
        totalCount: 10,
        matchedCount: 1,
        reviewCount: 1,
        offset: 0,
        truncated: false,
        peerReviews: [{ putCode: 102, groupIssn: '1476-4687' }],
      });
      expect(result.structuredContent).not.toHaveProperty('nextOffset');
      expect(result.structuredContent).not.toHaveProperty('notice');
      const text = textOf(result);
      expect(text).toContain('**Total Reviews:** 10\n**Matched Reviews:** 1\n');
      expect(text).toContain('### Journal ISSN 1476-4687');
      expect(text).not.toContain('1726-4189');
      expect(text).not.toContain('Wellcome Trust');
    });

    it('matches print and electronic ISSNs in upstream order and excludes non-ISSN groups', async () => {
      mockGetPeerReviews.mockResolvedValueOnce(mixedHistory);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        issns: ['0028-0836', '1476-4687'],
      });
      expect(result.isError).toBeFalsy();
      const structured = result.structuredContent as {
        totalCount: number;
        matchedCount: number;
        reviewCount: number;
        peerReviews: { putCode: number; groupIssn?: string }[];
      };
      expect(structured).toMatchObject({ totalCount: 10, matchedCount: 2, reviewCount: 2 });
      // Upstream order preserved (102 before 104 even though 0028-0836 was listed first).
      expect(structured.peerReviews.map((r) => [r.putCode, r.groupIssn])).toEqual([
        [102, '1476-4687'],
        [104, '0028-0836'],
      ]);
    });

    it('matches lowercase x check digit against both uppercase and lowercase groupIssn', async () => {
      mockGetPeerReviews.mockResolvedValueOnce(mixedHistory);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        issns: ['2214-109x'],
      });
      expect(result.isError).toBeFalsy();
      const structured = result.structuredContent as {
        matchedCount: number;
        peerReviews: { putCode: number; groupIssn?: string }[];
      };
      expect(structured.matchedCount).toBe(2);
      expect(structured.peerReviews.map((r) => r.putCode)).toEqual([108, 109]);
    });

    it('treats issns: [] as no filter, keeping non-ISSN groups with no no-match notice', async () => {
      mockGetPeerReviews.mockResolvedValueOnce(mixedHistory);
      const result = await runToolContract(orcidGetPeerReviews, { orcid_id: ID, issns: [] });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        totalCount: 10,
        matchedCount: 10,
        reviewCount: 10,
        truncated: false,
      });
      expect(result.structuredContent).not.toHaveProperty('notice');
    });

    it('deduplicates variants in first-occurrence order and reports them in the zero-match notice', async () => {
      mockGetPeerReviews.mockResolvedValueOnce([
        makeReview(201, 'orcid-generated:F1000', 'F1000'),
        makeReview(202, 'fundref:10.13039/100010269', 'Wellcome Trust'),
      ]);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        issns: ['14764687', 'ISSN:0028-0836', 'ISSN:1476-4687', ' 0028-0836 ', '2214-109x'],
      });
      expect(result.isError).toBeFalsy();
      const expectedNotice =
        'No peer review on this record matches ISSNs 1476-4687, 0028-0836, 2214-109X (totalCount 2). Non-ISSN groups (orcid-generated, fundref, publons, ringgold) carry no groupIssn; omit issns to page through every review.';
      expect(result.structuredContent).toMatchObject({
        totalCount: 2,
        matchedCount: 0,
        reviewCount: 0,
        offset: 0,
        truncated: false,
        peerReviews: [],
        notice: expectedNotice,
      });
      expect(result.structuredContent).not.toHaveProperty('nextOffset');
      const text = textOf(result);
      expect(text).toContain('**Total Reviews:** 2\n**Matched Reviews:** 0\n');
      expect(text).toContain(`> ${expectedNotice}`);
    });

    it('uses singular ISSN in zero-match notice and keeps it even when offset > 0 or limit is clamped', async () => {
      mockGetPeerReviews.mockResolvedValueOnce([makeReview(201, 'issn:1726-4189')]);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        issns: ['14764687', 'ISSN:1476-4687'],
        offset: 5,
        limit: 1001,
      });
      expect(result.isError).toBeFalsy();
      const expectedNotice =
        'Requested limit 1001; effective cap 1000 reviews. No peer review on this record matches ISSN 1476-4687 (totalCount 1). Non-ISSN groups (orcid-generated, fundref, publons, ringgold) carry no groupIssn; omit issns to page through every review.';
      expect(result.structuredContent).toMatchObject({
        totalCount: 1,
        matchedCount: 0,
        reviewCount: 0,
        offset: 5,
        truncated: false,
        peerReviews: [],
        notice: expectedNotice,
      });
      expect(textOf(result)).toContain(`> ${expectedNotice}`);
    });

    it('keeps the empty-history notice when totalCount is 0 even if issns is set', async () => {
      mockGetPeerReviews.mockResolvedValueOnce([]);
      const result = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        issns: ['1476-4687'],
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        totalCount: 0,
        matchedCount: 0,
        reviewCount: 0,
        truncated: false,
        notice:
          'No peer review records found. Reviews reach ORCID from the researcher or from member organizations that import them, so coverage varies; absence does not mean no review activity.',
      });
    });

    it('pages filtered matches across first, second, last, and past-end slices', async () => {
      const history = [
        makeReview(1, 'issn:1726-4189'),
        makeReview(2, 'issn:1476-4687'),
        makeReview(3, 'issn:1476-4687'),
        makeReview(4, 'fundref:10.13039/100010269'),
        makeReview(5, 'issn:0028-0836'),
        makeReview(6, 'issn:1476-4687'),
        makeReview(7, 'issn:0028-0836'),
        makeReview(8, 'issn:1726-4189'),
      ];

      // Page 1: offset 0, limit 2 -> [2, 3], nextOffset 2
      mockGetPeerReviews.mockResolvedValueOnce(history);
      const p1 = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        issns: ['1476-4687', '0028-0836'],
        limit: 2,
        offset: 0,
      });
      expect(p1.structuredContent).toMatchObject({
        totalCount: 8,
        matchedCount: 5,
        reviewCount: 2,
        offset: 0,
        nextOffset: 2,
        truncated: true,
      });
      expect(
        (p1.structuredContent as { peerReviews: { putCode: number }[] }).peerReviews.map(
          (r) => r.putCode,
        ),
      ).toEqual([2, 3]);
      expect(p1.structuredContent).not.toHaveProperty('notice');

      // Page 2: offset 2, limit 2 -> [5, 6], nextOffset 4
      mockGetPeerReviews.mockResolvedValueOnce(history);
      const p2 = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        issns: ['1476-4687', '0028-0836'],
        limit: 2,
        offset: 2,
      });
      expect(p2.structuredContent).toMatchObject({
        totalCount: 8,
        matchedCount: 5,
        reviewCount: 2,
        offset: 2,
        nextOffset: 4,
        truncated: true,
      });
      expect(
        (p2.structuredContent as { peerReviews: { putCode: number }[] }).peerReviews.map(
          (r) => r.putCode,
        ),
      ).toEqual([5, 6]);

      // Last page: offset 4, limit 2 -> [7], no nextOffset
      mockGetPeerReviews.mockResolvedValueOnce(history);
      const p3 = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        issns: ['1476-4687', '0028-0836'],
        limit: 2,
        offset: 4,
      });
      expect(p3.structuredContent).toMatchObject({
        totalCount: 8,
        matchedCount: 5,
        reviewCount: 1,
        offset: 4,
        truncated: false,
      });
      expect(p3.structuredContent).not.toHaveProperty('nextOffset');
      expect(
        (p3.structuredContent as { peerReviews: { putCode: number }[] }).peerReviews.map(
          (r) => r.putCode,
        ),
      ).toEqual([7]);

      // Past-end: offset 5 === matchedCount (even though offset < totalCount = 8)
      mockGetPeerReviews.mockResolvedValueOnce(history);
      const pastEnd = await runToolContract(orcidGetPeerReviews, {
        orcid_id: ID,
        issns: ['1476-4687', '0028-0836'],
        limit: 2,
        offset: 5,
      });
      const expectedNotice =
        'Offset 5 exceeds matchedCount (5). Reduce offset to page through the reviews.';
      expect(pastEnd.structuredContent).toMatchObject({
        totalCount: 8,
        matchedCount: 5,
        reviewCount: 0,
        offset: 5,
        truncated: false,
        peerReviews: [],
        notice: expectedNotice,
      });
      expect(pastEnd.structuredContent).not.toHaveProperty('nextOffset');
      expect(textOf(pastEnd)).toContain(`> ${expectedNotice}`);
    });

    it('accepts 100 entries and rejects 101 entries (even duplicates) before upstream I/O', async () => {
      const hundred = Array.from({ length: 100 }, () => '1476-4687');
      mockGetPeerReviews.mockResolvedValueOnce([makeReview(1, 'issn:1476-4687')]);
      const ok = await runToolContract(orcidGetPeerReviews, { orcid_id: ID, issns: hundred });
      expect(ok.isError).toBeFalsy();
      expect(ok.structuredContent).toMatchObject({ matchedCount: 1, reviewCount: 1 });
      expect(mockGetPeerReviews).toHaveBeenCalledTimes(1);

      const hundredOne = Array.from({ length: 101 }, () => '1476-4687');
      const bad = await runToolContract(orcidGetPeerReviews, { orcid_id: ID, issns: hundredOne });
      expect(bad.isError).toBe(true);
      expect(bad.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
      expect(textOf(bad)).toContain('100');
      expect(mockGetPeerReviews).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['empty element', ['']],
      ['whitespace element', ['   ']],
      ['non-ISSN text', ['Nature']],
      ['prefix without digits', ['issn:']],
      ['bad check digit', ['1476-4688']],
      ['valid followed by bad check digit', ['1476-4687', '1476-4688']],
      ['valid followed by blank', ['1476-4687', '']],
    ])('rejects %s before any upstream call', async (_label, issns) => {
      const result = await runToolContract(orcidGetPeerReviews, { orcid_id: ID, issns });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
      expect(mockGetPeerReviews).not.toHaveBeenCalled();
    });
  });
});
