/**
 * @fileoverview Retrieve works (publications, datasets, software, preprints, etc.)
 * associated with an ORCID iD. Returns titles, translated titles, types, publication dates,
 * group-level `lastModifiedDate`, journal names, the sources that asserted each work, every
 * deposit of a grouped work, external identifiers ready for chaining to Crossref, PubMed,
 * or arXiv, and `typeCounts` summarizing all matching works by preferred-deposit `workType`.
 * ORCID returns the whole works list in one response, so the DOI, work-type, publication-year,
 * and `modified_since` filters run locally over all of it, the matches are counted by type and
 * stably ordered newest first by `publicationDate` (partial dates after fuller dates in the
 * same period, undated last), and offset/limit then page the ordered list by count.
 * @module mcp-server/tools/definitions/get-works.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { ATTR_MCP_TOOL_NAME, createCounter } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig, loadedServerConfig, type ServerConfig } from '@/config/server-config.js';
import { deprecatedIdNotice } from '@/mcp-server/tools/deprecated-id-notice.js';
import { formatExternalIds } from '@/mcp-server/tools/external-ids.js';
import { clampNotice, joinNotices } from '@/mcp-server/tools/notices.js';
import {
  DepositSchema,
  depositsText,
  SourceSchema,
  sourcesText,
} from '@/mcp-server/tools/record-sources.js';
import { singleLine } from '@/mcp-server/tools/third-party-text.js';
import { sortWorksNewestFirst } from '@/services/orcid/normalizers.js';
import { orcidIdSchema } from '@/services/orcid/orcid-id.js';
import {
  getOrcidService,
  normalizeOrcidId,
  type RecordResult,
} from '@/services/orcid/orcid-service.js';
import { DOI_VALUE_PATTERN, hasValidDoiSuffix, normalizeDoi } from '@/services/orcid/solr-query.js';
import type { Work } from '@/services/orcid/types.js';
import { WITHHELD_RECORD_ERRORS } from '@/services/orcid/withheld-record.js';

/** Most works one page returns; a larger `limit` is clamped to it with a notice. */
const MAX_LIMIT = 1000;

/** Most `dois` entries one call takes, duplicates included. */
const MAX_DOIS = 1000;

/** The `dois` bound under `ORCID_CLAMP_LIMITS=false`. A longer list is logged and counted. */
const STRICT_MAX_DOIS = 100;

/** The `dois` bound `config` sets; the default one while no config is loaded. */
function maxDois(config: ServerConfig | undefined): number {
  return config?.clampLimits === false ? STRICT_MAX_DOIS : MAX_DOIS;
}

const extendedLimitCalls = createCounter(
  'orcid.extended_limit.calls',
  'Tool calls with a list longer than ORCID_CLAMP_LIMITS=false accepts',
  '{calls}',
);

/**
 * ORCID's closed work-type vocabulary: the 58 values of `WorkType` in ORCID's orcid-model
 * (`org.orcid.jaxb.model.common.WorkType`), which ORCID validates writes against. A type ORCID
 * adds later still appears in output, but filtering on it needs this list updated.
 */
const WORK_TYPES = [
  'annotation',
  'artistic-performance',
  'blog-post',
  'book-chapter',
  'book-review',
  'book',
  'cartographic-material',
  'clinical-study',
  'conference-abstract',
  'conference-output',
  'conference-paper',
  'conference-poster',
  'conference-presentation',
  'conference-proceedings',
  'data-management-plan',
  'data-set',
  'design',
  'dictionary-entry',
  'disclosure',
  'dissertation-thesis',
  'edited-book',
  'encyclopedia-entry',
  'image',
  'invention',
  'journal-article',
  'journal-issue',
  'learning-object',
  'lecture-speech',
  'license',
  'magazine-article',
  'manual',
  'moving-image',
  'musical-composition',
  'newsletter-article',
  'newspaper-article',
  'online-resource',
  'other',
  'patent',
  'physical-object',
  'preprint',
  'registered-copyright',
  'report',
  'research-technique',
  'research-tool',
  'review',
  'software',
  'sound',
  'spin-off-company',
  'standards-and-policy',
  'supervised-student-publication',
  'technical-standard',
  'test',
  'trademark',
  'transcription',
  'translation',
  'website',
  'working-paper',
  'undefined',
] as const;

