/**
 * @fileoverview Fetch funding records for a researcher from ORCID: grants, contracts,
 * awards, and salary awards with funder names, grant numbers, funding periods, and the
 * deposits behind each grouped award, or one selected deposit with its amount, description,
 * funding subtype, and contributors. ORCID returns the whole list in one response, so the
 * grant-number filter runs locally over all of it, and offset/limit then page the filtered list
 * by count.
 * @module mcp-server/tools/definitions/get-funding.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import {
  checkMerge,
  deprecatedIdNotice,
  existenceCheckFailedNotice,
} from '@/mcp-server/tools/deprecated-id-notice.js';
import { formatExternalIds } from '@/mcp-server/tools/external-ids.js';
import { formatDateRange } from '@/mcp-server/tools/format-date-range.js';
import { clampNotice, joinNotices } from '@/mcp-server/tools/notices.js';
import {
  DatedDepositSchema,
  depositsText,
  SourceSchema,
  sourcesText,
} from '@/mcp-server/tools/record-sources.js';
import { blockquote, singleLine } from '@/mcp-server/tools/third-party-text.js';
import { unsearchableValue } from '@/mcp-server/tools/unsearchable-value.js';
import { orcidIdSchema } from '@/services/orcid/orcid-id.js';
import {
  getOrcidService,
  normalizeOrcidId,
  type RecordResult,
} from '@/services/orcid/orcid-service.js';
import { grantNumberMatcher, isSearchableValue, toNfc } from '@/services/orcid/solr-query.js';
import type { FundingRecord } from '@/services/orcid/types.js';
import { WITHHELD_RECORD_ERRORS } from '@/services/orcid/withheld-record.js';

/** Most funding groups one page returns; a larger `limit` is clamped to it with a notice. */
const MAX_LIMIT = 1000;

const ExternalIdSchema = z
  .object({
    type: z.string().describe('Identifier type (e.g. grant_number, doi).'),
    value: z.string().describe('Identifier value.'),
    url: z.string().optional().describe('Resolver URL for this identifier, if available.'),
    relationship: z
      .string()
      .optional()
      .describe('Relationship to the funding record (self or part-of).'),
  })
  .describe('External identifier for the funding record.');

