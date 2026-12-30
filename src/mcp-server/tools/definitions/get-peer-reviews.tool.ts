/**
 * @fileoverview Fetch peer review activity records for an ORCID researcher:
 * reviewer roles, review types, put-codes, group identifiers (ISSN and non-ISSN),
 * review external identifiers, and convening organizations — or one selected deposit
 * with optional evaluated-subject metadata for open reviews. ORCID returns the whole
 * summary list in one response, so ISSN and completion-year filters and counts run before
 * `offset`/`limit` pagination. A review with a journal ISSN is headed by it, since
 * the convening organization is often the service that imported the review.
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
import { ISSN_PATTERN, isValidIssn, normalizeIssn } from '@/services/orcid/solr-query.js';
import type { PeerReview } from '@/services/orcid/types.js';
import { WITHHELD_RECORD_ERRORS } from '@/services/orcid/withheld-record.js';

/** Most reviews one page returns; a larger `limit` is clamped to it with a notice. */
const MAX_LIMIT = 1000;

/** Most `issns` entries one call accepts, raw count before deduplication. */
const MAX_ISSNS = 100;

/** Prefix {@link normalizeIssn} prepends (`issn:`). */
const CANONICAL_ISSN_PREFIX = 'issn:';

/** Normalize an accepted ISSN entry to canonical bare `XXXX-XXXX` (uppercase `X`). */
function normalizeBareIssn(value: string): string {
  return normalizeIssn(value).slice(CANONICAL_ISSN_PREFIX.length);
}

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

