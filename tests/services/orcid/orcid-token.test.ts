/**
 * @fileoverview ORCID Public API client credentials at the fetch seam: without credentials every
 * request is the anonymous one it always was; with them the service exchanges them once for a
 * `/read-public` token shared by every caller, sends it as a bearer on every request type,
 * re-exchanges once on a 401, and fails without falling back to anonymous requests when the
 * exchange fails. The secret and the token never reach an error or a log record.
 * @module tests/services/orcid/orcid-token.test
 */

import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const appConfig = { mcpServerVersion: '9.9.9' } as unknown as AppConfig;
const storage = {} as unknown as StorageService;

const CLIENT_ID = 'APP-TESTCLIENT0001';
const SECRET = 'secret-5f0c9e1d-test';
const TOKEN = 'token-aaaa-1111';
const TOKEN_2 = 'token-bbbb-2222';
const ORCID_ID = '0000-0002-1825-0097';
const USER_AGENT = 'orcid-mcp-server/9.9.9 (https://github.com/cyanheads/orcid-mcp-server)';
const CSV_HEADER = 'orcid,current-institution-affiliation-name,past-institution-affiliation-name\n';

type SentRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  form?: Record<string, string>;
};

const isTokenUrl = (url: string) => url.endsWith('/oauth/token');

/** A token endpoint answer ORCID gives for valid credentials. */
const granted = (accessToken = TOKEN, expiresIn: number | undefined = 631_138_518) =>
  Response.json({
    access_token: accessToken,
    token_type: 'bearer',
    ...(expiresIn !== undefined && { expires_in: expiresIn }),
    scope: '/read-public',
    orcid: null,
  });

/** The ORCID API answer for each endpoint the tests call. */
function apiAnswer(url: string): Response {
  const { pathname } = new URL(url);
  if (pathname.includes('/csv-search/')) {
    return new Response(CSV_HEADER, { headers: { 'Content-Type': 'text/csv' } });
  }
  if (pathname.includes('/expanded-search/')) {
    return Response.json({ 'num-found': 0, 'expanded-result': null });
  }
  if (pathname.endsWith('/record')) {
    return Response.json({ history: { claimed: true }, person: { name: null } });
  }
  if (pathname.endsWith('/works')) return Response.json({ group: [] });
  return Response.json({ name: null });
}

/**
 * Stub the global fetch with an ORCID that answers the token endpoint with `token(n)` and the API
 * with `api(request, n)` for the n-th request of each kind (from 0), recording every request.
 */
function fakeOrcid(handlers: {
  token?: (n: number) => Response | Promise<Response>;
  api?: (request: SentRequest, n: number) => Response | Promise<Response>;
}) {
  const sent: SentRequest[] = [];
  let tokenCount = 0;
  let apiCount = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const request: SentRequest = {
        url,
        method: init?.method ?? 'GET',
        headers: { ...(init?.headers as Record<string, string>) },
        ...(init?.body instanceof URLSearchParams && {
          form: Object.fromEntries(init.body),
        }),
      };
      sent.push(request);
      const answer = isTokenUrl(url)
        ? (handlers.token ?? (() => granted()))(tokenCount++)
        : (handlers.api ?? ((r) => apiAnswer(r.url)))(request, apiCount++);
      // Like fetch, a request whose signal aborts rejects with the signal's reason.
      const { signal } = init ?? {};
      if (!signal) return await answer;
      signal.throwIfAborted();
      const { promise: aborted, reject } = Promise.withResolvers<never>();
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      return await Promise.race([answer, aborted]);
    }),
  );
  return {
    sent,
    tokenRequests: () => sent.filter((r) => isTokenUrl(r.url)),
    apiRequests: () => sent.filter((r) => !isTokenUrl(r.url)),
  };
}

/** A fresh OrcidService module under the given ORCID environment. */
async function serviceUnder(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const { OrcidService } = await import('@/services/orcid/orcid-service.js');
  return new OrcidService(appConfig, storage);
}

const credentialed = () =>
  serviceUnder({ ORCID_CLIENT_ID: CLIENT_ID, ORCID_CLIENT_SECRET: SECRET });

