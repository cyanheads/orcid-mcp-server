/**
 * @fileoverview How the search tools report a failed ORCID search: which errors reach the caller
 * unchanged, and the message for the ones reported as `query_failed`.
 * @module mcp-server/tools/search-failure
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { SEARCH_TOO_LONG } from '@/services/orcid/search-url.js';

/** True when `err` represents caller cancellation on `signal`. */
export function isAbortError(err: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (err instanceof Error && err.name === 'AbortError');
}

/**
 * True when a search error reaches the caller as it is: a caller cancellation, a transient
 * upstream condition whose retryable signal must survive (the service has already spent its
 * retries by then), or a server configuration the operator must correct, such as client
 * credentials ORCID refused, which no change to the search fixes. Every other error is a request
 * that will not succeed as submitted.
 */
export function passesThrough(err: unknown, signal: AbortSignal): boolean {
  return (
    isAbortError(err, signal) ||
    (err instanceof McpError &&
      (err.code === JsonRpcErrorCode.ServiceUnavailable ||
        err.code === JsonRpcErrorCode.Timeout ||
        err.code === JsonRpcErrorCode.RateLimited ||
        err.code === JsonRpcErrorCode.ConfigurationError))
  );
}

/**
 * The `query_failed` message for a search that will not succeed as submitted: the request's length
 * when it is longer than ORCID accepts, otherwise the query sent.
 */
export function queryFailedMessage(err: unknown, query: string): string {
  return err instanceof McpError && err.data?.reason === SEARCH_TOO_LONG
    ? err.message
    : `ORCID could not complete the search for query: ${query}`;
}
