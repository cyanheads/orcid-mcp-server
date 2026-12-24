/**
 * @fileoverview Resource for injecting a researcher's works list from ORCID as
 * stable inline context into prompts. Returns the 25 newest works by `publicationDate`
 * (partial dates after fuller dates in the same period, undated works last, multi-deposit
 * works placed by the preferred deposit shown) plus the total count; the orcid_get_works
 * tool paginates the full list. DOIs and PMIDs are ready for Crossref/PubMed chaining.
 * @module mcp-server/resources/definitions/researcher-works.resource
 */

import { resource, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { sortWorksNewestFirst } from '@/services/orcid/normalizers.js';
import { isValidOrcidId, orcidIdParamSchema } from '@/services/orcid/orcid-id.js';
import {
  getOrcidService,
  normalizeOrcidId,
  type RecordResult,
} from '@/services/orcid/orcid-service.js';
import type { Work } from '@/services/orcid/types.js';
import { WITHHELD_RECORD_ERRORS } from '@/services/orcid/withheld-record.js';

/**
 * Cap on works returned inline — the resource is compact prompt context, not an
 * exhaustive dump. Callers page the full list with the orcid_get_works tool.
 *
 * No cursor pagination: the MCP SDK's URI-template matcher compiles a `{?cursor}`
 * query expansion to a *required* segment, so a single resource template cannot match
 * both the natural no-cursor read and a `?cursor=` continuation. The tool owns paging.
 */
const MAX_WORKS = 25;

export const researcherWorksResource = resource('orcid://researcher/{orcid_id}/works', {
  name: 'orcid-researcher-works',
  description:
    "Works list for an ORCID researcher: titles (and translated titles when present), types, publication dates, journal names, and external identifiers (DOIs, PMIDs, arXiv IDs). Use when providing a researcher's publication list as background context for summarizing or reviewing a body of work. Returns the 25 newest works by publicationDate — partial dates (YYYY, YYYY-MM) rank after fuller dates in the same period, undated works come last, multi-deposit works are placed by the preferred deposit shown, and ties keep ORCID order — plus workCount (the total available). Call the orcid_get_works tool to page through the full list or filter results (limit: 1 returns the first work in that order). DOIs and PMIDs in the response are ready for Crossref or PubMed chaining. Prefer the orcid_get_works tool when filtering or processing results is needed.",
  mimeType: 'application/json',

  params: z.object({
    orcid_id: orcidIdParamSchema,
  }),

  output: z.object({
    orcidId: z.string().describe('Normalized ORCID iD (bare format).'),
    orcidUri: z.string().describe('Full ORCID URI.'),
    workCount: z
      .number()
      .describe('Total works available for this ORCID iD; works carries the 25 newest.'),
    works: z
      .array(
        z
          .object({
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
              .describe("Work type in ORCID's vocabulary (journal-article, data-set, etc.)."),
            publicationDate: z.string().optional().describe('Publication date.'),
            journalTitle: z.string().optional().describe('Journal or container title.'),
            externalIds: z
              .array(
                z
                  .object({
                    type: z.string().describe('ID type (doi, pmid, arxiv, isbn, etc.).'),
                    value: z.string().describe('ID value.'),
                  })
                  .describe('External identifier.'),
              )
              .describe('External identifiers for this work.'),
          })
          .describe('Work summary.'),
      )
      .describe(
        'The 25 newest works for this ORCID iD by publicationDate — partial dates (YYYY, YYYY-MM) after fuller dates in the same period, undated works last, multi-deposit works placed by the preferred deposit shown, ties in ORCID order; use orcid_get_works to page the full list.',
      ),
  }),

  errors: [
    {
      reason: 'invalid_orcid_id',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The ORCID iD fails its ISO 7064 check digit; rejected before any upstream call.',
      recovery:
        'Check the ORCID iD for a mistyped digit — the last character is a checksum of the first 15 digits.',
    },
    {
      reason: 'profile_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'ORCID has no record for the iD.',
      recovery: 'Verify the ORCID iD or use orcid_search_researchers to find a public record.',
    },
    ...WITHHELD_RECORD_ERRORS,
  ],

  async handler(params, ctx) {
    // Reject a checksum-invalid iD locally, before any upstream call — mirrors the
    // tool route's InvalidParams. The regex-only param schema matched the shape; the
    // ISO 7064 check digit is verified here, on the canonical (uppercase-X) iD.
    const bareId = normalizeOrcidId(params.orcid_id);
    if (!isValidOrcidId(bareId)) {
      throw ctx.fail(
        'invalid_orcid_id',
        `The ORCID iD ${bareId} is invalid — its ISO 7064 check digit does not match. Verify the iD and try again.`,
      );
    }

    const service = getOrcidService();

    ctx.log.debug('orcid-researcher-works resource', { orcidId: bareId });

    let record: RecordResult<Work[]>;
    try {
      record = await service.getWorks(bareId, ctx);
    } catch (err) {
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw ctx.fail(
          'profile_not_found',
          `No works record found for ORCID iD ${bareId}. The record may not exist or may be fully private.`,
          { orcidId: bareId },
          { cause: err },
        );
      }
      throw err;
    }
    // A deprecated iD is served from the primary record it was merged into; report that iD.
    const { orcidId, data: works } = record;

    return {
      orcidId,
      orcidUri: `https://orcid.org/${orcidId}`,
      workCount: works.length,
      works: sortWorksNewestFirst(works)
        .slice(0, MAX_WORKS)
        .map((w) => ({
          ...(w.title && { title: w.title }),
          ...(w.translatedTitle && { translatedTitle: w.translatedTitle }),
          ...(w.workType && { workType: w.workType }),
          ...(w.publicationDate && { publicationDate: w.publicationDate }),
          ...(w.journalTitle && { journalTitle: w.journalTitle }),
          externalIds: w.externalIds.map((id) => ({ type: id.type, value: id.value })),
        })),
    };
  },
});
