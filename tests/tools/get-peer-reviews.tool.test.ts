/**
 * @fileoverview Tests for orcidGetPeerReviews tool.
 * @module tests/tools/get-peer-reviews.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidGetPeerReviews } from '@/mcp-server/tools/definitions/get-peer-reviews.tool.js';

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
    expect(text).toContain('**Total Reviews:** 1');
  });

  it('formats empty peer reviews', () => {
    const output = orcidGetPeerReviews.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      reviewCount: 0,
      totalCount: 0,
      offset: 0,
      truncated: false,
      peerReviews: [],
    });

    const blocks = orcidGetPeerReviews.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('**Total Reviews:** 0');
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
    const textOf = (result: { content: { type: string; text?: string }[] }) =>
      result.content.map((block) => block.text ?? '').join('');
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
      'adds a past-end notice for offset %i at or past a non-zero totalCount',
      async (offset) => {
        const { result, structured } = await page({ offset }, reviews(104));
        const notice = `Offset ${offset} exceeds totalCount (104). Reduce offset to page through the reviews.`;
        expect(structured).toMatchObject({
          reviewCount: 0,
          totalCount: 104,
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
        'Requested limit 1001; effective cap 1000 reviews. Offset 500 exceeds totalCount (104). Reduce offset to page through the reviews.',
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
    const textOf = (result: { content: { type: string; text?: string }[] }) =>
      result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');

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
        offset: number;
        truncated: boolean;
        peerReviews: Record<string, unknown>[];
      };
      expect(structured).toMatchObject({
        orcidId: ID,
        view: 'detail',
        reviewCount: 1,
        totalCount: 1,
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

    it('ignores offset and limit when put_code is set, emitting no clamp or past-end notice', async () => {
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
        limit: 5000,
        offset: 100,
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        view: 'detail',
        reviewCount: 1,
        totalCount: 1,
        offset: 0,
        truncated: false,
      });
      expect(result.structuredContent).not.toHaveProperty('nextOffset');
      expect(result.structuredContent).not.toHaveProperty('notice');
      const text = textOf(result);
      expect(text).toContain('### Journal ISSN 0169-409X\n');
      expect(text).toContain('**Group ID:** issn:0169-409X\n');
      expect(text).not.toContain('**Subject');
      expect(text).not.toContain('effective cap');
      expect(text).not.toContain('exceeds totalCount');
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
});
