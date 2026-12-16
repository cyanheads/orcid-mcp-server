/**
 * @fileoverview Fetch peer review activity records for an ORCID researcher:
 * reviewer roles, review types, put-codes, group identifiers (ISSN and non-ISSN),
 * review external identifiers, and convening organizations — or one selected deposit
 * with optional evaluated-subject metadata for open reviews. A review with a journal
 * ISSN is headed by it, since the convening organization is often the service that
 * imported the review.
 * @module mcp-server/tools/definitions/get-peer-reviews.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  checkMerge,
  deprecatedIdNotice,
  existenceCheckFailedNotice,
} from '@/mcp-server/tools/deprecated-id-notice.js';
import { formatExternalId, formatExternalIds } from '@/mcp-server/tools/external-ids.js';
import { clampNotice, joinNotices } from '@/mcp-server/tools/notices.js';
import { SourceSchema, sourcesText } from '@/mcp-server/tools/record-sources.js';
import { singleLine } from '@/mcp-server/tools/third-party-text.js';
import { orcidIdSchema } from '@/services/orcid/orcid-id.js';
import {
  getOrcidService,
  normalizeOrcidId,
  type RecordResult,
} from '@/services/orcid/orcid-service.js';
import type { PeerReview } from '@/services/orcid/types.js';
import { WITHHELD_RECORD_ERRORS } from '@/services/orcid/withheld-record.js';

/** Most reviews one page returns; a larger `limit` is clamped to it with a notice. */
const MAX_LIMIT = 1000;

const ExternalIdSchema = z
  .object({
    type: z.string().describe('Identifier type (e.g. doi, source-work-id, other-id).'),
    value: z.string().describe('Identifier value.'),
    url: z.string().optional().describe('Resolver URL for this identifier, if available.'),
    relationship: z
      .string()
      .optional()
      .describe('Relationship to the review or evaluated subject (self or part-of).'),
  })
  .describe('External identifier.');

/** The Markdown `format()` renders for one review, trailing newline included. */
function renderReview(
  r: z.infer<typeof orcidGetPeerReviews.output>['peerReviews'][number],
): string {
  const org = r.conveningOrganization;
  const lines = [
    r.groupIssn
      ? `### Journal ISSN ${singleLine(r.groupIssn)}`
      : `### ${singleLine(org?.name ?? 'Unknown organization')}`,
  ];
  if (r.groupIssn && org?.name) lines.push(`**Convening organization:** ${singleLine(org.name)}`);
  if (r.reviewerRole) lines.push(`**Role:** ${r.reviewerRole}`);
  if (r.reviewType) lines.push(`**Type:** ${r.reviewType}`);
  if (r.completionDate) lines.push(`**Completed:** ${r.completionDate}`);
  if (r.putCode !== undefined) lines.push(`**Put-code:** ${r.putCode}`);
  if (r.groupId) lines.push(`**Group ID:** ${singleLine(r.groupId)}`);
  if (r.externalIds.length) {
    lines.push(`**IDs:** ${formatExternalIds(r.externalIds)}`);
  }
  if (r.reviewUrl) lines.push(`**URL:** ${singleLine(r.reviewUrl)}`);
  const sources = sourcesText(r.sources);
  if (sources) lines.push(`**Sources:** ${sources}`);
  if (org?.city) lines.push(`**Org City:** ${singleLine(org.city)}`);
  if (org?.region) lines.push(`**Org Region:** ${singleLine(org.region)}`);
  if (org?.country) lines.push(`**Org Country:** ${org.country}`);
  if (org?.disambiguatedId)
    lines.push(
      `**Org ID:** ${singleLine(org.disambiguatedId)} (${singleLine(org.disambiguationSource ?? 'unknown source')})`,
    );
  if (r.subjectName) lines.push(`**Subject:** ${singleLine(r.subjectName)}`);
  if (r.subjectType) lines.push(`**Subject Type:** ${singleLine(r.subjectType)}`);
  if (r.subjectContainerName)
    lines.push(`**Subject Venue:** ${singleLine(r.subjectContainerName)}`);
  if (r.subjectExternalId) lines.push(`**Subject ID:** ${formatExternalId(r.subjectExternalId)}`);
  if (r.subjectUrl) lines.push(`**Subject URL:** ${singleLine(r.subjectUrl)}`);
  return `${lines.join('\n')}\n`;
}

/** The page header `format()` renders. */
function renderHeader(result: {
  orcidId: string;
  orcidUri: string;
  view: 'summary' | 'detail';
  reviewCount: number;
  totalCount: number;
  offset: number;
  nextOffset?: number | undefined;
  truncated: boolean;
}): string[] {
  return [
    `## Peer Reviews for ORCID ${result.orcidId}`,
    `**URI:** ${result.orcidUri}`,
    `**View:** ${result.view}`,
    `**Total Reviews:** ${result.totalCount}`,
    `**Returned:** ${result.reviewCount} (offset ${result.offset})`,
    `**Truncated:** ${result.truncated ? 'Yes' : 'No'}`,
    ...(result.nextOffset !== undefined ? [`**Next Offset:** ${result.nextOffset}`] : []),
  ];
}