/**
 * Flag-free linear pattern for `modified_since` (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS(.s{1,3})?Z`)
 * kept portable for JSON Schema emission. Real calendar/time validity is verified separately.
 */
const MODIFIED_SINCE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/;

/** Capture groups matching {@link MODIFIED_SINCE_PATTERN} for deterministic UTC parsing. */
const MODIFIED_SINCE_PARTS =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z)?$/;

/**
 * Parse a UTC date (`YYYY-MM-DD`, treated as `00:00:00.000Z`) or UTC timestamp
 * (`YYYY-MM-DDTHH:MM:SS(.s{1,3})?Z`) into epoch milliseconds, verifying real calendar dates
 * and clock values via UTC round-trip. Returns `undefined` for malformed or impossible inputs.
 */
function parseUtcIsoMs(value: string): number | undefined {
  const match = MODIFIED_SINCE_PARTS.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] === undefined ? 0 : Number(match[4]);
  const minute = match[5] === undefined ? 0 : Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const ms = match[7] === undefined ? 0 : Number(match[7].padEnd(3, '0'));
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms));
  if (year < 100) {
    date.setUTCFullYear(year, month - 1, day);
  }
  const epochMs = date.getTime();
  if (
    !Number.isFinite(epochMs) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second ||
    date.getUTCMilliseconds() !== ms
  ) {
    return undefined;
  }
  return epochMs;
}

/** The filters a call applied, as echoed back; absent keys were not set. */
const AppliedFiltersSchema = z
  .object({
    dois: z
      .array(
        z
          .string()
          .describe(
            'Normalized bare lowercase DOI with escaped punctuation decoded and trailing periods/commas removed.',
          ),
      )
      .optional()
      .describe(
        'DOIs kept (dois), normalized to bare lowercase with escaped punctuation decoded and trailing periods/commas removed, in first-occurrence order.',
      ),
    workTypes: z.array(z.string()).optional().describe('Work types kept (work_types).'),
    yearFrom: z.number().optional().describe('Earliest publication year kept (year_from).'),
    yearTo: z.number().optional().describe('Latest publication year kept (year_to).'),
    modifiedSince: z
      .string()
      .optional()
      .describe('Earliest lastModifiedDate kept (modified_since), inclusive UTC cutoff.'),
  })
  .describe('Filters applied before paging.');

type AppliedFilters = z.infer<typeof AppliedFiltersSchema>;

/** DOIs joined on one line. */
function joinDois(dois: string[]): string {
  return dois.map(singleLine).join(', ');
}

/**
 * The filters in one line, named by their input keys. `doisText` words the DOI list: in full for
 * the echo, as a count for the no-match notice.
 */
function filtersText(f: AppliedFilters, doisText: (dois: string[]) => string): string {
  return [
    f.dois && `dois: ${doisText(f.dois)}`,
    f.workTypes && `work_types: ${f.workTypes.join(', ')}`,
    f.yearFrom !== undefined && `year_from: ${f.yearFrom}`,
    f.yearTo !== undefined && `year_to: ${f.yearTo}`,
    f.modifiedSince !== undefined && `modified_since: ${f.modifiedSince}`,
  ]
    .filter(Boolean)
    .join('; ');
}

/** Normalized bare lowercase DOI keys for one work, falling back to `externalIds` when absent. */
function workDoiKeys(work: Work): string[] {
  if (work.normalizedDois !== undefined) return work.normalizedDois;
  const keys: string[] = [];
  for (const id of work.externalIds) {
    if (id.type !== 'doi') continue;
    const key = normalizeDoi(id.value);
    if (key) keys.push(key);
  }
  return keys;
}

/** Publication year from the leading four digits of `publicationDate`; undefined when undated. */
function publicationYear(work: Work): number | undefined {
  const year = work.publicationDate?.match(/^\d{4}/)?.[0];
  return year === undefined ? undefined : Number(year);
}

/** Parsed UTC epoch milliseconds of a work's `lastModifiedDate`; undefined when absent or invalid. */
function workLastModifiedMs(work: Work): number | undefined {
  return work.lastModifiedDate === undefined ? undefined : parseUtcIsoMs(work.lastModifiedDate);
}

const TypeCountSchema = z
  .object({
    workType: z
      .string()
      .optional()
      .describe(
        "Work type in ORCID's vocabulary from each matching work's preferred deposit; omitted for works with no workType.",
      ),
    count: z.number().describe('Number of matching works of this type.'),
  })
  .describe('Count of matching works for one workType.');

