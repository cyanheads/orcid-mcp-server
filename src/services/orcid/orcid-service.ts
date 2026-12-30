/**
 * @fileoverview ORCID Public API v3.0 service. Provides search and record-section
 * fetchers with retry, backoff, and JSON normalization, sending a `/read-public` bearer token
 * when client credentials are configured. Uses init/accessor pattern.
 * @module services/orcid/orcid-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import {
  JsonRpcErrorCode,
  type McpError,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import {
  httpErrorFromResponse,
  requestContextService,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { CsvSearchParseError, parseCsvSearch } from './csv-search.js';
import type { NormalizedPerson, NormalizedRecord } from './normalizers.js';
import {
  AFFILIATION_SECTION_PATHS,
  checksRecord,
  normalizeAffiliationSection,
  normalizeBulkWorks,
  normalizeExpandedSearch,
  normalizeFundingDetail,
  normalizeFundings,
  normalizePeerReviewDetail,
  normalizePeerReviews,
  normalizePerson,
  normalizeRecord,
  normalizeResearchResourceDetail,
  normalizeResearchResources,
  normalizeWorks,
  resolveAffiliationTypes,
} from './normalizers.js';
import { isValidOrcidId, normalizeOrcidId } from './orcid-id.js';
import { credentialsRefused, ReadPublicToken, tokenUrlFor } from './orcid-token.js';
import {
  apiBaseUrl,
  MAX_SEARCH_URL_LENGTH,
  REFUSED_SEARCH_URL_LENGTH,
  type SearchEndpoint,
  type SearchParams,
  searchTooLong,
  searchUrl,
} from './search-url.js';
import type {
  Affiliation,
  AffiliationSectionType,
  AffiliationType,
  BulkWorkResult,
  CsvInstitutionSplit,
  ExpandedSearchResponse,
  FundingRecord,
  PeerReview,
  RawExpandedSearchResponse,
  ResearchResource,
  ResearchResourceDetail,
  Work,
} from './types.js';
import { upstreamSchemas } from './upstream-schemas.js';
import { withheldRecordError } from './withheld-record.js';

/**
 * Marker in ORCID's error body when its Solr backend rejected the query. ORCID relays a
 * malformed or unknown-field query as HTTP 500 carrying this exception name, so the status
 * alone cannot tell a bad query from an outage.
 */
const SOLR_QUERY_REJECTION = 'RemoteSolrException';

/**
 * The one field read from a 409 body. Its `developer-message` echoes ORCID's internal validation
 * text, and its `user-message` and `more-info` carry links, so none of them is read.
 */
const ConflictBodySchema = z.object({ 'error-code': z.number().int() });

/**
 * Longest a 409 body's read may take. ORCID sends the body with the headers (measured on live
 * 409s: under 0.1 ms after them, on round trips of 80–110 ms), so the bound only ends a body
 * that has stalled; the call deadline still bounds it from outside.
 */
const CONFLICT_BODY_WAIT_MS = 2_000;

/**
 * Wall-clock budget for every ORCID request one tool call makes, covering each attempt,
 * backoff, honored `Retry-After`, and body read. A request ORCID never answers ends here as
 * `Timeout` instead of at the runtime's fetch idle timeout, once per attempt, and a call that
 * makes several requests (`orcid_resolve_researcher`'s fallback stages) shares the one budget
 * rather than spending it per request. The fast-failure retry ladder (about 9 s of backoff)
 * fits inside it, and the call ends inside a 60 s client timeout.
 */
const CALL_DEADLINE_MS = 25_000;

/** Per-request ceiling for supplementary name searches and CSV enrichment. */
const SECONDARY_SEARCH_MAX_WAIT_MS = 10_000;

/** Re-exported affiliation type unions from `./types.js`. */
export type { AffiliationSectionType, AffiliationType };
/** Re-exported from the shared ORCID iD parser/validator (`./orcid-id.js`). */
export { normalizeOrcidId };

