/**
 * @fileoverview List research resources (equipment, facilities, compute allocations, etc.)
 * associated with an ORCID researcher.
 * @module mcp-server/tools/definitions/get-research-resources
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  checkMerge,
  deprecatedIdNotice,
  mergeCheckFailedNotice,
} from '@/mcp-server/tools/deprecated-id-notice.js';
import { formatExternalIds } from '@/mcp-server/tools/external-ids.js';
import { formatDateRange } from '@/mcp-server/tools/format-date-range.js';
import { joinNotices } from '@/mcp-server/tools/notices.js';
import { SourceSchema, sourcesText } from '@/mcp-server/tools/record-sources.js';
import { singleLine } from '@/mcp-server/tools/third-party-text.js';
import { orcidIdSchema } from '@/services/orcid/orcid-id.js';
import { getOrcidService, normalizeOrcidId } from '@/services/orcid/orcid-service.js';
import type {
  Organization,
  ResearchResource,
  ResearchResourceItem,
} from '@/services/orcid/types.js';
import { WITHHELD_RECORD_ERRORS } from '@/services/orcid/withheld-record.js';

const ExternalIdSchema = z
  .object({
    type: z.string().describe('Identifier type (e.g. uri, doi, grant_number).'),
    value: z.string().describe('Identifier value.'),
    url: z.string().optional().describe('Resolver URL for this identifier, if available.'),
    relationship: z.string().optional().describe('Relationship to the resource (self or part-of).'),
  })
  .describe('External identifier for the research resource.');

const OrgSchema = z
  .object({
    name: z.string().optional().describe('Organization name.'),
    city: z.string().optional().describe('City of the organization.'),
    region: z.string().optional().describe('State, province, or region of the organization.'),
    country: z.string().optional().describe('Country code of the organization.'),
    disambiguatedId: z
      .string()
      .optional()
      .describe('Disambiguated organization ID (e.g. ROR or GRID identifier).'),
    disambiguationSource: z
      .string()
      .optional()
      .describe('Source of the disambiguation ID (e.g. ROR, GRID, RINGGOLD).'),
  })
  .describe('Hosting organization for the research resource.');

/** Detail items per page when item_limit is omitted. */
const DEFAULT_ITEM_LIMIT = 25;
/** Most detail items one page returns; a larger item_limit is reduced with a notice. */
const MAX_ITEM_LIMIT = 100;