type TypeCount = z.infer<typeof TypeCountSchema>;

/**
 * Count matching works by preferred-deposit `workType`, keeping untyped works (`undefined`)
 * distinct from ORCID's literal `'undefined'` type. Sorted by descending `count`, breaking
 * ties by ascending ASCII `workType` with any untyped entry last.
 */
function countWorkTypes(works: readonly Work[]): TypeCount[] {
  if (works.length === 0) return [];
  const counts = new Map<string | undefined, number>();
  for (const w of works) {
    counts.set(w.workType, (counts.get(w.workType) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([typeA, countA], [typeB, countB]) => {
      if (countB !== countA) return countB - countA;
      if (typeA === undefined) return 1;
      if (typeB === undefined) return -1;
      return typeA < typeB ? -1 : typeA > typeB ? 1 : 0;
    })
    .map(([workType, count]) => (workType === undefined ? { count } : { workType, count }));
}

const ExternalIdSchema = z
  .object({
    type: z.string().describe('Identifier type (e.g. doi, pmid, arxiv, isbn).'),
    value: z
      .string()
      .describe(
        'Identifier value as deposited; a DOI has punctuation the depositor percent-encoded or wrote as a character reference (%3C, &lt;) decoded.',
      ),
    url: z.string().optional().describe('Resolver URL for this identifier, if available.'),
    relationship: z.string().optional().describe('Relationship to the work (self or part-of).'),
  })
  .describe('External identifier for a work.');

const WorkSummarySchema = z
  .object({
    putCode: z
      .number()
      .optional()
      .describe(
        "Put-code of the work's preferred deposit — pass to orcid_get_work_detail to fetch the full record including abstract and contributors. When that record lacks either, pass the other put-codes in deposits.",
      ),
    title: z.string().optional().describe('Work title.'),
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
        'Translated title from the preferred deposit, when present and distinct from title.',
      ),
    workType: z
      .string()
      .optional()
      .describe(
        "Work type in ORCID's vocabulary (e.g. journal-article, data-set, software, preprint), taken from the preferred version.",
      ),
    publicationDate: z
      .string()
      .optional()
      .describe('Publication date (YYYY, YYYY-MM, or YYYY-MM-DD).'),
    lastModifiedDate: z
      .string()
      .optional()
      .describe(
        'When this work group last changed on ORCID (ISO 8601 UTC; latest across the group and its deposits). A change date, not a confirmation or publication date. Omitted when ORCID sends none.',
      ),
    journalTitle: z.string().optional().describe('Journal or container title.'),
    url: z.string().optional().describe('URL for the work, if available.'),
    externalIds: z
      .array(ExternalIdSchema)
      .optional()
      .describe(
        "External identifiers of the whole ORCID work group (DOIs, PMIDs, arXiv IDs, ISBNs, etc.): the preferred version's own, part-of IDs such as an ISSN included, then each identifier only another source in the group holds. Omitted when include_external_ids is false.",
      ),
    sources: z
      .array(SourceSchema)
      .describe(
        "Every party that added this work to the ORCID record, one entry per distinct source in the work group, the preferred version's first. Empty when ORCID records no source.",
      ),
    deposits: z
      .array(DepositSchema)
      .optional()
      .describe(
        "Every public deposit in the work group, in ORCID's order, the preferred one first. Each is a separate record for orcid_get_work_detail, so one can hold the contributors or abstract another lacks. A source that deposited the work twice is listed twice. Omitted when the work has one deposit.",
      ),
  })
  .describe('Work summary record — one ORCID work group, built from its preferred version.');

/** The Markdown `format()` renders for one work, trailing blank line included. */
function renderWork(w: z.infer<typeof WorkSummarySchema>): string {
  const lines = [`### ${singleLine(w.title ?? '(untitled)')}`];
  if (w.translatedTitle) {
    const lang = w.translatedTitle.language ? ` (${singleLine(w.translatedTitle.language)})` : '';
    lines.push(`**Translated Title:** ${singleLine(w.translatedTitle.value)}${lang}`);
  }
  if (w.putCode != null) lines.push(`**Put-code:** ${w.putCode}`);
  if (w.workType) lines.push(`**Type:** ${singleLine(w.workType)}`);
  if (w.publicationDate) lines.push(`**Date:** ${w.publicationDate}`);
  if (w.lastModifiedDate) lines.push(`**Last Modified:** ${w.lastModifiedDate}`);
  if (w.journalTitle) lines.push(`**Journal:** ${singleLine(w.journalTitle)}`);
  if (w.url) lines.push(`**URL:** ${singleLine(w.url)}`);
  if (w.externalIds?.length) {
    lines.push(`**IDs:** ${formatExternalIds(w.externalIds)}`);
  }
  const sources = sourcesText(w.sources);
  if (sources) lines.push(`**Sources:** ${sources}`);
  if (w.deposits) lines.push(`**Deposits:** ${depositsText(w.deposits)}`);
  lines.push('');
  return lines.join('\n');
}

export const orcidGetWorks = tool('orcid_get_works', {
  title: 'Get ORCID Researcher Works',
  description:
    'Retrieve works associated with an ORCID iD — publications, datasets, software, preprints, and more. Returns work summaries with put-codes, titles (and translated titles when present), types, publication dates, when each work group last changed on ORCID (lastModifiedDate), journal names, and all external identifiers (DOIs, PMIDs, arXiv IDs, ISBNs), plus typeCounts summarizing all matching works by preferred-deposit workType before paging. Works are ordered newest first by publicationDate — partial dates (YYYY, YYYY-MM) rank after fuller dates in the same period, undated works come last, multi-deposit works are placed by the preferred deposit shown, and ties keep ORCID order — so limit: 1 returns the first work in that order, unfiltered or within dois, work_types, year_from/year_to, or modified_since. Narrow the list with dois, work_types, year_from/year_to, and modified_since; the filters run over the whole record before paging, so matchedCount and typeCounts cover every match and workCount the whole record. Requested DOIs absent from every work on the record are reported in unmatchedDois regardless of work_types, year bounds, or modified_since. The first 25 matching works are returned by default; page with offset and the returned nextOffset, or raise limit. Set include_external_ids to false to omit identifier lists for a lighter payload. Pass the putCode from each work to orcid_get_work_detail to retrieve the full record including abstract and contributors; when that record lacks either and the work lists deposits, pass the other put-codes there. External IDs are ready for chaining to Crossref, PubMed, or arXiv servers. Works come from the researcher or from member organizations such as Crossref or a university system; each work lists its sources and whether the researcher asserted it (selfAsserted). A researcher may not have linked all their publications.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z
    .object({
      orcid_id: orcidIdSchema,
      dois: z
        .array(
          z
            .string()
            .regex(
              DOI_VALUE_PATTERN,
              'Each DOI must be a complete bare DOI (10.1126/science.1225829), optionally prefixed by doi: or a doi.org URL.',
            )
            .refine(
              (value) => !DOI_VALUE_PATTERN.test(value) || hasValidDoiSuffix(value),
              'Each DOI must be a complete bare DOI (10.1126/science.1225829), optionally prefixed by doi: or a doi.org URL.',
            )
            .describe(
              'Complete DOI, bare (10.1126/science.1225829), with a doi.org, dx.doi.org, or www.doi.org URL, or with a doi: label. Percent-encoded or character-reference punctuation (%3C, &lt;) is decoded and trailing periods or commas are stripped.',
            ),
        )
        .check(({ issues, value }) => {
          const maximum = maxDois(getServerConfig());
          if (value.length <= maximum) return;
          // Alone, as `.max()` reports it: the entries' own issues would push it out of the error.
          issues.splice(0, issues.length, {
            code: 'too_big',
            origin: 'array',
            maximum,
            inclusive: true,
            input: value,
            message: `Filter by at most ${maximum.toLocaleString('en-US')} DOIs per call.`,
          });
        })
        .optional()
        // Getters, so the schema `tools/list` builds after startup states the configured bound.
        // They also run while this module is imported, before any config is loaded.
        .meta({
          get description() {
            return `Keep only works holding at least one of these DOIs (at most ${maxDois(loadedServerConfig()).toLocaleString('en-US')} entries), matched case-insensitively across each work group's identifiers (including part-of DOIs) and before include_external_ids: false strips externalIds, whether the entry or the record writes the DOI's punctuation as is, percent-encoded (%3C), or as a character reference (&lt;), and tolerating trailing periods or commas on either side. Accepts bare, doi:, or doi.org, dx.doi.org, or www.doi.org URL forms. Duplicates differing only by case, prefix, escaping, or trailing periods/commas deduplicate in first-occurrence order. Requested DOIs absent from every work on the record are listed in unmatchedDois. An empty list applies no DOI filter.`;
          },
          get maxItems() {
            return maxDois(loadedServerConfig());
          },
        }),
      work_types: z
        .array(z.enum(WORK_TYPES).describe("A work type in ORCID's vocabulary."))
        .optional()
        .describe(
          'Keep only works of these types, matched against each workType (e.g. ["journal-article", "preprint"]; ORCID spells datasets data-set). Any listed type matches; an empty list keeps every type.',
        ),
      year_from: z
        .number()
        .int()
        .optional()
        .describe(
          'Keep only works published in or after this year, read from the first four digits of publicationDate. Under either year bound, works with no publication date are left out and counted in the notice.',
        ),
      year_to: z
        .number()
        .int()
        .optional()
        .describe('Keep only works published in or before this year; not before year_from.'),
      modified_since: z
        .string()
        .regex(MODIFIED_SINCE_PATTERN, {
          message:
            'modified_since must be a UTC date (YYYY-MM-DD) or UTC timestamp (YYYY-MM-DDTHH:MM:SSZ or up to 3 fractional digits with Z).',
          abort: true,
        })
        .refine(
          (value) => parseUtcIsoMs(value) !== undefined,
          'modified_since must be a real calendar date and valid UTC time (e.g. 2026-12-25 or 2026-12-25T12:00:00Z).',
        )
        .optional()
        .describe(
          'Keep only works whose lastModifiedDate is on or after this UTC date (YYYY-MM-DD, interpreted as 00:00:00.000Z) or UTC timestamp (YYYY-MM-DDTHH:MM:SSZ with optional 1–3 fractional digits), inclusive. Works without a lastModifiedDate are left out and counted in the notice.',
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(10000)
        .default(25)
        .describe('Works per page. Default 25; a larger value returns at most 1,000 and says so.'),
      offset: z
        .number()
        .int()
        .min(0)
        .default(0)
        .describe(
          'Zero-based index of the first matching work to return (default 0). Continue with nextOffset.',
        ),
      include_external_ids: z
        .boolean()
        .default(true)
        .describe(
          'When true (default), each work carries its external identifiers (DOIs, PMIDs, arXiv IDs, ISBNs). Set false to omit them for a lighter payload when only titles, types, and dates are needed.',
        ),
    })
    .superRefine((input, ctx) => {
      if (
        input.year_from !== undefined &&
        input.year_to !== undefined &&
        input.year_from > input.year_to
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['year_from'],
          message: `year_from (${input.year_from}) must not be after year_to (${input.year_to}).`,
        });
      }
    }),

  inputAliases: {
    orcid: 'orcid_id',
  },

  output: z.object({
    orcidId: z.string().describe('Normalized ORCID iD (bare format).'),
    orcidUri: z.string().describe('Full ORCID URI.'),
    workCount: z
      .number()
      .describe('Total works on this ORCID record, before filters, offset, and limit.'),
    matchedCount: z
      .number()
      .describe(
        'Works matching dois, work_types, the year range, and modified_since, before offset and limit; equals workCount when no filter is set.',
      ),
    returnedCount: z.number().describe('Number of works returned in this response.'),
    offset: z
      .number()
      .describe('Zero-based offset into the matching works applied for this response.'),
    nextOffset: z
      .number()
      .optional()
      .describe(
        'Offset to pass on the next call, with the same filters, to continue paging. Omitted when this response includes the last matching work.',
      ),
    truncated: z
      .boolean()
      .describe('True when more matching works follow this page — fetch them with nextOffset.'),
    typeCounts: z
      .array(TypeCountSchema)
      .describe(
        'Counts of all matching works grouped by preferred-deposit workType (after filters, before offset and limit), sorted by descending count then ascending workType (untyped entry last). Empty when matchedCount is 0; counts always sum to matchedCount.',
      ),
    works: z
      .array(WorkSummarySchema)
      .describe(
        'Matching works ordered newest first by publicationDate — partial dates (YYYY, YYYY-MM) after fuller dates in the same period, undated works last, multi-deposit works placed by the preferred deposit shown, ties in ORCID order — sliced to the requested offset and limit.',
      ),
  }),

  // Agent-facing context: notices, unmatched DOIs, and the filter echo reach structuredContent
  // and content[] without occupying the domain return.
  enrichment: {
    appliedFilters: AppliedFiltersSchema.optional().describe(
      'The filters applied before paging, present only when one is set.',
    ),
    unmatchedDois: z
      .array(
        z
          .string()
          .describe(
            'Normalized bare lowercase DOI with escaped punctuation decoded and trailing periods/commas removed, absent from the record.',
          ),
      )
      .optional()
      .describe(
        'Requested DOIs (normalized bare lowercase with escaped punctuation decoded and trailing periods/commas removed, in request order) that no work on the record holds, evaluated record-wide regardless of work_types, year_from/year_to, or modified_since. Omitted when empty or when dois is unset or empty.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Deprecated-iD disclosure naming the primary iD, requested/effective limit disclosure, counts of works left out for lacking a publication date or last-modified date under year bounds or modified_since, no-match or past-end guidance, or empty-record guidance: works may be private or not yet added.',
      ),
  },

  enrichmentTrailer: {
    // Rendered only when the handler set the field.
    appliedFilters: {
      render: (filters: AppliedFilters) => `**Filters:** ${filtersText(filters, joinDois)}`,
    },
    unmatchedDois: { render: (dois: string[]) => `**Unmatched DOIs:** ${joinDois(dois)}` },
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
    ctx.log.info('orcid_get_works', {
      orcidId: input.orcid_id,
      dois: input.dois,
      workTypes: input.work_types,
      yearFrom: input.year_from,
      yearTo: input.year_to,
      modifiedSince: input.modified_since,
      limit: input.limit,
      offset: input.offset,
    });
    const doiEntries = input.dois?.length ?? 0;
    if (doiEntries > STRICT_MAX_DOIS) {
      ctx.log.info(`orcid_get_works dois list over ${STRICT_MAX_DOIS} entries`, { doiEntries });
      extendedLimitCalls.add(1, { [ATTR_MCP_TOOL_NAME]: 'orcid_get_works' });
    }

    let record: RecordResult<Work[]>;
    try {
      record = await service.getWorks(input.orcid_id, ctx);
    } catch (err) {
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw ctx.fail(
          'profile_not_found',
          `ORCID iD ${normalizeOrcidId(input.orcid_id)} not found`,
        );
      }
      throw err;
    }
    const { orcidId: bareId, data: allWorks } = record;
    const workCount = allWorks.length;
    const limit = Math.min(input.limit, MAX_LIMIT);

    // An empty dois or work_types list from a form client means no filter.
    const requestedDois = input.dois?.length
      ? [...new Set(input.dois.map(normalizeDoi))]
      : undefined;
    const doiSet = requestedDois ? new Set(requestedDois) : undefined;
    const types = input.work_types?.length ? new Set<string>(input.work_types) : undefined;
    const yearFiltered = input.year_from !== undefined || input.year_to !== undefined;
    const modifiedSinceMs =
      input.modified_since === undefined ? undefined : parseUtcIsoMs(input.modified_since);
    const filters: AppliedFilters = {
      ...(requestedDois && { dois: requestedDois }),
      ...(types && { workTypes: [...types] }),
      ...(input.year_from !== undefined && { yearFrom: input.year_from }),
      ...(input.year_to !== undefined && { yearTo: input.year_to }),
      ...(input.modified_since !== undefined && { modifiedSince: input.modified_since }),
    };
    // Filter the whole record before the slice, so typeCounts, offset, nextOffset, and truncated
    // run over the matches. Record-wide DOI hits are tracked before other filters so unmatchedDois
    // reports only DOIs absent from every work on the record. Definite mismatches on all active
    // filters run before missing-date counters so undated and missingLastModified are strictly
    // order-independent and never count works already excluded by another filter.
    const recordMatchedDois = new Set<string>();
    let undated = 0;
    let missingLastModified = 0;
    const matched =
      doiSet || types || yearFiltered || modifiedSinceMs !== undefined
        ? allWorks.filter((w) => {
            let matchesDoi = true;
            if (doiSet) {
              matchesDoi = false;
              for (const key of workDoiKeys(w)) {
                if (doiSet.has(key)) {
                  recordMatchedDois.add(key);
                  matchesDoi = true;
                }
              }
            }
            if (!matchesDoi) return false;
            if (types && !types.has(w.workType ?? '')) return false;

            const year = yearFiltered ? publicationYear(w) : undefined;
            if (
              year !== undefined &&
              ((input.year_from !== undefined && year < input.year_from) ||
                (input.year_to !== undefined && year > input.year_to))
            ) {
              return false;
            }

            const modifiedMs = modifiedSinceMs !== undefined ? workLastModifiedMs(w) : undefined;
            if (
              modifiedSinceMs !== undefined &&
              modifiedMs !== undefined &&
              modifiedMs < modifiedSinceMs
            ) {
              return false;
            }

            const missingYear = yearFiltered && year === undefined;
            const missingModified = modifiedSinceMs !== undefined && modifiedMs === undefined;
            if (missingYear) undated++;
            if (missingModified) missingLastModified++;
            return !missingYear && !missingModified;
          })
        : allWorks;
    const unmatchedDois = requestedDois?.filter((doi) => !recordMatchedDois.has(doi));
    const matchedCount = matched.length;
    const typeCounts = countWorkTypes(matched);

    const works = sortWorksNewestFirst(matched)
      .slice(input.offset, input.offset + limit)
      .map((w) => {
        const { externalIds, normalizedDois: _normalizedDois, ...rest } = w;
        return input.include_external_ids ? { ...rest, externalIds } : rest;
      });
    const returnedCount = works.length;
    const endOffset = input.offset + returnedCount;
    const truncated = endOffset < matchedCount;

    // One notice per call, in a fixed order: deprecation, clamp, filter, past-end, empty record.
    const notice = joinNotices(
      deprecatedIdNotice(normalizeOrcidId(input.orcid_id), bareId),
      clampNotice('limit', input.limit, limit, 'works'),
      undated > 0 &&
        (undated === 1
          ? '1 work without a publication date was left out by the year filter.'
          : `${undated} works without a publication date were left out by the year filter.`),
      missingLastModified > 0 &&
        (missingLastModified === 1
          ? '1 work without a last-modified date was left out by the modified_since filter.'
          : `${missingLastModified} works without a last-modified date were left out by the modified_since filter.`),
      workCount === 0
        ? 'No works found. They may be set to private, or neither the researcher nor a member organization added any; absence does not mean no publications.'
        : matchedCount === 0
          ? `No works match the filters (${filtersText(filters, ({ length }) => `${length} distinct ${length === 1 ? 'DOI' : 'DOIs'}`)}) among the record's ${workCount} ${workCount === 1 ? 'work' : 'works'}. Drop or widen a filter.`
          : input.offset >= matchedCount &&
            `Offset ${input.offset} exceeds matchedCount (${matchedCount}). Reduce offset to page through the works.`,
    );

    ctx.log.info('orcid_get_works completed', {
      orcidId: bareId,
      workCount,
      matchedCount,
      returnedCount,
      truncated,
    });

    if (Object.keys(filters).length > 0) ctx.enrich({ appliedFilters: filters });
    if (unmatchedDois?.length) ctx.enrich({ unmatchedDois });
    if (notice) ctx.enrich.notice(notice);

    return {
      orcidId: bareId,
      orcidUri: `https://orcid.org/${bareId}`,
      workCount,
      matchedCount,
      returnedCount,
      offset: input.offset,
      ...(truncated && { nextOffset: endOffset }),
      truncated,
      typeCounts,
      works,
    };
  },

  format: (result) => {
    const lines: string[] = [
      `## Works for ORCID ${result.orcidId}`,
      `**URI:** ${result.orcidUri}`,
      `**Total Works:** ${result.workCount}`,
      `**Matched Works:** ${result.matchedCount}`,
      `**Returned:** ${result.returnedCount} (offset ${result.offset})`,
      `**Truncated:** ${result.truncated ? 'Yes' : 'No'}`,
    ];
    if (result.nextOffset != null) lines.push(`**Next Offset:** ${result.nextOffset}`);
    if (result.typeCounts.length > 0) {
      const byType = result.typeCounts
        .map((entry) =>
          entry.workType === undefined
            ? `(unspecified) ${entry.count}`
            : `${singleLine(entry.workType)} ${entry.count}`,
        )
        .join(', ');
      lines.push(`**By Type:** ${byType}`);
    }
    if (result.works.length > 0) lines.push('', ...result.works.map(renderWork));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
