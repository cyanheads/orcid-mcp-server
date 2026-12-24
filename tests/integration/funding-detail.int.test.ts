/**
 * @fileoverview Funding summaries, their grant-number filter, and selected detail through
 * fetch, normalization and both tool surfaces.
 * @module tests/integration/funding-detail.int.test
 */
import { readFileSync } from 'node:fs';
import { config } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createInMemoryStorage,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidGetFunding } from '@/mcp-server/tools/definitions/get-funding.tool.js';
import { initOrcidService } from '@/services/orcid/orcid-service.js';

const id = '0000-0001-9161-999X';
const text = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
const quotedLines = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  text(result)
    .split('\n')
    .filter((line) => line.startsWith('>'));
beforeEach(() => initOrcidService(config, createInMemoryStorage()));
afterEach(() => vi.unstubAllGlobals());

const DEPRECATED_ID = '0000-0002-7759-8499';
const PRIMARY_ID = '0000-0001-8143-9338';
const DEPRECATED_NOTICE = `ORCID iD ${DEPRECATED_ID} is deprecated: ORCID merged it into ${PRIMARY_ID}, and this response reports that primary record. Use ${PRIMARY_ID} in later calls.`;

/** `body` as ORCID answers a merged iD: redirected to the primary record's `section`. */
function redirected(body: unknown, section: string): Response {
  const response = Response.json(body);
  Object.defineProperties(response, {
    redirected: { value: true },
    url: { value: `https://pub.orcid.org/v3.0/${PRIMARY_ID}/${section}` },
  });
  return response;
}

describe('deprecated-iD notice text', () => {
  it.each([
    [
      'an empty summary',
      {},
      'fundings',
      { group: [] },
      `${DEPRECATED_NOTICE} No funding records found. Funding reaches ORCID from the researcher or from member organizations, and most records carry none. Absence does not imply no funding.`,
    ],
    [
      'a populated summary',
      {},
      'fundings',
      { group: [{ 'funding-summary': [{ 'put-code': 10 }] }] },
      DEPRECATED_NOTICE,
    ],
    ['a selected deposit', { put_code: 10 }, 'funding/10', { 'put-code': 10 }, DEPRECATED_NOTICE],
  ])('renders unescaped on one quoted line for %s', async (_, extra, section, body, notice) => {
    vi.stubGlobal('fetch', async () => redirected(body, section));
    const result = await runToolContract(orcidGetFunding, { orcid_id: DEPRECATED_ID, ...extra });
    expect(result.structuredContent).toMatchObject({ orcidId: PRIMARY_ID, notice });
    expect(quotedLines(result)).toEqual([`> ${notice}`]);
  });
});

