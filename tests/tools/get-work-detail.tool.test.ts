/**
 * @fileoverview Tests for orcidGetWorkDetail tool (bulk put-codes).
 * @module tests/tools/get-work-detail.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidGetWorkDetail } from '@/mcp-server/tools/definitions/get-work-detail.tool.js';

const mockGetWorkDetails = vi.fn();
const mockGetPerson = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', async () => {
  const { served } = await import('../helpers/served-record.js');
  const normalizeOrcidId = (id: string) => id.replace(/^https?:\/\/orcid\.org\//, '').trim();
  return {
    getOrcidService: () => ({
      getWorkDetails: served(mockGetWorkDetails, normalizeOrcidId),
      // The zero-resolved-works deprecation probe; a served iD never differs here.
      getPerson: served(mockGetPerson, normalizeOrcidId),
    }),
    normalizeOrcidId,
  };
});

/** Canonical work detail returned by the service (normalized shape). */
const workDetailA = {
  putCode: 215949386,
  title: 'CRISPR-Cas9 Programmable Genome Editing',
  subtitle: 'A Versatile Tool for Genome Engineering',
  workType: 'journal-article',
  publicationDate: '2012-08',
  journalTitle: 'Science',
  abstract:
    'We describe the application of the type II CRISPR-Cas9 system for programmable genome editing.',
  citation: {
    type: 'bibtex',
    value: '@article{doudna2012,\n\ttitle = {CRISPR-Cas9}\n}',
  },
  url: 'https://doi.org/10.1126/science.1225829',
  externalIds: [
    {
      type: 'doi',
      value: '10.1126/science.1225829',
      url: 'https://doi.org/10.1126/science.1225829',
      relationship: 'self',
    },
    { type: 'pmid', value: '22745249' },
  ],
  contributors: [
    { name: 'Jinek M', role: 'author', sequence: 'first' },
    { name: 'Chylinski K', role: 'author', sequence: 'additional' },
    { name: 'Doudna JA', role: 'author', sequence: 'additional', orcidId: '0000-0001-9161-999X' },
  ],
  languageCode: 'en',
  sources: [{ name: 'Crossref', selfAsserted: false }],
};

const workDetailB = {
  putCode: 99999,
  externalIds: [],
  contributors: [],
  sources: [],
};

describe('orcidGetWorkDetail sources', () => {
  it("carries the put-code's own source on both result surfaces", async () => {
    mockGetWorkDetails.mockResolvedValueOnce([
      {
        type: 'work',
        detail: {
          ...workDetailB,
          putCode: 220918354,
          sources: [{ name: 'Crossref', selfAsserted: false }],
        },
      },
      {
        type: 'work',
        detail: { ...workDetailB, putCode: 165310276, sources: [] },
      },
    ]);

    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: '0000-0003-3632-5512',
      put_codes: [220918354, 165310276],
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      works: { putCode: number; sources: { name?: string; selfAsserted: boolean }[] }[];
    };
    expect(structured.works[0]?.sources).toEqual([{ name: 'Crossref', selfAsserted: false }]);
    expect(structured.works[1]?.sources).toEqual([]);
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('**Put-code:** 220918354\n**Sources:** Crossref');
    expect(text.match(/\*\*Sources:\*\*/g)).toHaveLength(1);
  });
});