const FundingOutputSchema = z.object({
  orcidId: z.string().describe('Normalized ORCID iD (bare format).'),
  orcidUri: z.string().describe('Full ORCID URI.'),
  view: z
    .enum(['summary', 'detail'])
    .default('summary')
    .describe('Grouped summaries or one selected deposit.'),
  fundingCount: z
    .number()
    .describe(
      'Number of funding items returned on this page: one per group in summary, one deposit in detail.',
    ),
  totalCount: z
    .number()
    .describe(
      'Number of funding groups on the record, before grant_number, offset, and limit; 1 in detail.',
    ),
  matchedCount: z
    .number()
    .describe(
      'Funding groups matching grant_number, before offset and limit; equals totalCount when no filter is set. 1 in detail.',
    ),
  offset: z
    .number()
    .describe('Zero-based offset into the matching groups applied for this page; 0 in detail.'),
  nextOffset: z
    .number()
    .optional()
    .describe(
      'Offset to pass on the next call, with the same grant_number, to continue paging. Omitted when this page includes the last matching group, and in detail.',
    ),
  truncated: z
    .boolean()
    .describe(
      'True when more matching groups follow this page — fetch them with nextOffset. False in detail.',
    ),
  funding: z
    .array(
      z
        .object({
          putCode: z
            .number()
            .optional()
            .describe(
              "Put-code of the group's preferred deposit in summary, or of the selected deposit in detail. Pass it as put_code for detail; deposits lists the group's other put-codes.",
            ),
          description: z
            .string()
            .optional()
            .describe(
              'Deposited description, whole and exact, including its original line endings. Detail view only.',
            ),
          amount: z
            .object({
              value: z
                .string()
                .optional()
                .describe('Exact deposited decimal text; no numeric conversion.'),
              currency: z.string().optional().describe('Deposited currency code, when present.'),
            })
            .optional()
            .describe('Deposited amount and currency; missing values are not inferred.'),
          contributors: z
            .array(
              z
                .object({
                  name: z.string().optional().describe('Credit name, as deposited.'),
                  orcidId: z
                    .string()
                    .optional()
                    .describe("The contributor's ORCID iD, when deposited."),
                  role: z
                    .string()
                    .optional()
                    .describe(
                      'Contributor role as ORCID publishes it: lead, co-lead, supported-by, or other-contribution.',
                    ),
                })
                .describe('One deposited contributor, carrying only the fields deposited.'),
            )
            .optional()
            .describe(
              "The deposit's contributors in upstream order, whole. Empty when none was deposited, which is not evidence that the researcher had no role in the award. Detail view only.",
            ),
          organizationDefinedType: z
            .string()
            .optional()
            .describe(
              'Funding subtype as the depositor wrote it (orcid.org labels it "Funding subtype"): free text up to 255 characters, not a program vocabulary; one deposit system writes the literal placeholder "Funding sub-type". Detail view only; omitted when none was deposited.',
            ),
          title: z.string().optional().describe('Funding title or project name.'),
          translatedTitle: z
            .object({
              value: z.string().describe('Translated title in plain text.'),
              language: z
                .string()
                .optional()
                .describe('Language code as deposited in ORCID, when provided.'),
            })
            .optional()
            .describe(
              'Translated title from the preferred deposit in summary or the selected deposit in detail, when present and distinct from title.',
            ),
          type: z
            .string()
            .optional()
            .describe('Funding type (e.g. grant, contract, award, salary-award).'),
          funder: z
            .object({
              name: z.string().optional().describe('Funder organization name.'),
              city: z.string().optional().describe('Funder city.'),
              region: z.string().optional().describe('Funder state, province, or region.'),
              country: z.string().optional().describe('Funder country.'),
              disambiguatedId: z
                .string()
                .optional()
                .describe(
                  'Disambiguated funder identifier (e.g. Crossref Funder ID URL or ROR URL).',
                ),
              disambiguationSource: z
                .string()
                .optional()
                .describe('Source of funder disambiguation (FUNDREF, ROR, GRID, etc.).'),
            })
            .optional()
            .describe('Funder organization details.'),
          startDate: z
            .string()
            .optional()
            .describe('Funding start date (YYYY, YYYY-MM, or YYYY-MM-DD).'),
          endDate: z
            .string()
            .optional()
            .describe('Funding end date (YYYY, YYYY-MM, or YYYY-MM-DD).'),
          grantNumbers: z
            .array(z.string().describe('Grant or award number.'))
            .describe('Grant numbers or award identifiers for this funding record.'),
          externalIds: z
            .array(ExternalIdSchema)
            .describe(
              'External identifiers deposited on this funding record (grant numbers, grant DOIs, etc.) with optional resolver URLs and relationships (self, part-of). Empty when none was deposited.',
            ),
          url: z.string().optional().describe('URL for the funding record, if available.'),
          periods: z
            .array(
              z
                .object({
                  startDate: z
                    .string()
                    .optional()
                    .describe('Period start date (YYYY, YYYY-MM, or YYYY-MM-DD).'),
                  endDate: z
                    .string()
                    .optional()
                    .describe('Period end date (YYYY, YYYY-MM, or YYYY-MM-DD).'),
                })
                .describe('Award period one version of this funding item records.'),
            )
            .optional()
            .describe(
              "Every distinct award period the funding item's versions record, ordered by start date — present only when there are two or more, such as renewals under one grant number. deposits gives the put-code behind each period. Apart from periods, deposits, and sources, every field comes from ORCID's preferred version.",
            ),
          deposits: z
            .array(DatedDepositSchema)
            .optional()
            .describe(
              "Every public deposit in the funding group, the preferred one first: by ORCID's display order, ties going to the lowest put-code. Each has its own amount, description, and contributors: pass its putCode as put_code to read them. Deposits can share dates or record none. Summary view only; omitted when the group has one deposit.",
            ),
          sources: z
            .array(SourceSchema)
            .describe(
              "The parties that added the funding item: every distinct group source in summary, the selected deposit's own source in detail. Empty when ORCID records no source.",
            ),
        })
        .describe('One preferred funding group summary or the selected deposit detail.'),
    )
    .describe(
      'Matching funding group summaries in the order ORCID lists them, sliced to offset and limit, or one selected funding deposit.',
    ),
});