describe('selected funding detail', () => {
  it('characterizes summary grouping, own sources and distinct periods with one request', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        group: [
          {
            'funding-summary': [
              {
                'start-date': { year: { value: '2020' } },
                source: { 'source-name': { value: 'First' } },
              },
              {
                'end-date': { year: { value: '2020' } },
                source: {
                  'source-name': { value: 'Second' },
                  'source-client-id': { path: 'APP-2' },
                },
              },
            ],
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(orcidGetFunding, { orcid_id: id });
    expect(result.structuredContent).toMatchObject({
      fundingCount: 1,
      funding: [
        {
          periods: [{ startDate: '2020' }, { endDate: '2020' }],
          sources: [{ name: 'First' }, { name: 'Second' }],
        },
      ],
    });
    expect(text(result)).toContain('**Period:** Start: 2020');
    expect(text(result)).toContain('**Periods:** Start: 2020; End: 2020');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Start', 'start-date', 'startDate', 'endDate'],
    ['End', 'end-date', 'endDate', 'startDate'],
  ] as const)(
    'labels a detail date with only its %s endpoint',
    async (label, rawKey, key, absent) => {
      vi.stubGlobal('fetch', async () =>
        Response.json({
          'put-code': 2329252,
          [rawKey]: { year: { value: '2020' }, month: { value: '05' }, day: { value: '12' } },
        }),
      );
      const result = await runToolContract(orcidGetFunding, { orcid_id: id, put_code: 2329252 });
      expect(result.isError).toBeFalsy();
      const [record] = (result.structuredContent as { funding: object[] }).funding;
      expect(record).toHaveProperty(key, '2020-05-12');
      expect(record).not.toHaveProperty(absent);
      expect(text(result)).toContain(`**Period:** ${label}: 2020-05-12`);
    },
  );

  it('selects only the captured deposit and preserves decimal text and source', async () => {
    const award = JSON.parse(
      readFileSync(new URL('./funding-award.fixture.json', import.meta.url), 'utf8'),
    );
    const fetchMock = vi.fn(async (_url: unknown) => Response.json(award));
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(orcidGetFunding, { orcid_id: id, put_code: 2329252 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      view: 'detail',
      fundingCount: 1,
      funding: [
        {
          putCode: 2329252,
          amount: { value: '330000.0', currency: 'USD' },
          description: award['short-description'],
        },
      ],
    });
    const record = (result.structuredContent as { funding: Record<string, unknown>[] }).funding[0];
    expect(record).not.toHaveProperty('descriptionOffset');
    expect(record).not.toHaveProperty('descriptionLength');
    expect(text(result)).toContain('330000.0');
    expect(result.structuredContent).toMatchObject({
      funding: [{ sources: [{ name: 'ProposalCentral', selfAsserted: false }] }],
    });
    expect(text(result)).toContain(JSON.stringify(award['short-description']));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/funding/2329252');
  });

  it('ignores limit and offset in detail and reports a whole one-deposit page (#124)', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ 'put-code': 2329252 }));
    const result = await runToolContract(orcidGetFunding, {
      orcid_id: id,
      put_code: 2329252,
      limit: 10000,
      offset: 5,
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      view: 'detail',
      fundingCount: 1,
      matchedCount: 1,
      totalCount: 1,
      offset: 0,
      truncated: false,
      funding: [{ putCode: 2329252 }],
    });
    expect(result.structuredContent).not.toHaveProperty('nextOffset');
    expect(result.structuredContent).not.toHaveProperty('notice');
    expect(text(result)).toContain(
      '**Total Funding Records:** 1\n**Matched Funding Records:** 1\n**Returned:** 1 (offset 0)\n**Truncated:** No\n',
    );
  });

  it('returns preferred put-code in summary without fetching detail', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ group: [{ 'funding-summary': [{ 'put-code': 10 }, { 'put-code': 11 }] }] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(orcidGetFunding, { orcid_id: id });
    expect(result.structuredContent).toMatchObject({ view: 'summary', funding: [{ putCode: 10 }] });
    expect(text(result)).toContain('10');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps selected 404 on a known iD to funding_not_found after probing /person (#97)', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/person')) return Response.json({ name: null });
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(orcidGetFunding, { orcid_id: id, put_code: 1 });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.NotFound,
        data: {
          reason: 'funding_not_found',
          recovery: {
            hint: expect.stringContaining('putCode, or one from its deposits, as put_code'),
          },
        },
      },
    });
    expect(text(result)).toContain('put_code');
    expect(text(result)).not.toContain('profile_not_found');
    expect(fetchMock.mock.calls.map(([u]) => String(u).split(`/${id}/`)[1])).toEqual([
      'funding/1',
      'person',
    ]);
  });

  it('maps selected 403 to funding_inaccessible without probing /person (#97)', async () => {
    const fetchMock = vi.fn(async (_url: unknown) => new Response('', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(orcidGetFunding, { orcid_id: id, put_code: 1 });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Forbidden,
        data: {
          reason: 'funding_inaccessible',
          recovery: { hint: expect.stringContaining('put_code') },
        },
      },
    });
    expect(text(result)).toContain('put_code');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/funding/1');
  });

  it('maps selected 404 on an unknown iD to profile_not_found via /person 404 (#97)', async () => {
    const unknownId = '0009-0009-9999-9996';
    const fetchMock = vi.fn(async (_url: unknown) => new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(orcidGetFunding, { orcid_id: unknownId, put_code: 12345 });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.NotFound,
        message: `ORCID iD ${unknownId} not found`,
        data: {
          reason: 'profile_not_found',
          recovery: { hint: expect.stringContaining('orcid_search_researchers') },
        },
      },
    });
    expect(text(result)).toContain('profile_not_found');
    expect(fetchMock.mock.calls.map(([u]) => String(u).split(`/${unknownId}/`)[1])).toEqual([
      'funding/12345',
      'person',
    ]);
  });

  it('maps a deprecated iD with an absent funding put_code to funding_not_found (#97)', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith('/person')
        ? redirected({ name: null }, 'person')
        : new Response('', { status: 404 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(orcidGetFunding, {
      orcid_id: DEPRECATED_ID,
      put_code: 12345,
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'funding_not_found' },
      },
    });
    expect(text(result)).not.toContain('profile_not_found');
  });

  it.each([
    ['a non-transient HTTP error', () => new Response('', { status: 400 })],
    ['an incompatible body', () => Response.json([])],
  ])(
    'keeps funding_not_found with an unconfirmed-existence disclosure when /person fails with %s (#97)',
    async (_label, respond) => {
      const fetchMock = vi.fn(async (url: string | URL | Request) => {
        if (String(url).endsWith('/person')) return respond();
        return new Response('', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchMock);
      const result = await runToolContract(orcidGetFunding, { orcid_id: id, put_code: 42 });
      const message = `Funding deposit 42 was not found. Whether ORCID iD ${id} exists could not be confirmed, so this not-found answer is unconfirmed; call again before relying on this answer.`;
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.NotFound,
          message,
          data: {
            reason: 'funding_not_found',
            recovery: { hint: expect.stringContaining('put_code') },
          },
        },
      });
      expect(text(result)).toContain(message);
      expect(text(result)).not.toContain('merge');
    },
  );

  it('rethrows caller cancellation that lands during the funding /person probe (#97)', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/person')) {
        controller.abort();
        init?.signal?.throwIfAborted();
        return Response.json({ name: null });
      }
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const ctx = createMockContext({ errors: orcidGetFunding.errors, signal: controller.signal });
    const input = orcidGetFunding.input.parse({ orcid_id: id, put_code: 42 });
    await expect(orcidGetFunding.handler(input, ctx)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('returns a 5,000-code-point description whole, CRLF included, on both surfaces', async () => {
    // ORCID's schema caps short-description at 5,000 characters; four-byte code points and
    // JSON-escaped characters make this the heaviest shape a schema-valid deposit can take.
    const description = '😀é\r\n山"\\😀'.repeat(625);
    expect(Array.from(description)).toHaveLength(5_000);
    const fetchMock = vi.fn(async () =>
      Response.json({
        'put-code': 1,
        title: { title: { value: 'Award' } },
        'short-description': description,
        amount: { value: '0.0000000000000000001', 'currency-code': 'USD' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(orcidGetFunding, { orcid_id: id, put_code: 1 });
    expect(result.isError).toBeFalsy();
    const record = orcidGetFunding.output.parse(result.structuredContent).funding[0]!;
    expect(record).toEqual({
      putCode: 1,
      title: 'Award',
      description,
      amount: { value: '0.0000000000000000001', currency: 'USD' },
      contributors: [],
      grantNumbers: [],
      externalIds: [],
      sources: [],
    });
    expect(text(result)).toContain(`**Description (JSON string):** ${JSON.stringify(description)}`);
    expect(text(result)).not.toContain('Description offset');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, '', 'short'])(
    'keeps a missing, empty, or short description as deposited: %s',
    async (description) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({ 'put-code': 1, 'short-description': description, amount: null }),
        ),
      );
      const result = await runToolContract(orcidGetFunding, { orcid_id: id, put_code: 1 });
      expect(result.isError).toBeFalsy();
      const record = orcidGetFunding.output.parse(result.structuredContent).funding[0]!;
      expect(record.amount).toBeUndefined();
      expect(record.description).toBe(description ?? undefined);
      if (description == null) expect(text(result)).not.toContain('**Description');
      else
        expect(text(result)).toContain(
          `**Description (JSON string):** ${JSON.stringify(description)}`,
        );
    },
  );

  it('returns oversized award metadata whole, with no overflow field', async () => {
    const title = 'a'.repeat(64_000);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          'put-code': 1,
          title: { title: { value: title } },
          'short-description': '😀ab',
        }),
      ),
    );
    const result = await runToolContract(orcidGetFunding, { orcid_id: id, put_code: 1 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).not.toHaveProperty('budgetOverflow');
    expect(result.structuredContent).toMatchObject({
      funding: [{ title, description: '😀ab' }],
    });
    expect(text(result)).toContain(title);
    expect(text(result)).not.toContain('Budget exception');
  });

  it.each([{ value: '0' }, { 'currency-code': 'JPY' }, { value: null, 'currency-code': null }])(
    'preserves independently sparse amount fields %#',
    async (amount) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ 'put-code': 1, amount })),
      );
      const result = await runToolContract(orcidGetFunding, { orcid_id: id, put_code: 1 });
      expect(result.isError).toBeFalsy();
      const record = orcidGetFunding.output.parse(result.structuredContent).funding[0]!;
      if (amount.value === '0') {
        expect(record.amount).toEqual({ value: '0' });
        expect(text(result)).toContain('**Amount:** 0');
      } else if (amount['currency-code'] === 'JPY') {
        expect(record.amount).toEqual({ currency: 'JPY' });
        expect(text(result)).toContain('JPY');
      } else expect(record.amount).toBeUndefined();
    },
  );

  it('keeps contributors and subtype out of summary view', async () => {
    // The summary carries both fields here, so a summary view that read either would show it.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          group: [
            {
              'funding-summary': [
                {
                  'put-code': 10,
                  title: { title: { value: 'Grant' } },
                  'organization-defined-type': { value: 'BRIDGE Grant Program' },
                  contributors: {
                    contributor: [
                      {
                        'credit-name': { value: 'Sophia D. Espanola' },
                        'contributor-attributes': { 'contributor-role': 'supported-by' },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        }),
      ),
    );
    const result = await runToolContract(orcidGetFunding, { orcid_id: id });
    expect(result.isError).toBeFalsy();
    const record = (result.structuredContent as { funding: Record<string, unknown>[] }).funding[0];
    expect(record).not.toHaveProperty('contributors');
    expect(record).not.toHaveProperty('organizationDefinedType');
    expect(text(result)).not.toContain('**Contributors:**');
    expect(text(result)).not.toContain('**Funding subtype:**');
  });

  it.each([
    { description_offset: 0, put_code: 1 },
    { description_offset: 0 },
    { put_code: 0 },
    { put_code: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects invalid selection %j before I/O', async (args) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    // description_offset is no longer part of the input type; the call is what a stale client sends.
    const result = await runToolContract(orcidGetFunding, { orcid_id: id, ...args } as {
      orcid_id: string;
    });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
    });
    if ('description_offset' in args) expect(text(result)).toContain('description_offset');
  });
});