/** Everything a failed call exposes: message, data, cause chain, and the context's log records. */
function exposedText(error: unknown, ctx: ReturnType<typeof createMockContext>): string {
  const parts: string[] = [];
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    parts.push(e.message, JSON.stringify((e as McpError).data ?? {}));
  }
  parts.push(JSON.stringify((ctx.log as MockContextLogger).calls));
  return parts.join('\n');
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('without client credentials', () => {
  it.each([
    ['neither set', {}],
    ['both blank', { ORCID_CLIENT_ID: '', ORCID_CLIENT_SECRET: '' }],
    ['both whitespace', { ORCID_CLIENT_ID: '  ', ORCID_CLIENT_SECRET: '\t' }],
  ])('sends exactly the anonymous headers on every request type (%s)', async (_label, env) => {
    const orcid = fakeOrcid({});
    const service = await serviceUnder(env);
    const ctx = createMockContext();

    await service.expandedSearch({ q: 'family-name:"Carberry"', rows: 1 }, ctx);
    await service.csvSearch({ q: 'family-name:"Carberry"', rows: 1 }, ctx);
    await service.getPerson(ORCID_ID, ctx);
    await service.getRecord(ORCID_ID, ctx);

    expect(orcid.tokenRequests()).toEqual([]);
    expect(orcid.apiRequests().map((r) => r.headers)).toEqual([
      { Accept: 'application/json', 'User-Agent': USER_AGENT },
      { Accept: 'text/csv', 'User-Agent': USER_AGENT },
      { Accept: 'application/json', 'User-Agent': USER_AGENT },
      { Accept: 'application/json', 'User-Agent': USER_AGENT },
    ]);
  });

  it('answers an API 401 as Unauthorized from one request, with no token exchange', async () => {
    const orcid = fakeOrcid({ api: () => new Response('{}', { status: 401 }) });
    const service = await serviceUnder({});

    const error = await service.getPerson(ORCID_ID, createMockContext()).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: JsonRpcErrorCode.Unauthorized });
    expect(orcid.sent).toHaveLength(1);
  });
});