export const orcidGetFunding = tool('orcid_get_funding', {
  title: 'Get ORCID Researcher Funding',
  description:
    'List funding for an ORCID researcher, or supply a put-code from that list as put_code to fetch one deposited award. Summary returns one preferred record per grant group with titles (and translated titles when present), funder details (including region), grant numbers, deposited external identifiers (grant DOIs, resolver URLs, and self/part-of relationships), all sources, distinct periods, and, when the award was deposited more than once, every deposit with its own put-code, source, and dates. Set grant_number to list only the groups whose grant numbers match, such as to confirm an orcid_search_researchers grant_number hit; the filter runs over the whole record before paging, so matchedCount counts every match and totalCount every group on the record. The first 25 matching groups are returned by default; page with offset and the returned nextOffset, or raise limit. Detail returns that deposit alone with its own title, translated title, source, external identifiers, optional exact decimal amount and currency, URL, funding subtype, contributors with their roles (lead, co-lead, supported-by), and its whole deposited description (ORCID caps it at 5,000 characters). Funding records are sparse; absence does not imply no funding.',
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
        "Put-code of one deposit to fetch in full: a summary's putCode, or any putCode in its deposits. Omit to list grouped summaries.",
      ),
    grant_number: z
      .string()
      .optional()
      .describe(
        'Grant or award number: list only the summaries whose grantNumbers match it, before offset and limit apply. Matches the way grant_number does in orcid_search_researchers, so pass the value that found the researcher to see the award behind the hit. Case-insensitive, over whole parts split at separators such as hyphens, slashes, and spaces, in order: 5F31MH010500 matches 5F31MH010500-03. ASCII letters and digits followed by one star match the start of any part (R01GM*). Blank means unset; a value with no letter, digit, or emoji is rejected. Ignored when put_code is set.',
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Zero-based index of the first matching funding group to return (default 0). Continue with nextOffset. Ignored when put_code is set.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(10000)
      .default(25)
      .describe(
        'Funding groups per page. Default 25; a larger value returns at most 1,000 and says so. Ignored when put_code is set.',
      ),
  }),

  inputAliases: {
    orcid: 'orcid_id',
  },

  output: FundingOutputSchema,

  // Agent-facing context: empty-result notice surfaces in structuredContent and content[]
  // without occupying the domain return.
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Note when the record holds no funding — absence of records does not mean absence of funding — when it holds some but none matches grant_number, when offset is past the last match, when limit was reduced to its cap, or when a deprecated iD was served from its primary iD.',
      ),
  },

  enrichmentTrailer: {
    // The no-match notice quotes the caller's grant_number as sent, so structuredContent carries
    // it raw; only this rendering escapes the whole notice, which is plain text throughout.
    notice: { render: (notice) => blockquote(escapeMarkdownInline(String(notice))) },
  },

  errors: [
    {
      reason: 'unsearchable_value',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'A non-blank grant_number has no letter, digit, or emoji, so it can match no grant number.',
      recovery:
        'Set grant_number to a value with at least one letter or digit, or omit it to list every funding group.',
    },
    {
      reason: 'funding_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The selected funding deposit is unavailable at this ORCID iD.',
      recovery:
        'Call orcid_get_funding without put_code to list current summaries, then pass a returned putCode, or one from its deposits, as put_code.',
    },
    {
      reason: 'funding_inaccessible',
      code: JsonRpcErrorCode.Forbidden,
      when: 'ORCID denies public access to the selected funding deposit.',
      recovery:
        'Omit put_code to list publicly visible summaries and choose an accessible deposit; a private deposit cannot be read through the Public API.',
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
    ctx.log.info('orcid_get_funding', {
      orcidId: input.orcid_id,
      grantNumber: input.grant_number,
      limit: input.limit,
      offset: input.offset,
    });

    const requestedId = normalizeOrcidId(input.orcid_id);
    const profileNotFound = () =>
      ctx.fail('profile_not_found', `ORCID iD ${requestedId} not found`);
    if (input.put_code !== undefined) {
      let record: RecordResult<FundingRecord>;
      try {
        record = await service.getFundingDetail(input.orcid_id, input.put_code, ctx);
      } catch (error) {
        if (error instanceof McpError && error.code === JsonRpcErrorCode.NotFound) {
          // ORCID returns identical 404 bodies for an unknown iD and an absent put-code on a
          // known iD; /funding/{put_code} already redirects deprecated iDs, so /person checks
          // profile existence on the 404 path only.
          const check = await checkMerge(service, requestedId, ctx);
          if (check.status === 'not_found') throw profileNotFound();
          if (check.status === 'failed')
            throw ctx.fail(
              'funding_not_found',
              `Funding deposit ${input.put_code} was not found. ${existenceCheckFailedNotice(requestedId)}`,
            );
          throw ctx.fail('funding_not_found');
        }
        if (error instanceof McpError && error.code === JsonRpcErrorCode.Forbidden)
          throw ctx.fail('funding_inaccessible');
        throw error;
      }
      const { orcidId: bareId, data: detail } = record;
      const notice = deprecatedIdNotice(requestedId, bareId);
      if (notice) ctx.enrich.notice(notice);
      return {
        orcidId: bareId,
        orcidUri: `https://orcid.org/${bareId}`,
        view: 'detail' as const,
        fundingCount: 1,
        totalCount: 1,
        matchedCount: 1,
        offset: 0,
        truncated: false,
        funding: [detail],
      };
    }

    const grantNumber = input.grant_number?.trim();
    if (grantNumber && !isSearchableValue(toNfc(grantNumber))) {
      const { message, data } = unsearchableValue(
        'grant_number',
        '5F31MH010500',
        'list every funding group',
      );
      throw ctx.fail('unsearchable_value', message, data);
    }

    let record: RecordResult<FundingRecord[]>;
    try {
      record = await service.getFundings(input.orcid_id, ctx);
    } catch (err) {
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw profileNotFound();
      }
      throw err;
    }
    const { orcidId: bareId, data: groups } = record;
    const totalCount = groups.length;
    const limit = Math.min(input.limit, MAX_LIMIT);
    // Filter the whole record before the slice, so offset, nextOffset, and truncated run over
    // the matches.
    const matches = grantNumber ? grantNumberMatcher(grantNumber) : undefined;
    const matched = matches ? groups.filter((g) => g.grantNumbers.some(matches)) : groups;
    const matchedCount = matched.length;
    const funding = matched.slice(input.offset, input.offset + limit);
    const fundingCount = funding.length;
    const endOffset = input.offset + fundingCount;
    const truncated = endOffset < matchedCount;

    ctx.log.info('orcid_get_funding completed', {
      orcidId: bareId,
      fundingCount,
      matchedCount,
      totalCount,
      truncated,
    });

    // One notice per call, in a fixed order: deprecation, clamp, then empty record, no match,
    // or past-end.
    const notice = joinNotices(
      deprecatedIdNotice(requestedId, bareId),
      clampNotice('limit', input.limit, limit, 'funding groups'),
      totalCount === 0
        ? 'No funding records found. Funding reaches ORCID from the researcher or from member organizations, and most records carry none. Absence does not imply no funding.'
        : matchedCount === 0
          ? `No funding group on this record lists a grant number matching "${input.grant_number}" (totalCount ${totalCount}). An award can be deposited without its number, so omit grant_number and page through every group before ruling it out.`
          : input.offset >= matchedCount &&
            `Offset ${input.offset} exceeds matchedCount (${matchedCount}). Reduce offset to page through the funding groups.`,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      orcidId: bareId,
      orcidUri: `https://orcid.org/${bareId}`,
      view: 'summary' as const,
      fundingCount,
      totalCount,
      matchedCount,
      offset: input.offset,
      ...(truncated && { nextOffset: endOffset }),
      truncated,
      funding,
    };
  },

  format: renderFunding,
});