describe('funding summary deposits (#112)', () => {
  const nih = { 'source-client-id': { path: 'APP-1' }, 'source-name': { value: 'NIH' } };
  const year = (value: string) => ({ year: { value } });

  /** Summarize one group holding `summaries` through the real service. */
  async function summarize(summaries: object[]) {
    vi.stubGlobal('fetch', async () =>
      Response.json({ group: [{ 'funding-summary': summaries }] }),
    );
    const result = await runToolContract(orcidGetFunding, { orcid_id: id });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ fundingCount: 1, totalCount: 1 });
    const [record] = (result.structuredContent as { funding: Record<string, unknown>[] }).funding;
    return { record, lines: text(result).split('\n') };
  }

  it('lists both deposits one source made for the same dates, which have no periods', async () => {
    const dates = { 'start-date': year('2015'), 'end-date': year('2016') };
    const { record, lines } = await summarize([
      { 'put-code': 217042, source: nih, ...dates },
      { 'put-code': 191955, source: nih, ...dates },
    ]);
    const source = { name: 'NIH', selfAsserted: false };
    expect(record?.sources).toEqual([source]);
    expect(record).not.toHaveProperty('periods');
    expect(record?.deposits).toStrictEqual([
      { putCode: 191955, source, startDate: '2015', endDate: '2016' },
      { putCode: 217042, source, startDate: '2015', endDate: '2016' },
    ]);
    expect(lines).toContain(
      '**Deposits:** 191955 (2015 – 2016) from NIH; 217042 (2015 – 2016) from NIH',
    );
    expect(lines.filter((line) => line.startsWith('**Periods:**'))).toEqual([]);
  });

  it('lists a deposit with no dates by its code and source, and one with no source by its code', async () => {
    const { record, lines } = await summarize([
      { 'put-code': 1, 'start-date': null, 'end-date': null, source: nih },
      { 'put-code': 2, 'end-date': year('2016'), source: null },
      { 'put-code': 3, 'start-date': null, 'end-date': null, source: null },
    ]);
    expect(record?.deposits).toStrictEqual([
      { putCode: 1, source: { name: 'NIH', selfAsserted: false } },
      { putCode: 2, endDate: '2016' },
      { putCode: 3 },
    ]);
    expect(lines).toContain('**Deposits:** 1 from NIH; 2 (End: 2016); 3');
  });

  it('builds the record from the deposit the researcher ranked highest', async () => {
    const { record, lines } = await summarize([
      { 'put-code': 191955, 'display-index': '0', 'start-date': year('2015') },
      { 'put-code': 217042, 'display-index': '1', 'start-date': year('2016') },
    ]);
    expect(record).toMatchObject({ putCode: 217042, startDate: '2016' });
    expect(lines).toContain('**Deposits:** 217042 (Start: 2016); 191955 (Start: 2015)');
  });

  it('adds neither the field nor a line to a group with one deposit', async () => {
    const { record, lines } = await summarize([
      { 'put-code': 1, 'start-date': year('2015'), source: nih },
    ]);
    expect(record).toMatchObject({ putCode: 1, startDate: '2015' });
    expect(record).not.toHaveProperty('deposits');
    expect(lines.filter((line) => line.includes('Deposit'))).toEqual([]);
  });
});