/**
 * A record-section result and the iD ORCID served it under: the requested iD, or the primary
 * iD ORCID merged a deprecated one into.
 */
export type RecordResult<T> = { orcidId: string; data: T };

/** Thrown when an ORCID response cannot be what the request asked for. */
export function incompatibleResponse(): McpError {
  return serviceUnavailable(
    'ORCID returned an incompatible response. Try again later; if this persists, report the failing tool and ORCID iD.',
    { reason: 'invalid_upstream_response', retryable: false },
  );
}

export class OrcidService {
  private readonly baseUrl: string;
  /**
   * The User-Agent of every request. The product token stays literal: `config.mcpServerName` is
   * the scoped npm name, and `@` and `/` are not valid in a User-Agent product token. The version
   * is the one the server reports in `initialize`, resolved by the framework from package.json.
   */
  private readonly userAgent: string;
  /** The `/read-public` token sent with every request; undefined for anonymous access. */
  private readonly token: ReadPublicToken | undefined;
  /** When each tool call's {@link CALL_DEADLINE_MS} budget ends, keyed by its handler Context. */
  private readonly callDeadlines = new WeakMap<Context, number>();

  constructor(config: AppConfig, _storage: StorageService) {
    this.baseUrl = apiBaseUrl();
    this.userAgent = `orcid-mcp-server/${config.mcpServerVersion} (https://github.com/cyanheads/orcid-mcp-server)`;
    const { credentials } = getServerConfig();
    this.token =
      credentials && new ReadPublicToken(credentials, tokenUrlFor(this.baseUrl), this.userAgent);
  }

  /** Build base request headers required by the ORCID Public API. */
  private headers(): Record<string, string> {
    return { Accept: 'application/json', 'User-Agent': this.userAgent };
  }

  /**
   * Detect HTML error pages masquerading as JSON or CSV responses (rate-limit or maintenance
   * pages). Neither the warning nor the client-facing error carries the upstream URL or body.
   */
  private assertNotHtml(text: string, endpoint: string, ctx: Context, expected = 'JSON'): void {
    if (/^\s*<(!DOCTYPE\s+html|html[\s>])/i.test(text)) {
      ctx.log.warning(
        `ORCID returned HTML instead of ${expected} — likely rate-limited or under maintenance.`,
        {
          endpoint,
        },
      );
      throw serviceUnavailable(
        `ORCID API returned HTML instead of ${expected} — likely rate-limited or under maintenance.`,
      );
    }
  }

  /**
   * Convert a non-2xx ORCID response into a client-safe `McpError`.
   *
   * `httpErrorFromResponse` keeps the upstream request URL off `error.data` unless
   * `includeUrl` is passed, and `service: 'ORCID'` keeps the host out of the message, so
   * the endpoint URL never reaches the client (#31). Logs use a fixed endpoint label.
   * The error carries what the framework and `withRetry` classify on: the status →
   * JSON-RPC code mapping, `status`/`statusText`/`statusCode`, and any
   * `retryAfter`/`retryable` signal.
   *
   * A 500 classifies as transient `ServiceUnavailable`, which `withRetry` retries. A 500
   * whose body names a Solr query rejection is reclassified `InvalidParams`: the same query
   * fails on every attempt, so retrying it only delays the caller's recovery hint.
   *
   * A 409 whose body's `error-code` says ORCID withholds the record becomes the
   * {@link withheldRecordError} for that code, so no text from ORCID's body reaches the client.
   * Any other 409 keeps the generic `Conflict`.
   *
   * A 400 or 414 for a URL past {@link MAX_SEARCH_URL_LENGTH}, which only a search reaches, is
   * ORCID refusing its length and becomes {@link searchTooLong}.
   */
  private async upstreamError(
    response: Response,
    url: string,
    endpoint: string,
    ctx: Context,
    signal: AbortSignal,
  ): Promise<McpError> {
    const { status } = response;
    const errorCode = status === 409 ? await this.conflictErrorCode(response, signal) : undefined;
    const withheld = errorCode === undefined ? undefined : withheldRecordError(errorCode);
    const queryRejected =
      status === 500 &&
      ((await this.errorBodyText(response, signal)) ?? '').includes(SOLR_QUERY_REJECTION);
    ctx.log.warning('ORCID request failed.', {
      endpoint,
      status,
      ...(errorCode !== undefined && { errorCode }),
    });
    if (withheld) return withheld;
    if ((status === 400 || status === 414) && url.length > MAX_SEARCH_URL_LENGTH) {
      return searchTooLong(url);
    }
    // captureBody: false — ORCID's Solr error body echoes its internal Solr host
    // and Java exception classes; keep that upstream diagnostic text off the wire.
    return await httpErrorFromResponse(response, {
      service: 'ORCID',
      captureBody: false,
      ...(queryRejected && { codeOverride: () => JsonRpcErrorCode.InvalidParams }),
    });
  }