describe('orcidGetWorkDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ---------------------------------------------------------------------------
  // Input validation
  // ---------------------------------------------------------------------------

  it('rejects invalid ORCID iD at input validation', () => {
    expect(() =>
      orcidGetWorkDetail.input.parse({ orcid_id: 'not-valid', put_codes: [123] }),
    ).toThrow();
  });

  it('rejects non-integer put_code in array', () => {
    expect(() =>
      orcidGetWorkDetail.input.parse({ orcid_id: '0000-0001-9161-999X', put_codes: [1.5] }),
    ).toThrow();
  });

  it('rejects empty put_codes array', () => {
    expect(() =>
      orcidGetWorkDetail.input.parse({ orcid_id: '0000-0001-9161-999X', put_codes: [] }),
    ).toThrow();
  });

  it('rejects put_codes array exceeding 1000 raw entries', () => {
    const codes = Array.from({ length: 1001 }, (_, i) => i + 1);
    expect(() =>
      orcidGetWorkDetail.input.parse({ orcid_id: '0000-0001-9161-999X', put_codes: codes }),
    ).toThrow();
  });

  it('accepts exactly 100 put-codes', () => {
    const codes = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(() =>
      orcidGetWorkDetail.input.parse({ orcid_id: '0000-0001-9161-999X', put_codes: codes }),
    ).not.toThrow();
  });

  // ---------------------------------------------------------------------------
  // Single put-code (common case)
  // ---------------------------------------------------------------------------

  it('returns full work detail for a single put-code', async () => {
    mockGetWorkDetails.mockResolvedValueOnce([{ type: 'work', detail: workDetailA }]);

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse({
      orcid_id: '0000-0001-9161-999X',
      put_codes: [215949386],
    });
    const result = await orcidGetWorkDetail.handler(input, ctx);

    expect(result.orcidId).toBe('0000-0001-9161-999X');
    expect(result.orcidUri).toBe('https://orcid.org/0000-0001-9161-999X');
    expect(result.works).toHaveLength(1);
    expect(result.errors).toHaveLength(0);

    const work = result.works[0];
    assert(work);
    expect(work.putCode).toBe(215949386);
    expect(work.title).toBe('CRISPR-Cas9 Programmable Genome Editing');
    expect(work.subtitle).toBe('A Versatile Tool for Genome Engineering');
    expect(work.workType).toBe('journal-article');
    expect(work.publicationDate).toBe('2012-08');
    expect(work.journalTitle).toBe('Science');
    expect(work.abstract).toContain('CRISPR-Cas9');
    expect(work.citation?.type).toBe('bibtex');
    expect(work.url).toBe('https://doi.org/10.1126/science.1225829');
    expect(work.externalIds).toHaveLength(2);
    expect(work.contributors).toHaveLength(3);
    expect(work.contributors[2]!.orcidId).toBe('0000-0001-9161-999X');
    expect(work.languageCode).toBe('en');
  });

  it('strips ORCID URI prefix from input', async () => {
    mockGetWorkDetails.mockResolvedValueOnce([{ type: 'work', detail: workDetailA }]);

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse({
      orcid_id: 'https://orcid.org/0000-0001-9161-999X',
      put_codes: [215949386],
    });
    const result = await orcidGetWorkDetail.handler(input, ctx);
    expect(result.orcidId).toBe('0000-0001-9161-999X');
  });

  // ---------------------------------------------------------------------------
  // Bulk put-codes
  // ---------------------------------------------------------------------------

  it('returns multiple work details for a bulk request', async () => {
    mockGetWorkDetails.mockResolvedValueOnce([
      { type: 'work', detail: workDetailA },
      { type: 'work', detail: workDetailB },
    ]);

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse({
      orcid_id: '0000-0001-9161-999X',
      put_codes: [215949386, 99999],
    });
    const result = await orcidGetWorkDetail.handler(input, ctx);

    expect(result.works).toHaveLength(2);
    expect(result.errors).toHaveLength(0);
    expect(result.works[0]!.putCode).toBe(215949386);
    expect(result.works[1]!.putCode).toBe(99999);
  });

  // ---------------------------------------------------------------------------
  // Sparse / minimal records
  // ---------------------------------------------------------------------------

  it('handles sparse work (no abstract, no contributors, no citation)', async () => {
    mockGetWorkDetails.mockResolvedValueOnce([{ type: 'work', detail: workDetailB }]);

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse({
      orcid_id: '0000-0002-1825-0097',
      put_codes: [99999],
    });
    const result = await orcidGetWorkDetail.handler(input, ctx);

    expect(result.works).toHaveLength(1);
    expect(result.errors).toHaveLength(0);
    const work = result.works[0];
    assert(work);
    expect(work.putCode).toBe(99999);
    expect(work.title).toBeUndefined();
    expect(work.abstract).toBeUndefined();
    expect(work.citation).toBeUndefined();
    expect(work.journalTitle).toBeUndefined();
    expect(work.contributors).toEqual([]);
    expect(work.externalIds).toEqual([]);
    expect(() => orcidGetWorkDetail.output.parse(result)).not.toThrow();
  });

  // ---------------------------------------------------------------------------
  // Partial-error responses (mix of work + error entries)
  // ---------------------------------------------------------------------------

  it('surfaces per-record errors alongside successful records', async () => {
    mockGetWorkDetails.mockResolvedValueOnce([
      { type: 'work', detail: workDetailA },
      { type: 'error', putCode: 999, message: '404 Not Found — put-code 999 does not exist' },
    ]);

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse({
      orcid_id: '0000-0001-9161-999X',
      put_codes: [215949386, 999],
    });
    const result = await orcidGetWorkDetail.handler(input, ctx);

    expect(result.works).toHaveLength(1);
    expect(result.works[0]!.putCode).toBe(215949386);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.putCode).toBe(999);
    expect(result.errors[0]!.message).toContain('Not Found');
  });

  it('returns all errors when all put-codes fail', async () => {
    mockGetWorkDetails.mockResolvedValueOnce([
      { type: 'error', putCode: 1, message: 'Not found' },
      { type: 'error', putCode: 2, message: 'Access denied' },
    ]);

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse({
      orcid_id: '0000-0001-9161-999X',
      put_codes: [1, 2],
    });
    const result = await orcidGetWorkDetail.handler(input, ctx);

    expect(result.works).toHaveLength(0);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]!.putCode).toBe(1);
    expect(result.errors[1]!.putCode).toBe(2);
    // The /person merge check ran and found no merge: nothing to disclose.
    expect(mockGetPerson).toHaveBeenCalledTimes(1);
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('handles error entries without a put-code', async () => {
    mockGetWorkDetails.mockResolvedValueOnce([
      { type: 'error', message: 'Unexpected server error' },
    ]);

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse({
      orcid_id: '0000-0001-9161-999X',
      put_codes: [123],
    });
    const result = await orcidGetWorkDetail.handler(input, ctx);

    expect(result.works).toHaveLength(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.putCode).toBeUndefined();
    expect(result.errors[0]!.message).toBe('Unexpected server error');
  });

  // ---------------------------------------------------------------------------
  // A zero-resolved-works /person merge check that cannot run keeps the per-code errors and says so
  // ---------------------------------------------------------------------------

  describe('a failing deprecation probe', () => {
    const allErrors = [
      { type: 'error', putCode: 1, message: "'1' is not a valid put code" },
      { type: 'error', putCode: 2, message: "'2' is not a valid put code" },
    ];
    /** The per-code result the call answers with whether or not its merge check ran. */
    const perCodeResult = {
      orcidId: '0000-0001-9161-999X',
      orcidUri: 'https://orcid.org/0000-0001-9161-999X',
      works: [],
      errors: [
        { putCode: 1, message: "'1' is not a valid put code" },
        { putCode: 2, message: "'2' is not a valid put code" },
      ],
    };
    /** The sentence the notice opens with when the /person merge check could not run. */
    const UNCHECKED_NOTICE =
      'ORCID iD 0000-0001-9161-999X could not be checked for a merge into another iD, so the put-codes that did not resolve are unconfirmed; call again before relying on this answer.';

    it('returns the per-code errors when /person is not found', async () => {
      mockGetWorkDetails.mockResolvedValueOnce(allErrors);
      mockGetPerson.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404.'),
      );

      const result = await runToolContract(orcidGetWorkDetail, {
        orcid_id: '0000-0001-9161-999X',
        put_codes: [1, 2],
      });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(perCodeResult);
      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
      expect(text).toContain("- '2' is not a valid put code (put-code 2)");
      expect(text).not.toContain('bulk works endpoint');
      expect(mockGetPerson).toHaveBeenCalledTimes(1);
      expect(mockGetWorkDetails).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'unavailable',
        new McpError(JsonRpcErrorCode.ServiceUnavailable, 'ORCID returned HTTP 503.', {
          retryable: true,
        }),
      ],
      [
        'past its wait bound',
        new McpError(
          JsonRpcErrorCode.Timeout,
          'ORCID request exceeded its 10000ms retry deadline after 1 attempt.',
          { reason: 'retry_deadline_exceeded' },
        ),
      ],
      ['an unexpected error', new Error('socket hang up')],
    ])(
      'returns the per-code errors opening the notice with the unchecked-merge disclosure when /person is %s',
      async (_label, failure) => {
        mockGetWorkDetails.mockResolvedValueOnce(allErrors);
        mockGetPerson.mockRejectedValueOnce(failure);

        const result = await runToolContract(orcidGetWorkDetail, {
          orcid_id: '0000-0001-9161-999X',
          put_codes: [1, 2],
        });

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toEqual({ ...perCodeResult, notice: UNCHECKED_NOTICE });
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
        expect(text).toContain(`> ${UNCHECKED_NOTICE}`);
        expect(text).toContain("- '2' is not a valid put code (put-code 2)");
        // The probe's own failure is never the call's answer.
        expect(JSON.stringify(result)).not.toContain(failure.message);
        expect(mockGetPerson).toHaveBeenCalledTimes(1);
        expect(mockGetPerson.mock.calls[0]?.[2]).toEqual({ maxWaitMs: 10_000 });
        expect(mockGetWorkDetails).toHaveBeenCalledTimes(1);
      },
    );

    it('composes the disclosure with the fetch-cap and missing-result notices in one notice', async () => {
      mockGetWorkDetails.mockResolvedValueOnce(allErrors);
      mockGetPerson.mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.ServiceUnavailable, 'ORCID returned HTTP 503.'),
      );

      const result = await runToolContract(orcidGetWorkDetail, {
        orcid_id: '0000-0001-9161-999X',
        put_codes: Array.from({ length: 101 }, (_, i) => i + 1),
      });

      const notice = `${UNCHECKED_NOTICE} Requested 101 raw put-codes (101 distinct); effective fetch cap 100 distinct put-codes in one request; 1 put-codes deferred by the input cap. ORCID returned no identified result for 98 requested put-codes; they remain deferred. Call orcid_get_work_detail again with deferredPutCodes as put_codes.`;
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ ...perCodeResult, notice });
      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
      expect(text).toContain(`> ${notice}`);
    });

    it('rethrows caller cancellation that lands during the probe', async () => {
      const controller = new AbortController();
      mockGetWorkDetails.mockResolvedValueOnce(allErrors);
      mockGetPerson.mockImplementationOnce(async () => {
        controller.abort();
        throw controller.signal.reason;
      });

      const ctx = createMockContext({
        errors: orcidGetWorkDetail.errors,
        signal: controller.signal,
      });
      const input = orcidGetWorkDetail.input.parse({
        orcid_id: '0000-0001-9161-999X',
        put_codes: [1, 2],
      });
      await expect(orcidGetWorkDetail.handler(input, ctx)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(mockGetWorkDetails).toHaveBeenCalledTimes(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Profile-level failures (whole-request errors, not per-record bulk errors)
  // ---------------------------------------------------------------------------

  it('maps a whole-request 404 to profile_not_found and redacts transport details', async () => {
    // Confirmed live: a bulk request against a non-existent iD 404s the entire request.
    // The upstream McpError carries url/status/statusText in data — none may reach the client.
    mockGetWorkDetails.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.', {
        url: 'https://pub.orcid.org/v3.0/9999-9999-9999-9994/works/1',
        status: 404,
        statusText: 'Not Found',
      }),
    );

    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: '9999-9999-9999-9994',
      put_codes: [1],
    });

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; data: { reason: string; recovery: { hint: string } } };
    };
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data.reason).toBe('profile_not_found');
    expect(error.data.recovery.hint).toContain('orcid_search_researchers');

    // Redaction: fresh data must not inherit the caught error's transport fields.
    expect(error.data).not.toHaveProperty('url');
    expect(error.data).not.toHaveProperty('status');
    expect(error.data).not.toHaveProperty('statusText');
    expect(error.data).not.toHaveProperty('body');
  });

  it('preserves the code for a transient ServiceUnavailable failure and redacts transport details', async () => {
    // A transient upstream failure (retries already exhausted by withRetry in the service
    // layer) must keep its original code — collapsing it to fetch_failed/InternalError would
    // downgrade the retryable signal consumers key on.
    mockGetWorkDetails.mockRejectedValueOnce(
      new McpError(
        JsonRpcErrorCode.ServiceUnavailable,
        'ORCID returned HTTP 503 Service Unavailable.',
        {
          url: 'https://pub.orcid.org/v3.0/0000-0001-9161-999X/works/1',
          status: 503,
          statusText: 'Service Unavailable',
          retryable: true,
        },
      ),
    );

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse({
      orcid_id: '0000-0001-9161-999X',
      put_codes: [1],
    });
    const error = await Promise.resolve(orcidGetWorkDetail.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(McpError);
    // Code preserved — NOT downgraded to fetch_failed/InternalError.
    expect((error as McpError).code).toBe(JsonRpcErrorCode.ServiceUnavailable);

    const data = (error as McpError).data as Record<string, unknown>;
    expect(data).not.toHaveProperty('url');
    expect(data).not.toHaveProperty('status');
    expect(data).not.toHaveProperty('statusText');
    expect(data).not.toHaveProperty('body');
    expect(data.retryable).toBe(true);
    expect((error as McpError).cause).toBeInstanceOf(Error);
  });

  it('keeps a 501 as ServiceUnavailable with retryable: false on both result surfaces', async () => {
    // An upstream 501 classifies as ServiceUnavailable carrying the retryable opt-out.
    // The tool must pass both through, so a client neither sees fetch_failed nor retries.
    mockGetWorkDetails.mockRejectedValueOnce(
      new McpError(
        JsonRpcErrorCode.ServiceUnavailable,
        'ORCID returned HTTP 501 Not Implemented.',
        {
          status: 501,
          statusText: 'Not Implemented',
          retryable: false,
        },
      ),
    );

    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: '0000-0001-9161-999X',
      put_codes: [1],
    });

    expect(result.isError).toBe(true);
    const envelope = (
      result.structuredContent as {
        error: { code: number; message: string; data?: Record<string, unknown> };
      }
    ).error;
    expect(envelope.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(envelope.data?.retryable).toBe(false);
    expect(envelope.data).not.toHaveProperty('reason');
    expect(envelope.data).not.toHaveProperty('status');

    const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    expect(text).toContain('ORCID bulk works endpoint is unavailable for 0000-0001-9161-999X.');
    expect(text).not.toContain('fetch_failed');
  });

  it('keeps a Timeout as Timeout with its sanitized message, retryable, and deadline reason (#64)', async () => {
    mockGetWorkDetails.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.Timeout, 'ORCID request exceeded its 25000ms retry deadline.', {
        url: 'https://pub.orcid.org/v3.0/0000-0001-9161-999X/works/1',
        status: 504,
        statusText: 'Gateway Timeout',
        body: '<html>upstream gateway page</html>',
        retryable: true,
        reason: 'retry_deadline_exceeded',
        deadlineMs: 25_000,
        elapsedMs: 25_000,
        retryAttempts: 1,
      }),
    );

    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: '0000-0001-9161-999X',
      put_codes: [1],
    });

    const envelope = (
      result.structuredContent as {
        error: { code: number; message: string; data?: Record<string, unknown> };
      }
    ).error;
    expect(envelope.code).toBe(JsonRpcErrorCode.Timeout);
    expect(envelope.message).toBe('ORCID bulk works endpoint timed out for 0000-0001-9161-999X.');
    expect(envelope.data).toStrictEqual({ retryable: true, reason: 'retry_deadline_exceeded' });
  });

  describe('an exhausted upstream rate limit', () => {
    /** Upstream 429 as the service raises it: transport fields ride on `data`. */
    const rateLimited = (retryData: Record<string, unknown>) =>
      new McpError(
        JsonRpcErrorCode.RateLimited,
        'ORCID returned HTTP 429 Too Many Requests. (failed after 4 attempts)',
        {
          url: 'https://pub.orcid.org/v3.0/0000-0001-9161-999X/works/1',
          status: 429,
          statusText: 'Too Many Requests',
          statusCode: 429,
          body: 'Rate limit exceeded for 203.0.113.7',
          retryAttempts: 4,
          ...retryData,
        },
      );

    it.each([
      ['retryAfter alone', { retryAfter: 30 }],
      ['retryable alone', { retryable: true }],
      ['both', { retryAfter: 45, retryable: true }],
      ['neither', {}],
    ])(
      'stays RateLimited and forwards exactly the retry metadata it carried (%s)',
      async (_, retryData) => {
        mockGetWorkDetails.mockRejectedValueOnce(rateLimited(retryData));

        const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
        const input = orcidGetWorkDetail.input.parse({
          orcid_id: '0000-0001-9161-999X',
          put_codes: [1],
        });
        const error = await Promise.resolve(orcidGetWorkDetail.handler(input, ctx)).catch(
          (e: unknown) => e,
        );

        expect(error).toBeInstanceOf(McpError);
        expect((error as McpError).code).toBe(JsonRpcErrorCode.RateLimited);
        expect((error as McpError).message).toBe(
          'ORCID bulk works endpoint is rate-limited for 0000-0001-9161-999X.',
        );
        // Fresh data: only the retry signals survive — no URL, status, body, or attempt count.
        expect((error as McpError).data).toStrictEqual(retryData);
        expect((error as McpError).cause).toBeInstanceOf(McpError);
      },
    );

    it('reaches both result surfaces as RateLimited, not fetch_failed', async () => {
      mockGetWorkDetails.mockRejectedValueOnce(rateLimited({ retryAfter: 30 }));

      const result = await runToolContract(orcidGetWorkDetail, {
        orcid_id: '0000-0001-9161-999X',
        put_codes: [1],
      });

      expect(result.isError).toBe(true);
      const envelope = (
        result.structuredContent as {
          error: { code: number; message: string; data?: Record<string, unknown> };
        }
      ).error;
      expect(envelope.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(envelope.data).toStrictEqual({
        retryAfter: 30,
        recovery: {
          hint: 'A request limit was reached. Wait 30 seconds before repeating this call, and send fewer calls at once.',
        },
      });
      const text = result.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('');
      expect(text).toContain('ORCID bulk works endpoint is rate-limited for 0000-0001-9161-999X.');
      expect(text).not.toContain('fetch_failed');
      expect(text).not.toContain('pub.orcid.org');
      expect(text).not.toContain('203.0.113.7');
    });
  });

  it('forwards no retryable flag on a transient failure that carried none', async () => {
    mockGetWorkDetails.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.ServiceUnavailable, 'ORCID returned HTTP 503.', {
        status: 503,
      }),
    );

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse({
      orcid_id: '0000-0001-9161-999X',
      put_codes: [1],
    });
    const error = await Promise.resolve(orcidGetWorkDetail.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(McpError);
    expect((error as McpError).code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect((error as McpError).data).toStrictEqual({});
  });

  it('wraps an unexpected (non-McpError) service failure as fetch_failed', async () => {
    mockGetWorkDetails
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockRejectedValueOnce(new Error('Network timeout'));
    const rawInput = { orcid_id: '0000-0001-9161-999X', put_codes: [215949386] };

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse(rawInput);
    const error = await Promise.resolve(orcidGetWorkDetail.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(McpError);
    expect((error as McpError).code).toBe(JsonRpcErrorCode.InternalError);
    const data = (error as McpError).data as { reason?: string };
    expect(data.reason).toBe('fetch_failed');
    // The original error is chained as cause for server-side debugging but never serialized.
    expect((error as McpError).cause).toBeInstanceOf(Error);
    expect(data).not.toHaveProperty('url');

    // On the wire the framework fills the contract's recovery hint for the reason.
    const result = await runToolContract(orcidGetWorkDetail, rawInput);
    const { error: envelope } = result.structuredContent as {
      error: { data: { reason: string; recovery: { hint: string } } };
    };
    expect(envelope.data.reason).toBe('fetch_failed');
    expect(envelope.data.recovery.hint).toContain('Retry the request');
  });

  it('wraps a non-NotFound McpError from the service as fetch_failed with fresh data', async () => {
    mockGetWorkDetails.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.InvalidParams, 'ORCID returned HTTP 400 Bad Request.', {
        url: 'https://pub.orcid.org/v3.0/x/works/1',
        status: 400,
      }),
    );

    const ctx = createMockContext({ errors: orcidGetWorkDetail.errors });
    const input = orcidGetWorkDetail.input.parse({
      orcid_id: '0000-0001-9161-999X',
      put_codes: [1],
    });
    const error = await Promise.resolve(orcidGetWorkDetail.handler(input, ctx)).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(McpError);
    const data = (error as McpError).data as { reason?: string };
    expect(data.reason).toBe('fetch_failed');
    // Even an McpError with a leaky data payload is re-wrapped with fresh, redacted data.
    expect(data).not.toHaveProperty('url');
    expect(data).not.toHaveProperty('status');
  });

  // ---------------------------------------------------------------------------
  // Both result surfaces
  // ---------------------------------------------------------------------------

  it('returns a mixed batch byte-identical on both surfaces', async () => {
    mockGetWorkDetails.mockResolvedValueOnce([
      { type: 'work', detail: workDetailA },
      { type: 'error', putCode: 999, message: "'999' is not a valid put code" },
    ]);

    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: '0000-0001-9161-999X',
      put_codes: [215949386, 999],
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      orcidId: '0000-0001-9161-999X',
      orcidUri: 'https://orcid.org/0000-0001-9161-999X',
      works: [workDetailA],
      errors: [{ putCode: 999, message: "'999' is not a valid put code" }],
    });
    expect(result.content).toHaveLength(1);
    expect(
      result.content.map((b) => (b.type === 'text' ? b.text : '')).join(''),
    ).toMatchInlineSnapshot(`
        "**ORCID iD:** 0000-0001-9161-999X | **URI:** https://orcid.org/0000-0001-9161-999X
        **Works resolved:** 1 | **Errors:** 1

        ---
        ## CRISPR-Cas9 Programmable Genome Editing
        **Put-code:** 215949386
        **Subtitle:** A Versatile Tool for Genome Engineering
        **Type:** journal-article
        **Date:** 2012-08
        **Journal:** Science
        **URL:** https://doi.org/10.1126/science.1225829
        **IDs:** doi:10.1126/science.1225829 (https://doi.org/10.1126/science.1225829) [self], pmid:22745249
        **Sources:** Crossref

        **Abstract:**
        > We describe the application of the type II CRISPR-Cas9 system for programmable genome editing.

        **Contributors:**
        - Jinek M — author (first)
        - Chylinski K — author (additional)
        - Doudna JA — author (additional) [0000-0001-9161-999X]

        **Citation (bibtex):**
        \`\`\`
        @article{doudna2012,
        	title = {CRISPR-Cas9}
        }
        \`\`\`
        **Language:** en

        ---
        **Errors:**
        - '999' is not a valid put code (put-code 999)"
      `);
  });

  // ---------------------------------------------------------------------------
  // format()
  // ---------------------------------------------------------------------------

  it('formats a single work with all fields rendered', () => {
    const output = orcidGetWorkDetail.output.parse({
      orcidId: '0000-0001-9161-999X',
      orcidUri: 'https://orcid.org/0000-0001-9161-999X',
      works: [
        {
          putCode: 215949386,
          title: 'CRISPR-Cas9 Programmable Genome Editing',
          subtitle: 'A Versatile Tool',
          workType: 'journal-article',
          publicationDate: '2012-08',
          journalTitle: 'Science',
          abstract: 'Abstract text here.',
          citation: { type: 'bibtex', value: '@article{...}' },
          url: 'https://doi.org/10.1126/science.1225829',
          externalIds: [{ type: 'doi', value: '10.1126/science.1225829' }],
          contributors: [{ name: 'Jinek M', role: 'author', sequence: 'first' }],
          languageCode: 'en',
          sources: [{ name: 'Crossref', selfAsserted: false }],
        },
      ],
      errors: [],
    });

    const blocks = orcidGetWorkDetail.format!(output);
    expect(blocks).toHaveLength(1);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('0000-0001-9161-999X');
    expect(text).toContain('CRISPR-Cas9 Programmable Genome Editing');
    expect(text).toContain('215949386');
    expect(text).toContain('A Versatile Tool');
    expect(text).toContain('journal-article');
    expect(text).toContain('2012-08');
    expect(text).toContain('Science');
    expect(text).toContain('Abstract text here.');
    expect(text).toContain('bibtex');
    expect(text).toContain('@article{...}');
    expect(text).toContain('doi:10.1126/science.1225829');
    expect(text).toContain('Jinek M');
    expect(text).toContain('author');
    expect(text).toContain('en');
    expect(text).toContain('**Sources:** Crossref');
    expect(text).toContain('Works resolved:** 1');
    expect(text).toContain('Errors:** 0');
  });

  it('formats multiple works with section separators', () => {
    const output = orcidGetWorkDetail.output.parse({
      orcidId: '0000-0001-9161-999X',
      orcidUri: 'https://orcid.org/0000-0001-9161-999X',
      works: [
        { putCode: 1, title: 'First Work', externalIds: [], contributors: [], sources: [] },
        { putCode: 2, title: 'Second Work', externalIds: [], contributors: [], sources: [] },
      ],
      errors: [],
    });

    const text = (orcidGetWorkDetail.format!(output)[0] as { text: string }).text;
    expect(text).toContain('First Work');
    expect(text).toContain('Second Work');
    expect(text).toContain('---');
  });

  it('formats an untitled work without crashing', () => {
    const output = orcidGetWorkDetail.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      works: [{ putCode: 1, externalIds: [], contributors: [], sources: [] }],
      errors: [],
    });

    const text = (orcidGetWorkDetail.format!(output)[0] as { text: string }).text;
    expect(text).toContain('(untitled)');
  });

  it('renders error section in formatted output', () => {
    const output = orcidGetWorkDetail.output.parse({
      orcidId: '0000-0001-9161-999X',
      orcidUri: 'https://orcid.org/0000-0001-9161-999X',
      works: [],
      errors: [{ putCode: 999, message: '404 Not Found' }, { message: 'Access denied' }],
    });

    const text = (orcidGetWorkDetail.format!(output)[0] as { text: string }).text;
    expect(text).toContain('Errors:');
    expect(text).toContain('404 Not Found');
    expect(text).toContain('put-code 999');
    expect(text).toContain('Access denied');
  });

  it('renders the deferred put-codes in formatted output', () => {
    const output = orcidGetWorkDetail.output.parse({
      orcidId: '0000-0001-9161-999X',
      orcidUri: 'https://orcid.org/0000-0001-9161-999X',
      works: [{ putCode: 1, title: 'First Work', externalIds: [], contributors: [], sources: [] }],
      errors: [],
      deferredPutCodes: [2, 3],
    });

    const text = (orcidGetWorkDetail.format!(output)[0] as { text: string }).text;
    expect(text).toContain('**Deferred put-codes:** 2, 3');
  });

  // ---------------------------------------------------------------------------
  // Page size: every fetched record returns (#36, #79)
  // ---------------------------------------------------------------------------

  describe('page size', () => {
    const ORCID = '0000-0001-9161-999X';
    const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    const textOf = (result: { content: { type: string; text?: string }[] }) =>
      result.content.map((block) => block.text ?? '').join('');

    /** A detail record sized like the live abstract-bearing records (~2.2 KB structured). */
    const detailFor = (putCode: number, abstractLength: number) => ({
      putCode,
      title: `Work ${putCode}`,
      workType: 'journal-article',
      publicationDate: '2020-01',
      journalTitle: 'Nature Structural & Molecular Biology',
      abstract: 'ä'.repeat(abstractLength / 2),
      externalIds: [{ type: 'doi', value: `10.1038/${putCode}`, relationship: 'self' }],
      contributors: [{ name: 'Doudna JA', role: 'author', sequence: 'first' }],
      sources: [
        {
          name: 'Europe PubMed Central',
          assertionOriginName: 'Jennifer Doudna',
          selfAsserted: true,
        },
      ],
    });

    /**
     * Fake the live bulk endpoint: one work per distinct put-code, in an order that is not the
     * request order (the live endpoint picks its own; reversed here), then an invalid-put-code
     * error entry for every repeated occurrence of a code.
     */
    function serveBulk(abstractLength: (putCode: number) => number = () => 1_800) {
      mockGetWorkDetails.mockImplementation(async (_id: string, putCodes: number[]) => {
        const distinct = [...new Set(putCodes)];
        const repeats = putCodes.filter((code, i) => putCodes.indexOf(code) !== i);
        return [
          ...distinct
            .toReversed()
            .map((code) => ({ type: 'work', detail: detailFor(code, abstractLength(code)) })),
          ...repeats.map((code) => ({
            type: 'error',
            putCode: code,
            message: `400 Bad Request: '${code}' is not a valid put code`,
          })),
        ];
      });
    }

    type Detail = {
      works: { putCode: number }[];
      errors: { putCode?: number }[];
      deferredPutCodes?: number[];
      notice?: string;
    };

    async function call(putCodes: number[]) {
      const result = await runToolContract(orcidGetWorkDetail, {
        orcid_id: ORCID,
        put_codes: putCodes,
      });
      expect(result.isError).toBeFalsy();
      return { result, structured: result.structuredContent as Detail };
    }

    const hundred = Array.from({ length: 100 }, (_, i) => 300_000 + i);

    beforeEach(() => {
      mockGetWorkDetails.mockReset();
    });

    it('returns all 100 records of 100 distinct put-codes that resolve, with no deferral', async () => {
      serveBulk();
      const { result, structured } = await call(hundred);

      // Upstream order is kept: the fake endpoint answers in reverse request order.
      expect(structured.works.map((w) => w.putCode)).toEqual(hundred.toReversed());
      expect(structured.errors).toEqual([]);
      expect(structured).not.toHaveProperty('deferredPutCodes');
      expect(structured).not.toHaveProperty('notice');
      // ~2.2 KB per record: well past what a 64,000-byte cut would have admitted.
      expect(bytesOf(result.structuredContent)).toBeGreaterThan(200_000);
      const text = textOf(result);
      expect(text).toContain('**Works resolved:** 100 | **Errors:** 0');
      expect(text.match(/^## Work \d+$/gm)).toHaveLength(100);
      expect(text).not.toContain('Deferred');
      expect(mockGetWorkDetails).toHaveBeenCalledTimes(1);
    });

    it('returns a record over 100 KB beside the rest of the batch', async () => {
      // 300_002 comes back first from the fake endpoint.
      serveBulk((code) => (code === 300_002 ? 140_000 : 1_800));
      const { structured } = await call(hundred.slice(0, 3));

      expect(structured.works.map((w) => w.putCode)).toEqual([300_002, 300_001, 300_000]);
      expect(structured).not.toHaveProperty('deferredPutCodes');
      expect(structured).not.toHaveProperty('notice');
    });

    it('defers only the codes past the 100-code fetch cap, in request order', async () => {
      serveBulk();
      const codes = [...hundred, 400_001, 400_000];
      const { result, structured } = await call(codes);

      expect(structured.works).toHaveLength(100);
      expect(structured.deferredPutCodes).toEqual([400_001, 400_000]);
      expect(structured.notice).toBe(
        'Requested 102 raw put-codes (102 distinct); effective fetch cap 100 distinct put-codes in one request; 2 put-codes deferred by the input cap.',
      );
      const text = textOf(result);
      expect(text).toContain(`> ${structured.notice}`);
      expect(text).toContain('**Deferred put-codes:** 400001, 400000');
      expect(mockGetWorkDetails.mock.calls[0]?.[1]).toEqual(hundred);
    });

    describe('a repeated put-code (#49)', () => {
      it('resolves once and is never also reported as an error', async () => {
        serveBulk();
        const [a] = hundred;
        const { result, structured } = await call([a!, a!]);

        expect(structured.works.map((w) => w.putCode)).toEqual([a]);
        expect(structured.errors).toEqual([]);
        expect(structured).not.toHaveProperty('deferredPutCodes');
        const text = textOf(result);
        expect(text).toContain('**Works resolved:** 1 | **Errors:** 0');
        expect(text).not.toContain('not a valid put code');
      });

      it('resolves each put-code once in a batch', async () => {
        serveBulk(() => 25_000);
        const [a, b] = hundred;
        const { structured } = await call([a!, b!, a!]);

        expect(structured.works.map((w) => w.putCode)).toEqual([b, a]);
        expect(structured.errors).toEqual([]);
        expect(structured).not.toHaveProperty('deferredPutCodes');
      });

      it('is listed once when the fetch cap defers it', async () => {
        serveBulk();
        const extra = 400_000;
        const { structured } = await call([...hundred, extra, hundred[0]!, extra]);

        expect(structured.errors).toEqual([]);
        expect(structured.deferredPutCodes).toEqual([extra]);
        expect(structured.notice).toBe(
          'Requested 103 raw put-codes (101 distinct); effective fetch cap 100 distinct put-codes in one request; 1 put-codes deferred by the input cap.',
        );
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Per-record contributor and citation caps (#52)
  // ---------------------------------------------------------------------------

  describe('per-record contributor and citation caps (#52)', () => {
    /**
     * Ceiling on one capped large-collaboration record per surface. Uncapped, the 5,246-author
     * record below runs to hundreds of kilobytes; capped, its size tracks its other fields.
     */
    const CAPPED_RECORD_MAX = 16_000;
    const OWNER = '0000-0003-4643-515X';
    const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    const textOf = (result: { content: { type: string; text?: string }[] }) =>
      result.content.map((block) => block.text ?? '').join('');

    type Contributor = { name?: string; orcidId?: string; role?: string; sequence?: string };
    type CappedWork = {
      putCode: number;
      contributors: Contributor[];
      contributorCount?: number;
      contributorsTruncated?: boolean;
      citation?: { type: string; value: string };
      citationOmitted?: boolean;
    };
    type CappedResult = { works: CappedWork[]; deferredPutCodes?: number[]; notice?: string };

    /**
     * `count` contributors in upstream order, shaped like a large-collaboration deposit: every
     * third carries some other researcher's iD, and each index in `ownerAt` carries the owner's.
     */
    function contributorsOf(count: number, ownerAt: number[] = []): Contributor[] {
      const owners = new Set(ownerAt);
      return Array.from({ length: count }, (_, i) => ({
        name: `Author${i}, A.`,
        ...(owners.has(i)
          ? { orcidId: OWNER }
          : i % 3 === 0 && { orcidId: `0000-0001-0000-${String(i).padStart(4, '0')}` }),
        role: 'author',
        sequence: i === 0 ? 'first' : 'additional',
      }));
    }

    const workWith = (
      putCode: number,
      contributors: Contributor[],
      citation?: { type: string; value: string },
    ) => ({
      putCode,
      title: `Work ${putCode}`,
      workType: 'journal-article',
      externalIds: [{ type: 'doi', value: `10.1000/${putCode}`, relationship: 'self' }],
      contributors,
      ...(citation && { citation }),
      sources: [{ name: 'INSPIRE-HEP', selfAsserted: false }],
    });

    async function call(orcidId: string, details: { putCode: number }[]) {
      mockGetWorkDetails.mockResolvedValueOnce(details.map((detail) => ({ type: 'work', detail })));
      const result = await runToolContract(orcidGetWorkDetail, {
        orcid_id: orcidId,
        put_codes: details.map((detail) => detail.putCode),
      });
      expect(result.isError).toBeFalsy();
      return { result, structured: result.structuredContent as CappedResult, text: textOf(result) };
    }

    beforeEach(() => {
      mockGetWorkDetails.mockReset();
    });

    it("keeps the first 100 contributors plus the owner's entry, bounding the record", async () => {
      const source = contributorsOf(5_246, [2_091]);
      const { result, structured, text } = await call(OWNER, [workWith(73_747_988, source)]);

      expect(structured.works).toHaveLength(1);
      const [work] = structured.works;
      assert(work);
      expect(work.contributors).toHaveLength(101);
      expect(work.contributors.slice(0, 100)).toStrictEqual(source.slice(0, 100));
      expect(work.contributors[100]).toStrictEqual(source[2_091]);
      expect(work.contributorCount).toBe(5_246);
      expect(work.contributorsTruncated).toBe(true);
      expect(work).not.toHaveProperty('citationOmitted');

      expect(bytesOf(result.structuredContent)).toBeLessThanOrEqual(CAPPED_RECORD_MAX);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(CAPPED_RECORD_MAX);
      expect(text).toContain('\n**Contributors (first 100 of 5,246, plus the record owner):**\n');
      expect(text).toContain(`\n- Author2091, A. — author (additional) [${OWNER}]`);
      expect(text).not.toContain('- Author100, A.');
      expect(text.match(/^- Author/gm)).toHaveLength(101);
    });

    it('matches the owner on the normalized iD when the input is an ORCID URI', async () => {
      const source = contributorsOf(300, [250]);
      const { structured } = await call(`https://orcid.org/${OWNER}`, [workWith(1, source)]);

      expect(structured.works[0]?.contributors.at(-1)).toStrictEqual(source[250]);
      expect(structured.works[0]?.contributors).toHaveLength(101);
    });

    it('returns two capped large-collaboration records together with no deferral', async () => {
      const { structured } = await call(OWNER, [
        workWith(72_709_805, contributorsOf(3_084, [1_500])),
        workWith(73_747_988, contributorsOf(5_246, [2_091])),
      ]);

      expect(structured.works.map((work) => work.putCode)).toEqual([72_709_805, 73_747_988]);
      expect(structured.works.map((work) => work.contributorCount)).toEqual([3_084, 5_246]);
      expect(structured.works.map((work) => work.contributors.length)).toEqual([101, 101]);
      expect(structured).not.toHaveProperty('deferredPutCodes');
      expect(structured).not.toHaveProperty('notice');
    });

    it('drops a citation over 8,192 bytes and keeps exactly 100 contributors when none is the owner', async () => {
      const authors = Array.from({ length: 3_614 }, (_, i) => `Author${i}, A.`).join(' and ');
      const bibtex = `@article{Abbott:2016blz,\n  author = {${authors}},\n  title = {Observation of Gravitational Waves}\n}`;
      expect(Buffer.byteLength(bibtex)).toBeGreaterThan(60_000);
      const { result, structured, text } = await call('0000-0002-5354-5683', [
        workWith(41_050_822, contributorsOf(3_614), { type: 'bibtex', value: bibtex }),
      ]);

      const [work] = structured.works;
      assert(work);
      expect(work).not.toHaveProperty('citation');
      expect(work.citationOmitted).toBe(true);
      expect(work.contributorCount).toBe(3_614);
      expect(work.contributorsTruncated).toBe(true);
      expect(work.contributors).toHaveLength(100);

      expect(text).toContain('\n**Contributors (first 100 of 3,614):**\n');
      expect(text).toContain(
        '\n**Citation:** omitted — the deposited citation exceeds 8,192 bytes',
      );
      expect(text).not.toContain('**Citation (');
      expect(text).not.toContain('@article{Abbott');
      expect(bytesOf(result.structuredContent)).toBeLessThanOrEqual(CAPPED_RECORD_MAX);
    });

    it('leaves exactly 100 contributors whole and cuts 101', async () => {
      const whole = workWith(1, contributorsOf(100));
      const cut = workWith(2, contributorsOf(101));
      const { structured, text } = await call(OWNER, [whole, cut]);

      expect(structured.works[0]).toStrictEqual(whole);
      expect(structured.works[1]?.contributors).toStrictEqual(cut.contributors.slice(0, 100));
      expect(structured.works[1]?.contributorCount).toBe(101);
      expect(structured.works[1]?.contributorsTruncated).toBe(true);
      expect(text).toContain('**Put-code:** 1\n');
      expect(text.match(/^\*\*Contributors:\*\*$/gm)).toHaveLength(1);
      expect(text).toContain('\n**Contributors (first 100 of 101):**\n');
    });

    it('never repeats an owner entry inside the first 100 and keeps every later one in order', async () => {
      const roles = new Map([
        [120, 'conceptualization'],
        [121, 'writing-original-draft'],
        [300, 'supervision'],
      ]);
      const source = contributorsOf(400, [10, 120, 121, 300]).map((c, i) => {
        const role = roles.get(i);
        return role ? { ...c, role } : c;
      });
      const { structured, text } = await call(OWNER, [workWith(1, source)]);

      const kept = structured.works[0]?.contributors ?? [];
      expect(kept).toStrictEqual([...source.slice(0, 100), source[120], source[121], source[300]]);
      expect(kept.filter((c) => c.orcidId === OWNER)).toHaveLength(4);
      expect(text).toContain('\n**Contributors (first 100 of 400, plus the record owner):**\n');
      expect(text).toContain(`- Author300, A. — supervision (additional) [${OWNER}]`);
    });

    it('matches the owner by iD only, never by name', async () => {
      const source = contributorsOf(200, [3]);
      source[150] = { name: 'Author3, A.', role: 'author', sequence: 'additional' };
      const { structured, text } = await call(OWNER, [workWith(1, source)]);

      expect(structured.works[0]?.contributors).toStrictEqual(source.slice(0, 100));
      expect(text).toContain('\n**Contributors (first 100 of 200):**\n');
    });

    it.each([
      ['8,192 one-byte characters', 'a'.repeat(8_192), true],
      ['8,193 one-byte characters', 'a'.repeat(8_193), false],
      ['4,096 two-byte characters (8,192 bytes)', 'ä'.repeat(4_096), true],
      ['4,097 two-byte characters (8,194 bytes)', 'ä'.repeat(4_097), false],
    ])('bounds the citation by UTF-8 bytes: %s', async (_, value, kept) => {
      const citation = { type: 'bibtex', value };
      const { structured, text } = await call(OWNER, [workWith(1, contributorsOf(3), citation)]);

      const [work] = structured.works;
      assert(work);
      if (kept) {
        expect(work.citation).toStrictEqual(citation);
        expect(work).not.toHaveProperty('citationOmitted');
        expect(text).toContain('**Citation (bibtex):**');
        expect(text).not.toContain('**Citation:** omitted');
      } else {
        expect(work).not.toHaveProperty('citation');
        expect(work.citationOmitted).toBe(true);
        expect(text).toContain(
          '**Citation:** omitted — the deposited citation exceeds 8,192 bytes',
        );
        expect(text).not.toContain(value);
      }
    });

    it('returns a batch of capped records in one call, each put-code exactly once', async () => {
      const codes = Array.from({ length: 12 }, (_, i) => 500_000 + i);
      const { structured } = await call(
        OWNER,
        codes.map((code) => workWith(code, contributorsOf(5_000, [4_000]))),
      );

      expect(structured.works.map((work) => work.putCode)).toEqual(codes);
      for (const work of structured.works) {
        expect(work.contributors).toHaveLength(101);
        expect(work.contributorCount).toBe(5_000);
      }
      expect(structured).not.toHaveProperty('deferredPutCodes');
    });
  });

  describe('translatedTitle (#150)', () => {
    it('copies translatedTitle through toWorkRecord and renders it right under the title with optional language', async () => {
      mockGetWorkDetails.mockResolvedValueOnce([
        {
          type: 'work',
          detail: {
            ...workDetailB,
            putCode: 25058551,
            title: 'Dispositivos de posicionamento de precisão',
            translatedTitle: {
              value: 'Precision positioning\nsystem and devices',
              language: 'pt\n## Forged',
            },
          },
        },
        {
          type: 'work',
          detail: {
            ...workDetailB,
            putCode: 25058552,
            title: 'Titre original',
            translatedTitle: { value: 'Translated without language' },
          },
        },
      ]);

      const result = await runToolContract(orcidGetWorkDetail, {
        orcid_id: '0000-0003-2859-2151',
        put_codes: [25058551, 25058552],
      });
      expect(result.isError).toBeFalsy();

      const { works } = result.structuredContent as {
        works: Array<{ putCode: number; translatedTitle?: { value: string; language?: string } }>;
      };
      expect(works[0]?.translatedTitle).toStrictEqual({
        value: 'Precision positioning\nsystem and devices',
        language: 'pt\n## Forged',
      });
      expect(works[1]?.translatedTitle).toStrictEqual({ value: 'Translated without language' });

      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      expect(text).toContain(
        '## Dispositivos de posicionamento de precisão\n**Translated Title:** Precision positioning system and devices (pt ## Forged)\n**Put-code:** 25058551',
      );
      expect(text).toContain(
        '## Titre original\n**Translated Title:** Translated without language\n**Put-code:** 25058552',
      );
      expect(text).not.toMatch(/^## Forged/m);
    });
  });
});
