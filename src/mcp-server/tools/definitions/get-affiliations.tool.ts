/**
 * @fileoverview Fetch affiliation records (employment, education, invited positions,
 * distinctions, memberships, qualifications, services) for an ORCID researcher.
 * @module mcp-server/tools/definitions/get-affiliations.tool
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
import { clampNotice, joinNotices } from '@/mcp-server/tools/notices.js';
import { SourceSchema, sourcesText } from '@/mcp-server/tools/record-sources.js';
import { singleLine } from '@/mcp-server/tools/third-party-text.js';
import { checksRecord, resolveAffiliationTypes } from '@/services/orcid/normalizers.js';
import { orcidIdSchema } from '@/services/orcid/orcid-id.js';
import {
  getOrcidService,
  incompatibleResponse,
  normalizeOrcidId,
} from '@/services/orcid/orcid-service.js';
import { WITHHELD_RECORD_ERRORS } from '@/services/orcid/withheld-record.js';

const MAX_LIMIT = 1000;
const AFFILIATION_TYPES = [
  'employment',
  'education',
  'invited-positions',
  'distinctions',
  'memberships',
  'qualifications',
  'services',
  'all',
] as const;

const ExternalIdSchema = z
  .object({
    type: z.string().describe('Identifier type (e.g. issn, uri, doi).'),
    value: z.string().describe('Identifier value.'),
    url: z.string().optional().describe('Resolver URL for this identifier, if available.'),
    relationship: z
      .string()
      .optional()
      .describe('Relationship to the affiliation (self or part-of).'),
  })
  .describe('External identifier for the affiliation.');

export const orcidGetAffiliations = tool('orcid_get_affiliations', {
  title: 'Get ORCID Researcher Affiliations',
  description:
    'Fetch affiliations for an ORCID researcher. Select employment and education (default), invited-positions, distinctions, memberships, qualifications, services, or all with types. Returns the first 25 entries by default. Pass nextOffset as offset with the same types to continue, or raise limit. totalCount and typeCounts cover all selected sections before paging. Entries include organization names, addresses (including region), ROR/GRID/Ringgold identifiers, departments, roles, dates, deposited external identifiers (such as journal ISSNs on editorial service entries), and sources. A missing end date does not establish a current post. lastModifiedDate shows when the entry last changed. Each source identifies who added the entry, and selfAsserted distinguishes the researcher from a member organization such as a university. Absence does not mean no affiliation.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z.object({
    orcid_id: orcidIdSchema,
    types: z
      .array(
        z
          .enum(AFFILIATION_TYPES)
          .describe('Affiliation section type. Use "all" to include all section types.'),
      )
      // An explicit [] would select no section and read as an empty record.
      .min(
        1,
        'Request at least one affiliation type, such as ["employment"] or ["all"], or omit types to get employment and education.',
      )
      .default(['employment', 'education'])
      .describe(
        'Which affiliation types to return. Defaults to employment and education. Use ["all"] to get every section.',
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based first entry across the selected sections (default 0). Continue with nextOffset.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(10000)
      .default(25)
      .describe(
        'Entries per page (default 25). Values above 1,000 return at most 1,000 with a notice.',
      ),
  }),

  inputAliases: {
    orcid: 'orcid_id',
  },

  output: z.object({
    orcidId: z.string().describe('Normalized ORCID iD (bare format).'),
    orcidUri: z.string().describe('Full ORCID URI.'),
    affiliationCount: z.number().describe('Number of affiliation entries on this page.'),
    totalCount: z.number().describe('Entries in all selected sections before paging.'),
    typeCounts: z
      .array(
        z
          .object({
            type: z.string().describe('Selected affiliation section.'),
            count: z.number().describe('Entries in this section before paging, including zero.'),
          })
          .describe('One selected section and its full entry count.'),
      )
      .describe(
        'Counts in section order, expanding all to seven sections. Counts sum to totalCount.',
      ),
    offset: z.number().describe('Zero-based offset into the selected entries.'),
    nextOffset: z.number().optional().describe('Offset of the next page, omitted at the end.'),
    truncated: z.boolean().describe('True when more entries follow this page.'),
    affiliations: z
      .array(
        z
          .object({
            type: z
              .string()
              .describe(
                'Affiliation section type (employment, education, invited-positions, etc.).',
              ),
            organization: z
              .object({
                name: z.string().optional().describe('Organization name.'),
                city: z.string().optional().describe('City of the organization.'),
                region: z
                  .string()
                  .optional()
                  .describe('State, province, or region of the organization.'),
                country: z.string().optional().describe('Country of the organization.'),
                disambiguatedId: z
                  .string()
                  .optional()
                  .describe(
                    'Disambiguated organization identifier (ROR URL, GRID ID, or Ringgold ID).',
                  ),
                disambiguationSource: z
                  .string()
                  .optional()
                  .describe('Source of the disambiguation (ROR, GRID, or RINGGOLD).'),
              })
              .optional()
              .describe('Organization details.'),
            department: z
              .string()
              .optional()
              .describe('Department or unit within the organization.'),
            role: z.string().optional().describe('Job title or role.'),
            startDate: z.string().optional().describe('Start date (YYYY, YYYY-MM, or YYYY-MM-DD).'),
            endDate: z
              .string()
              .optional()
              .describe(
                'End date (YYYY, YYYY-MM, or YYYY-MM-DD). Absent when none was deposited, which does not establish that the post is current: an entry nobody closed has no end date either. lastModifiedDate says when the entry last changed.',
              ),
            lastModifiedDate: z
              .string()
              .optional()
              .describe(
                'When this entry last changed on ORCID (ISO 8601 UTC). A change date, not a confirmation: it does not mean anyone confirmed the post then. Omitted when ORCID sends none.',
              ),
            url: z.string().optional().describe('URL for the affiliation record, if provided.'),
            externalIds: z
              .array(ExternalIdSchema)
              .describe(
                'External identifiers deposited on this affiliation (e.g. journal ISSN on an editorial service entry). Empty when none was deposited.',
              ),
            sources: z
              .array(SourceSchema)
              .describe(
                'The party that added this affiliation to the ORCID record — the researcher, or a member organization such as a university research information system. Empty when ORCID records no source.',
              ),
          })
          .describe('Affiliation record.'),
      )
      .describe('Affiliation entries on this page in section and upstream summary order.'),
    requestedTypes: z
      .array(z.string().describe('Affiliation type.'))
      .describe(
        'Unique caller affiliation selectors in first-occurrence order, retaining all when requested.',
      ),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance for empty selections, offsets past the last entry, reduced limits, merged iDs or an inconclusive merge check.',
      ),
  },

  errors: [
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
    const requestedTypes = [...new Set(input.types)];
    const sections = resolveAffiliationTypes(requestedTypes);
    ctx.log.info('orcid_get_affiliations', { orcidId: input.orcid_id, types: input.types });

    const requestedId = normalizeOrcidId(input.orcid_id);
    const profileNotFound = () =>
      ctx.fail('profile_not_found', `ORCID iD ${requestedId} not found`);
    const fetchSections = async (id: string) => {
      try {
        return await service.getAffiliations(id, requestedTypes, ctx);
      } catch (err) {
        if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound)
          throw profileNotFound();
        throw err;
      }
    };
    let record = await fetchSections(requestedId);
    let mergeUnchecked = false;
    if (
      record.data.length === 0 &&
      record.orcidId === requestedId &&
      !sections.some(checksRecord)
    ) {
      const check = await checkMerge(service, requestedId, ctx);
      if (check.status === 'not_found') throw profileNotFound();
      mergeUnchecked = check.status === 'failed';
      if (check.status === 'answered' && check.orcidId !== requestedId) {
        record = await fetchSections(check.orcidId);
        if (record.orcidId !== check.orcidId) throw incompatibleResponse();
      }
    }
    const { orcidId: bareId, data: entries } = record;
    const totalCount = entries.length;
    const counts = new Map<string, number>();
    for (const { type } of entries) counts.set(type, (counts.get(type) ?? 0) + 1);
    const typeCounts = sections.map((type) => ({ type, count: counts.get(type) ?? 0 }));
    const limit = Math.min(input.limit, MAX_LIMIT);
    const affiliations = entries.slice(input.offset, input.offset + limit);
    const endOffset = input.offset + affiliations.length;
    const truncated = endOffset < totalCount;

    ctx.log.info('orcid_get_affiliations completed', {
      orcidId: bareId,
      totalCount,
      offset: input.offset,
      affiliationCount: affiliations.length,
    });

    const notice = joinNotices(
      mergeUnchecked && mergeCheckFailedNotice(requestedId, 'empty-summary'),
      deprecatedIdNotice(requestedId, bareId),
      clampNotice('limit', input.limit, limit, 'affiliations'),
      totalCount === 0
        ? `No affiliations found for the requested types (${requestedTypes.join(', ')}). They may be set to private, or neither the researcher nor a member organization added any; absence does not mean no affiliation.`
        : input.offset >= totalCount &&
            `Offset ${input.offset} is at or beyond totalCount (${totalCount}). Reduce offset to page through the selected affiliations.`,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      orcidId: bareId,
      orcidUri: `https://orcid.org/${bareId}`,
      affiliationCount: affiliations.length,
      totalCount,
      typeCounts,
      offset: input.offset,
      ...(truncated && { nextOffset: endOffset }),
      truncated,
      affiliations,
      requestedTypes,
    };
  },

  format: (result) => {
    const lines: string[] = [
      `## Affiliations for ORCID ${result.orcidId}`,
      `**URI:** ${result.orcidUri}`,
      `**Types Requested:** ${result.requestedTypes.join(', ')}`,
      `**Total Affiliations:** ${result.totalCount}`,
      `**Returned:** ${result.affiliationCount} (offset ${result.offset})`,
      `**Truncated:** ${result.truncated ? 'Yes' : 'No'}`,
    ];
    if (result.nextOffset !== undefined) lines.push(`**Next Offset:** ${result.nextOffset}`);
    lines.push(
      `**By Type:** ${result.typeCounts.map(({ type, count }) => `${type} ${count}`).join(', ')}`,
    );

    const byType = Map.groupBy(result.affiliations, (entry) => entry.type);
    for (const [type, affs] of byType) {
      lines.push('', `### ${type.charAt(0).toUpperCase() + type.slice(1).replace(/-/g, ' ')}`);
      for (const a of affs) {
        const orgName = a.organization?.name ?? 'Unknown organization';
        lines.push(`**${singleLine(orgName)}**`);
        if (a.department) lines.push(`  Department: ${singleLine(a.department)}`);
        if (a.role) lines.push(`  Role: ${singleLine(a.role)}`);
        // A missing end date is unstated, not ongoing: a start-only entry renders `Start:`.
        const dateRange = formatDateRange(a.startDate, a.endDate);
        if (dateRange) lines.push(`  Dates: ${dateRange}`);
        if (a.lastModifiedDate) lines.push(`  Last modified: ${a.lastModifiedDate}`);
        if (a.organization?.city) lines.push(`  City: ${singleLine(a.organization.city)}`);
        if (a.organization?.region) lines.push(`  Region: ${singleLine(a.organization.region)}`);
        if (a.organization?.country) lines.push(`  Country: ${a.organization.country}`);
        if (a.organization?.disambiguatedId) {
          lines.push(
            `  Org ID: ${singleLine(a.organization.disambiguatedId)} (${singleLine(a.organization.disambiguationSource ?? 'unknown source')})`,
          );
        }
        if (a.url) lines.push(`  URL: ${singleLine(a.url)}`);
        if (a.externalIds.length) {
          lines.push(`  IDs: ${formatExternalIds(a.externalIds)}`);
        }
        const sources = sourcesText(a.sources);
        if (sources) lines.push(`  Sources: ${sources}`);
        lines.push('');
      }
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