export const orcidGetResearchResources = tool('orcid_get_research_resources', {
  title: 'Get ORCID Research Resources',
  description:
    'List allocation proposals for an ORCID researcher, or supply put_code from a summary record to retrieve its actual resource items. Summary is the default view and includes every proposal host, identifiers, access period, and source provenance; hostOrganization remains the first proposal host. Detail adds item names, types, all operators, identifiers, and URLs, paged by item_offset and item_limit (both require put_code); continue at nextItemOffset with the same put_code. Most researchers have no entries; allocation systems such as ACCESS deposit these records.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z.object({
    orcid_id: orcidIdSchema,
    put_code: z
      .number()
      .int()
      .positive()
      .safe()
      .optional()
      .describe('Proposal put-code from summary mode; selects the full allocation detail.'),
    item_offset: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('Detail item offset. Default 0; requires put_code.'),
    // No .default(): detail_required detects paging without put_code by an explicit value.
    item_limit: z
      .number()
      .int()
      .min(1)
      .max(10_000)
      .optional()
      .describe(
        `Items per detail page. Default ${DEFAULT_ITEM_LIMIT}; a larger value returns at most ${MAX_ITEM_LIMIT} and says so. Requires put_code.`,
      ),
  }),

  inputAliases: {
    orcid: 'orcid_id',
  },

  output: z.object({
    orcidId: z.string().describe('Normalized ORCID iD (bare format).'),
    orcidUri: z.string().describe('Full ORCID URI.'),
    view: z.enum(['summary', 'detail']).describe('Summary list or selected allocation detail.'),
    putCode: z.number().optional().describe('Selected proposal put-code in detail mode.'),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'Detail-page indicator: true exactly when the selected resource has allocation items remaining after this page; mirrors itemsTruncated. Absent in summary mode.',
      ),
    itemLimitNotice: z
      .string()
      .optional()
      .describe('Notice when the requested item limit is reduced to the effective maximum of 100.'),
    resourceCount: z.number().describe('Total number of research resources returned.'),
    resources: z
      .array(
        z
          .object({
            putCode: z.number().describe('Put-code of this research resource record.'),
            title: z.string().optional().describe('Resource or proposal title.'),
            hostOrganization: OrgSchema.optional().describe(
              'Organization that hosts or manages the resource.',
            ),
            proposalHosts: z
              .array(OrgSchema)
              .optional()
              .describe('All proposal hosts in upstream order; separate from item operators.'),
            items: z
              .array(
                z
                  .object({
                    name: z.string().optional().describe('Allocated resource name.'),
                    type: z.string().optional().describe('Allocated resource type.'),
                    hosts: z
                      .array(OrgSchema)
                      .describe(
                        'All item operators in upstream order; missing host details remain unknown.',
                      ),
                    externalIds: z.array(ExternalIdSchema).describe('Deposited item identifiers.'),
                    url: z.string().optional().describe('Deposited item URL.'),
                  })
                  .describe('One deposited allocation item.'),
              )
              .optional()
              .describe('Selected page of allocation items in detail mode.'),
            itemCount: z.number().optional().describe('Total deposited allocation items.'),
            returnedItemCount: z.number().optional().describe('Items returned on this page.'),
            itemOffset: z.number().optional().describe('Requested detail item offset.'),
            nextItemOffset: z
              .number()
              .optional()
              .describe('First omitted item offset; absent when no items remain.'),
            itemsTruncated: z
              .boolean()
              .optional()
              .describe('Whether more allocation items remain after this page.'),
            externalIds: z
              .array(ExternalIdSchema)
              .describe('External identifiers for the resource (often a portal URI).'),
            startDate: z
              .string()
              .optional()
              .describe('Access or allocation start date (YYYY, YYYY-MM, or YYYY-MM-DD).'),
            endDate: z
              .string()
              .optional()
              .describe('Access or allocation end date (YYYY, YYYY-MM, or YYYY-MM-DD).'),
            url: z.string().optional().describe('URL for the resource or allocation record.'),
            sources: z
              .array(SourceSchema)
              .describe(
                'The party that added this resource to the ORCID record — usually the allocation system that granted it. Empty when ORCID records no source.',
              ),
          })
          .describe('Research resource record.'),
      )
      .describe('Research resources associated with this ORCID iD.'),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Notes on this answer, in order: that the iD could not be checked for a merge into another iD (an empty result is then unconfirmed; call again), that a deprecated iD was served from its primary iD, that no research resources were found (this section is sparsely populated across ORCID profiles), or that a detail offset is at or beyond the end of a nonempty allocation (reduce item_offset).',
      ),
  },

  errors: [
    {
      reason: 'detail_required',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'Item paging arguments are supplied without put_code.',
      recovery: 'Supply put_code from a summary record before paging allocation items.',
    },
    {
      reason: 'resource_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The selected allocation detail does not exist or is not public.',
      recovery: 'Fetch the summary list and choose a public resource put-code.',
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
    ctx.log.info('orcid_get_research_resources', { orcidId: input.orcid_id });

    if (
      input.put_code === undefined &&
      (input.item_offset !== undefined || input.item_limit !== undefined)
    ) {
      throw ctx.fail('detail_required');
    }
    const requestedId = normalizeOrcidId(input.orcid_id);
    const profileNotFound = () =>
      ctx.fail('profile_not_found', `ORCID iD ${requestedId} not found`);
    if (input.put_code !== undefined) {
      const putCode = input.put_code;
      const fetchDetail = async (orcidId: string) => {
        try {
          return await service.getResearchResourceDetail(orcidId, putCode, ctx);
        } catch (error) {
          if (error instanceof McpError && error.code === JsonRpcErrorCode.NotFound) return;
          throw error;
        }
      };
      // ORCID answers allocation detail for a deprecated iD with 404 instead of redirecting it,
      // and answers an unknown iD with the same 404. On a 404, /person separates the cases:
      // 404 means the iD itself is unknown (profile_not_found), a redirect names the primary
      // iD to re-fetch, and a check that could not run keeps resource_not_found and says so.
      let record = await fetchDetail(input.orcid_id);
      if (!record) {
        const check = await checkMerge(service, requestedId, ctx);
        if (check.status === 'not_found') throw profileNotFound();
        if (check.status === 'failed')
          throw ctx.fail(
            'resource_not_found',
            `Allocation ${putCode} was not found. ${mergeCheckFailedNotice(requestedId, 'missing-allocation')}`,
          );
        if (check.status === 'answered' && check.orcidId !== requestedId)
          record = await fetchDetail(check.orcidId);
      }
      if (!record) throw ctx.fail('resource_not_found');
      const { orcidId: bareId, data: detail } = record;
      const offset = input.item_offset ?? 0;
      const requestedLimit = input.item_limit ?? DEFAULT_ITEM_LIMIT;
      const { items, ...proposal } = detail;
      const notice = joinNotices(
        deprecatedIdNotice(requestedId, bareId),
        items.length > 0 &&
          offset >= items.length &&
          `Item offset ${offset} is at or beyond itemCount (${items.length}). Reduce item_offset to page through the allocation items.`,
      );
      if (notice) ctx.enrich.notice(notice);
      const page = items.slice(offset, offset + Math.min(requestedLimit, MAX_ITEM_LIMIT));
      const next = offset + page.length;
      const more = next < items.length;
      return {
        orcidId: bareId,
        orcidUri: `https://orcid.org/${bareId}`,
        view: 'detail' as const,
        putCode,
        truncated: more,
        ...(requestedLimit > MAX_ITEM_LIMIT && {
          itemLimitNotice: `Requested item_limit ${requestedLimit}; effective maximum is ${MAX_ITEM_LIMIT} items per page.`,
        }),
        resourceCount: 1,
        resources: [
          {
            ...proposal,
            items: page,
            itemCount: items.length,
            returnedItemCount: page.length,
            itemOffset: offset,
            itemsTruncated: more,
            ...(more && { nextItemOffset: next }),
          },
        ],
      };
    }

    const fetchSummary = async (orcidId: string) => {
      try {
        return await service.getResearchResources(orcidId, ctx);
      } catch (error) {
        if (error instanceof McpError && error.code === JsonRpcErrorCode.NotFound)
          throw profileNotFound();
        throw error;
      }
    };
    // The /research-resources endpoint is unique among ORCID sections: it returns
    // HTTP 200 {"group":[]} for non-existent and deprecated iDs alike instead of a 404 or
    // a redirect, so an empty result is ambiguous (genuinely empty, no such record, or a
    // merged record). Disambiguate by fetching /person, which 404s for a non-existent iD
    // and redirects a deprecated one to its primary, whose resources are then fetched.
    // Only on the empty path — a populated result already proves the record exists, so
    // no extra round-trip there. A /person 404 is the answer (profile_not_found); a check
    // that could not run keeps the empty summary and says so.
    let record = await fetchSummary(input.orcid_id);
    let mergeUnchecked = false;
    if (record.data.length === 0) {
      const check = await checkMerge(service, requestedId, ctx);
      if (check.status === 'not_found') throw profileNotFound();
      mergeUnchecked = check.status === 'failed';
      if (check.status === 'answered' && check.orcidId !== record.orcidId)
        record = await fetchSummary(check.orcidId);
    }

    const { orcidId: bareId, data: resources } = record;
    ctx.log.info('orcid_get_research_resources completed', {
      orcidId: bareId,
      resourceCount: resources.length,
    });

    const notice = joinNotices(
      mergeUnchecked && mergeCheckFailedNotice(requestedId, 'empty-summary'),
      deprecatedIdNotice(requestedId, bareId),
      resources.length === 0 &&
        'No research resources found. This ORCID section is sparsely populated — most researchers have no entries. Resources are typically deposited by allocation systems (e.g. ACCESS, XSEDE) rather than self-reported.',
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      view: 'summary' as const,
      orcidId: bareId,
      orcidUri: `https://orcid.org/${bareId}`,
      resourceCount: resources.length,
      resources,
    };
  },

  format: renderResources,
});

