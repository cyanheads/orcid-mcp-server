/**
 * @fileoverview Output schema and Markdown rendering for `sources` — who asserted an
 * activity item or profile external identifier on an ORCID record — shared by the six activity
 * tools and `orcid_get_profile`, and for `deposits`, the put-codes behind one grouped item,
 * shared by the works and funding tools.
 * @module mcp-server/tools/record-sources
 */

import { z } from '@cyanheads/mcp-ts-core';
import { formatDateRange } from '@/mcp-server/tools/format-date-range.js';
import { singleLine } from '@/mcp-server/tools/third-party-text.js';

/** One party that put an item on the ORCID record. */
export const SourceSchema = z
  .object({
    name: z
      .string()
      .optional()
      .describe(
        'Name of the person or member organization system that added the item (e.g. a university research information system, Crossref, Scopus - Elsevier). Absent when ORCID records no name.',
      ),
    assertionOriginName: z
      .string()
      .optional()
      .describe(
        'Party the source added the item on behalf of, when ORCID records one — usually the researcher, for an item added through a search-and-link tool.',
      ),
    selfAsserted: z
      .boolean()
      .describe(
        "True when the asserting party (the assertion origin when recorded, otherwise the source) is the record's ORCID iD (orcidId); false when a member organization or another ORCID user asserted the item.",
      ),
  })
  .describe('A party that asserted this item on the ORCID record.');

type Source = z.infer<typeof SourceSchema>;

/**
 * A record's sources as one line of text — each `<origin> via <source>`, or the source alone,
 * marked `(self-asserted)` when the researcher asserted it — or undefined when ORCID
 * recorded no source. Names are flattened to one line. Each tool adds its own label in its
 * own line style.
 */
export function sourcesText(sources: readonly Source[]): string | undefined {
  if (sources.length === 0) return;
  return sources
    .map((s) => {
      const name = singleLine(s.name ?? '(unnamed source)');
      const party = s.assertionOriginName
        ? `${singleLine(s.assertionOriginName)} via ${name}`
        : name;
      return s.selfAsserted ? `${party} (self-asserted)` : party;
    })
    .join('; ');
}

/** One public deposit of a grouped item. Present only where a group holds two or more. */
export const DepositSchema = z
  .object({
    putCode: z.number().describe("This deposit's own put-code."),
    source: SourceSchema.optional().describe(
      'The party that added this deposit. Absent when ORCID records no source.',
    ),
  })
  .describe('One public deposit of this item.');

/** A funding deposit, with the dates it records. */
export const DatedDepositSchema = DepositSchema.extend({
  startDate: z
    .string()
    .optional()
    .describe('Start date this deposit records (YYYY, YYYY-MM, or YYYY-MM-DD).'),
  endDate: z
    .string()
    .optional()
    .describe('End date this deposit records (YYYY, YYYY-MM, or YYYY-MM-DD).'),
}).describe('One public deposit of this funding item.');

/**
 * A group's deposits as one line of text — each put-code with any dates it records and its
 * source, as {@link sourcesText} writes one. Each tool adds its own label.
 */
export function depositsText(deposits: readonly z.infer<typeof DatedDepositSchema>[]): string {
  return deposits
    .map(({ putCode, startDate, endDate, source }) => {
      const dates = formatDateRange(startDate, endDate);
      const party = source && sourcesText([source]);
      return `${putCode}${dates ? ` (${dates})` : ''}${party ? ` from ${party}` : ''}`;
    })
    .join('; ');
}
