/** @fileoverview Text rendering for independently optional ORCID date endpoints. */

/** Retain the endpoint of each deposited date and omit a range with no dates. */
export function formatDateRange(startDate?: string, endDate?: string): string | undefined {
  if (startDate && endDate) return `${startDate} – ${endDate}`;
  if (startDate) return `Start: ${startDate}`;
  if (endDate) return `End: ${endDate}`;
  return undefined;
}
