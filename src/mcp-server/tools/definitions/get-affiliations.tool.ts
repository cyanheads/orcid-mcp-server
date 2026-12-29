/**
 * @fileoverview Fetch affiliation records (employment, education, invited positions,
 * distinctions, memberships, qualifications, services) for an ORCID researcher.
 * @module mcp-server/tools/definitions/get-affiliations.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { deprecatedIdNotice } from '@/mcp-server/tools/deprecated-id-notice.js';
import { formatExternalIds } from '@/mcp-server/tools/external-ids.js';
import { formatDateRange } from '@/mcp-server/tools/format-date-range.js';
import { joinNotices } from '@/mcp-server/tools/notices.js';
import { SourceSchema, sourcesText } from '@/mcp-server/tools/record-sources.js';
import { singleLine } from '@/mcp-server/tools/third-party-text.js';
import { orcidIdSchema } from '@/services/orcid/orcid-id.js';
import {
  getOrcidService,
  normalizeOrcidId,
  type RecordResult,
} from '@/services/orcid/orcid-service.js';
import type { Affiliation } from '@/services/orcid/types.js';
import { WITHHELD_RECORD_ERRORS } from '@/services/orcid/withheld-record.js';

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
    'Fetch affiliation records for an ORCID researcher. The `types` parameter controls which affiliation sections to return: employment, education, invited-positions, distinctions, memberships, qualifications, services, or all. Default is employment and education. Returns organization names, addresses (including region), disambiguated organization identifiers (ROR/GRID/Ringgold), departments, roles, date ranges, when each entry last changed on ORCID (lastModifiedDate), deposited external identifiers (such as journal ISSNs on editorial service entries), and sources. An entry with no end date is open as deposited, which does not establish a current post; lastModifiedDate shows how long it has gone unchanged. Affiliations come from the researcher or from member organizations such as a university research information system; sources names who added each, and selfAsserted tells the two apart. Absence does not mean no affiliation.',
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
  }),

  inputAliases: {
    orcid: 'orcid_id',
  },

  output: z.object({
    orcidId: z.string().describe('Normalized ORCID iD (bare format).'),
    orcidUri: z.string().describe('Full ORCID URI.'),
    affiliationCount: z.number().describe('Total number of affiliation records returned.'),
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
      .describe('Affiliation records for the requested types.'),
    requestedTypes: z
      .array(z.string().describe('Affiliation type.'))
      .describe(
        'Unique caller affiliation selectors in first-occurrence order, retaining all when requested.',
      ),
  }),

  // Agent-facing context: empty-result notice surfaces in structuredContent and content[]
  // without occupying the domain return.
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Note when no affiliations were found — they may be private, or neither the researcher nor a member organization added any — or when a deprecated iD was served from its primary iD.',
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
    ctx.log.info('orcid_get_affiliations', { orcidId: input.orcid_id, types: input.types });

    let record: RecordResult<Affiliation[]>;
    try {
      record = await service.getAffiliations(input.orcid_id, requestedTypes, ctx);
    } catch (err) {
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw ctx.fail(
          'profile_not_found',
          `ORCID iD ${normalizeOrcidId(input.orcid_id)} not found`,
        );
      }
      throw err;
    }
    const { orcidId: bareId, data: affiliations } = record;

    ctx.log.info('orcid_get_affiliations completed', {
      orcidId: bareId,
      affiliationCount: affiliations.length,
    });

    const notice = joinNotices(
      deprecatedIdNotice(normalizeOrcidId(input.orcid_id), bareId),
      affiliations.length === 0 &&
        `No affiliations found for the requested types (${requestedTypes.join(', ')}). They may be set to private, or neither the researcher nor a member organization added any; absence does not mean no affiliation.`,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      orcidId: bareId,
      orcidUri: `https://orcid.org/${bareId}`,
      affiliationCount: affiliations.length,
      affiliations,
      requestedTypes,
    };
  },

  format: (result) => {
    const lines: string[] = [
      `## Affiliations for ORCID ${result.orcidId}`,
      `**URI:** ${result.orcidUri}`,
      `**Types Requested:** ${result.requestedTypes.join(', ')}`,
      `**Total Affiliations:** ${result.affiliationCount}`,
    ];

    if (result.affiliations.length === 0) {
      return [{ type: 'text', text: lines.join('\n') }];
    }

    // Group by type for readability
    const byType = new Map<string, typeof result.affiliations>();
    for (const a of result.affiliations) {
      const group = byType.get(a.type) ?? [];
      group.push(a);
      byType.set(a.type, group);
    }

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