type PagedResource = ResearchResource & {
  items?: ResearchResourceItem[];
  itemCount?: number;
  returnedItemCount?: number;
  itemOffset?: number;
  nextItemOffset?: number;
  itemsTruncated?: boolean;
};
type ResourceResult = {
  orcidId: string;
  orcidUri: string;
  resourceCount: number;
  resources: PagedResource[];
  view: 'summary' | 'detail';
  putCode?: number;
  truncated?: boolean;
  itemLimitNotice?: string;
};

/** Render the complete proposal and allocation page on the text surface. */
function renderResources(result: ResourceResult): { type: 'text'; text: string }[] {
  const lines: string[] = [
    `## Research Resources for ORCID ${result.orcidId}`,
    `**URI:** ${result.orcidUri}`,
    `**Total Resources:** ${result.resourceCount}`,
    `**View:** ${result.view}`,
    ...(result.putCode !== undefined ? [`**Selected put-code:** ${result.putCode}`] : []),
    ...(result.truncated !== undefined
      ? [`**Allocation items truncated:** ${result.truncated}`]
      : []),
    ...(result.itemLimitNotice ? [`**Item limit:** ${result.itemLimitNotice}`] : []),
  ];

  if (result.resources.length === 0) {
    return [{ type: 'text', text: lines.join('\n') }];
  }

  lines.push('');
  for (const r of result.resources) {
    lines.push(`### ${singleLine(r.title ?? '(untitled)')}`);
    lines.push(`**Put-code:** ${r.putCode}`);
    if (r.hostOrganization) {
      const org = r.hostOrganization;
      const parts: string[] = [];
      if (org.name) parts.push(singleLine(org.name));
      if (org.city) parts.push(singleLine(org.city));
      if (org.region) parts.push(singleLine(org.region));
      if (org.country) parts.push(org.country);
      if (parts.length) lines.push(`**Host:** ${parts.join(', ')}`);
      if (org.disambiguatedId) {
        lines.push(
          `**Host ID:** ${singleLine(org.disambiguatedId)} (${singleLine(org.disambiguationSource ?? 'unknown source')})`,
        );
      }
    }
    const period = formatDateRange(r.startDate, r.endDate);
    if (period) lines.push(`**Period:** ${period}`);
    if (r.url) lines.push(`**URL:** ${singleLine(r.url)}`);
    if (r.externalIds.length) {
      lines.push(`**IDs:** ${formatExternalIds(r.externalIds)}`);
    }
    const sources = sourcesText(r.sources);
    if (sources) lines.push(`**Sources:** ${sources}`);
    if (r.proposalHosts) {
      lines.push(`**Proposal hosts:** ${r.proposalHosts.length}`);
      r.proposalHosts.forEach((org, index) => {
        // The compatible Host/Host ID lines above already render the first host.
        if (index === 0 && JSON.stringify(org) === JSON.stringify(r.hostOrganization)) {
          if (!org.disambiguatedId && org.disambiguationSource)
            lines.push(`**Host ID source:** ${singleLine(org.disambiguationSource)}`);
          return;
        }
        lines.push(...renderOrganization(org, `Proposal host ${index + 1}`));
      });
    }
    if (r.items) {
      lines.push(
        `**Items:** ${r.returnedItemCount} / ${r.itemCount} | **Item offset:** ${r.itemOffset} | **Items truncated:** ${r.itemsTruncated}`,
      );
      if (r.nextItemOffset !== undefined) lines.push(`**Next item offset:** ${r.nextItemOffset}`);
      for (const item of r.items) {
        lines.push(`#### ${singleLine(item.name ?? '(unnamed)')}`);
        if (item.type) lines.push(`**Type:** ${singleLine(item.type)}`);
        lines.push(`**Item hosts:** ${item.hosts.length}`);
        item.hosts.forEach((org, index) => {
          lines.push(...renderOrganization(org, `Item host ${index + 1}`));
        });
        if (item.externalIds.length)
          lines.push(`**Item IDs:** ${formatExternalIds(item.externalIds)}`);
        if (item.url) lines.push(`**Item URL:** ${singleLine(item.url)}`);
      }
    }
    lines.push('');
  }

  return [{ type: 'text', text: lines.join('\n') }];
}

/** Render every known organization field; an empty organization stays explicitly unknown. */
function renderOrganization(org: Organization, label: string): string[] {
  const parts = [org.name, org.city, org.region, org.country]
    .filter((value) => value !== undefined)
    .map(singleLine);
  const lines = [`**${label}:** ${parts.length ? parts.join(', ') : '(not recorded)'}`];
  if (org.disambiguatedId) lines.push(`**${label} ID:** ${singleLine(org.disambiguatedId)}`);
  if (org.disambiguationSource)
    lines.push(`**${label} ID source:** ${singleLine(org.disambiguationSource)}`);
  return lines;
}