  /**
   * The `error-code` of a 409 body; undefined when the body is empty, is not JSON, carries no
   * integer code, breaks off mid-read, or is still arriving {@link CONFLICT_BODY_WAIT_MS} after
   * the read began. The code only refines what the status already answered, so a body that
   * never arrives leaves the generic `Conflict` instead of holding the call.
   */
  private async conflictErrorCode(
    response: Response,
    signal: AbortSignal,
  ): Promise<number | undefined> {
    const text = await this.errorBodyText(response, signal, CONFLICT_BODY_WAIT_MS);
    if (text === undefined) return;
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return;
    }
    const parsed = ConflictBodySchema.safeParse(body);
    return parsed.success ? parsed.data['error-code'] : undefined;
  }

  /**
   * The text of an error response's body; undefined when the body breaks off mid-read or,
   * given `waitMs`, has not finished that long after the read began, in which case the read is
   * cancelled. An abort of `signal` — the caller's or the call deadline's — rethrows, so
   * `withRetry` reports it as the cancellation or as `Timeout`.
   */
  private async errorBodyText(
    response: Response,
    signal: AbortSignal,
    waitMs?: number,
  ): Promise<string | undefined> {
    signal.throwIfAborted();
    if (!response.body) return '';
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const { promise: stopped, resolve: stop } = Promise.withResolvers<'aborted' | 'expired'>();
    const onAbort = () => stop('aborted');
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = waitMs === undefined ? undefined : setTimeout(() => stop('expired'), waitMs);
    try {
      let text = '';
      for (;;) {
        const next = await Promise.race([reader.read(), stopped]);
        if (next === 'aborted') throw signal.reason;
        if (next === 'expired') {
          await reader.cancel();
          return;
        }
        if (next.done) return text + decoder.decode();
        text += decoder.decode(next.value, { stream: true });
      }
    } catch (error) {
      if (signal.aborted) throw error;
      return;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Milliseconds left of the call's {@link CALL_DEADLINE_MS} budget. The clock starts at the
   * call's first ORCID request; every later request on the same `ctx` gets what remains.
   */
  private remainingBudgetMs(ctx: Context): number {
    let endsAt = this.callDeadlines.get(ctx);
    if (endsAt === undefined) {
      endsAt = Date.now() + CALL_DEADLINE_MS;
      this.callDeadlines.set(ctx, endsAt);
    }
    return Math.max(0, endsAt - Date.now());
  }

  /**
   * Compute the deadline for one request under the call's {@link CALL_DEADLINE_MS} budget,
   * optionally capped at `maxWaitMs`. A bounded request with no time left fails immediately.
   */
  private resolveDeadlineMs(ctx: Context, maxWaitMs?: number): number {
    let deadlineMs = this.remainingBudgetMs(ctx);
    if (maxWaitMs !== undefined) {
      deadlineMs = Math.min(deadlineMs, maxWaitMs);
      if (deadlineMs === 0) {
        throw timeout('ORCID request was not sent: no time was left of its deadline.', {
          reason: 'retry_deadline_exceeded',
          retryAttempts: 0,
        });
      }
    }
    return deadlineMs;
  }

  /**
   * Fetch a URL with retry under what remains of the call's {@link CALL_DEADLINE_MS} budget,
   * checking HTTP status and HTML error pages before running `parseAttempt`.
   *
   * With client credentials, each attempt first takes the shared `/read-public` token (exchanged
   * inside the attempt, so a transient token-endpoint failure is retried like any ORCID outage and
   * the exchange counts against the same deadline) and sends it as a bearer. A 401 to a request
   * that carried it drops the token and sends the request once more with a fresh one; a second
   * 401 is ORCID refusing the credentials. A failed exchange fails the request: it is never sent
   * anonymously instead.
   */
  private async fetchWithRetry<T>(
    url: string,
    endpoint: string,
    ctx: Context,
    options: {
      accept?: string;
      expectedFormat?: string;
      maxWaitMs?: number;
      signal?: AbortSignal;
      operation: string;
      parseAttempt: (text: string, response: Response) => T;
    },
  ): Promise<T> {
    const deadlineMs = this.resolveDeadlineMs(ctx, options.maxWaitMs);
    // Create a RequestContext from the handler Context for withRetry's structured logging.
    const reqCtx = requestContextService.createRequestContext({
      operation: options.operation,
      parentContext: { requestId: ctx.requestId, tenantId: ctx.tenantId, traceId: ctx.traceId },
    });
    const headers = options.accept ? { ...this.headers(), Accept: options.accept } : this.headers();
    const auth = this.token;
    // Once per request, not per attempt: a retry after an outage never re-exchanges again.
    let reexchanged = false;
    return await withRetry(
      async ({ signal }) => {
        const unreachable = (error: unknown): never => {
          if (signal.aborted) throw error;
          ctx.log.warning('ORCID request failed in transport.', { endpoint });
          throw serviceUnavailable('The ORCID API could not be reached.', undefined, {
            cause: error,
          });
        };
        const send = async (token: string | undefined) =>
          await fetch(url, {
            headers:
              token === undefined ? headers : { ...headers, Authorization: `Bearer ${token}` },
            signal,
          }).catch(unreachable);
        // ORCID's 401 body echoes the token it refused, so it is discarded unread.
        const tokenRefused = async (refused: Response) => {
          await refused.body?.cancel();
          return credentialsRefused(
            401,
            'the access token it issued for the configured client credentials',
          );
        };
        let token = await auth?.get(signal);
        let response = await send(token);
        if (auth && token !== undefined && response.status === 401) {
          if (reexchanged) throw await tokenRefused(response);
          reexchanged = true;
          await response.body?.cancel();
          auth.invalidate(token);
          ctx.log.warning('ORCID refused its access token; requesting a new one.', { endpoint });
          token = await auth.get(signal);
          response = await send(token);
          if (response.status === 401) throw await tokenRefused(response);
        }
        if (!response.ok) {
          throw await this.upstreamError(response, url, endpoint, ctx, signal);
        }
        const text = await response.text().catch(unreachable);
        this.assertNotHtml(text, endpoint, ctx, options.expectedFormat);
        return options.parseAttempt(text, response);
      },
      {
        // Embedded in the deadline-expiry message the client sees, so it names the upstream.
        operation: 'ORCID request',
        context: reqCtx,
        baseDelayMs: 1000,
        deadlineMs,
        signal: options.signal ?? ctx.signal,
      },
    );
  }

  /**
   * Fetch a URL with retry under what remains of the call's {@link CALL_DEADLINE_MS} budget,
   * returning parsed JSON.
   *
   * Each attempt runs on `withRetry`'s attempt signal, so the deadline or a caller abort stops a
   * request already in flight, body read included. Expiry surfaces as `withRetry`'s `Timeout`
   * (`data.reason: 'retry_deadline_exceeded'`); a caller abort rethrows as-is and outranks it.
   * A transport rejection while that signal is live (refused, reset, DNS) and a 2xx body that
   * is not JSON (empty, cut off, a proxy page) each become a transient `ServiceUnavailable` that
   * names ORCID only, retried like an outage. The runtime's message can carry the request URL
   * and the parser's quotes the body, so both stay on `cause`; logs use a fixed endpoint
   * label (#28, #31). Redirects are followed; `finalUrl` is set only when one was.
   *
   * `options.maxWaitMs` bounds this one request below the call's budget: its deadline is the
   * lesser of the two. A bounded request with no time left is not sent; it fails at once as the
   * same `Timeout` expiry, with `retryAttempts: 0`.
   */
  private async fetchJson<T>(
    url: string,
    endpoint: string,
    ctx: Context,
    schema: z.ZodType<T>,
    options?: { maxWaitMs?: number; signal?: AbortSignal },
  ): Promise<{ data: T; finalUrl?: string }> {
    const { json, finalUrl } = await this.fetchWithRetry(url, endpoint, ctx, {
      ...(options?.maxWaitMs !== undefined && { maxWaitMs: options.maxWaitMs }),
      ...(options?.signal !== undefined && { signal: options.signal }),
      operation: 'OrcidService.fetchJson',
      parseAttempt: (text, response) => {
        try {
          return {
            json: JSON.parse(text) as unknown,
            finalUrl: response.redirected ? response.url : undefined,
          };
        } catch (error) {
          ctx.log.warning('ORCID returned a 2xx body that is not JSON.', {
            endpoint,
            status: response.status,
            bodyBytes: text.length,
          });
          throw serviceUnavailable(
            'ORCID API returned a response that is not valid JSON.',
            undefined,
            { cause: error },
          );
        }
      },
    });
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw incompatibleResponse();
    return { data: parsed.data, ...(finalUrl !== undefined && { finalUrl }) };
  }

  /**
   * Fetch one section of the record at `id` (a canonical bare iD) and normalize it. ORCID
   * answers a deprecated (merged) iD with a 301 to the primary iD's same endpoint, which
   * `fetch` follows; the record is then the primary's, and its iD — the one the normalizers
   * compare `selfAsserted` against, passed to `normalize` — is the final URL's iD segment. A
   * redirect that leaves the configured API base, or whose final URL carries no valid iD
   * there, fails as `invalid_upstream_response`. `options` reaches {@link fetchJson}.
   */
  private async fetchRecord<T, R>(
    id: string,
    section: string,
    endpoint: string,
    ctx: Context,
    schema: z.ZodType<T>,
    normalize: (raw: T, orcidId: string) => R,
    options?: { maxWaitMs?: number; signal?: AbortSignal },
  ): Promise<RecordResult<R>> {
    const { data, finalUrl } = await this.fetchJson(
      `${this.baseUrl}/${id}/${section}`,
      endpoint,
      ctx,
      schema,
      options,
    );
    if (finalUrl === undefined) return { orcidId: id, data: normalize(data, id) };
    const base = new URL(this.baseUrl);
    const final = new URL(finalUrl);
    const prefix = `${base.pathname.replace(/\/$/, '')}/`;
    const segment =
      final.origin === base.origin && final.pathname.startsWith(prefix)
        ? final.pathname.slice(prefix.length).split('/')[0]
        : undefined;
    if (segment === undefined || !isValidOrcidId(segment)) {
      ctx.log.warning('ORCID redirected to a URL that is not an ORCID record.', { endpoint });
      throw incompatibleResponse();
    }
    const orcidId = normalizeOrcidId(segment);
    return { orcidId, data: normalize(data, orcidId) };
  }

  /**
   * The URL for a search, refused with {@link searchTooLong} when it is longer than ORCID ever
   * answers ({@link REFUSED_SEARCH_URL_LENGTH}). A caller abort is reported as the abort.
   */
  private searchRequestUrl(endpoint: SearchEndpoint, params: SearchParams, ctx: Context): string {
    const url = searchUrl(this.baseUrl, endpoint, params);
    if (url.length > REFUSED_SEARCH_URL_LENGTH) {
      ctx.signal.throwIfAborted();
      throw searchTooLong(url);
    }
    return url;
  }

  /**
   * Search the ORCID expanded-search endpoint. A supplementary lookup may precede the
   * ordinary fallbacks, so reserve at least half the remaining call budget for them.
   */
  async expandedSearch(
    params: SearchParams,
    ctx: Context,
    role: 'main' | 'supplement' = 'main',
  ): Promise<ExpandedSearchResponse> {
    const url = this.searchRequestUrl('expanded-search', params, ctx);
    ctx.log.debug('ORCID expanded-search', { q: params.q, rows: params.rows, start: params.start });
    const { data: raw } = await this.fetchJson<RawExpandedSearchResponse>(
      url,
      'expanded-search',
      ctx,
      upstreamSchemas.search,
      role === 'supplement'
        ? {
            maxWaitMs: Math.min(
              SECONDARY_SEARCH_MAX_WAIT_MS,
              Math.floor(this.remainingBudgetMs(ctx) / 2),
            ),
          }
        : undefined,
    );
    return normalizeExpandedSearch(raw);
  }

  /**
   * Search the ORCID `/csv-search/` endpoint for current vs past institution names (#95).
   * Bounded to `maxWaitMs` (10 s by default) inside the call's shared 25 s deadline so a
   * slow secondary lookup degrades cleanly without exhausting the tool call.
   */
  async csvSearch(
    params: SearchParams,
    ctx: Context,
    options?: { maxWaitMs?: number },
  ): Promise<Map<string, CsvInstitutionSplit>> {
    const url = this.searchRequestUrl('csv-search', params, ctx);
    ctx.log.debug('ORCID csv-search', { q: params.q, rows: params.rows, start: params.start });
    const text = await this.fetchWithRetry(url, 'csv-search', ctx, {
      accept: 'text/csv',
      expectedFormat: 'CSV',
      maxWaitMs: options?.maxWaitMs ?? SECONDARY_SEARCH_MAX_WAIT_MS,
      operation: 'OrcidService.csvSearch',
      parseAttempt: (body) => body,
    });
    try {
      return parseCsvSearch(text);
    } catch (error) {
      if (error instanceof CsvSearchParseError) {
        ctx.log.warning('ORCID returned malformed CSV.', {
          endpoint: 'csv-search',
          bodyBytes: text.length,
        });
        throw incompatibleResponse();
      }
      throw error;
    }
  }

  /**
   * Fetch the person section for an ORCID iD.
   * Returns name, biography, keywords, researcher URLs, external IDs. `options.maxWaitMs`
   * bounds the request below the call's budget (see {@link fetchJson}).
   */
  async getPerson(
    orcidId: string,
    ctx: Context,
    options?: { maxWaitMs?: number },
  ): Promise<RecordResult<NormalizedPerson>> {
    const id = normalizeOrcidId(orcidId);
    ctx.log.debug('ORCID getPerson', { orcidId: id });
    return await this.fetchRecord(
      id,
      'person',
      'person',
      ctx,
      upstreamSchemas.person,
      normalizePerson,
      options,
    );
  }

  /**
   * Fetch the whole record for an ORCID iD and keep its person section and `history`, which no
   * lighter endpoint serves. The response also carries the activities summary — more than 10 MB on
   * a heavily published record — which the schema passes through unvalidated and nothing reads.
   */
  async getRecord(orcidId: string, ctx: Context): Promise<RecordResult<NormalizedRecord>> {
    const id = normalizeOrcidId(orcidId);
    ctx.log.debug('ORCID getRecord', { orcidId: id });
    return await this.fetchRecord(
      id,
      'record',
      'record',
      ctx,
      upstreamSchemas.record,
      normalizeRecord,
    );
  }

  /**
   * Fetch the works summary list for an ORCID iD.
   * Returns titles, types, dates, journal names, and external IDs (DOIs, PMIDs, etc.).
   */
  async getWorks(orcidId: string, ctx: Context): Promise<RecordResult<Work[]>> {
    const id = normalizeOrcidId(orcidId);
    ctx.log.debug('ORCID getWorks', { orcidId: id });
    return await this.fetchRecord(id, 'works', 'works', ctx, upstreamSchemas.works, normalizeWorks);
  }

  /**
   * Fetch the requested affiliation sections in parallel under the call's shared 25 s deadline.
   * `'all'` expands to all seven sections in canonical order; explicit selectors deduplicate in
   * first-occurrence order. A failed section cancels sibling in-flight requests and propagates
   * the first failure, while a caller abort propagates untouched.
   */
  async getAffiliations(
    orcidId: string,
    types: AffiliationType[],
    ctx: Context,
  ): Promise<RecordResult<Affiliation[]>> {
    const id = normalizeOrcidId(orcidId);
    const sections = resolveAffiliationTypes(types);
    ctx.log.debug('ORCID getAffiliations', { orcidId: id, types, sections });
    const results = await this.fetchAffiliationSections(id, sections, ctx);

    /**
     * Employment and education check the record even when empty. The other endpoints
     * can answer a deprecated iD with an empty list under that same iD. A real redirect
     * always counts as identity evidence, regardless of which endpoint sent it.
     */
    const resolved = results.filter((result) => checksRecord(result.type) || result.orcidId !== id);
    const primaryId = resolved[0]?.orcidId ?? id;
    if (resolved.some((result) => result.orcidId !== primaryId)) throw incompatibleResponse();

    if (primaryId !== id && resolved.length !== results.length) {
      const pending = results.filter((result) => result.orcidId === id);
      const replacements = await this.fetchAffiliationSections(
        primaryId,
        pending.map(({ type }) => type),
        ctx,
      );
      for (const replacement of replacements) {
        if (replacement.orcidId !== primaryId) throw incompatibleResponse();
        results[sections.indexOf(replacement.type)] = replacement;
      }
    }
    return { orcidId: primaryId, data: results.flatMap((result) => result.data) };
  }

  /** Each batch shares the caller's remaining deadline and cancels its own siblings on failure. */
  private async fetchAffiliationSections(
    id: string,
    sections: AffiliationSectionType[],
    ctx: Context,
  ) {
    ctx.signal.throwIfAborted();

    const batch = new AbortController();
    const signal = AbortSignal.any([ctx.signal, batch.signal]);
    let firstError: unknown;
    let hasError = false;
    try {
      return await Promise.all(
        sections.map(async (type) => {
          const sectionPath = AFFILIATION_SECTION_PATHS[type];
          try {
            const record = await this.fetchRecord(
              id,
              sectionPath,
              sectionPath,
              ctx,
              upstreamSchemas.affiliations[type],
              (raw, primaryId) => normalizeAffiliationSection(raw, type, primaryId),
              { signal },
            );
            return { type, ...record };
          } catch (error) {
            if (!hasError) {
              hasError = true;
              firstError = error;
              batch.abort(error);
            }
            throw error;
          }
        }),
      );
    } catch (error) {
      if (ctx.signal.aborted) throw ctx.signal.reason;
      throw hasError ? firstError : error;
    }
  }

  /**
   * Fetch funding records for an ORCID iD.
   */
  async getFundings(orcidId: string, ctx: Context): Promise<RecordResult<FundingRecord[]>> {
    const id = normalizeOrcidId(orcidId);
    ctx.log.debug('ORCID getFundings', { orcidId: id });
    return await this.fetchRecord(
      id,
      'fundings',
      'fundings',
      ctx,
      upstreamSchemas.fundings,
      normalizeFundings,
    );
  }

  /** Fetch only the selected award deposit under the shared call deadline. */
  async getFundingDetail(
    orcidId: string,
    putCode: number,
    ctx: Context,
  ): Promise<RecordResult<FundingRecord>> {
    return await this.fetchRecord(
      normalizeOrcidId(orcidId),
      `funding/${putCode}`,
      'funding-detail',
      ctx,
      upstreamSchemas.fundingDetail,
      normalizeFundingDetail,
    );
  }

  /**
   * Fetch peer review records for an ORCID iD.
   */
  async getPeerReviews(orcidId: string, ctx: Context): Promise<RecordResult<PeerReview[]>> {
    const id = normalizeOrcidId(orcidId);
    ctx.log.debug('ORCID getPeerReviews', { orcidId: id });
    return await this.fetchRecord(
      id,
      'peer-reviews',
      'peer-reviews',
      ctx,
      upstreamSchemas.peerReviews,
      normalizePeerReviews,
    );
  }

  /** Fetch one deposited peer review under the shared call deadline. */
  async getPeerReviewDetail(
    orcidId: string,
    putCode: number,
    ctx: Context,
  ): Promise<RecordResult<PeerReview>> {
    const id = normalizeOrcidId(orcidId);
    ctx.log.debug('ORCID getPeerReviewDetail', { orcidId: id, putCode });
    return await this.fetchRecord(
      id,
      `peer-review/${putCode}`,
      'peer-review-detail',
      ctx,
      upstreamSchemas.peerReviewDetail,
      normalizePeerReviewDetail,
    );
  }

  /**
   * Fetch full detail records for up to 100 works in a single bulk round-trip.
   * Uses GET /v3.0/{orcid}/works/{putCode1},{putCode2},...
   * Per-record errors (not-found put-codes) are returned as error entries rather
   * than failing the entire call. ORCID does not redirect this endpoint for a deprecated
   * iD: it answers 200 with an invalid-put-code error per code.
   */
  async getWorkDetails(
    orcidId: string,
    putCodes: number[],
    ctx: Context,
  ): Promise<RecordResult<BulkWorkResult[]>> {
    const id = normalizeOrcidId(orcidId);
    ctx.log.debug('ORCID getWorkDetails (bulk)', { orcidId: id, count: putCodes.length });
    return await this.fetchRecord(
      id,
      `works/${putCodes.join(',')}`,
      'work-detail',
      ctx,
      upstreamSchemas.bulkWorks,
      normalizeBulkWorks,
    );
  }

  /**
   * Fetch research resources (equipment, facilities, compute allocations, etc.)
   * associated with an ORCID iD. ORCID does not redirect this endpoint for a deprecated iD:
   * it answers 200 with an empty group, as it does for an iD that does not exist.
   */
  async getResearchResources(
    orcidId: string,
    ctx: Context,
  ): Promise<RecordResult<ResearchResource[]>> {
    const id = normalizeOrcidId(orcidId);
    ctx.log.debug('ORCID getResearchResources', { orcidId: id });
    return await this.fetchRecord(
      id,
      'research-resources',
      'research-resources',
      ctx,
      upstreamSchemas.resources,
      normalizeResearchResources,
    );
  }

  /**
   * Fetch one allocation's full proposal and items; the existing call deadline applies.
   * ORCID does not redirect this endpoint for a deprecated iD: it answers 404.
   */
  async getResearchResourceDetail(
    orcidId: string,
    putCode: number,
    ctx: Context,
  ): Promise<RecordResult<ResearchResourceDetail>> {
    return await this.fetchRecord(
      normalizeOrcidId(orcidId),
      `research-resource/${putCode}`,
      'research-resource-detail',
      ctx,
      upstreamSchemas.resourceDetail,
      normalizeResearchResourceDetail,
    );
  }
}

// ---------------------------------------------------------------------------
// Init / accessor pattern
// ---------------------------------------------------------------------------

let _service: OrcidService | undefined;

export function initOrcidService(config: AppConfig, storage: StorageService): void {
  _service = new OrcidService(config, storage);
}

export function getOrcidService(): OrcidService {
  if (!_service) {
    throw new Error('OrcidService not initialized — call initOrcidService() in setup()');
  }
  return _service;
}