describe('funding grant_number filter (#114)', () => {
  const summary = (putCode: number, ...grantNumbers: string[]) => ({
    'put-code': putCode,
    'external-ids': {
      'external-id': grantNumbers.map((value) => ({
        'external-id-type': 'grant_number',
        'external-id-value': value,
      })),
    },
  });

  it.each(['1R43DK077393-01', '1R99XX000000', '...', '  '])(
    'is ignored when put_code is set: %j',
    async (grant_number) => {
      const fetchMock = vi.fn(async (_url: unknown) => Response.json(summary(10, 'X1')));
      vi.stubGlobal('fetch', fetchMock);
      const result = await runToolContract(orcidGetFunding, {
        orcid_id: id,
        put_code: 10,
        grant_number,
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        view: 'detail',
        fundingCount: 1,
        totalCount: 1,
        funding: [{ putCode: 10 }],
      });
      expect(result.structuredContent).not.toHaveProperty('notice');
      expect(result.structuredContent).not.toHaveProperty('funding.0.deposits');
      expect(text(result)).toContain(
        '**Total Funding Records:** 1\n**Matched Funding Records:** 1\n**Returned:** 1 (offset 0)\n',
      );
      expect(text(result)).not.toContain('**Deposits:**');
      expect(fetchMock.mock.calls.map(([u]) => String(u).split(`/${id}/`)[1])).toEqual([
        'funding/10',
      ]);
    },
  );

  // ↔ + U+0338 composes to ↮, which ORCID drops: checked in the composed form the matcher and
  // orcid_search_researchers compare (#117).
  it.each(['...', '-', '*', ' ½ ', '→', '\u2194\u0338'])(
    'fails on %j, which no grant number can match, before any request',
    async (grant_number) => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const result = await runToolContract(orcidGetFunding, { orcid_id: id, grant_number });
      const hint =
        'Set grant_number to a value with at least one letter or digit, such as 5F31MH010500, or omit it to list every funding group.';
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.InvalidParams,
          message: "grant_number holds only punctuation or symbols, which ORCID's search ignores.",
          data: { reason: 'unsearchable_value', field: 'grant_number', recovery: { hint } },
        },
      });
      expect(text(result)).toContain(hint);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('drops a group whose preferred deposit has no grant number and matches any number a group has', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        group: [
          { 'funding-summary': [summary(1)] },
          { 'funding-summary': [{ 'put-code': 2, 'external-ids': null }] },
          { 'funding-summary': [summary(3, 'SFRH/BD/12345/2006', '1R43DK077393-01')] },
        ],
      }),
    );
    const result = await runToolContract(orcidGetFunding, {
      orcid_id: id,
      grant_number: '1R43DK077393',
    });
    expect(result.structuredContent).toMatchObject({
      fundingCount: 1,
      totalCount: 3,
      funding: [{ putCode: 3, grantNumbers: ['SFRH/BD/12345/2006', '1R43DK077393-01'] }],
    });
  });

  it.each([
    [
      'the no-match notice',
      [{ 'funding-summary': [summary(1, 'X1')] }],
      1,
      'No funding group on this record lists a grant number matching "1R99*" (totalCount 1). An award can be deposited without its number, so omit grant_number and page through every group before ruling it out.',
      '1R99\\*',
    ],
    [
      'the no-funding notice',
      [],
      0,
      'No funding records found. Funding reaches ORCID from the researcher or from member organizations, and most records carry none. Absence does not imply no funding.',
      '1R99*',
    ],
  ])('puts the deprecated-iD notice before %s', async (_, group, totalCount, own, rendered) => {
    vi.stubGlobal('fetch', async () => redirected({ group }, 'fundings'));
    const result = await runToolContract(orcidGetFunding, {
      orcid_id: DEPRECATED_ID,
      grant_number: '1R99*',
    });
    const notice = `${DEPRECATED_NOTICE} ${own}`;
    expect(result.structuredContent).toMatchObject({
      orcidId: PRIMARY_ID,
      fundingCount: 0,
      totalCount,
      notice,
    });
    expect(quotedLines(result)).toEqual([`> ${notice.replace('1R99*', rendered)}`]);
  });
});