const PeerReviewInputSchema = z
  .object({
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
    issns: z
      .array(
        z
          .string()
          .trim()
          .regex(ISSN_PATTERN, {
            message: 'Each ISSN must be 1476-4687, 14764687, or issn:1476-4687.',
            abort: true,
          })
          .refine(isValidIssn, {
            message:
              'The ISSN is invalid — its ISO 3297 check digit does not match. Verify the ISSN and try again.',
          }),
      )
      .max(MAX_ISSNS, `Filter by at most ${MAX_ISSNS} ISSNs per call.`)
      .optional()
      .describe(
        'Keep only reviews whose journal groupIssn matches one of these ISSNs (at most 100 entries, before deduplication), before offset and limit apply. Accepts 1476-4687, 14764687, or issn:1476-4687 (case-insensitive prefix and X/x check digit) with ISO 3297 check-digit validation; pass both print and electronic ISSNs to cover a journal in one call. Duplicates differing by prefix, hyphenation, padding, or case deduplicate in first-occurrence order. Non-ISSN groups (orcid-generated, fundref, publons, ringgold) carry no groupIssn and drop out when issns is non-empty. An empty list applies no filter. Ignored when put_code is set.',
      ),
    year_from: z
      .number()
      .int()
      .optional()
      .describe(
        'Earliest completion year, inclusive. Either bound excludes and counts reviews without a completion year after ISSN filtering. Ignored with put_code.',
      ),
    year_to: z
      .number()
      .int()
      .optional()
      .describe(
        'Latest completion year, inclusive. Must be at least year_from. Ignored with put_code.',
      ),
    include_group_counts: z
      .boolean()
      .default(false)
      .describe(
        'Include counts and latest years for every matching group before paging. Ignored with put_code.',
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based offset into the matching reviews. Continue with nextOffset using the same filters. Ignored when put_code is set.',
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
  })
  .refine(
    ({ year_from, year_to }) =>
      year_from === undefined || year_to === undefined || year_from <= year_to,
    {
      path: ['year_from'],
      message: 'year_from must not be after year_to.',
    },
  );

const GroupCountSchema = z
  .object({
    groupId: z.string().optional().describe('Raw ORCID group ID. Absent for unidentified reviews.'),
    groupIssn: z.string().optional().describe('Journal ISSN for an ISSN group.'),
    count: z.number().describe('Matching reviews in this group.'),
    latestYear: z
      .number()
      .optional()
      .describe('Newest matching completion year, omitted if none is known.'),
  })
  .describe('One review group or the unidentified bucket.');

/** Count every match while retaining only the requested page in ORCID order. */
function summarizeReviews(
  reviews: PeerReview[],
  input: z.infer<typeof PeerReviewInputSchema>,
  limit: number,
) {
  const issnSet = input.issns?.length ? new Set(input.issns.map(normalizeBareIssn)) : undefined;
  const years = new Map<number | undefined, number>();
  const groups = new Map<string | undefined, z.infer<typeof GroupCountSchema>>();
  const peerReviews: PeerReview[] = [];
  let matchedCount = 0;
  let undated = 0;
  let issnMatches = 0;
  for (const review of reviews) {
    const { groupId, groupIssn, completionDate } = review;
    if (issnSet && (!groupIssn || !issnSet.has(groupIssn.toUpperCase()))) continue;
    issnMatches++;
    const digits = completionDate?.match(/^\d{4}/)?.[0];
    const year = digits === undefined ? undefined : Number(digits);
    if (year === undefined) {
      if (input.year_from !== undefined || input.year_to !== undefined) {
        undated++;
        continue;
      }
    } else if (
      (input.year_from !== undefined && year < input.year_from) ||
      (input.year_to !== undefined && year > input.year_to)
    )
      continue;

    if (matchedCount >= input.offset && peerReviews.length < limit) peerReviews.push(review);
    matchedCount++;
    years.set(year, (years.get(year) ?? 0) + 1);
    let group = groups.get(groupId);
    if (!group) {
      group = {
        count: 0,
        ...(groupId !== undefined && { groupId }),
        ...(groupIssn !== undefined && { groupIssn }),
      };
      groups.set(groupId, group);
    }
    group.count++;
    if (year !== undefined && (group.latestYear === undefined || year > group.latestYear))
      group.latestYear = year;
  }
  const yearCounts = Array.from(years, ([year, count]) => ({
    ...(year !== undefined && { year }),
    count,
  })).sort((a, b) => (b.year ?? -1) - (a.year ?? -1));
  const groupCounts = input.include_group_counts
    ? [...groups.values()].sort((a, b) => {
        if (a.groupId === b.groupId) return 0;
        if (a.groupId === undefined) return 1;
        if (b.groupId === undefined) return -1;
        return b.count - a.count || (a.groupId < b.groupId ? -1 : 1);
      })
    : undefined;
  const groupCount = groups.size - Number(groups.has(undefined));
  return {
    peerReviews,
    matchedCount,
    yearCounts,
    groupCount,
    groupCounts,
    issnSet,
    issnMatches,
    undated,
  };
}

/** The page header `format()` renders, including totals on empty or exhausted pages. */
function renderHeader(result: z.infer<typeof orcidGetPeerReviews.output>): string[] {
  const lines = [
    `## Peer Reviews for ORCID ${result.orcidId}`,
    `**URI:** ${result.orcidUri}`,
    `**View:** ${result.view}`,
    `**Total Reviews:** ${result.totalCount}`,
    `**Matched Reviews:** ${result.matchedCount}`,
    `**Returned:** ${result.reviewCount} (offset ${result.offset})`,
    `**Truncated:** ${result.truncated ? 'Yes' : 'No'}`,
    ...(result.nextOffset !== undefined ? [`**Next Offset:** ${result.nextOffset}`] : []),
  ];
  if (result.yearCounts) {
    const years = result.yearCounts.map(({ year, count }) => `${year ?? '(undated)'} ${count}`);
    lines.push(`**By Year:** ${years.join(', ') || '(none)'}`);
  }
  if (result.groupCount !== undefined) lines.push(`**Known Groups:** ${result.groupCount}`);
  if (result.groupCounts) {
    const groups = result.groupCounts.map(({ groupId, groupIssn, count, latestYear }) => {
      const id = groupId === undefined ? '(unidentified)' : singleLine(groupId);
      const issn = groupIssn === undefined ? '' : ` (ISSN ${singleLine(groupIssn)})`;
      const latest = latestYear === undefined ? '' : `, latest ${latestYear}`;
      return `${id}${issn} ${count}${latest}`;
    });
    lines.push(`**By Group:** ${groups.join('; ') || '(none)'}`);
  }
  return lines;
}

export const orcidGetPeerReviews = tool('orcid_get_peer_reviews', {
  title: 'Get ORCID Researcher Peer Reviews',
  description:
    'Fetch peer review activity for an ORCID researcher. Narrow summaries by journal issns (pass print and electronic ISSNs together) and inclusive completion year_from/year_to. Before paging, matchedCount, yearCounts and groupCount summarize matches across the full record. Set include_group_counts for counts and latest years by group, including non-ISSN groups such as fundref:* and orcid-generated:*. A group is not necessarily a journal. Summary rows include reviewer role, review type, completion date, putCode, groupId, groupIssn, external identifiers, sources and convening organization (often the importer, such as Publons). Use groupIssn to identify journals. Supply a summary putCode as put_code for one deposited review with evaluated subject details (subjectName, subjectType, subjectContainerName, subjectExternalId and subjectUrl for open reviews, omitted on blind reviews). Coverage varies by researcher.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: PeerReviewInputSchema,

  inputAliases: {
    orcid: 'orcid_id',
  },

  output: z.object({
    orcidId: z.string().describe('Normalized ORCID iD (bare format).'),
    orcidUri: z.string().describe('Full ORCID URI.'),
    view: z
      .enum(['summary', 'detail'])
      .default('summary')
      .describe('Paginated review summaries or one selected review detail.'),
    reviewCount: z.number().describe('Total number of peer review records returned.'),
    totalCount: z
      .number()
      .describe('Total peer reviews on the record before filtering and paging (1 in detail view).'),
    matchedCount: z
      .number()
      .describe(
        'Peer reviews matching the ISSN and year filters before paging, equal to totalCount unfiltered (1 in detail view).',
      ),
    yearCounts: z
      .array(
        z
          .object({
            year: z.number().optional().describe('Completion year, absent for undated reviews.'),
            count: z.number().describe('Number of matching reviews in this bucket.'),
          })
          .describe('One completion year or the undated bucket.'),
      )
      .optional()
      .describe(
        'Matching reviews by year before paging, newest first and undated last. Summary only.',
      ),
    groupCount: z
      .number()
      .optional()
      .describe(
        'Distinct known group IDs across all matches. Print and electronic ISSNs count separately. Summary only.',
      ),
    groupCounts: z
      .array(GroupCountSchema)
      .optional()
      .describe(
        'All matching groups by descending count then ascending ID, unidentified last. Only in summary view with include_group_counts.',
      ),
    offset: z
      .number()
      .describe(
        'Zero-based offset into the matching reviews applied to this page (0 in detail view).',
      ),
    nextOffset: z
      .number()
      .optional()
      .describe(
        'First omitted matching review offset. Pass with the same filters to continue paging. Absent on final, empty, past-end, or detail responses.',
      ),
    truncated: z
      .boolean()
      .describe('True when more matching reviews remain after this page (false in detail view).'),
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
              .describe('Reviewer role (reviewer, editor, member, chair, or organizer).'),
            reviewType: z.string().optional().describe('Review type (review or evaluation).'),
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

  // Agent-facing context: empty-result, no-match, clamp, past-end, and deprecated-iD
  // notices surface in structuredContent and content[] without occupying the domain return.
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Deprecated-iD disclosure naming the primary iD, requested/effective limit disclosure, missing-year exclusions, no-match, past-end or empty-history guidance.',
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
      ...(input.issns?.length && { issnCount: input.issns.length }),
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
        matchedCount: 1,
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
    const {
      peerReviews,
      matchedCount,
      yearCounts,
      groupCount,
      groupCounts,
      issnSet,
      issnMatches,
      undated,
    } = summarizeReviews(reviews, input, limit);
    const endOffset = input.offset + peerReviews.length;
    const truncated = endOffset < matchedCount;

    const filters = [
      issnSet && `issns: ${[...issnSet].join(', ')}`,
      input.year_from !== undefined && `year_from: ${input.year_from}`,
      input.year_to !== undefined && `year_to: ${input.year_to}`,
    ]
      .filter(Boolean)
      .join('; ');
    const notice = joinNotices(
      deprecatedIdNotice(requestedId, bareId),
      clampNotice('limit', input.limit, limit, 'reviews'),
      undated > 0 &&
        (undated === 1
          ? '1 review without a completion year was left out by the year filter.'
          : `${undated} reviews without a completion year were left out by the year filter.`),
      totalCount === 0
        ? 'No peer review records found. Reviews reach ORCID from the researcher or from member organizations that import them, so coverage varies; absence does not mean no review activity.'
        : issnSet && issnMatches === 0
          ? `No peer review on this record matches ${issnSet.size === 1 ? 'ISSN' : 'ISSNs'} ${[...issnSet].join(', ')} (totalCount ${totalCount}). Non-ISSN groups (orcid-generated, fundref, publons, ringgold) carry no groupIssn; omit issns to page through every review.`
          : matchedCount === 0
            ? `No peer reviews match the filters (${filters}) (totalCount ${totalCount}). Drop or widen a filter.`
            : input.offset >= matchedCount &&
              `Offset ${input.offset} exceeds matchedCount (${matchedCount}). Reduce offset to page through the reviews.`,
    );

    ctx.log.info('orcid_get_peer_reviews completed', {
      orcidId: bareId,
      view: 'summary',
      reviewCount: peerReviews.length,
      matchedCount,
      totalCount,
      truncated,
    });

    if (notice) ctx.enrich.notice(notice);

    return {
      orcidId: bareId,
      orcidUri,
      view: 'summary' as const,
      reviewCount: peerReviews.length,
      totalCount,
      matchedCount,
      yearCounts,
      groupCount,
      ...(groupCounts && { groupCounts }),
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
