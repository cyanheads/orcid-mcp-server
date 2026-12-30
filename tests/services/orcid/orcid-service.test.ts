/**
 * @fileoverview Service-level tests: upstream ORCID/Solr error bodies must not leak their
 * internal host or exception text into client-visible error data (#18 info-leak fix),
 * upstream 5xx responses classify and retry by whether a retry can succeed, one deadline
 * bounds every request a tool call makes (#64), and the User-Agent carries the server's
 * version (#65).
 * @module tests/services/orcid/orcid-service.test
 */

import { readFileSync } from 'node:fs';
import type { Context } from '@cyanheads/mcp-ts-core';
import { type AppConfig, config } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import {
  createMockContext,
  getEnrichment,
  type MockContextLogger,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getServerConfig } from '@/config/server-config.js';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import { initOrcidService, OrcidService } from '@/services/orcid/orcid-service.js';

/** The only `AppConfig` field the service reads. */
const appConfig = { mcpServerVersion: '9.9.9' } as unknown as AppConfig;
const storage = {} as unknown as StorageService;

describe('OrcidService — endpoint labels in client-visible warnings', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(['http', 'html', 'json', 'transport'] as const)(
    'labels %s failures without a request URL or transport message',
    async (failure) => {
      vi.useFakeTimers();
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (failure === 'transport') throw new TypeError(`Request failed at ${url}`);
          return new Response(failure === 'html' ? '<html>maintenance</html>' : 'not JSON', {
            status: failure === 'http' ? 400 : 200,
          });
        }),
      );
      const ctx = createMockContext();
      const call = new OrcidService(appConfig, storage)
        .expandedSearch({ q: 'family-name:"Carberry"', rows: 1 }, ctx)
        .catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(25_000);
      expect(await call).toBeInstanceOf(McpError);
      const warnings = (ctx.log as MockContextLogger).calls.filter(
        (record) => record.level === 'warning',
      );
      expect(warnings.length).toBeGreaterThan(0);
      for (const warning of warnings) {
        expect(warning.data).toMatchObject({ endpoint: 'expanded-search' });
        expect(warning.data).not.toHaveProperty('url');
        expect(warning.data).not.toHaveProperty('error');
      }
      expect(JSON.stringify(warnings)).not.toContain('https://');
      expect(JSON.stringify(warnings)).not.toContain('Request failed at');
    },
  );
});

describe('OrcidService — User-Agent version (#65)', () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  /** Make one call through `service` and return the User-Agent it sent. */
  async function userAgentSentBy(service: OrcidService): Promise<string | undefined> {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ name: null }));
    globalThis.fetch = fetchMock as typeof fetch;
    await service.getPerson('0000-0002-1825-0097', createMockContext());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    return (init.headers as Record<string, string>)['User-Agent'];
  }

  it('sends the version from the config it was built with', async () => {
    expect(await userAgentSentBy(new OrcidService(appConfig, storage))).toBe(
      'orcid-mcp-server/9.9.9 (https://github.com/cyanheads/orcid-mcp-server)',
    );
  });

  it("sends package.json's version when built from the framework config", async () => {
    const { version } = JSON.parse(
      readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };

    expect(config.mcpServerVersion).toBe(version);
    expect(await userAgentSentBy(new OrcidService(config, storage))).toBe(
      `orcid-mcp-server/${version} (https://github.com/cyanheads/orcid-mcp-server)`,
    );
  });
});

describe('OrcidService — upstream error-body redaction (#18)', () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  it('keeps the ORCID Solr error body and internal host out of error.data', async () => {
    // A 400 mirrors ORCID's malformed-query response and is non-retryable (single call).
    // Its body echoes ORCID's internal Solr host — exactly what must not reach the client.
    const leakyBody =
      'org.apache.solr.search.SyntaxError at http://localhost:7983/solr/profile: undefined field 17';
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(leakyBody, { status: 400, statusText: 'Bad Request' }));
    globalThis.fetch = fetchMock as typeof fetch;

    const service = new OrcidService(appConfig, storage);
    const ctx = createMockContext();

    const err = (await service
      .expandedSearch({ q: 'family-name:"O\\"Connor"', rows: 1 }, ctx)
      .catch((e: unknown) => e)) as { data?: Record<string, unknown> };

    const dataStr = JSON.stringify(err.data ?? {});
    // The internal Solr host and exception text live only in the response body — redacted.
    expect(dataStr).not.toContain('localhost:7983');
    expect(dataStr).not.toContain('SyntaxError');
    expect(err.data?.body).toBeUndefined();
    // 400 is non-transient — a single upstream call, no retry loop.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('OrcidService — upstream URL redaction on non-2xx (#31)', () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  // A 400 keeps the run to a single upstream call — InvalidParams is non-transient, so
  // withRetry fails fast instead of sleeping through its backoff schedule.
  // `new Response()` leaves `url` empty, so it is pinned explicitly: that getter is the
  // field httpErrorFromResponse copies into `data.url` when `includeUrl` is set, so an
  // empty one would let these assertions pass without exercising the redaction.
  function stubBadRequest(url: string): void {
    globalThis.fetch = vi.fn().mockImplementation(() => {
      const res = new Response('bad request', { status: 400, statusText: 'Bad Request' });
      Object.defineProperty(res, 'url', { value: url });
      return Promise.resolve(res);
    }) as typeof fetch;
  }

  const url = 'https://pub.orcid.org/v3.0/0000-0002-1825-0097/person';

  it('keeps url off the thrown error data while keeping the status fields', async () => {
    stubBadRequest(url);

    const service = new OrcidService(appConfig, storage);
    const err = (await service
      .getPerson('0000-0002-1825-0097', createMockContext())
      .catch((e: unknown) => e)) as McpError;

    expect(err).toBeInstanceOf(McpError);
    // response.url is set, so a url key here would put the upstream endpoint on client-facing data.
    expect(err.data).toBeDefined();
    expect(Object.keys(err.data as Record<string, unknown>)).not.toContain('url');
    expect(JSON.stringify(err.data)).not.toContain('pub.orcid.org');
    // Everything withRetry and the framework classify on survives the redaction.
    expect(err.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(err.data?.status).toBe(400);
    expect(err.data?.statusText).toBe('Bad Request');
    expect(err.data?.statusCode).toBe(400);
    // The message was already clean via `service: 'ORCID'` — assert it stays that way.
    expect(err.message).toBe('ORCID returned HTTP 400 Bad Request.');
  });

  it('logs the endpoint label without the upstream URL', async () => {
    stubBadRequest(url);

    const service = new OrcidService(appConfig, storage);
    const ctx = createMockContext();
    const log = ctx.log as MockContextLogger;

    await service.getPerson('0000-0002-1825-0097', ctx).catch(() => undefined);

    expect(
      log.calls.some(
        (c) =>
          c.level === 'warning' &&
          (c.data as Record<string, unknown> | undefined)?.endpoint === 'person',
      ),
    ).toBe(true);
  });
});

describe('OrcidService — assertNotHtml message redaction (#28)', () => {
  // assertNotHtml is private; access it through a narrow structural cast rather than `any`.
  // Exercised directly (not via fetchJson) — the code it throws is transient, so routing
  // through the public surface would mean waiting out withRetry's real backoff delays.
  type AssertNotHtmlHost = { assertNotHtml(text: string, endpoint: string, ctx: Context): void };

  const url = 'https://pub.orcid.org/v3.0/0000-0001-9161-999X/person';
  const html = '<!DOCTYPE html><html><body>Rate limited</body></html>';

  function newService(): OrcidService {
    return new OrcidService(appConfig, storage);
  }

  it('does not leak the upstream URL into the thrown message or data', () => {
    const ctx = createMockContext();

    let thrown: unknown;
    try {
      (newService() as unknown as AssertNotHtmlHost).assertNotHtml(html, 'person', ctx);
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(McpError);
    const err = thrown as McpError;
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(err.message).not.toContain(url);
    expect(err.message).not.toContain('pub.orcid.org');
    expect(err.message).toContain('ORCID');

    // No data argument is ever passed to the factory — nothing to redact, nothing to leak.
    expect(err.data).toBeUndefined();
  });

  it('logs the endpoint label without the upstream URL', () => {
    const ctx = createMockContext();
    const log = ctx.log as MockContextLogger;

    expect(() =>
      (newService() as unknown as AssertNotHtmlHost).assertNotHtml(html, 'person', ctx),
    ).toThrow(McpError);

    expect(
      log.calls.some(
        (c) =>
          c.level === 'warning' &&
          (c.data as Record<string, unknown> | undefined)?.endpoint === 'person',
      ),
    ).toBe(true);
  });
});

describe('OrcidService — upstream 5xx classification and retry', () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** ORCID's body for a query its Solr backend rejects — captured from the live API. */
  const solrRejectionBody = JSON.stringify({
    'response-code': 500,
    'developer-message':
      "org.apache.solr.client.solrj.impl.HttpSolrClient.RemoteSolrException Full validation error: Error from server at http://localhost:7983/solr/profile: org.apache.solr.search.SyntaxError: Cannot parse 'family-name:[unclosed'",
    'user-message': 'Something went wrong in ORCID.',
    'error-code': 9008,
  });

  function stubStatus(status: number, statusText: string, body: string) {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response(body, { status, statusText })));
    globalThis.fetch = fetchMock as typeof fetch;
    return fetchMock;
  }

  /** Run a service call to settlement while fake timers drain withRetry's backoff sleeps. */
  async function settle(call: Promise<unknown>): Promise<McpError> {
    const caught = call.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(120_000);
    return (await caught) as McpError;
  }

  const newService = () => new OrcidService(appConfig, storage);

  it('retries an upstream 500 outage as ServiceUnavailable until the retry budget is spent', async () => {
    vi.useFakeTimers();
    const fetchMock = stubStatus(500, 'Internal Server Error', 'upstream exploded');

    const err = await settle(newService().getPerson('0000-0002-1825-0097', createMockContext()));

    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    // One initial attempt plus withRetry's default three retries.
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(err.data?.retryAttempts).toBe(4);
    expect(err.data?.status).toBe(500);
    expect(err.data).not.toHaveProperty('url');
  });

  it('classifies a 500 carrying a Solr query rejection as InvalidParams without retrying', async () => {
    vi.useFakeTimers();
    const fetchMock = stubStatus(500, 'Internal Server Error', solrRejectionBody);

    const err = await settle(
      newService().expandedSearch({ q: 'family-name:[unclosed', rows: 1 }, createMockContext()),
    );

    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(err.data?.status).toBe(500);
    // The body is read to classify, never forwarded — its Solr host and exception stay server-side.
    const dataStr = JSON.stringify(err.data ?? {});
    expect(dataStr).not.toContain('localhost:7983');
    expect(dataStr).not.toContain('SyntaxError');
    expect(err.message).not.toContain('RemoteSolrException');
  });

  it('ends on a caller abort during a 500 body read with the abort itself', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"developer-message":'));
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
            once: true,
          });
        },
      });
      return Promise.resolve(new Response(body, { status: 500 }));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const controller = new AbortController();
    const caught = newService()
      .getPerson('0000-0002-1825-0097', createMockContext({ signal: controller.signal }))
      .catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    const err = await caught;

    expect(err).not.toBeInstanceOf(McpError);
    expect((err as DOMException).name).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails a 501 on the first attempt with retryable: false', async () => {
    vi.useFakeTimers();
    const fetchMock = stubStatus(501, 'Not Implemented', 'not implemented');

    const err = await settle(newService().getWorks('0000-0002-1825-0097', createMockContext()));

    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(err.data?.retryable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a short wait, honored on every retry', '2', 2, 4],
    ['a wait the 25 s deadline cannot cover twice', '20', 20, 2],
  ])(
    "keeps a 429's retryAfter on the final error: %s",
    async (_, retryAfterHeader, expectedSeconds, attempts) => {
      vi.useFakeTimers();
      const fetchMock = vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response('slow down', {
            status: 429,
            statusText: 'Too Many Requests',
            headers: { 'Retry-After': retryAfterHeader },
          }),
        ),
      );
      globalThis.fetch = fetchMock as typeof fetch;

      const err = await settle(newService().getPerson('0000-0002-1825-0097', createMockContext()));

      expect(err).toBeInstanceOf(McpError);
      expect(err.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(err.data?.retryAfter).toBe(expectedSeconds);
      expect(fetchMock).toHaveBeenCalledTimes(attempts);
    },
  );
});