type FundingResult = z.output<typeof FundingOutputSchema>;

/** Render every funding field; description is a JSON scalar to preserve original line endings. */
function renderFunding(result: FundingResult): { type: 'text'; text: string }[] {
  const lines: string[] = [
    `## Funding for ORCID ${result.orcidId}`,
    `**URI:** ${result.orcidUri}`,
    `**View:** ${result.view}`,
    `**Total Funding Records:** ${result.totalCount}`,
    `**Matched Funding Records:** ${result.matchedCount}`,
    `**Returned:** ${result.fundingCount} (offset ${result.offset})`,
    `**Truncated:** ${result.truncated ? 'Yes' : 'No'}`,
  ];
  if (result.nextOffset !== undefined) lines.push(`**Next Offset:** ${result.nextOffset}`);

  if (result.funding.length === 0) {
    return [{ type: 'text', text: lines.join('\n') }];
  }

  lines.push('');
  for (const f of result.funding) {
    lines.push(`### ${singleLine(f.title ?? '(untitled funding)')}`);
    if (f.translatedTitle) {
      const lang = f.translatedTitle.language ? ` (${singleLine(f.translatedTitle.language)})` : '';
      lines.push(`**Translated Title:** ${singleLine(f.translatedTitle.value)}${lang}`);
    }
    if (f.putCode !== undefined) lines.push(`**Put-code:** ${f.putCode}`);
    if (f.amount?.value !== undefined) lines.push(`**Amount:** ${f.amount.value}`);
    if (f.amount?.currency !== undefined) lines.push(`**Currency:** ${f.amount.currency}`);
    if (f.description !== undefined)
      lines.push(`**Description (JSON string):** ${JSON.stringify(f.description)}`);
    if (f.type) lines.push(`**Type:** ${f.type}`);
    if (f.organizationDefinedType)
      lines.push(`**Funding subtype:** ${singleLine(f.organizationDefinedType)}`);
    if (f.funder?.name) lines.push(`**Funder:** ${singleLine(f.funder.name)}`);
    if (f.funder?.city) lines.push(`**Funder City:** ${singleLine(f.funder.city)}`);
    if (f.funder?.region) lines.push(`**Funder Region:** ${singleLine(f.funder.region)}`);
    if (f.funder?.country) lines.push(`**Funder Country:** ${f.funder.country}`);
    if (f.funder?.disambiguatedId) {
      lines.push(
        `**Funder ID:** ${singleLine(f.funder.disambiguatedId)} (${singleLine(f.funder.disambiguationSource ?? 'unknown source')})`,
      );
    }
    if (f.grantNumbers.length) {
      lines.push(`**Grant Numbers:** ${f.grantNumbers.map(singleLine).join(', ')}`);
    }
    if (f.externalIds.length) {
      lines.push(`**IDs:** ${formatExternalIds(f.externalIds)}`);
    }
    const dateRange = formatDateRange(f.startDate, f.endDate);
    if (dateRange) lines.push(`**Period:** ${dateRange}`);
    if (f.periods) {
      const periods = f.periods.map((p) => formatDateRange(p.startDate, p.endDate));
      lines.push(`**Periods:** ${periods.join('; ')}`);
    }
    if (f.url) lines.push(`**URL:** ${singleLine(f.url)}`);
    const sources = sourcesText(f.sources);
    if (sources) lines.push(`**Sources:** ${sources}`);
    if (f.deposits) lines.push(`**Deposits:** ${depositsText(f.deposits)}`);
    if (f.contributors?.length) {
      lines.push('', '**Contributors:**');
      for (const c of f.contributors) {
        const role = c.role ? ` — ${c.role}` : '';
        const orcid = c.orcidId ? ` [${c.orcidId}]` : '';
        lines.push(`- ${singleLine(c.name ?? '(unnamed)')}${role}${orcid}`);
      }
    }
    lines.push('');
  }

  return [{ type: 'text', text: lines.join('\n') }];
}