describe('with client credentials', () => {
  it('exchanges them once at the production token endpoint for concurrent calls of every request type', async () => {
    const orcid = fakeOrcid({});
    const service = await credentialed();
    const q = { q: 'family-name:"Carberry"', rows: 1 };

    await Promise.all([
      service.expandedSearch(q, createMockContext()),
      service.csvSearch(q, createMockContext()),
      service.getPerson(ORCID_ID, createMockContext()),
      service.getRecord(ORCID_ID, createMockContext()),
      service.getWorks(ORCID_ID, createMockContext()),
    ]);
    await service.getPerson(ORCID_ID, createMockContext());

    expect(orcid.tokenRequests()).toEqual([
      {
        url: 'https://orcid.org/oauth/token',
        method: 'POST',
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        form: {
          client_id: CLIENT_ID,
          client_secret: SECRET,
          grant_type: 'client_credentials',
          scope: '/read-public',
        },
      },
    ]);
    const api = orcid.apiRequests();
    expect(api).toHaveLength(6);
    for (const request of api) {
      expect(request.headers).toMatchObject({
        Authorization: `Bearer ${TOKEN}`,
        'User-Agent': USER_AGENT,
      });
    }
    expect(api.find((r) => r.url.includes('/csv-search/'))?.headers.Accept).toBe('text/csv');
  });

  it('exchanges at the sandbox token endpoint for the sandbox API', async () => {
    const orcid = fakeOrcid({});
    const service = await serviceUnder({
      ORCID_API_BASE_URL: 'https://pub.sandbox.orcid.org/v3.0',
      ORCID_CLIENT_ID: CLIENT_ID,
      ORCID_CLIENT_SECRET: SECRET,
    });

    await service.getPerson(ORCID_ID, createMockContext());

    expect(orcid.tokenRequests().map((r) => r.url)).toEqual([
      'https://sandbox.orcid.org/oauth/token',
    ]);
    expect(orcid.apiRequests()[0]?.url).toBe(
      `https://pub.sandbox.orcid.org/v3.0/${ORCID_ID}/person`,
    );
  });

  it('exchanges a fresh token once the last one has expired, and not before', async () => {
    vi.setSystemTime(new Date('2026-12-21T00:00:00Z'));
    const orcid = fakeOrcid({ token: (n) => granted(n === 0 ? TOKEN : TOKEN_2, 3_600) });
    const service = await credentialed();

    await service.getPerson(ORCID_ID, createMockContext());
    vi.setSystemTime(new Date('2026-12-21T00:30:00Z'));
    await service.getPerson(ORCID_ID, createMockContext());
    vi.setSystemTime(new Date('2026-12-21T01:00:00Z'));
    await service.getPerson(ORCID_ID, createMockContext());

    expect(orcid.tokenRequests()).toHaveLength(2);
    expect(orcid.apiRequests().map((r) => r.headers.Authorization)).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN_2}`,
    ]);
  });

  it('re-exchanges once on an API 401 and retries that request with the new token', async () => {
    const orcid = fakeOrcid({
      token: (n) => granted(n === 0 ? TOKEN : TOKEN_2),
      api: (request, n) =>
        n === 0
          ? Response.json({ error: 'invalid_token' }, { status: 401 })
          : apiAnswer(request.url),
    });
    const service = await credentialed();

    await service.getPerson(ORCID_ID, createMockContext());
    await service.getPerson(ORCID_ID, createMockContext());

    expect(orcid.tokenRequests()).toHaveLength(2);
    expect(orcid.apiRequests().map((r) => r.headers.Authorization)).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN_2}`,
      `Bearer ${TOKEN_2}`,
    ]);
  });

  it('fails as refused credentials when the new token is refused too, after one re-exchange', async () => {
    const orcid = fakeOrcid({
      token: (n) => granted(n === 0 ? TOKEN : TOKEN_2),
      // ORCID's 401 body echoes the token it refused.
      api: (request) =>
        Response.json(
          {
            error: 'invalid_token',
            error_description: `Invalid access token: ${request.headers.Authorization}`,
          },
          { status: 401 },
        ),
    });
    const service = await credentialed();
    const ctx = createMockContext();

    const error = await service.getPerson(ORCID_ID, ctx).catch((e: unknown) => e);

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ConfigurationError,
      data: { reason: 'orcid_credentials_refused', retryable: false, status: 401 },
    });
    expect((error as Error).message).toContain('ORCID_CLIENT_ID');
    expect((error as Error).message).toContain('ORCID_CLIENT_SECRET');
    expect(orcid.tokenRequests()).toHaveLength(2);
    expect(orcid.apiRequests()).toHaveLength(2);
    const exposed = exposedText(error, ctx);
    for (const secret of [SECRET, TOKEN, TOKEN_2]) expect(exposed).not.toContain(secret);
  });

  it.each([
    ['401 invalid_client', 401],
    ['400 invalid_request', 400],
  ])(
    'fails fast, without the secret, when ORCID refuses the credentials (%s)',
    async (_label, status) => {
      const orcid = fakeOrcid({
        token: () =>
          Response.json(
            { error_description: 'Client authentication failed', error: 'invalid_client' },
            { status },
          ),
      });
      const service = await credentialed();
      const ctx = createMockContext();

      const error = await service.getPerson(ORCID_ID, ctx).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(McpError);
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ConfigurationError,
        data: { reason: 'orcid_credentials_refused', retryable: false, status },
      });
      expect((error as Error).message).toMatch(/ORCID_CLIENT_ID.*ORCID_CLIENT_SECRET/);
      expect(orcid.tokenRequests()).toHaveLength(1);
      expect(orcid.apiRequests()).toEqual([]);
      const exposed = exposedText(error, ctx);
      expect(exposed).not.toContain(SECRET);
      expect(exposed).not.toContain(CLIENT_ID);

      // The refusal is not cached: the next call asks ORCID again.
      await service.getPerson(ORCID_ID, createMockContext()).catch(() => undefined);
      expect(orcid.tokenRequests()).toHaveLength(2);
    },
  );

  it.each([
    ['a 503', () => new Response('down', { status: 503 })],
    ['a 429', () => new Response('slow down', { status: 429, headers: { 'Retry-After': '1' } })],
    [
      'a transport failure',
      () => {
        throw new TypeError(`fetch failed for client_secret=${SECRET}`);
      },
    ],
  ])('retries the exchange after %s like any ORCID outage', async (_label, failure) => {
    const orcid = fakeOrcid({ token: (n) => (n === 0 ? failure() : granted()) });
    const service = await credentialed();

    const call = service.getPerson(ORCID_ID, createMockContext());
    await vi.advanceTimersByTimeAsync(5_000);
    await call;

    expect(orcid.tokenRequests()).toHaveLength(2);
    expect(orcid.apiRequests()).toHaveLength(1);
    expect(orcid.apiRequests()[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('fails as a retryable outage, never falling back to anonymous requests, when the token endpoint stays down', async () => {
    const orcid = fakeOrcid({ token: () => new Response('down', { status: 503 }) });
    const service = await credentialed();
    const ctx = createMockContext();

    const call = service.getPerson(ORCID_ID, ctx).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(25_000);
    const error = await call;

    expect(error).toBeInstanceOf(McpError);
    expect((error as McpError).code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect((error as McpError).data?.retryable).not.toBe(false);
    expect(orcid.tokenRequests().length).toBeGreaterThan(1);
    expect(orcid.apiRequests()).toEqual([]);
    expect(exposedText(error, ctx)).not.toContain(SECRET);
  });

  it('fails as invalid_upstream_response, without the body, when the token answer carries no token', async () => {
    const orcid = fakeOrcid({
      token: () => Response.json({ token_type: 'bearer', note: SECRET }),
    });
    const service = await credentialed();
    const ctx = createMockContext();

    const error = await service.getPerson(ORCID_ID, ctx).catch((e: unknown) => e);

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'invalid_upstream_response', retryable: false },
    });
    expect(orcid.tokenRequests()).toHaveLength(1);
    expect(orcid.apiRequests()).toEqual([]);
    expect(exposedText(error, ctx)).not.toContain(SECRET);
  });

  it('ends a token exchange ORCID never answers at the call deadline', async () => {
    const orcid = fakeOrcid({ token: () => new Promise<Response>(() => {}) });
    const service = await credentialed();

    const call = service.getPerson(ORCID_ID, createMockContext()).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(25_000);
    const error = await call;

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded' },
    });
    expect(orcid.apiRequests()).toEqual([]);
  });

  it('settles a cancelled first caller at once and still serves the caller waiting on the same exchange', async () => {
    const { promise: tokenAnswer, resolve: answerToken } = Promise.withResolvers<Response>();
    const orcid = fakeOrcid({ token: () => tokenAnswer });
    const service = await credentialed();
    const first = new AbortController();

    const firstCall = service
      .getPerson(ORCID_ID, createMockContext({ signal: first.signal }))
      .catch((e: unknown) => e);
    const secondCall = service.getPerson(ORCID_ID, createMockContext());
    await vi.waitFor(() => expect(orcid.tokenRequests()).toHaveLength(1));

    const reason = new DOMException('The caller went away.', 'AbortError');
    first.abort(reason);
    expect(await firstCall).toBe(reason);

    answerToken(granted());
    await secondCall;

    expect(orcid.tokenRequests()).toHaveLength(1);
    expect(orcid.apiRequests()).toHaveLength(1);
    expect(orcid.apiRequests()[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });
});

describe('the token endpoint for an API base URL', () => {
  it.each([
    ['https://pub.orcid.org/v3.0', 'https://orcid.org/oauth/token'],
    ['https://pub.sandbox.orcid.org/v3.0/', 'https://sandbox.orcid.org/oauth/token'],
    ['https://api.orcid.org/v3.0', 'https://orcid.org/oauth/token'],
    ['https://api.sandbox.orcid.org/v3.0', 'https://sandbox.orcid.org/oauth/token'],
    ['http://127.0.0.1:8080/v3.0', 'http://127.0.0.1:8080/oauth/token'],
    ['https://orcid.example.com/proxy/v3.0', 'https://orcid.example.com/oauth/token'],
  ])('%s → %s', async (base, expected) => {
    const { tokenUrlFor } = await import('@/services/orcid/orcid-token.js');
    expect(tokenUrlFor(base)).toBe(expected);
  });
});