describe('OrcidService — a search longer than ORCID accepts (#128)', () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const newService = () => new OrcidService(appConfig, storage);
  type Endpoint = 'expandedSearch' | 'csvSearch';
  const FIXED: Record<Endpoint, string> = {
    expandedSearch: 'https://pub.orcid.org/v3.0/expanded-search/?q=&rows=5',
    csvSearch:
      'https://pub.orcid.org/v3.0/csv-search/?q=&rows=5&fl=orcid%2Ccurrent-institution-affiliation-name%2Cpast-institution-affiliation-name',
  };
  /** Search `endpoint` with a query that makes its URL exactly `length` characters. */
  const searchOf = (endpoint: Endpoint, length: number, ctx = createMockContext()) =>
    newService()[endpoint]({ q: 'a'.repeat(length - FIXED[endpoint].length), rows: 5 }, ctx);

  function stubResponse(respond: () => Response) {
    const fetchMock = vi.fn((_url: string | URL | Request) => Promise.resolve(respond()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  it.each<[Endpoint, number, string]>([
    ['expandedSearch', 8_193, '8,193'],
    ['csvSearch', 8_193, '8,193'],
    ['expandedSearch', 70_000, '70,000'],
  ])('%s refuses a URL of %i characters without sending it', async (endpoint, length, shown) => {
    const fetchMock = stubResponse(() => new Response('', { status: 520 }));

    const err = (await searchOf(endpoint, length).catch((e: unknown) => e)) as McpError;

    expect(fetchMock).not.toHaveBeenCalled();
    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(err.data).toEqual({ reason: 'search_too_long' });
    expect(err.message).toBe(
      `This search is too long for ORCID: its request URL is ${shown} characters, and ORCID accepts about 7,600.`,
    );
  });

  it.each<Endpoint>(['expandedSearch', 'csvSearch'])(
    '%s still sends a URL of 8,192 characters',
    async (endpoint) => {
      const body =
        endpoint === 'csvSearch'
          ? 'orcid,current-institution-affiliation-name,past-institution-affiliation-name\n'
          : '{"num-found":0}';
      const fetchMock = stubResponse(() => new Response(body, { status: 200 }));

      await searchOf(endpoint, 8_192);

      expect(String(fetchMock.mock.calls[0]?.[0])).toHaveLength(8_192);
    },
  );

  it.each([400, 414])(
    'reports a %i answer past the planned size as the length, not the query',
    async (status) => {
      const fetchMock = stubResponse(() => new Response('', { status }));

      const err = (await searchOf('expandedSearch', 7_700).catch((e: unknown) => e)) as McpError;

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(err.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(err.data).toEqual({ reason: 'search_too_long' });
      expect(err.message).toContain('its request URL is 7,700 characters');
    },
  );

  it('keeps a 400 within the planned size as the status ORCID sent', async () => {
    stubResponse(() => new Response('', { status: 400 }));

    const err = (await searchOf('expandedSearch', 7_600).catch((e: unknown) => e)) as McpError;

    expect(err.data?.reason).not.toBe('search_too_long');
    expect(err.data?.status).toBe(400);
  });

  it('keeps an outage past the planned size retryable', async () => {
    vi.useFakeTimers();
    const fetchMock = stubResponse(() => new Response('', { status: 503 }));

    const caught = searchOf('expandedSearch', 7_700).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(120_000);
    const err = (await caught) as McpError;

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
  });

  it('reports a cancelled call as cancelled, not as too long', async () => {
    const fetchMock = stubResponse(() => new Response('', { status: 200 }));
    const controller = new AbortController();
    controller.abort();

    const err = await searchOf(
      'expandedSearch',
      9_000,
      createMockContext({ signal: controller.signal }),
    ).catch((e: unknown) => e);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(err).not.toBeInstanceOf(McpError);
    expect((err as DOMException).name).toBe('AbortError');
  });
});

describe('OrcidService — a 409 names why ORCID withholds the record (#119)', () => {
  const realFetch = globalThis.fetch;
  const ORCID_ID = '0000-0003-0623-0061';
  const URL_SENT = `https://pub.orcid.org/v3.0/${ORCID_ID}/person`;

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const newService = () => new OrcidService(appConfig, storage);

  /** ORCID's 409 body as captured from the live API, for `code` with its published messages. */
  const conflictBody = (code: number, userMessage: string, developerMessage: string) =>
    JSON.stringify({
      'response-code': 409,
      'developer-message': developerMessage,
      'user-message': userMessage,
      'error-code': code,
      'more-info': 'https://members.orcid.org/api/resources/troubleshooting',
    });

  /** Every attempt answers 409 with `body` (a string or a stream), its `url` the request URL. */
  function stub409(body: () => ConstructorParameters<typeof Response>[0]) {
    const fetchMock = vi.fn(() => {
      const res = new Response(body(), { status: 409 });
      Object.defineProperty(res, 'url', { value: URL_SENT });
      return Promise.resolve(res);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  /** Track a call's settlement so a test can assert it is still pending at a given instant. */
  function track(call: Promise<unknown>) {
    const state: { settled: boolean; error?: unknown } = { settled: false };
    call.then(
      () => {
        state.settled = true;
      },
      (error: unknown) => {
        state.settled = true;
        state.error = error;
      },
    );
    return state;
  }

  /** Run a service call to settlement while fake timers drain any backoff sleeps. */
  async function settle(call: Promise<unknown>): Promise<McpError> {
    const caught = call.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    return (await caught) as McpError;
  }

  it.each([
    [
      'an error-code no public read returns',
      () => conflictBody(9021, 'Some write-path conflict.', '409 Conflict: write-path'),
    ],
    ['an empty body', () => ''],
    ['a body that is not JSON', () => 'conflict'],
    ['an HTML page', () => '<!DOCTYPE html><html><body>Conflict</body></html>'],
    ['JSON without an error-code', () => JSON.stringify({ 'response-code': 409 })],
    ['an error-code sent as a string', () => JSON.stringify({ 'error-code': '9018' })],
    ['a JSON array', () => '[9018]'],
    [
      'a body cut off by a connection reset',
      () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"error-code":90'));
            controller.error(new TypeError('Connection reset by peer'));
          },
        }),
    ],
  ])('keeps a 409 carrying %s as the generic Conflict, in one attempt', async (_label, body) => {
    vi.useFakeTimers();
    const fetchMock = stub409(body);

    const err = await settle(newService().getPerson(ORCID_ID, createMockContext()));

    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.Conflict);
    expect(err.message).toBe('ORCID returned HTTP 409.');
    expect(err.data).toEqual({ status: 409, statusCode: 409 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // ORCID's published user-messages (api_en.properties); 9036's carries a URL of its own.
  it.each([
    [
      9018,
      'record_locked',
      'The ORCID record is locked.',
      `409 Conflict: The ORCID record is locked and cannot be edited. ORCID ${ORCID_ID} Full validation error: ${ORCID_ID} is locked`,
      'ORCID has locked this record, so its public data is unavailable.',
    ],
    [
      9036,
      'record_unclaimed',
      'This record has not been claimed, if this is your record you can claim it at https://orcid.org/resend-claim.',
      '409 Conflict: This record has not been claimed.',
      "ORCID does not serve this record yet: it was created on the researcher's behalf and has not been claimed.",
    ],
    [
      9044,
      'record_deactivated',
      'The ORCID record is deactivated.',
      '409 Conflict: The ORCID record is deactivated and cannot be edited.',
      'ORCID has deactivated this record, so its public data is unavailable.',
    ],
  ])(
    'fails error-code %i as %s, non-retryable, in one attempt and with nothing else from the body',
    async (code, reason, userMessage, developerMessage, message) => {
      vi.useFakeTimers();
      const fetchMock = stub409(() => conflictBody(code, userMessage, developerMessage));

      const err = await settle(newService().getWorks(ORCID_ID, createMockContext()));

      expect(err).toBeInstanceOf(McpError);
      expect(err.code).toBe(JsonRpcErrorCode.Conflict);
      expect(err.message).toBe(message);
      expect(err.data).toEqual({ reason, retryable: false });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const surface = JSON.stringify({ message: err.message, data: err.data });
      for (const upstreamOnly of [
        developerMessage,
        userMessage,
        'members.orcid.org',
        'resend-claim',
        'pub.orcid.org',
        'Full validation error',
      ]) {
        expect(surface).not.toContain(upstreamOnly);
      }
    },
  );

  it('fails the same way when a redirect for a merged iD lands on a withheld primary record', async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn(() => {
      const res = new Response(conflictBody(9018, 'The ORCID record is locked.', 'locked'), {
        status: 409,
      });
      Object.defineProperties(res, {
        redirected: { value: true },
        url: { value: 'https://pub.orcid.org/v3.0/0000-0001-8143-9338/person' },
      });
      return Promise.resolve(res);
    }) as unknown as typeof fetch;

    const err = await settle(newService().getPerson('0000-0002-7759-8499', createMockContext()));

    expect(err.data).toEqual({ reason: 'record_locked', retryable: false });
  });

  it('logs the error-code beside the endpoint label, never the body text', async () => {
    vi.useFakeTimers();
    stub409(() => conflictBody(9044, 'The ORCID record is deactivated.', 'deactivated'));
    const ctx = createMockContext();

    await settle(newService().getPerson(ORCID_ID, ctx));

    const warnings = (ctx.log as MockContextLogger).calls.filter((c) => c.level === 'warning');
    expect(warnings).toContainEqual(
      expect.objectContaining({
        msg: 'ORCID request failed.',
        data: { endpoint: 'person', status: 409, errorCode: 9044 },
      }),
    );
    expect(JSON.stringify(warnings)).not.toContain('deactivated and cannot be edited');
  });

  /**
   * A 409 whose body sends `{"error-code":` at once and the rest `restAfterMs` later (never
   * when undefined). The stream errors with the request signal's reason when it aborts, as a
   * runtime fetch body does.
   */
  function stubSlow409(restAfterMs?: number) {
    const fetchMock = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"error-code":'));
          if (restAfterMs !== undefined)
            setTimeout(() => {
              if (cancelled) return;
              controller.enqueue(new TextEncoder().encode('9018}'));
              controller.close();
            }, restAfterMs);
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
            once: true,
          });
        },
      });
      return Promise.resolve(new Response(body, { status: 409 }));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  it('answers a 409 body that stops arriving with the generic Conflict once the 2 s read bound passes', async () => {
    vi.useFakeTimers();
    const fetchMock = stubSlow409();
    const state = track(newService().getPerson(ORCID_ID, createMockContext()));

    await vi.advanceTimersByTimeAsync(1_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(state.settled).toBe(true);
    const err = state.error as McpError;
    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.Conflict);
    expect(err.message).toBe('ORCID returned HTTP 409.');
    expect(err.data).toEqual({ status: 409, statusCode: 409 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['inside the bound', 1_999, { reason: 'record_locked', retryable: false }],
    ['past the bound', 2_001, { status: 409, statusCode: 409 }],
  ])('reads a 409 body whose rest arrives %s accordingly', async (_label, restAfterMs, data) => {
    vi.useFakeTimers();
    stubSlow409(restAfterMs);

    const err = await settle(newService().getPerson(ORCID_ID, createMockContext()));

    expect(err.code).toBe(JsonRpcErrorCode.Conflict);
    expect(err.data).toEqual(data);
  });

  it('keeps the call deadline as the outer bound on a 409 body read', async () => {
    vi.useFakeTimers();
    // The call's first request answers after 24 s; the 409 body that follows never finishes.
    let call = 0;
    globalThis.fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      call += 1;
      if (call === 1)
        return new Promise<Response>((resolve) => {
          setTimeout(() => resolve(Response.json({ name: null })), 24_000);
        });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
            once: true,
          });
        },
      });
      return Promise.resolve(new Response(body, { status: 409 }));
    }) as unknown as typeof fetch;
    const service = newService();
    const ctx = createMockContext();
    const first = track(service.getPerson(ORCID_ID, ctx));
    await vi.advanceTimersByTimeAsync(24_000);
    expect(first.settled).toBe(true);

    const state = track(service.getWorks(ORCID_ID, ctx));
    await vi.advanceTimersByTimeAsync(999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const err = state.error as McpError;
    expect(err.code).toBe(JsonRpcErrorCode.Timeout);
    expect(err.data?.reason).toBe('retry_deadline_exceeded');
  });

  it('ends on a caller abort during the 409 body read with the abort itself', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
            once: true,
          });
        },
      });
      return Promise.resolve(new Response(body, { status: 409 }));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const controller = new AbortController();
    const state = track(
      newService().getPerson(ORCID_ID, createMockContext({ signal: controller.signal })),
    );

    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(state.settled).toBe(true);
    expect(state.error).not.toBeInstanceOf(McpError);
    expect((state.error as DOMException).name).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('OrcidService — one deadline across the retry ladder, and transport failures (#64)', () => {
  const realFetch = globalThis.fetch;
  const ORCID_ID = '0000-0002-1825-0097';

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const newService = () => new OrcidService(appConfig, storage);

  /** Rejects the way a runtime fetch does when its signal aborts: with the signal's reason. */
  const rejectOnAbort = (signal: AbortSignal | null | undefined, reject: (e: unknown) => void) =>
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });

  /** An upstream that accepts the request and never answers. */
  function stubStall() {
    const fetchMock = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_, reject) => rejectOnAbort(init?.signal, reject)),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  /** Track a call's settlement so a test can assert it is still pending at a given instant. */
  function track(call: Promise<unknown>) {
    const state: { settled: boolean; error?: unknown } = { settled: false };
    call.then(
      () => {
        state.settled = true;
      },
      (error: unknown) => {
        state.settled = true;
        state.error = error;
      },
    );
    return state;
  }

  /** No upstream URL or host reaches the error a client is shown. */
  function expectNoUpstreamUrl(err: McpError) {
    const surface = JSON.stringify({ message: err.message, data: err.data ?? {} });
    expect(surface).not.toContain('pub.orcid.org');
    expect(surface).not.toContain('/v3.0/');
  }

  it('fails a stalled request as Timeout exactly when the 25 s budget runs out', async () => {
    vi.useFakeTimers();
    const fetchMock = stubStall();
    const state = track(newService().getPerson(ORCID_ID, createMockContext()));

    await vi.advanceTimersByTimeAsync(24_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);

    const err = state.error as McpError;
    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.Timeout);
    expect(err.message).toBe('ORCID request exceeded its 25000ms retry deadline after 1 attempt.');
    expect(err.data).toMatchObject({
      reason: 'retry_deadline_exceeded',
      deadlineMs: 25_000,
      retryAttempts: 1,
    });
    expectNoUpstreamUrl(err);
    // The stalled attempt held the whole budget; the deadline aborted the signal it was given.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it('bounds a response body that stops arriving by the same deadline', async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"name":'));
          rejectOnAbort(init?.signal, (reason) => controller.error(reason));
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    }) as unknown as typeof fetch;
    const state = track(newService().getPerson(ORCID_ID, createMockContext()));

    await vi.advanceTimersByTimeAsync(24_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const err = state.error as McpError;
    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.Timeout);
    expect(err.data?.reason).toBe('retry_deadline_exceeded');
  });

  it('reports a refused connection as ServiceUnavailable after four attempts, with no URL', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string | URL | Request) =>
      Promise.reject(new TypeError(`Unable to connect to ${String(url)}`)),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const state = track(
      newService().expandedSearch({ q: 'family-name:"Carberry"', rows: 1 }, createMockContext()),
    );

    await vi.advanceTimersByTimeAsync(25_000);

    const err = state.error as McpError;
    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(err.message).toBe('The ORCID API could not be reached. (failed after 4 attempts)');
    expect(err.data?.retryAttempts).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expectNoUpstreamUrl(err);
    // The runtime's rejection stays on the cause, server-side only.
    expect((err.cause as McpError).cause).toBeInstanceOf(TypeError);
  });

  it('reports a connection reset mid-body as ServiceUnavailable', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new TypeError('Connection reset by peer'));
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const state = track(newService().getWorks(ORCID_ID, createMockContext()));

    await vi.advanceTimersByTimeAsync(25_000);

    const err = state.error as McpError;
    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(err.message).toBe('The ORCID API could not be reached. (failed after 4 attempts)');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('ends on a caller abort mid-attempt with the abort itself and no further attempt', async () => {
    vi.useFakeTimers();
    const fetchMock = stubStall();
    const controller = new AbortController();
    const state = track(
      newService().getPerson(ORCID_ID, createMockContext({ signal: controller.signal })),
    );

    // Abort just before the deadline: the call must still end as a cancellation, never a Timeout.
    await vi.advanceTimersByTimeAsync(24_000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(state.settled).toBe(true);
    expect(state.error).not.toBeInstanceOf(McpError);
    expect((state.error as DOMException).name).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe('a 2xx body that is not JSON', () => {
    /** Every attempt answers 200 with `body`. */
    function stubOk(body: string) {
      const fetchMock = vi.fn(() => Promise.resolve(new Response(body, { status: 200 })));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      return fetchMock;
    }

    it('keeps an HTML page classified as ServiceUnavailable and retried', async () => {
      vi.useFakeTimers();
      const fetchMock = stubOk('<html>maintenance</html>');
      const state = track(
        newService().expandedSearch({ q: 'family-name:"Carberry"', rows: 1 }, createMockContext()),
      );

      await vi.advanceTimersByTimeAsync(25_000);

      const err = state.error as McpError;
      expect(err).toBeInstanceOf(McpError);
      expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(err.message).toBe(
        'ORCID API returned HTML instead of JSON — likely rate-limited or under maintenance. (failed after 4 attempts)',
      );
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expectNoUpstreamUrl(err);
    });

    it.each([
      ['an empty body', ''],
      ['a body cut off mid-object', '{"num-found":3,"expanded-result":[{"orcid-id":"0000-'],
      ['an HTML fragment with no <html> tag', '<head><title>502 Bad Gateway</title></head>'],
      ['plain text', 'Service Temporarily Unavailable'],
    ])('classifies %s as ServiceUnavailable, retried four times', async (_, body) => {
      vi.useFakeTimers();
      const fetchMock = stubOk(body);
      const ctx = createMockContext();
      const state = track(
        newService().expandedSearch({ q: 'family-name:"Carberry"', rows: 1 }, ctx),
      );

      await vi.advanceTimersByTimeAsync(25_000);

      const err = state.error as McpError;
      expect(err).toBeInstanceOf(McpError);
      expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(err.message).toBe(
        'ORCID API returned a response that is not valid JSON. (failed after 4 attempts)',
      );
      expect(err.data?.retryAttempts).toBe(4);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expectNoUpstreamUrl(err);
      if (body) expect(JSON.stringify({ m: err.message, d: err.data })).not.toContain(body);
      // A fixed endpoint label identifies the operation without its query or URL.
      expect(
        (ctx.log as MockContextLogger).calls.some(
          (c) =>
            c.level === 'warning' &&
            (c.data as Record<string, unknown> | undefined)?.endpoint === 'expanded-search',
        ),
      ).toBe(true);
    });

    it('is bounded by the same deadline when each answer is slow', async () => {
      vi.useFakeTimers();
      // Each attempt answers an empty 200 after 10 s, so the third attempt is in flight at 25 s.
      const fetchMock = vi.fn(
        (_url: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(new Response('', { status: 200 })), 10_000);
            rejectOnAbort(init?.signal, (reason) => {
              clearTimeout(timer);
              reject(reason);
            });
          }),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const state = track(newService().getPerson(ORCID_ID, createMockContext()));

      await vi.advanceTimersByTimeAsync(25_000);

      const err = state.error as McpError;
      expect(err).toBeInstanceOf(McpError);
      expect(err.code).toBe(JsonRpcErrorCode.Timeout);
      expect(err.data).toMatchObject({ reason: 'retry_deadline_exceeded', retryAttempts: 3 });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('ends on a caller abort during the backoff after it, with no further attempt', async () => {
      vi.useFakeTimers();
      const fetchMock = stubOk('');
      const controller = new AbortController();
      const state = track(
        newService().getPerson(ORCID_ID, createMockContext({ signal: controller.signal })),
      );

      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);

      expect(state.settled).toBe(true);
      expect(state.error).not.toBeInstanceOf(McpError);
      expect((state.error as DOMException).name).toBe('AbortError');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('one budget across every request of a tool call', () => {
    const NO_MATCHES = '{"num-found":0,"expanded-result":null}';

    /** Every request answers 200 with `body` after `delayMs`, unless its signal aborts first. */
    function stubSlow(delayMs: number, body: string) {
      const fetchMock = vi.fn(
        (_url: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(new Response(body, { status: 200 })), delayMs);
            rejectOnAbort(init?.signal, (reason) => {
              clearTimeout(timer);
              reject(reason);
            });
          }),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      return fetchMock;
    }

    /** A byline name with an affiliation and both anchors: nine stages when nothing matches. */
    function resolveNobody(ctx = createMockContext({ errors: orcidResolveResearcher.errors })) {
      const input = orcidResolveResearcher.input.parse({
        name: 'J. Nobody',
        affiliation: 'Nowhere Institute',
        doi: '10.1234/none',
        pmid: '1',
      });
      return Promise.resolve(orcidResolveResearcher.handler(input, ctx));
    }

    it('gives a later request of the same call only what is left of the 25 s budget', async () => {
      vi.useFakeTimers();
      const fetchMock = stubSlow(20_000, '{"name":null}');
      const service = newService();
      const ctx = createMockContext();
      const state = track(
        service.getPerson(ORCID_ID, ctx).then(() => service.getPerson(ORCID_ID, ctx)),
      );

      await vi.advanceTimersByTimeAsync(24_999);
      expect(state.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(state.settled).toBe(true);
      const err = state.error as McpError;
      expect(err).toBeInstanceOf(McpError);
      expect(err.code).toBe(JsonRpcErrorCode.Timeout);
      expect(err.data?.reason).toBe('retry_deadline_exceeded');
      expectNoUpstreamUrl(err);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('ends an orcid_resolve_researcher call whose stages each answer slowly at 25 s', async () => {
      initOrcidService(appConfig, storage);
      vi.useFakeTimers();
      // Each stage answers "no matches" after 6 s, so the fifth stage is in flight at 25 s.
      const fetchMock = stubSlow(6_000, NO_MATCHES);
      const state = track(resolveNobody());

      await vi.advanceTimersByTimeAsync(24_999);
      expect(state.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(state.settled).toBe(true);
      const err = state.error as McpError;
      expect(err).toBeInstanceOf(McpError);
      expect(err.code).toBe(JsonRpcErrorCode.Timeout);
      expect(err.data?.reason).toBe('retry_deadline_exceeded');
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });

    it.each([
      ['G. Gray', 0],
      ['Gray GA', 0],
      ['G. A. Gray', 20_000],
    ] as const)(
      'reserves time for the unscoped byline when the credit lookup stalls for %s',
      async (name, initialDelayMs) => {
        initOrcidService(appConfig, storage);
        vi.useFakeTimers();
        const stalled: AbortSignal[] = [];
        let delayMs: number = initialDelayMs;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
          const q = new URL(url instanceof Request ? url.url : url).searchParams.get('q')!;
          const signal = init!.signal!;
          if (q.includes('-family-name:')) {
            stalled.push(signal);
            return new Promise<Response>((_, reject) => rejectOnAbort(signal, reject));
          }
          // An immediate promise could beat even an expired deadline on the next timer tick.
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, delayMs);
            rejectOnAbort(signal, (reason) => {
              clearTimeout(timer);
              reject(reason);
            });
          });
          delayMs = 100;
          if (q.includes('affiliation-org-name:') || !q.includes('given-names:G*')) {
            return new Response(NO_MATCHES);
          }
          return Response.json({
            'num-found': 1,
            'expanded-result': [
              { 'orcid-id': ORCID_ID, 'given-names': 'Gina', 'family-names': 'Gray' },
            ],
          });
        });
        const call = runToolContract(orcidResolveResearcher, { name, affiliation: 'Dallas' });
        await vi.advanceTimersByTimeAsync(26_000);
        const result = await call;
        expect(stalled).toHaveLength(1);
        expect(stalled[0]?.aborted).toBe(true);
        expect(result.structuredContent).toMatchObject({
          candidates: [{ orcidId: ORCID_ID, nameMatchType: 'partial' }],
          notice: expect.stringContaining('credit name search'),
        });
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
        expect(text).toContain(ORCID_ID);
        expect(text).toContain('Results may be incomplete');
      },
    );

    it('runs every orcid_resolve_researcher stage when ORCID answers within the budget', async () => {
      initOrcidService(appConfig, storage);
      vi.useFakeTimers();
      const fetchMock = stubSlow(2_000, NO_MATCHES);
      const ctx = createMockContext({ errors: orcidResolveResearcher.errors });
      const state = track(resolveNobody(ctx));

      await vi.advanceTimersByTimeAsync(18_000);

      expect(state.settled).toBe(true);
      expect(state.error).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(9);
      expect(getEnrichment(ctx)).toMatchObject({
        queryUsed: String.raw`pmid-self:/ *(([pP][uU][bB][mM][eE][dD] )?[pP][mM][iI][dD]\:? *|[pP][uU][bB][mM][eE][dD]([ \-]?[iI][dD])?\:? *|(https?\:\/\/)?((www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/))?1[ .\/]*/`,
        totalFound: 0,
      });
    });
  });
});

describe('OrcidService — a request bounded below the call budget (#83)', () => {
  const realFetch = globalThis.fetch;
  const ORCID_ID = '0000-0002-1825-0097';

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const newService = () => new OrcidService(appConfig, storage);

  /** A response after `delayMs`, or an upstream that never answers when it is omitted. */
  const answerAfter =
    (delayMs?: number) =>
    (_url: string | URL | Request, init?: RequestInit): Promise<Response> =>
      new Promise((resolve, reject) => {
        const timer =
          delayMs === undefined
            ? undefined
            : setTimeout(() => resolve(Response.json({ name: null })), delayMs);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(init.signal?.reason);
          },
          { once: true },
        );
      });

  /** Track a call's settlement so a test can assert it is still pending at a given instant. */
  function track(call: Promise<unknown>) {
    const state: { settled: boolean; error?: unknown } = { settled: false };
    call.then(
      () => {
        state.settled = true;
      },
      (error: unknown) => {
        state.settled = true;
        state.error = error;
      },
    );
    return state;
  }

  /** A context whose first request answered after `elapsedMs` of the 25 s budget. */
  async function contextAfter(service: OrcidService, elapsedMs: number) {
    const ctx = createMockContext();
    const first = track(service.getPerson(ORCID_ID, ctx));
    await vi.advanceTimersByTimeAsync(elapsedMs);
    expect(first).toEqual({ settled: true });
    return ctx;
  }

  it('ends a stalled request at maxWaitMs, well inside the 25 s budget', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(answerAfter());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const state = track(
      newService().getPerson(ORCID_ID, createMockContext(), { maxWaitMs: 10_000 }),
    );

    await vi.advanceTimersByTimeAsync(9_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);

    const err = state.error as McpError;
    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.Timeout);
    expect(err.data).toMatchObject({
      reason: 'retry_deadline_exceeded',
      deadlineMs: 10_000,
      retryAttempts: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never waits past what is left of the call budget', async () => {
    vi.useFakeTimers();
    // The first request answers after 21 s; the bounded one never does.
    const fetchMock = vi.fn(answerAfter()).mockImplementationOnce(answerAfter(21_000));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const service = newService();
    const ctx = await contextAfter(service, 21_000);

    // 4 s of the budget remain, below the 10 s bound.
    const state = track(service.getPerson(ORCID_ID, ctx, { maxWaitMs: 10_000 }));
    await vi.advanceTimersByTimeAsync(3_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);
    expect(state.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded', deadlineMs: 4_000 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends nothing when no time is left of the call budget', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(answerAfter(20_000));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const service = newService();
    const ctx = await contextAfter(service, 20_000);
    await vi.advanceTimersByTimeAsync(5_000);

    const state = track(service.getPerson(ORCID_ID, ctx, { maxWaitMs: 10_000 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    expect(state.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ends on a caller abort during a bounded request with the abort itself', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(answerAfter());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const controller = new AbortController();
    const state = track(
      newService().getPerson(ORCID_ID, createMockContext({ signal: controller.signal }), {
        maxWaitMs: 10_000,
      }),
    );

    await vi.advanceTimersByTimeAsync(5_000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(state.settled).toBe(true);
    expect(state.error).not.toBeInstanceOf(McpError);
    expect((state.error as DOMException).name).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('OrcidService — a deprecated iD resolves to its primary record (#80)', () => {
  const realFetch = globalThis.fetch;
  const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
  /** Deprecated iD ORCID merged into PRIMARY; every redirecting section 301s to PRIMARY's. */
  const DEPRECATED = '0000-0002-7759-8499';
  const PRIMARY = '0000-0001-8143-9338';
  /** A source block for an item the researcher behind PRIMARY added themselves. */
  const byPrimary = { 'source-orcid': { path: PRIMARY }, 'source-name': { value: 'Researcher' } };
  /** The sparsest person section ORCID serves. */
  const PERSON = { name: null };

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /**
   * A `Response` as `fetch` returns it: when `finalUrl` is set, after following a redirect
   * there — `redirected: true` and `url` on the final location — otherwise unredirected.
   */
  function answer(body: unknown, finalUrl?: string): Response {
    const response = Response.json(body);
    if (finalUrl !== undefined)
      Object.defineProperties(response, {
        redirected: { value: true },
        url: { value: finalUrl },
      });
    return response;
  }

  function stub(body: unknown, finalUrl?: string) {
    const fetchMock = vi.fn(async (_url: string) => answer(body, finalUrl));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  /** Every record method: its call, the section path, a body, and its first source. */
  type Case = {
    name: string;
    path: string;
    body: unknown;
    call: (s: OrcidService, id: string) => Promise<{ orcidId: string; data: unknown }>;
    source?: (data: never) => { selfAsserted: boolean } | undefined;
  };
  const cases: Case[] = [
    {
      name: 'getPerson',
      path: 'person',
      body: { name: null },
      call: (s, id) => s.getPerson(id, ctx()),
    },
    {
      name: 'getWorks',
      path: 'works',
      body: { group: [{ 'work-summary': [{ 'put-code': 1, source: byPrimary }] }] },
      call: (s, id) => s.getWorks(id, ctx()),
      source: (data: { sources: { selfAsserted: boolean }[] }[]) => data[0]?.sources[0],
    },
    {
      name: 'getAffiliations',
      path: 'employments',
      body: {
        'affiliation-group': [{ summaries: [{ 'employment-summary': { source: byPrimary } }] }],
      },
      call: (s, id) => s.getAffiliations(id, ['employment'], ctx()),
      source: (data: { sources: { selfAsserted: boolean }[] }[]) => data[0]?.sources[0],
    },
    {
      name: 'getFundings',
      path: 'fundings',
      body: { group: [{ 'funding-summary': [{ 'put-code': 1, source: byPrimary }] }] },
      call: (s, id) => s.getFundings(id, ctx()),
      source: (data: { sources: { selfAsserted: boolean }[] }[]) => data[0]?.sources[0],
    },
    {
      name: 'getFundingDetail',
      path: 'funding/1',
      body: { 'put-code': 1, source: byPrimary },
      call: (s, id) => s.getFundingDetail(id, 1, ctx()),
      source: (data: { sources: { selfAsserted: boolean }[] }) => data.sources[0],
    },
    {
      name: 'getPeerReviews',
      path: 'peer-reviews',
      body: {
        group: [
          {
            'peer-review-group': [
              { 'peer-review-summary': [{ 'put-code': 1, source: byPrimary }] },
            ],
          },
        ],
      },
      call: (s, id) => s.getPeerReviews(id, ctx()),
      source: (data: { sources: { selfAsserted: boolean }[] }[]) => data[0]?.sources[0],
    },
    {
      name: 'getPeerReviewDetail',
      path: 'peer-review/1',
      body: { 'put-code': 1, source: byPrimary },
      call: (s, id) => s.getPeerReviewDetail(id, 1, ctx()),
      source: (data: { sources: { selfAsserted: boolean }[] }) => data.sources[0],
    },
    {
      name: 'getWorkDetails',
      path: 'works/1',
      body: { bulk: [{ work: { 'put-code': 1, source: byPrimary } }] },
      call: (s, id) => s.getWorkDetails(id, [1], ctx()),
      source: (data: { detail?: { sources: { selfAsserted: boolean }[] } }[]) =>
        data[0]?.detail?.sources[0],
    },
    {
      name: 'getResearchResources',
      path: 'research-resources',
      body: { group: [{ 'research-resource-summary': [{ 'put-code': 1, source: byPrimary }] }] },
      call: (s, id) => s.getResearchResources(id, ctx()),
      source: (data: { sources: { selfAsserted: boolean }[] }[]) => data[0]?.sources[0],
    },
    {
      name: 'getResearchResourceDetail',
      path: 'research-resource/1',
      body: { 'put-code': 1, source: byPrimary },
      call: (s, id) => s.getResearchResourceDetail(id, 1, ctx()),
      source: (data: { sources: { selfAsserted: boolean }[] }) => data.sources[0],
    },
    {
      name: 'getRecord',
      path: 'record',
      body: { history: { claimed: true }, person: { name: null } },
      call: (s, id) => s.getRecord(id, ctx()),
    },
  ];
  const ctx = () => createMockContext();
  const service = () => new OrcidService(appConfig, storage);

  it.each(cases)(
    '$name reports the redirect target as the record iD and compares selfAsserted to it',
    async ({ path, body, call, source }) => {
      const fetchMock = stub(body, `${BASE}/${PRIMARY}/${path}`);
      const result = await call(service(), DEPRECATED);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[0]).toBe(`${BASE}/${DEPRECATED}/${path}`);
      expect(result.orcidId).toBe(PRIMARY);
      if (source)
        expect(source(result.data as never)).toEqual({ name: 'Researcher', selfAsserted: true });
    },
  );

  it.each(cases)(
    '$name reports the requested iD of an unredirected response and compares selfAsserted to it',
    async ({ path, body, call, source }) => {
      const fetchMock = stub(body);
      const result = await call(service(), `https://orcid.org/${DEPRECATED}`);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[0]).toBe(`${BASE}/${DEPRECATED}/${path}`);
      expect(result.orcidId).toBe(DEPRECATED);
      // The item's asserting party is PRIMARY, not the iD the record was served under.
      if (source)
        expect(source(result.data as never)).toEqual({ name: 'Researcher', selfAsserted: false });
    },
  );

  it('keeps the iD of a redirect that stays on the same record', async () => {
    stub(PERSON, `${BASE}/${DEPRECATED}/person`);
    expect((await service().getPerson(DEPRECATED, ctx())).orcidId).toBe(DEPRECATED);
  });

  it('canonicalizes a lowercase check digit in the redirect target', async () => {
    stub(PERSON, `${BASE}/0000-0002-9999-111x/person`);
    expect((await service().getPerson(DEPRECATED, ctx())).orcidId).toBe('0000-0002-9999-111X');
  });

  it.each([
    ['another origin', `https://orcid.example/v3.0/${PRIMARY}/person`],
    ['another port on the API host', `${BASE.replace('.org', '.org:8443')}/${PRIMARY}/person`],
    ['another path on the API origin', `${new URL(BASE).origin}/v2.1/${PRIMARY}/person`],
    ['no iD segment', `${BASE}/person`],
    ['an iD with a bad check digit', `${BASE}/0000-0001-8143-9339/person`],
    ['a prefixed iD segment', `${BASE}/orcid.org${PRIMARY}/person`],
  ])('fails a redirect to %s as invalid_upstream_response without a retry', async (_, finalUrl) => {
    const fetchMock = stub(PERSON, finalUrl);
    const context = createMockContext();
    const error = (await service()
      .getPerson(DEPRECATED, context)
      .catch((e: unknown) => e)) as McpError;
    expect(error).toBeInstanceOf(McpError);
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toMatchObject({ reason: 'invalid_upstream_response', retryable: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Neither the error nor its log line carries the redirect target.
    const warnings = (context.log as MockContextLogger).calls.filter((r) => r.level === 'warning');
    expect(warnings).toEqual([expect.objectContaining({ data: { endpoint: 'person' } })]);
    expect(JSON.stringify([error.message, error.data, warnings])).not.toContain(finalUrl);
  });
});

describe('OrcidService — csvSearch (#95)', () => {
  const realFetch = globalThis.fetch;
  const CSV_HEADER = 'orcid,current-institution-affiliation-name,past-institution-affiliation-name';

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const newService = () => new OrcidService(appConfig, storage);

  function track(call: Promise<unknown>) {
    const state: { settled: boolean; error?: unknown } = { settled: false };
    call.then(
      () => {
        state.settled = true;
      },
      (error: unknown) => {
        state.settled = true;
        state.error = error;
      },
    );
    return state;
  }

  it('sends Accept: text/csv, shared User-Agent, and fl= columns, and returns the parsed Map', async () => {
    const body = `${CSV_HEADER}\n0000-0002-1825-0097,"University of California\\, Berkeley",Harvard Medical School\n`;
    const fetchMock = vi.fn(
      async () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/csv' } }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await newService().csvSearch(
      { q: 'family-name:"Carberry"', rows: 5, start: 10 },
      createMockContext(),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [rawUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const url = new URL(rawUrl);
    expect(url.pathname).toMatch(/\/csv-search\/$/);
    expect(url.searchParams.get('q')).toBe('family-name:"Carberry"');
    expect(url.searchParams.get('rows')).toBe('5');
    expect(url.searchParams.get('start')).toBe('10');
    expect(url.searchParams.get('fl')).toBe(CSV_HEADER);
    const headers = init.headers as Record<string, string>;
    expect(headers.Accept).toBe('text/csv');
    expect(headers['User-Agent']).toBe(
      'orcid-mcp-server/9.9.9 (https://github.com/cyanheads/orcid-mcp-server)',
    );
    expect(result.get('0000-0002-1825-0097')).toEqual({
      currentInstitutionNames: ['University of California, Berkeley'],
      pastInstitutionNames: ['Harvard Medical School'],
    });
  });

  it('rejects malformed CSV once as non-retryable invalid_upstream_response without leaking body or URL', async () => {
    const badCsv = 'wrong,header,secret-body-marker\n0000-0002-1825-0097,A,B\n';
    const fetchMock = vi.fn(async () => new Response(badCsv, { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const ctx = createMockContext();
    const err = (await newService()
      .csvSearch({ q: 'family-name:"Carberry"', rows: 5 }, ctx)
      .catch((e: unknown) => e)) as McpError;

    expect(err).toBeInstanceOf(McpError);
    expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(err.data).toMatchObject({ reason: 'invalid_upstream_response', retryable: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const warnings = (ctx.log as MockContextLogger).calls.filter((r) => r.level === 'warning');
    expect(warnings).toEqual([
      expect.objectContaining({ data: { endpoint: 'csv-search', bodyBytes: badCsv.length } }),
    ]);
    expect(JSON.stringify([err.message, err.data, warnings])).not.toContain('secret-body-marker');
    expect(JSON.stringify([err.message, err.data, warnings])).not.toContain('pub.orcid.org');
  });

  it('rejects HTTP 200 HTML pages and HTTP 500 Tomcat HTML without leaking body or URL', async () => {
    vi.useFakeTimers();
    for (const [status, body] of [
      [200, '<!DOCTYPE html><html><body>Rate limited</body></html>'],
      [500, '<html><head><title>Apache Tomcat Error</title></head><body>Internal</body></html>'],
    ] as const) {
      const fetchMock = vi.fn(async () => new Response(body, { status }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const ctx = createMockContext();
      const state = track(newService().csvSearch({ q: 'family-name:"Carberry"', rows: 1 }, ctx));
      await vi.advanceTimersByTimeAsync(10_000);

      expect(state.settled).toBe(true);
      const err = state.error as McpError;
      expect(err).toBeInstanceOf(McpError);
      expect(err.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      const wire = JSON.stringify([err.message, err.data]);
      expect(wire).not.toContain('Rate limited');
      expect(wire).not.toContain('Tomcat');
      expect(wire).not.toContain('pub.orcid.org');
    }
  });

  it('bounds csvSearch to 10 s by default and shares the 25 s call budget with expandedSearch', async () => {
    vi.useFakeTimers();
    const answerAfter =
      (delayMs?: number, body = Response.json({ 'num-found': 1, 'expanded-result': [] })) =>
      (_url: string | URL | Request, init?: RequestInit): Promise<Response> =>
        new Promise((resolve, reject) => {
          const timer =
            delayMs === undefined ? undefined : setTimeout(() => resolve(body.clone()), delayMs);
          init?.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(init.signal?.reason);
            },
            { once: true },
          );
        });

    // Standalone stall hits the 10 s per-request bound.
    globalThis.fetch = vi.fn(answerAfter()) as unknown as typeof fetch;
    const standalone = track(newService().csvSearch({ q: 'x', rows: 1 }, createMockContext()));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(standalone.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(standalone.settled).toBe(true);
    expect(standalone.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded', deadlineMs: 10_000 },
    });

    // After a 21 s expandedSearch, csvSearch gets only the remaining 4 s.
    const fetchMock = vi.fn(answerAfter()).mockImplementationOnce(answerAfter(21_000));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const service = newService();
    const ctx = createMockContext();
    const primary = track(service.expandedSearch({ q: 'x', rows: 1 }, ctx));
    await vi.advanceTimersByTimeAsync(21_000);
    expect(primary).toEqual({ settled: true });

    const secondary = track(service.csvSearch({ q: 'x', rows: 1 }, ctx));
    await vi.advanceTimersByTimeAsync(3_999);
    expect(secondary.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(secondary.settled).toBe(true);
    expect(secondary.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded', deadlineMs: 4_000 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rethrows caller AbortError untouched without further attempts', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const controller = new AbortController();
    const state = track(
      newService().csvSearch({ q: 'x', rows: 1 }, createMockContext({ signal: controller.signal })),
    );

    await vi.advanceTimersByTimeAsync(2_000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(state.settled).toBe(true);
    expect(state.error).not.toBeInstanceOf(McpError);
    expect((state.error as DOMException).name).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('OrcidService — getAffiliations per-section fetching (#149)', () => {
  const realFetch = globalThis.fetch;
  const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
  const ID = '0000-0002-8635-8390';
  const DEPRECATED = '0000-0002-7759-8499';
  const PRIMARY = '0000-0001-8143-9338';
  const OTHER_PRIMARY = '0009-0000-0000-0009';

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const newService = () => new OrcidService(appConfig, storage);

  function sectionBody(
    summaryKey: string,
    role?: string,
    sourceOrcid?: string,
    pathSuffix = 'employments',
  ) {
    return {
      'last-modified-date': role ? { value: 1793002136535 } : null,
      'affiliation-group': role
        ? [
            {
              summaries: [
                {
                  [summaryKey]: {
                    'role-title': role,
                    organization: { name: `Org for ${role}` },
                    ...(sourceOrcid && {
                      source: {
                        'source-orcid': { path: sourceOrcid },
                        'source-name': { value: 'Researcher' },
                      },
                    }),
                  },
                },
              ],
            },
          ]
        : [],
      path: `/${sourceOrcid ?? ID}/${pathSuffix}`,
    };
  }

  function redirectedResponse(body: unknown, finalUrl: string): Response {
    const response = Response.json(body);
    Object.defineProperties(response, {
      redirected: { value: true },
      url: { value: finalUrl },
    });
    return response;
  }

  it('fetches only /employments and /educations (2 requests, never /activities) for default types', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === `${BASE}/${ID}/employments`) {
        return Response.json(sectionBody('employment-summary', 'Professor', ID, 'employments'));
      }
      if (url === `${BASE}/${ID}/educations`) {
        return Response.json(sectionBody('education-summary', undefined, ID, 'educations'));
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await newService().getAffiliations(
      ID,
      ['employment', 'education'],
      createMockContext(),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${BASE}/${ID}/employments`,
      `${BASE}/${ID}/educations`,
    ]);
    expect(result.orcidId).toBe(ID);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      type: 'employment',
      role: 'Professor',
      sources: [{ name: 'Researcher', selfAsserted: true }],
    });
  });

  it('expands all to all 7 section endpoints in canonical order (7 requests) regardless of extra selectors', async () => {
    const sections = [
      ['employments', 'employment-summary', 'employment'],
      ['educations', 'education-summary', 'education'],
      ['invited-positions', 'invited-position-summary', 'invited-positions'],
      ['distinctions', 'distinction-summary', 'distinctions'],
      ['memberships', 'membership-summary', 'memberships'],
      ['qualifications', 'qualification-summary', 'qualifications'],
      ['services', 'service-summary', 'services'],
    ] as const;
    const byUrl = new Map(
      sections.map(([path, key, type]) => [
        `${BASE}/${ID}/${path}`,
        sectionBody(key, `role-${type}`, ID, path),
      ]),
    );
    const fetchMock = vi.fn(async (url: string) => {
      const body = byUrl.get(url);
      if (!body) throw new Error(`Unexpected URL: ${url}`);
      return Response.json(body);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await newService().getAffiliations(
      ID,
      ['education', 'all', 'employment', 'all'],
      createMockContext(),
    );

    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(
      sections.map(([path]) => `${BASE}/${ID}/${path}`),
    );
    expect(result.data.map((a) => [a.type, a.role])).toEqual(
      sections.map(([, , type]) => [type, `role-${type}`]),
    );
  });

  it('deduplicates explicit selectors in first-occurrence order (1 request per unique section)', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === `${BASE}/${ID}/educations`) {
        return Response.json(sectionBody('education-summary', 'PhD', ID, 'educations'));
      }
      if (url === `${BASE}/${ID}/employments`) {
        return Response.json(sectionBody('employment-summary', 'Professor', ID, 'employments'));
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await newService().getAffiliations(
      ID,
      ['education', 'employment', 'education', 'employment'],
      createMockContext(),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${BASE}/${ID}/educations`,
      `${BASE}/${ID}/employments`,
    ]);
    expect(result.data.map((a) => a.type)).toEqual(['education', 'employment']);
  });

  it.each([
    [
      '404 not found',
      () => Response.json({ 'error-code': 9016 }, { status: 404 }),
      JsonRpcErrorCode.NotFound,
      undefined,
    ],
    [
      '409 locked',
      () => Response.json({ 'error-code': 9018 }, { status: 409 }),
      JsonRpcErrorCode.Conflict,
      'record_locked',
    ],
    [
      'schema mismatch',
      () => Response.json({ 'affiliation-group': 'not-an-array' }),
      JsonRpcErrorCode.ServiceUnavailable,
      'invalid_upstream_response',
    ],
  ] as const)(
    'aborts sibling in-flight requests on first %s failure and propagates the real error',
    async (_label, failResponse, expectedCode, expectedReason) => {
      let siblingSignal: AbortSignal | undefined;
      let siblingAborted = false;
      const fetchMock = vi.fn((url: string, init?: RequestInit): Promise<Response> => {
        if (url === `${BASE}/${ID}/employments`) {
          return Promise.resolve(failResponse());
        }
        siblingSignal = init?.signal ?? undefined;
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              siblingAborted = true;
              reject(init.signal?.reason);
            },
            { once: true },
          );
        });
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const err = await newService()
        .getAffiliations(ID, ['employment', 'education'], createMockContext())
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(McpError);
      expect(err).toMatchObject({
        code: expectedCode,
        ...(expectedReason !== undefined && { data: { reason: expectedReason } }),
      });
      expect(siblingSignal?.aborted).toBe(true);
      expect(siblingAborted).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('aborts a sibling waiting in retry backoff when another section fails', async () => {
    vi.useFakeTimers();
    let educationAttempts = 0;
    let educationSignal: AbortSignal | undefined;
    const fetchMock = vi.fn((url: string, init?: RequestInit): Promise<Response> => {
      if (url === `${BASE}/${ID}/educations`) {
        educationAttempts++;
        educationSignal = init?.signal ?? undefined;
        return Promise.resolve(new Response('unavailable', { status: 503 }));
      }
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(
          () => resolve(Response.json({ 'error-code': 9016 }, { status: 404 })),
          200,
        );
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(init.signal?.reason);
          },
          { once: true },
        );
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const call = newService()
      .getAffiliations(ID, ['employment', 'education'], createMockContext())
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(200);
    const err = await call;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(err).toBeInstanceOf(McpError);
    expect((err as McpError).code).toBe(JsonRpcErrorCode.NotFound);
    expect(educationAttempts).toBe(1);
    expect(educationSignal?.aborted).toBe(true);
  });

  it('propagates caller ctx.signal abort untouched and cancels every in-flight section', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit): Promise<Response> => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const controller = new AbortController();
    const call = newService()
      .getAffiliations(
        ID,
        ['employment', 'education'],
        createMockContext({ signal: controller.signal }),
      )
      .catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(2);
    expect(signals.every((s) => !s.aborted)).toBe(true);

    controller.abort();
    const err = await call;
    expect(err).not.toBeInstanceOf(McpError);
    expect((err as DOMException).name).toBe('AbortError');
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it('rejects immediately without fetching when ctx.signal is already aborted', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const controller = new AbortController();
    controller.abort();

    const err = await newService()
      .getAffiliations(
        ID,
        ['employment', 'education'],
        createMockContext({ signal: controller.signal }),
      )
      .catch((e: unknown) => e);

    expect(err).not.toBeInstanceOf(McpError);
    expect((err as DOMException).name).toBe('AbortError');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shares the single 25 s call deadline keyed on ctx across parallel sections', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith('/person')) {
        return new Promise<Response>((resolve) => {
          setTimeout(() => resolve(Response.json({ name: null })), 20_000);
        });
      }
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const service = newService();
    const ctx = createMockContext();
    const personCall = service.getPerson(ID, ctx);
    await vi.advanceTimersByTimeAsync(20_000);
    await personCall;

    let settled = false;
    let err: unknown;
    service.getAffiliations(ID, ['employment', 'education'], ctx).catch((e: unknown) => {
      settled = true;
      err = e;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(err).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded', deadlineMs: 5_000 },
    });
  });

  it('agrees on redirected primary iD across parallel sections and computes selfAsserted against it', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === `${BASE}/${DEPRECATED}/employments`) {
        return redirectedResponse(
          sectionBody('employment-summary', 'Professor', PRIMARY, 'employments'),
          `${BASE}/${PRIMARY}/employments`,
        );
      }
      if (url === `${BASE}/${DEPRECATED}/educations`) {
        return redirectedResponse(
          sectionBody('education-summary', 'PhD', PRIMARY, 'educations'),
          `${BASE}/${PRIMARY}/educations`,
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await newService().getAffiliations(
      DEPRECATED,
      ['employment', 'education'],
      createMockContext(),
    );

    expect(result.orcidId).toBe(PRIMARY);
    expect(result.data).toHaveLength(2);
    expect(result.data.every((a) => a.sources[0]?.selfAsserted === true)).toBe(true);
  });

  it.each([
    ['one section redirects and the sibling does not', undefined],
    ['two sections redirect to different primary iDs', `${BASE}/${OTHER_PRIMARY}/educations`],
  ] as const)(
    'fails invalid_upstream_response when parallel sections disagree on primary iD (%s)',
    async (_label, secondFinalUrl) => {
      const fetchMock = vi.fn(async (url: string) => {
        if (url === `${BASE}/${DEPRECATED}/employments`) {
          return redirectedResponse(
            sectionBody('employment-summary', 'Professor', PRIMARY, 'employments'),
            `${BASE}/${PRIMARY}/employments`,
          );
        }
        const body = sectionBody('education-summary', 'PhD', PRIMARY, 'educations');
        return secondFinalUrl ? redirectedResponse(body, secondFinalUrl) : Response.json(body);
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        newService().getAffiliations(DEPRECATED, ['employment', 'education'], createMockContext()),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'invalid_upstream_response', retryable: false },
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        `${BASE}/${DEPRECATED}/employments`,
        `${BASE}/${DEPRECATED}/educations`,
      ]);
    },
  );
});
