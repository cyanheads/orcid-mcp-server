/**
 * @fileoverview The URLs of ORCID's two search endpoints and the request size ORCID accepts. The
 * service sends searches to these URLs, and the search tools size their queries against them
 * before sending, so a query that would be refused as too long can be sent in a shorter form.
 * @module services/orcid/search-url
 */

import { invalidParams, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '@/config/server-config.js';
import { CSV_SEARCH_COLUMNS } from './csv-search.js';

/**
 * The longest search URL sent with spelling variants (#117). ORCID refuses a request whose
 * request line and headers together pass its limit with HTTP 400 (414 well beyond it). Measured
 * with this server's headers, the longest URL accepted was 7,741 characters from Bun's `fetch` and
 * 7,699 from Node's, which adds more default headers; the margin below both covers version and
 * header variation. The bearer header sent with client credentials narrows it: Node's `fetch` then
 * had a 7,625-character URL accepted and a 7,640-character one refused.
 */
export const MAX_SEARCH_URL_LENGTH = 7_600;

/**
 * The longest search URL sent at all. Past {@link MAX_SEARCH_URL_LENGTH} ORCID usually refuses a
 * request; past this length it never answers one, and depending on the length it sends a 414 or
 * a 520 or drops the connection, the last two of which read as an outage (#128).
 */
export const REFUSED_SEARCH_URL_LENGTH = 8_192;

/** `data.reason` of {@link searchTooLong}. */
export const SEARCH_TOO_LONG = 'search_too_long';

/** The non-retryable error for a search whose URL is longer than ORCID accepts. */
export function searchTooLong(url: string): McpError {
  const count = (length: number) => length.toLocaleString('en-US');
  return invalidParams(
    `This search is too long for ORCID: its request URL is ${count(url.length)} characters, and ORCID accepts about ${count(MAX_SEARCH_URL_LENGTH)}.`,
    { reason: SEARCH_TOO_LONG },
  );
}

/** ORCID's two search endpoints. */
export type SearchEndpoint = 'expanded-search' | 'csv-search';

/** Search parameters for the expanded-search and csv-search endpoints. */
export type SearchParams = {
  q: string;
  rows?: number;
  start?: number;
};

/** `fl` query parameter sent to `/csv-search/`, derived from the parser's column contract. */
const CSV_SEARCH_FIELDS = CSV_SEARCH_COLUMNS.join(',');

/** The configured ORCID API base URL, without a trailing slash. */
export function apiBaseUrl(): string {
  return getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
}

/**
 * The URL a search sends: `q`, then `rows` and `start` when set, then the `fl` columns for
 * csv-search.
 *
 * @param baseUrl - The API base URL, without a trailing slash.
 */
export function searchUrl(baseUrl: string, endpoint: SearchEndpoint, params: SearchParams): string {
  const qs = new URLSearchParams({ q: params.q });
  if (params.rows != null) qs.set('rows', String(params.rows));
  if (params.start != null) qs.set('start', String(params.start));
  if (endpoint === 'csv-search') qs.set('fl', CSV_SEARCH_FIELDS);
  return `${baseUrl}/${endpoint}/?${qs}`;
}

/** True when the search URL for `params` is at most {@link MAX_SEARCH_URL_LENGTH} characters. */
export function searchFits(endpoint: SearchEndpoint, params: SearchParams): boolean {
  // Encoding never shortens a character, so a longer query cannot fit and is not encoded.
  if (params.q.length > MAX_SEARCH_URL_LENGTH) return false;
  return searchUrl(apiBaseUrl(), endpoint, params).length <= MAX_SEARCH_URL_LENGTH;
}
