/**
 * @fileoverview The ORCID `/read-public` access token for configured Public API client
 * credentials: exchanged once on first use, shared by every caller in the process, and exchanged
 * again when it expires or ORCID refuses it. Neither the client secret nor the token is ever put
 * into an error, its data, or a log record.
 * @module services/orcid/orcid-token
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  configurationError,
  type McpError,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import { httpErrorFromResponse } from '@cyanheads/mcp-ts-core/utils';
import type { OrcidClientCredentials } from '@/config/server-config.js';

/** `data.reason` when ORCID refuses the configured client credentials or the token they gave. */
export const CREDENTIALS_REFUSED = 'orcid_credentials_refused';

/**
 * Longest one exchange may take. The exchange is shared, so it runs on its own clock rather than
 * any one caller's signal; each caller still stops waiting at its own deadline or cancellation.
 */
const EXCHANGE_TIMEOUT_MS = 10_000;

/** A token this close to its `expires_in` is exchanged again rather than sent. */
const EXPIRY_MARGIN_MS = 60_000;

/** The fields read from a token answer; ORCID's also carry `token_type`, `scope`, and `orcid`. */
const TokenAnswerSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive().optional(),
});

/**
 * The token answer in `text`, or undefined when it is not JSON or carries no token. The text can
 * hold a token, so neither it nor a parser message is kept.
 */
function parseTokenAnswer(text: string): z.infer<typeof TokenAnswerSchema> | undefined {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return;
  }
  const parsed = TokenAnswerSchema.safeParse(body);
  return parsed.success ? parsed.data : undefined;
}

/** The outcome of one exchange. It never rejects, so a result no caller waits for is not lost. */
type Exchange = { ok: true; token: string; expiresAt: number } | { ok: false; error: unknown };

/**
 * The token endpoint for an API base URL: ORCID's own API hosts (`pub.` and `api.`, production
 * and sandbox) take their tokens from `orcid.org` or `sandbox.orcid.org`; any other base, such as
 * a local stub, from `/oauth/token` at its own origin.
 */
export function tokenUrlFor(apiBaseUrl: string): string {
  const url = new URL(apiBaseUrl);
  const orcidHost = /^(?:pub|api)\.((?:sandbox\.)?orcid\.org)$/.exec(url.hostname)?.[1];
  return orcidHost === undefined ? `${url.origin}/oauth/token` : `https://${orcidHost}/oauth/token`;
}

/** The error for credentials ORCID refused; names the variables, never their values. */
export function credentialsRefused(status: number, what: string): McpError {
  return configurationError(
    `ORCID refused ${what} (HTTP ${status}). The server operator must correct ORCID_CLIENT_ID and ORCID_CLIENT_SECRET, or unset both for anonymous access; retrying will not help.`,
    { reason: CREDENTIALS_REFUSED, retryable: false, status },
  );
}

/** Wait for `promise`, rejecting with the signal's reason as soon as `signal` aborts. */
async function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** A process-wide `/read-public` token for one set of client credentials. */
export class ReadPublicToken {
  private readonly credentials: OrcidClientCredentials;
  private readonly tokenUrl: string;
  private readonly userAgent: string;
  private current: { token: string; expiresAt: number } | undefined;
  private pending: Promise<Exchange> | undefined;

  constructor(credentials: OrcidClientCredentials, tokenUrl: string, userAgent: string) {
    this.credentials = credentials;
    this.tokenUrl = tokenUrl;
    this.userAgent = userAgent;
  }

  /**
   * The token to send. The first caller starts the exchange and later callers wait on the same
   * one; each stops waiting when its own `signal` aborts, rethrowing the abort reason, without
   * cancelling the exchange for the others. A failed exchange is not kept: the next call starts
   * another. Throws {@link credentialsRefused} when ORCID refuses the credentials, a transient
   * `ServiceUnavailable`, `RateLimited`, or `Timeout` when the token endpoint is down, slow, or
   * unreachable, and `invalid_upstream_response` when its answer carries no token.
   */
  async get(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    if (this.current && Date.now() < this.current.expiresAt) return this.current.token;
    this.pending ??= this.exchange().then((result) => {
      this.pending = undefined;
      if (result.ok) this.current = { token: result.token, expiresAt: result.expiresAt };
      return result;
    });
    const result = await untilAborted(this.pending, signal);
    if (!result.ok) throw result.error;
    return result.token;
  }

  /** Drop `token` if it is still the current one, so the next {@link get} exchanges again. */
  invalidate(token: string): void {
    if (this.current?.token === token) this.current = undefined;
  }

  private async exchange(): Promise<Exchange> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), EXCHANGE_TIMEOUT_MS);
    try {
      const response = await fetch(this.tokenUrl, {
        method: 'POST',
        headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
        body: new URLSearchParams({
          client_id: this.credentials.clientId,
          client_secret: this.credentials.clientSecret,
          grant_type: 'client_credentials',
          scope: '/read-public',
        }),
        // A redirect that keeps the method would resend the secret to wherever it points.
        redirect: 'manual',
        signal: controller.signal,
      });
      if (!response.ok) return { ok: false, error: await this.failure(response) };
      const answer = parseTokenAnswer(await response.text());
      if (answer === undefined) {
        return {
          ok: false,
          error: serviceUnavailable(
            "ORCID's token endpoint returned an answer without an access token, so the request could not be authorized. If this persists, the server operator should unset ORCID_CLIENT_ID and ORCID_CLIENT_SECRET to read anonymously.",
            { reason: 'invalid_upstream_response', retryable: false },
          ),
        };
      }
      const { access_token: token, expires_in: expiresIn } = answer;
      const expiresAt =
        expiresIn === undefined
          ? Number.POSITIVE_INFINITY
          : Date.now() + expiresIn * 1000 - EXPIRY_MARGIN_MS;
      return { ok: true, token, expiresAt };
    } catch (error) {
      return {
        ok: false,
        error: controller.signal.aborted
          ? timeout(`ORCID's token endpoint did not answer within ${EXCHANGE_TIMEOUT_MS} ms.`)
          : serviceUnavailable("ORCID's token endpoint could not be reached.", undefined, {
              cause: error,
            }),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The error for a non-2xx token answer. A 400 or 401 is ORCID refusing the credentials
   * (`invalid_client`); 408, 429, and 5xx are transient and retried like any ORCID outage; any
   * other status, a redirect included, fails without a retry. The body is never read.
   */
  private async failure(response: Response): Promise<McpError> {
    const { status } = response;
    if (status === 408 || status === 429 || status >= 500) {
      return await httpErrorFromResponse(response, {
        service: "ORCID's token endpoint",
        captureBody: false,
      });
    }
    await response.body?.cancel();
    if (status === 400 || status === 401) {
      return credentialsRefused(status, 'the configured client credentials');
    }
    return serviceUnavailable(
      `ORCID's token endpoint answered HTTP ${status} instead of an access token.`,
      { reason: 'token_exchange_failed', retryable: false, status },
    );
  }
}