export const orcidGetPeerReviews = tool('orcid_get_peer_reviews', {
  title: 'Get ORCID Researcher Peer Reviews',
  description:
    'Fetch peer review activity for an ORCID researcher, or supply a summary putCode as put_code to fetch one deposited review with evaluated subject details (subjectName, subjectType, subjectContainerName, subjectExternalId, subjectUrl for open reviews; omitted on blind reviews). Summary returns reviewer role (reviewer, editor, chair, etc.), review type, completion dates, put-codes, group identifiers (groupId for ISSN and non-ISSN groups such as orcid-generated:*, fundref:*, publons:*; groupIssn for ISSN groups), review external identifiers, and the convening organization as ORCID records it — often the service that imported the review (e.g. Publons, Clarivate). ORCID returns no journal name; groupIssn is the key to the journal, and a review that has one is headed by it. Reviews come from the researcher or from member organizations that import them; sources names who added each, and coverage varies by researcher.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z.object({
    orcid_id: orcidIdSchema,
    put_code: z
      .number()
      .int()
      .positive()
      .safe()
      .optional()
      .describe(
        'Selected review putCode from a peer-review summary to fetch detail (including evaluated subject fields for open reviews). Omit to list paginated summaries.',
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based review offset; continue with nextOffset. Ignored when put_code is set.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(10000)
      .default(25)
      .describe(
        'Reviews per page. Default 25; a larger value returns at most 1,000 and says so. Ignored when put_code is set.',
      ),
  }),

  output: z.object({
    orcidId: z.string().describe('Normalized ORCID iD (bare format).'),
    orcidUri: z.string().describe('Full ORCID URI.'),
    view: z
      .enum(['summary', 'detail'])
      .default('summary')
      .describe('Paginated review summaries or one selected review detail.'),
    reviewCount: z.number().describe('Total number of peer review records returned.'),
    totalCount: z.number().describe('Total reviews before pagination (1 in detail view).'),
    offset: z.number().describe('Zero-based offset applied to this page (0 in detail view).'),
    nextOffset: z
      .number()
      .optional()
      .describe(
        'First omitted review offset; absent on final, empty, past-end, or detail responses.',
      ),
    truncated: z
      .boolean()
      .describe('True when more reviews remain after this page (false in detail view).'),
    peerReviews: z
      .array(
        z
          .object({
            putCode: z
              .number()
              .optional()
              .describe('Peer review put-code; pass as put_code for detail view.'),
            reviewerRole: z
              .string()
              .optional()
              .describe(
                'Reviewer role (e.g. reviewer, editor, chair, organizer, co-investigator, co-reviewer).',
              ),
            reviewType: z
              .string()
              .optional()
              .describe('Review type (e.g. review, evaluation, grant-review, editor-report).'),
            completionDate: z
              .string()
              .optional()
              .describe('Completion date of the review (YYYY, YYYY-MM, or YYYY-MM-DD).'),
            conveningOrganization: z
              .object({
                name: z
                  .string()
                  .optional()
                  .describe(
                    'Convening organization name as ORCID records it — often the service that imported the review (e.g. Publons).',
                  ),
                city: z.string().optional().describe('Convening organization city.'),
                region: z
                  .string()
                  .optional()
                  .describe('Convening organization state, province, or region.'),
                country: z.string().optional().describe('Convening organization country.'),
                disambiguatedId: z
                  .string()
                  .optional()
                  .describe('Disambiguated organization identifier.'),
                disambiguationSource: z
                  .string()
                  .optional()
                  .describe('Source of disambiguation (ROR, GRID, RINGGOLD, etc.).'),
              })
              .optional()
              .describe(
                'Organization ORCID records as convening the review, often the importing service. Identify the journal by groupIssn.',
              ),
            reviewUrl: z.string().optional().describe('URL for the review record, if available.'),
            groupId: z
              .string()
              .optional()
              .describe(
                'Raw ORCID peer-review group identifier (e.g. issn:1476-4687, orcid-generated:*, fundref:*, publons:*).',
              ),
            groupIssn: z
              .string()
              .optional()
              .describe(
                'ISSN of the journal group this review belongs to, if available — the key to the journal name, which ORCID does not return.',
              ),
            externalIds: z
              .array(ExternalIdSchema)
              .describe(
                'External identifiers deposited on this review (e.g. evaluation DOIs, source-work-id, other-id). Empty when none was deposited.',
              ),
            sources: z
              .array(SourceSchema)
              .describe(
                'The party that added this review to the ORCID record — the researcher, or a member organization such as a review-import service or publisher. Empty when ORCID records no source.',
              ),
            subjectName: z
              .string()
              .optional()
              .describe(
                'Title of the evaluated work (plain text). Detail view only; omitted on blind reviews.',
              ),
            subjectType: z
              .string()
              .optional()
              .describe(
                'Type of the evaluated work (e.g. journal-article). Detail view only; omitted on blind reviews.',
              ),
            subjectContainerName: z
              .string()
              .optional()
              .describe(
                'Container or venue of the evaluated work (plain text). Detail view only; omitted on blind reviews.',
              ),
            subjectExternalId: ExternalIdSchema.optional().describe(
              'External identifier for the evaluated work (e.g. subject DOI). Detail view only; omitted on blind reviews.',
            ),
            subjectUrl: z
              .string()
              .optional()
              .describe('URL for the evaluated work. Detail view only; omitted on blind reviews.'),
          })
          .describe('Peer review record.'),
      )
      .describe('Peer review records for this ORCID iD.'),
  }),

  // Agent-facing context: empty-result notice surfaces in structuredContent and content[]
  // without occupying the domain return.
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Deprecated-iD disclosure naming the primary iD, requested/effective limit disclosure, past-end guidance, or empty-history guidance.',
      ),
  },

  errors: [
    {
      reason: 'peer_review_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The selected peer review put-code is unavailable at this ORCID iD.',
      recovery:
        'Call orcid_get_peer_reviews without put_code to list current summaries, then select a returned putCode as put_code.',
    },
    {
      reason: 'profile_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The ORCID iD does not correspond to a registered researcher.',
      recovery:
        'Verify the ORCID iD is correct and try orcid_search_researchers to find valid iDs.',
    },
    ...WITHHELD_RECORD_ERRORS,
  ],

  async handler(input, ctx) {
    const service = getOrcidService();
    ctx.log.info('orcid_get_peer_reviews', {
      orcidId: input.orcid_id,
      ...(input.put_code !== undefined && { putCode: input.put_code }),
    });

    const requestedId = normalizeOrcidId(input.orcid_id);
    const profileNotFound = () =>
      ctx.fail('profile_not_found', `ORCID iD ${requestedId} not found`);

    if (input.put_code !== undefined) {
      let record: RecordResult<PeerReview>;
      try {
        record = await service.getPeerReviewDetail(input.orcid_id, input.put_code, ctx);
      } catch (err) {
        if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
          // ORCID returns identical 404 bodies for an unknown iD and an absent put-code on a
          // known iD; /peer-review/{put_code} already redirects deprecated iDs, so /person
          // checks profile existence on the 404 path only.
          const check = await checkMerge(service, requestedId, ctx);
          if (check.status === 'not_found') throw profileNotFound();
          if (check.status === 'failed')
            throw ctx.fail(
              'peer_review_not_found',
              `Peer review ${input.put_code} was not found. ${existenceCheckFailedNotice(requestedId)}`,
            );
          throw ctx.fail('peer_review_not_found');
        }
        throw err;
      }
      const { orcidId: bareId, data: detail } = record;
      const notice = deprecatedIdNotice(requestedId, bareId);
      if (notice) ctx.enrich.notice(notice);
      ctx.log.info('orcid_get_peer_reviews completed', {
        orcidId: bareId,
        view: 'detail',
        putCode: input.put_code,
      });
      return {
        orcidId: bareId,
        orcidUri: `https://orcid.org/${bareId}`,
        view: 'detail' as const,
        reviewCount: 1,
        totalCount: 1,
        offset: 0,
        truncated: false,
        peerReviews: [detail],
      };
    }

    let record: RecordResult<PeerReview[]>;
    try {
      record = await service.getPeerReviews(input.orcid_id, ctx);
    } catch (err) {
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw profileNotFound();
      }
      throw err;
    }
    const { orcidId: bareId, data: reviews } = record;
    const orcidUri = `https://orcid.org/${bareId}`;
    const totalCount = reviews.length;
    const limit = Math.min(input.limit, MAX_LIMIT);
    const peerReviews = reviews.slice(input.offset, input.offset + limit);
    const endOffset = input.offset + peerReviews.length;
    const truncated = endOffset < totalCount;

    // One notice per call, in a fixed order: deprecation, clamp, then past-end or empty history.
    const notice = joinNotices(
      deprecatedIdNotice(requestedId, bareId),
      clampNotice('limit', input.limit, limit, 'reviews'),
      totalCount === 0
        ? 'No peer review records found. Reviews reach ORCID from the researcher or from member organizations that import them, so coverage varies; absence does not mean no review activity.'
        : input.offset >= totalCount &&
            `Offset ${input.offset} exceeds totalCount (${totalCount}). Reduce offset to page through the reviews.`,
    );

    ctx.log.info('orcid_get_peer_reviews completed', {
      orcidId: bareId,
      view: 'summary',
      reviewCount: reviews.length,
    });

    if (notice) ctx.enrich.notice(notice);

    return {
      orcidId: bareId,
      orcidUri,
      view: 'summary' as const,
      reviewCount: peerReviews.length,
      totalCount,
      offset: input.offset,
      ...(truncated && { nextOffset: endOffset }),
      truncated,
      peerReviews,
    };
  },

  format: (result) => {
    const lines = renderHeader(result);

    if (result.peerReviews.length === 0) {
      return [{ type: 'text', text: lines.join('\n') }];
    }

    lines.push('');
    lines.push(...result.peerReviews.map(renderReview));

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