describe('selected funding detail: contributors and funding subtype (#86)', () => {
  /** Live deposits keyed `<iD>/<put-code>`, as ORCID served them. */
  const deposits: Record<string, unknown> = JSON.parse(
    readFileSync(new URL('./funding-contributors.fixture.json', import.meta.url), 'utf8'),
  );
  /** Select one deposit through the real service, with `body` as ORCID's answer. */
  async function select(orcidId: string, putCode: number, body: unknown) {
    const fetchMock = vi.fn(async (_url: unknown) => Response.json(body));
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(orcidGetFunding, { orcid_id: orcidId, put_code: putCode });
    expect(result.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`/${orcidId}/funding/${putCode}`);
    const record = (result.structuredContent as { funding: Record<string, unknown>[] }).funding[0];
    return { record, text: text(result) };
  }

  it('returns a named, role-carrying contributor and the subtype on both surfaces', async () => {
    const { record, text } = await select(
      '0000-0001-9540-6625',
      173219,
      deposits['0000-0001-9540-6625/173219'],
    );
    expect(record).toMatchObject({
      putCode: 173219,
      contributors: [{ name: 'Sophia D. Espanola', role: 'supported-by' }],
      organizationDefinedType: 'BRIDGE Grant Program',
    });
    expect(record?.contributors).toStrictEqual([
      { name: 'Sophia D. Espanola', role: 'supported-by' },
    ]);
    expect(text).toContain('**Contributors:**\n- Sophia D. Espanola — supported-by\n');
    expect(text).toContain('**Type:** award\n**Funding subtype:** BRIDGE Grant Program\n');
  });

  it('renders a role-only entry as unnamed and leaves an unset subtype out', async () => {
    const { record, text } = await select(
      '0000-0002-4087-2589',
      216581,
      deposits['0000-0002-4087-2589/216581'],
    );
    expect(record?.contributors).toStrictEqual([{ role: 'lead' }]);
    expect(record).not.toHaveProperty('organizationDefinedType');
    expect(text).toContain('**Contributors:**\n- (unnamed) — lead\n');
    expect(text).not.toContain('**Funding subtype:**');
  });

  it('keeps every name-only entry, in upstream order, with no role', async () => {
    const { record, text } = await select(
      '0000-0002-4997-5031',
      866540,
      deposits['0000-0002-4997-5031/866540'],
    );
    expect(record?.contributors).toStrictEqual([
      { name: 'Anabela Pereira' },
      { name: 'Vitor Duque' },
    ]);
    expect(text).toContain('**Contributors:**\n- Anabela Pereira\n- Vitor Duque\n');
  });

  it('returns a deposited contributor iD and keeps an entry that carries nothing', async () => {
    const { record, text } = await select('0000-0001-9540-6625', 1, {
      'put-code': 1,
      contributors: {
        contributor: [
          {
            'contributor-orcid': {
              uri: 'https://orcid.org/0000-0002-1825-0097',
              path: '0000-0002-1825-0097',
              host: 'orcid.org',
            },
            'credit-name': { value: 'Josiah Carberry' },
            'contributor-email': null,
            'contributor-attributes': { 'contributor-role': 'co-lead' },
          },
          {
            'contributor-orcid': null,
            'credit-name': null,
            'contributor-email': null,
            'contributor-attributes': null,
          },
        ],
      },
    });
    expect(record?.contributors).toStrictEqual([
      { name: 'Josiah Carberry', orcidId: '0000-0002-1825-0097', role: 'co-lead' },
      {},
    ]);
    expect(text).toContain(
      '**Contributors:**\n- Josiah Carberry — co-lead [0000-0002-1825-0097]\n- (unnamed)\n',
    );
  });

  it('returns no contributors and the subtype when the deposit lists none', async () => {
    const { record, text } = await select(
      '0000-0001-7113-5488',
      550335,
      deposits['0000-0001-7113-5488/550335'],
    );
    expect(record?.contributors).toStrictEqual([]);
    expect(record?.organizationDefinedType).toBe('F31 - Predoctoral Fellowship');
    expect(text).toContain('**Funding subtype:** F31 - Predoctoral Fellowship\n');
    expect(text).not.toContain('**Contributors:**');
  });

  it.each([
    [
      'null contributors and subtype',
      { 'put-code': 1, contributors: null, 'organization-defined-type': null },
    ],
    ['absent contributors and subtype', { 'put-code': 1 }],
    [
      'an empty contributor list and a null subtype value',
      {
        'put-code': 1,
        contributors: { contributor: [] },
        'organization-defined-type': { value: null },
      },
    ],
  ])('gives an empty list, no subtype key, and neither line for %s', async (_, body) => {
    const { record, text } = await select(id, 1, body);
    expect(record?.contributors).toStrictEqual([]);
    expect(record).not.toHaveProperty('organizationDefinedType');
    expect(text).not.toContain('**Contributors:**');
    expect(text).not.toContain('**Funding subtype:**');
  });

  it('folds a line break in a contributor name or the subtype in text only', async () => {
    const name = 'Anabela\r\nPereira';
    const subtype = 'BRIDGE\r\nGrant\nProgram';
    const { record, text } = await select(id, 1, {
      'put-code': 1,
      contributors: {
        contributor: [
          {
            'credit-name': { value: name },
            'contributor-attributes': { 'contributor-role': 'lead' },
          },
        ],
      },
      'organization-defined-type': { value: subtype },
    });
    expect(record?.contributors).toStrictEqual([{ name, role: 'lead' }]);
    expect(record?.organizationDefinedType).toBe(subtype);
    expect(text).toContain('- Anabela Pereira — lead\n');
    expect(text).toContain('**Funding subtype:** BRIDGE Grant Program\n');
    expect(text).not.toMatch(/^(Pereira|Grant|Program)/m);
  });

  it('returns externalIds (grant DOIs, URLs, relationships) and funder region on both surfaces, flattening line breaks (#90, #93)', async () => {
    const forgedRegion = 'GA\r\n## Forged';
    const forgedType = 'doi\r\n## Forged';
    const forgedValue = '10.53354/pc.gr.153695\r\n## Forged';
    const forgedUrl = 'https://doi.org/10.53354/pc.gr.153695\r\n## Forged';
    const forgedRel = 'self\r\n## Forged';
    const { record, text } = await select('0000-0002-5567-3347', 1901341, {
      'put-code': 1901341,
      title: { title: { value: 'ACS Grant' } },
      organization: {
        name: 'American Cancer Society',
        address: { city: 'Atlanta', region: forgedRegion, country: 'US' },
      },
      'external-ids': {
        'external-id': [
          {
            'external-id-type': 'grant_number',
            'external-id-value': 'RSG-22-070-01-TBE',
            'external-id-url': null,
            'external-id-relationship': 'self',
          },
          {
            'external-id-type': forgedType,
            'external-id-value': forgedValue,
            'external-id-url': { value: forgedUrl },
            'external-id-relationship': forgedRel,
          },
        ],
      },
    });
    expect(record?.funder).toEqual({
      name: 'American Cancer Society',
      city: 'Atlanta',
      region: forgedRegion,
      country: 'US',
    });
    expect(record?.grantNumbers).toEqual(['RSG-22-070-01-TBE']);
    expect(record?.externalIds).toEqual([
      { type: 'grant_number', value: 'RSG-22-070-01-TBE', relationship: 'self' },
      { type: forgedType, value: forgedValue, url: forgedUrl, relationship: forgedRel },
    ]);
    expect(text).toContain('**Funder Region:** GA ## Forged\n');
    expect(text).toContain(
      '**IDs:** grant_number:RSG-22-070-01-TBE [self], doi ## Forged:10.53354/pc.gr.153695 ## Forged (https://doi.org/10.53354/pc.gr.153695 ## Forged) [self ## Forged]\n',
    );
    expect(text).not.toMatch(/^[ \t]*#+ Forged/m);
  });
});

describe('funding translatedTitle through the real service (#150)', () => {
  it('returns translatedTitle in summary and detail views, relays language verbatim, and omits duplicates', async () => {
    // Mirrors live 0000-0002-3765-7781/funding/637355, 0000-0003-2859-2151/fundings, and 0000-0002-8635-8390.
    const fundingsPayload = {
      group: [
        {
          'funding-summary': [
            {
              'put-code': 637355,
              title: {
                title: { value: 'Entwicklung eines neuartigen Abutmentsystems' },
                'translated-title': {
                  value: '  Development of a <i>new</i> abutment system  ',
                  'language-code': ' en ',
                },
              },
            },
          ],
        },
        {
          'funding-summary': [
            {
              'put-code': 190453,
              title: {
                title: { value: 'Desenvolvimento de suportes opto-mecânicos de precisão' },
                'translated-title': {
                  value: 'Development of precision opto-mechanical supports',
                  'language-code': 'pt',
                },
              },
            },
          ],
        },
        {
          'funding-summary': [
            {
              'put-code': 9001,
              title: {
                title: {
                  value:
                    'Development of a generally applicable catalytic direct amidation reaction',
                },
                'translated-title': {
                  value:
                    'Development of a generally applicable catalytic direct amidation reaction',
                  'language-code': 'en',
                },
              },
            },
          ],
        },
        {
          'funding-summary': [
            {
              'put-code': 9002,
              title: {
                title: null,
                'translated-title': {
                  value: 'Translated-only award',
                  'language-code': '   ',
                },
              },
            },
          ],
        },
      ],
    };

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(fundingsPayload))
        .mockResolvedValueOnce(
          Response.json({
            'put-code': 637355,
            title: {
              title: { value: 'Entwicklung eines neuartigen Abutmentsystems' },
              'translated-title': {
                value: 'Development of a new abutment system',
                'language-code': 'en',
              },
            },
          }),
        ),
    );

    const summary = await runToolContract(orcidGetFunding, { orcid_id: '0000-0002-3765-7781' });
    expect(summary.isError).toBeFalsy();
    const summaryRecords = (summary.structuredContent as { funding: Record<string, unknown>[] })
      .funding;
    expect(summaryRecords[0]?.translatedTitle).toStrictEqual({
      value: 'Development of a new abutment system',
      language: 'en',
    });
    expect(summaryRecords[1]?.translatedTitle).toStrictEqual({
      value: 'Development of precision opto-mechanical supports',
      language: 'pt',
    });
    expect(summaryRecords[2]).not.toHaveProperty('translatedTitle');
    expect(summaryRecords[3]?.translatedTitle).toStrictEqual({
      value: 'Translated-only award',
    });

    const summaryText = text(summary);
    expect(summaryText).toContain(
      '### Entwicklung eines neuartigen Abutmentsystems\n**Translated Title:** Development of a new abutment system (en)\n**Put-code:** 637355',
    );
    expect(summaryText).toContain(
      '### Desenvolvimento de suportes opto-mecânicos de precisão\n**Translated Title:** Development of precision opto-mechanical supports (pt)\n**Put-code:** 190453',
    );
    expect(summaryText).toContain(
      '### (untitled funding)\n**Translated Title:** Translated-only award\n**Put-code:** 9002',
    );
    expect(summaryText.match(/\*\*Translated Title:\*\*/g)).toHaveLength(3);

    const detail = await runToolContract(orcidGetFunding, {
      orcid_id: '0000-0002-3765-7781',
      put_code: 637355,
    });
    expect(detail.isError).toBeFalsy();
    const detailRecord = (detail.structuredContent as { funding: Record<string, unknown>[] })
      .funding[0];
    expect(detailRecord?.translatedTitle).toStrictEqual({
      value: 'Development of a new abutment system',
      language: 'en',
    });
    expect(text(detail)).toContain(
      '### Entwicklung eines neuartigen Abutmentsystems\n**Translated Title:** Development of a new abutment system (en)\n**Put-code:** 637355',
    );
  });
});
