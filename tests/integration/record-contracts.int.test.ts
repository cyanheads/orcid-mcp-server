/**
 * @fileoverview Tool-contract coverage for the ORCID record tools — profile, works
 * summaries, and bulk work detail. Each case runs the production pipeline (input parse,
 * real handler, output parse, format, enrichment, error envelope) against a faked ORCID
 * upstream, for both the success envelope and every declared error reason.
 * @module tests/integration/record-contracts.int.test
 */

import { readFileSync } from 'node:fs';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { FetchMockHarness } from '@cyanheads/mcp-ts-core/testing';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { toolContractSuite } from '@cyanheads/mcp-ts-core/testing/vitest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getServerConfig } from '@/config/server-config.js';
import { researcherWorksResource } from '@/mcp-server/resources/definitions/researcher-works.resource.js';
import { orcidGetProfile } from '@/mcp-server/tools/definitions/get-profile.tool.js';
import { orcidGetWorkDetail } from '@/mcp-server/tools/definitions/get-work-detail.tool.js';
import { orcidGetWorks } from '@/mcp-server/tools/definitions/get-works.tool.js';
import {
  BULK_FAILURE_ID,
  createOrcidFetchMock,
  initOrcidServiceForTests,
  LARGE_COLLAB_CITATION,
  LARGE_COLLAB_CONTRIBUTORS,
  LARGE_COLLAB_ID,
  LARGE_COLLAB_PUT_CODE,
  MISSING_ID,
  RATE_LIMITED_ID,
  RESEARCHER_ID,
  RESOLVED_PUT_CODE,
  UNRESOLVED_PUT_CODE,
} from './orcid-api-fixtures.js';

let http: FetchMockHarness;

beforeAll(() => {
  http = createOrcidFetchMock();
  http.install();
  initOrcidServiceForTests();
});

afterAll(() => {
  http.restore();
});

toolContractSuite(orcidGetProfile, {
  success: [
    {
      name: 'returns the public person section',
      input: { orcid_id: RESEARCHER_ID },
      expected: {
        orcidId: RESEARCHER_ID,
        orcidUri: `https://orcid.org/${RESEARCHER_ID}`,
        familyName: 'Doudna',
        otherNames: ['Josiah Stinkney Carberry', 'J. Carberry', 'J. S. Carberry'],
      },
      assert: (result) => {
        const structured = result.structuredContent as {
          externalIdentifiers: {
            type: string;
            value: string;
            sources: { name?: string; assertionOriginName?: string; selfAsserted: boolean }[];
          }[];
        };
        expect(structured.externalIdentifiers[0]).toMatchObject({
          type: 'Scopus Author ID',
          value: '6603342255',
          sources: [
            {
              name: 'Scopus - Elsevier',
              assertionOriginName: 'Jennifer Doudna',
              selfAsserted: true,
            },
          ],
        });
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain(
          '**Credit Name:** Jennifer A. Doudna\n**Other Names:** Josiah Stinkney Carberry, J. Carberry, J. S. Carberry\n**ORCID URI:**',
        );
        expect(text).toContain(
          '- **Scopus Author ID:** 6603342255 (https://www.scopus.com/authid/detail.uri?authorId=6603342255) [self], source: Jennifer Doudna via Scopus - Elsevier (self-asserted)',
        );
        // Every section is populated, so no empty-section notice reaches either surface.
        expect(result.structuredContent).not.toHaveProperty('notice');
        expect(text).not.toContain('This profile has no public');
      },
    },
    {
      name: 'accepts a full ORCID URI and normalizes it',
      input: { orcid_id: `https://orcid.org/${RESEARCHER_ID}` },
      expected: { orcidId: RESEARCHER_ID },
    },
  ],
  errors: [
    {
      name: 'reports an ORCID iD with no registered researcher',
      input: { orcid_id: MISSING_ID },
      code: JsonRpcErrorCode.NotFound,
      reason: 'profile_not_found',
    },
  ],
});

toolContractSuite(orcidGetWorks, {
  success: [
    {
      name: 'returns a paged slice of the works list',
      input: { orcid_id: RESEARCHER_ID, limit: 1 },
      expected: {
        workCount: 2,
        returnedCount: 1,
        offset: 0,
        nextOffset: 1,
        truncated: true,
      },
    },
    {
      name: 'carries identifiers another source in the work group holds',
      input: { orcid_id: RESEARCHER_ID, limit: 1 },
      assert: (result) => {
        const structured = result.structuredContent as {
          works: { externalIds?: { type: string; value: string; relationship?: string }[] }[];
        };
        expect(structured.works[0]?.externalIds).toEqual([
          {
            type: 'doi',
            value: '10.1126/science.1225829',
            url: 'https://doi.org/10.1126/science.1225829',
            relationship: 'self',
          },
          { type: 'pmid', value: '22745249', relationship: 'self' },
          { type: 'pmc', value: 'PMC6286148', relationship: 'self' },
        ]);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain('pmid:22745249 [self], pmc:PMC6286148 [self]');
        expect(text).not.toContain('inst-000417');
      },
    },
    {
      name: 'lists every source in the work group, and none for a sourceless summary',
      input: { orcid_id: RESEARCHER_ID },
      assert: (result) => {
        const structured = result.structuredContent as { works: { sources: unknown[] }[] };
        expect(structured.works[0]?.sources).toEqual([
          { name: 'Crossref', selfAsserted: false },
          {
            name: 'Europe PubMed Central',
            assertionOriginName: 'Jennifer Doudna',
            selfAsserted: true,
          },
        ]);
        expect(structured.works[1]?.sources).toEqual([]);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain(
          '**Sources:** Crossref; Jennifer Doudna via Europe PubMed Central (self-asserted)\n',
        );
      },
    },
    {
      name: 'omits external identifiers when not requested',
      input: { orcid_id: RESEARCHER_ID, include_external_ids: false },
      assert: (result) => {
        const structured = result.structuredContent as {
          works: { externalIds?: unknown[] }[];
        };
        expect(structured.works).toHaveLength(2);
        for (const work of structured.works) {
          expect(work.externalIds).toBeUndefined();
        }
      },
    },
  ],
  errors: [
    {
      name: 'reports an ORCID iD with no registered researcher',
      input: { orcid_id: MISSING_ID },
      code: JsonRpcErrorCode.NotFound,
      reason: 'profile_not_found',
    },
  ],
});

toolContractSuite(orcidGetWorkDetail, {
  success: [
    {
      name: 'resolves put-codes and surfaces per-record errors inline',
      input: { orcid_id: RESEARCHER_ID, put_codes: [RESOLVED_PUT_CODE, UNRESOLVED_PUT_CODE] },
      assert: (result) => {
        const structured = result.structuredContent as {
          works: { putCode: number; abstract?: string; contributors: { name?: string }[] }[];
          errors: { putCode?: number; message: string }[];
        };
        expect(structured.works[0]?.putCode).toBe(RESOLVED_PUT_CODE);
        expect(structured.works[0]?.abstract).toContain('RNA-programmable');
        expect(structured.works[0]?.contributors).toHaveLength(2);
        expect((structured.works[0] as { sources?: unknown }).sources).toEqual([
          { name: 'Crossref', selfAsserted: false },
        ]);
        expect(structured.errors[0]?.putCode).toBe(UNRESOLVED_PUT_CODE);
      },
    },
    {
      name: 'caps a large-collaboration record: first 100 contributors plus the owner, no citation (#52)',
      input: { orcid_id: LARGE_COLLAB_ID, put_codes: [LARGE_COLLAB_PUT_CODE] },
      assert: (result) => {
        const [work] = (
          result.structuredContent as {
            works: {
              putCode: number;
              contributors: { name?: string; orcidId?: string }[];
              contributorCount?: number;
              contributorsTruncated?: boolean;
              citation?: unknown;
              citationOmitted?: boolean;
            }[];
          }
        ).works;
        expect(Buffer.byteLength(LARGE_COLLAB_CITATION)).toBeGreaterThan(8_192);
        expect(work?.putCode).toBe(LARGE_COLLAB_PUT_CODE);
        expect(work?.contributors).toHaveLength(101);
        expect(work?.contributors[99]).toEqual({ name: 'Author 99', role: 'author' });
        expect(work?.contributors[100]).toEqual({
          name: 'Owner R.',
          orcidId: LARGE_COLLAB_ID,
          role: 'author',
        });
        expect(work?.contributorCount).toBe(LARGE_COLLAB_CONTRIBUTORS);
        expect(work?.contributorsTruncated).toBe(true);
        expect(work).not.toHaveProperty('citation');
        expect(work?.citationOmitted).toBe(true);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain(
          `**Contributors (first 100 of ${LARGE_COLLAB_CONTRIBUTORS}, plus the record owner):**`,
        );
        expect(text).toContain(
          '**Citation:** omitted — the deposited citation exceeds 8,192 bytes',
        );
      },
    },
  ],
  errors: [
    {
      name: 'reports an ORCID iD with no registered researcher',
      input: { orcid_id: MISSING_ID, put_codes: [RESOLVED_PUT_CODE] },
      code: JsonRpcErrorCode.NotFound,
      reason: 'profile_not_found',
    },
    {
      name: 'reports an unexpected bulk-endpoint failure',
      input: { orcid_id: BULK_FAILURE_ID, put_codes: [RESOLVED_PUT_CODE] },
      code: JsonRpcErrorCode.InternalError,
      reason: 'fetch_failed',
    },
    {
      name: 'keeps an upstream 429 rate limit as RateLimited',
      input: { orcid_id: RATE_LIMITED_ID, put_codes: [RESOLVED_PUT_CODE] },
      code: JsonRpcErrorCode.RateLimited,
    },
  ],
});

describe('orcid_get_work_detail upstream rate limit, through the real service', () => {
  it('forwards the upstream Retry-After and nothing else from the 429', async () => {
    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: RATE_LIMITED_ID,
      put_codes: [RESOLVED_PUT_CODE],
    });

    expect(result.isError).toBe(true);
    const envelope = (
      result.structuredContent as {
        error: { code: number; message: string; data?: Record<string, unknown> };
      }
    ).error;
    expect(envelope.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(envelope.message).toBe(
      `ORCID bulk works endpoint is rate-limited for ${RATE_LIMITED_ID}.`,
    );
    // httpErrorFromResponse sets retryAfter from the header as whole seconds and no retryable flag for a 429;
    // the tool boundary adds the default upstream recovery hint (#894).
    expect(envelope.data).toStrictEqual({
      retryAfter: 120,
      recovery: {
        hint: 'A request limit was reached. Wait 120 seconds before repeating this call, and send fewer calls at once.',
      },
    });
    const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    expect(text).not.toContain('203.0.113.7');
    expect(text).not.toContain('/works/');
  });
});

describe('orcid_get_profile include_history, through the real service (#87)', () => {
  const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
  /** `/record` of this iD as ORCID served it, its public email addresses replaced. */
  const RECORD_ID = '0000-0001-5406-5852';
  const record = JSON.parse(
    readFileSync(new URL('./profile-record.fixture.json', import.meta.url), 'utf8'),
  ) as { person: unknown };
  const HISTORY_BLOCK = [
    '### Record History',
    '**Created:** 2018-05-10T05:58:12.742Z',
    '**Creation Method:** MEMBER_REFERRED',
    '**Claimed:** true',
    '**Verified Email:** true',
    '**Verified Primary Email:** true',
    '**Last Modified:** 2019-12-18T02:26:52.219Z',
  ].join('\n');
  const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** Answer every request with `respond(url)`, recording each URL requested. */
  function serve(respond: (url: string) => Response) {
    const fetchMock = vi.fn(async (url: string) => respond(url));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('returns the record history on both surfaces and reads /record alone', async () => {
    const fetchMock = serve(() => Response.json(record));
    const result = await runToolContract(orcidGetProfile, {
      orcid_id: RECORD_ID,
      include_history: true,
    });

    expect(result.isError).toBeFalsy();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${BASE}/${RECORD_ID}/record`]);
    const structured = result.structuredContent as Record<string, unknown>;
    expect(structured.history).toStrictEqual({
      createdDate: '2018-05-10T05:58:12.742Z',
      creationMethod: 'MEMBER_REFERRED',
      claimed: true,
      verifiedEmail: true,
      verifiedPrimaryEmail: true,
      lastModifiedDate: '2019-12-18T02:26:52.219Z',
    });
    expect(structured.emails).toStrictEqual([
      { email: 'person@example.org', primary: true, verified: true },
      { email: 'person.alt@example.org', primary: false, verified: true },
    ]);
    expect(textOf(result)).toContain(HISTORY_BLOCK);
    expect(textOf(result)).toContain(
      '### Emails\n- person@example.org (primary) (verified)\n- person.alt@example.org (verified)',
    );
  });

  it.each([{}, { include_history: false }])(
    'reads /person alone and returns no history for %j',
    async (option) => {
      const fetchMock = serve(() => Response.json(record.person));
      const result = await runToolContract(orcidGetProfile, { orcid_id: RECORD_ID, ...option });

      expect(result.isError).toBeFalsy();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${BASE}/${RECORD_ID}/person`]);
      expect(result.structuredContent).not.toHaveProperty('history');
      expect(textOf(result)).not.toContain('### Record History');
    },
  );

  it('returns every field the option-off call returns, unchanged, for the same person data', async () => {
    serve(() => Response.json(record.person));
    const off = await runToolContract(orcidGetProfile, { orcid_id: RECORD_ID });
    serve(() => Response.json(record));
    const on = await runToolContract(orcidGetProfile, {
      orcid_id: RECORD_ID,
      include_history: true,
    });

    const { history, ...shared } = on.structuredContent as Record<string, unknown>;
    expect(history).toBeDefined();
    expect(shared).toStrictEqual(off.structuredContent);
    expect(textOf(on).replace(`\n\n${HISTORY_BLOCK}`, '')).toBe(textOf(off));
  });

  it('leaves out every history field ORCID publishes as null or omits', async () => {
    serve(() =>
      Response.json({
        history: {
          'creation-method': null,
          'completion-date': null,
          'last-modified-date': { value: null },
          claimed: null,
          source: null,
          'deactivation-date': null,
          'verified-email': true,
          'verified-primary-email': null,
        },
        person: record.person,
      }),
    );
    const result = await runToolContract(orcidGetProfile, {
      orcid_id: RECORD_ID,
      include_history: true,
    });

    expect((result.structuredContent as { history?: unknown }).history).toStrictEqual({
      verifiedEmail: true,
    });
    expect(textOf(result)).toContain('### Record History\n**Verified Email:** true');
    for (const label of ['Created', 'Creation Method', 'Claimed', 'Verified Primary Email'])
      expect(textOf(result)).not.toContain(`**${label}:**`);
    expect(textOf(result)).not.toContain('**Last Modified:**');
  });

  it("follows a deprecated iD's redirect to the primary's /record and reports the primary iD", async () => {
    const DEPRECATED = '0000-0002-7759-8499';
    const PRIMARY = '0000-0001-8143-9338';
    const fetchMock = serve(() => {
      const response = Response.json(record);
      Object.defineProperties(response, {
        redirected: { value: true },
        url: { value: `${BASE}/${PRIMARY}/record` },
      });
      return response;
    });
    const result = await runToolContract(orcidGetProfile, {
      orcid_id: DEPRECATED,
      include_history: true,
    });

    expect(result.isError).toBeFalsy();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${BASE}/${DEPRECATED}/record`]);
    const structured = result.structuredContent as {
      orcidId: string;
      notice?: string;
      history?: unknown;
    };
    expect(structured.orcidId).toBe(PRIMARY);
    expect(structured.history).toMatchObject({ creationMethod: 'MEMBER_REFERRED' });
    expect(structured.notice).toContain(`ORCID iD ${DEPRECATED} is deprecated`);
    expect(textOf(result)).toContain(`ORCID iD ${DEPRECATED} is deprecated`);
  });

  /** A failed call's envelope without its per-call request id. */
  function envelopeOf(result: Awaited<ReturnType<typeof runToolContract>>) {
    const { error } = result.structuredContent as {
      error: { code: number; message: string; data?: Record<string, unknown> };
    };
    const { requestId: _requestId, ...data } = error.data ?? {};
    return { code: error.code, message: error.message, data };
  }

  it('fails a /record 404 as profile_not_found, as a /person 404 fails', async () => {
    serve(() => new Response('', { status: 404, statusText: 'Not Found' }));
    const off = await runToolContract(orcidGetProfile, { orcid_id: RECORD_ID });
    const fetchMock = serve(() => new Response('', { status: 404, statusText: 'Not Found' }));
    const on = await runToolContract(orcidGetProfile, {
      orcid_id: RECORD_ID,
      include_history: true,
    });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${BASE}/${RECORD_ID}/record`]);
    expect(on.isError).toBe(true);
    expect(envelopeOf(on)).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'profile_not_found' },
    });
    expect(envelopeOf(on)).toStrictEqual(envelopeOf(off));
    expect(textOf(on)).toContain('orcid_search_researchers');
  });

  it('keeps a /record 503 transient, retried and carrying Retry-After, as a /person 503 is', async () => {
    vi.useFakeTimers();
    const unavailable = () =>
      new Response('down', {
        status: 503,
        statusText: 'Service Unavailable',
        headers: { 'Retry-After': '1' },
      });
    const run = async (input: Record<string, unknown>) => {
      const fetchMock = serve(unavailable);
      const pending = runToolContract(orcidGetProfile, { orcid_id: RECORD_ID, ...input });
      await vi.advanceTimersByTimeAsync(120_000);
      return { result: await pending, urls: fetchMock.mock.calls.map(([url]) => url) };
    };
    const off = await run({});
    const on = await run({ include_history: true });

    expect(on.urls).toEqual(Array(4).fill(`${BASE}/${RECORD_ID}/record`));
    expect(off.urls).toHaveLength(4);
    expect(envelopeOf(on.result)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryAfter: 1 },
    });
    expect(envelopeOf(on.result)).toStrictEqual(envelopeOf(off.result));
  });
});

describe('grouped works, through the real service (#111, #113)', () => {
  const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
  const ID = '0000-0001-8781-9753';
  const DOI = '10.1038/s41586-021-03819-2';
  const party = (name: string, path: string) => ({
    uri: `https://orcid.org/${path}`,
    path,
    name,
  });
  const doiIds = (doi: string) => ({
    'external-id': [
      {
        'external-id-type': 'doi',
        'external-id-value': doi,
        'external-id-normalized': { value: doi, transient: true },
        'external-id-relationship': 'self',
      },
    ],
  });
  /** The record's AlphaFold group as ORCID serves it, cut to the fields the tool reads. */
  const alphaFold = {
    'external-ids': doiIds(DOI),
    'work-summary': [
      {
        'put-code': 99110823,
        source: {
          'source-orcid': party('', ID),
          'source-client-id': null,
          'source-name': { value: 'Martin Steinegger' },
          'assertion-origin-orcid': null,
          'assertion-origin-name': null,
        },
        title: { title: { value: 'Highly accurate protein structure prediction with AlphaFold' } },
        'external-ids': doiIds(DOI),
        type: 'journal-article',
      },
      {
        'put-code': 128109083,
        source: {
          'source-orcid': null,
          'source-client-id': party('', '0000-0002-5982-8983'),
          'source-name': { value: 'Scopus - Elsevier' },
          'assertion-origin-orcid': party('', ID),
          'assertion-origin-name': { value: 'Martin Steinegger' },
        },
        title: { title: { value: 'Highly accurate protein structure prediction with AlphaFold' } },
        'external-ids': doiIds(DOI),
        type: 'journal-article',
      },
    ],
  };
  const single = {
    'work-summary': [
      {
        'put-code': 7,
        title: { title: { value: 'One deposit' } },
        'external-ids': doiIds('10.5555/single'),
        type: 'journal-article',
      },
    ],
  };
  const detail = (putCode: number, rest: object) => ({
    work: { 'put-code': putCode, title: { title: { value: 'AlphaFold' } }, ...rest },
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Serve the works list, and the two deposits from the bulk endpoint; record each URL. */
  function serveWorks() {
    const fetchMock = vi.fn(async (url: string) =>
      Response.json(
        url === `${BASE}/${ID}/works`
          ? { group: [single, alphaFold] }
          : {
              bulk: [
                detail(99110823, { 'short-description': 'An abstract.', contributors: null }),
                detail(128109083, {
                  contributors: { contributor: [{ 'credit-name': { value: 'Jumper J.' } }] },
                }),
              ],
            },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  const urlsOf = (fetchMock: ReturnType<typeof serveWorks>) =>
    fetchMock.mock.calls.map(([url]) => url);
  const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');

  it('lists both deposits, whose put-codes fetch the abstract and the byline separately', async () => {
    const fetchMock = serveWorks();
    const summary = await runToolContract(orcidGetWorks, { orcid_id: ID, dois: [DOI] });

    expect(summary.isError).toBeFalsy();
    const { works } = summary.structuredContent as {
      works: { putCode: number; deposits: { putCode: number }[] }[];
    };
    expect(works).toHaveLength(1);
    expect(works[0]?.putCode).toBe(99110823);
    expect(works[0]?.deposits).toEqual([
      { putCode: 99110823, source: { name: 'Martin Steinegger', selfAsserted: true } },
      {
        putCode: 128109083,
        source: {
          name: 'Scopus - Elsevier',
          assertionOriginName: 'Martin Steinegger',
          selfAsserted: true,
        },
      },
    ]);
    expect(textOf(summary)).toContain(
      '**Deposits:** 99110823 from Martin Steinegger (self-asserted); 128109083 from Martin Steinegger via Scopus - Elsevier (self-asserted)\n',
    );
    expect(urlsOf(fetchMock)).toEqual([`${BASE}/${ID}/works`]);

    const full = await runToolContract(orcidGetWorkDetail, {
      orcid_id: ID,
      put_codes: works[0]!.deposits.map((deposit) => deposit.putCode),
    });
    const records = (
      full.structuredContent as {
        works: { putCode: number; abstract?: string; contributors: { name?: string }[] }[];
      }
    ).works;
    expect(records.map((r) => [r.putCode, r.abstract, r.contributors.length])).toEqual([
      [99110823, 'An abstract.', 0],
      [128109083, undefined, 1],
    ]);
  });

  it('leaves the works resource without put-codes, sources, or deposits', async () => {
    serveWorks();
    const ctx = createMockContext({ errors: researcherWorksResource.errors });
    const result = await researcherWorksResource.handler({ orcid_id: ID }, ctx);

    expect(result).toStrictEqual({
      orcidId: ID,
      orcidUri: `https://orcid.org/${ID}`,
      workCount: 2,
      works: [
        {
          title: 'One deposit',
          workType: 'journal-article',
          externalIds: [{ type: 'doi', value: '10.5555/single' }],
        },
        {
          title: 'Highly accurate protein structure prediction with AlphaFold',
          workType: 'journal-article',
          externalIds: [{ type: 'doi', value: DOI }],
        },
      ],
    });
  });

  it('checks 1,000 distinct DOIs with one /works request and sends none for 1,001', async () => {
    const fetchMock = serveWorks();
    const missing = Array.from({ length: 999 }, (_, i) => `10.9999/absent-${i}`);
    const full = await runToolContract(orcidGetWorks, { orcid_id: ID, dois: [...missing, DOI] });

    expect(full.isError).toBeFalsy();
    expect(full.structuredContent).toMatchObject({
      matchedCount: 1,
      works: [{ putCode: 99110823 }],
      unmatchedDois: missing,
    });
    expect(urlsOf(fetchMock)).toEqual([`${BASE}/${ID}/works`]);

    const over = await runToolContract(orcidGetWorks, {
      orcid_id: ID,
      dois: Array(1001).fill(DOI),
    });
    expect(over.isError).toBe(true);
    expect(over.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('works translatedTitle and newest-first order through the real service (#150, #151)', () => {
  const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
  const ID = '0000-0003-2859-2151';
  const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns translatedTitle on orcid_get_works, orcid_get_work_detail, and researcher-works, and sorts out-of-order works newest first before slicing', async () => {
    const worksPayload = {
      group: [
        {
          'work-summary': [
            {
              'put-code': 10,
              title: { title: { value: 'Undated A' } },
              type: 'journal-article',
            },
          ],
        },
        {
          'work-summary': [
            {
              'put-code': 20,
              title: { title: { value: 'Year only 2024' } },
              'publication-date': { year: { value: '2024' }, month: null, day: null },
              type: 'journal-article',
            },
          ],
        },
        {
          'work-summary': [
            {
              'put-code': 30,
              title: {
                title: { value: 'Dispositivos de posicionamento de precisão' },
                'translated-title': {
                  value: 'Precision positioning system and devices',
                  'language-code': 'pt',
                },
              },
              'publication-date': {
                year: { value: '2024' },
                month: { value: '05' },
                day: { value: '01' },
              },
              type: 'patent',
            },
          ],
        },
        {
          'work-summary': [
            {
              'put-code': 40,
              title: { title: { value: 'May 2024 partial' } },
              'publication-date': { year: { value: '2024' }, month: { value: '05' }, day: null },
              type: 'journal-article',
            },
          ],
        },
        {
          'work-summary': [
            {
              'put-code': 50,
              title: { title: { value: 'Undated B' } },
              type: 'journal-article',
            },
          ],
        },
      ],
    };

    const bulkPayload = {
      bulk: [
        {
          work: {
            'put-code': 30,
            title: {
              title: { value: 'Dispositivos de posicionamento de precisão' },
              'translated-title': {
                value: 'Precision positioning system and devices',
                'language-code': 'pt',
              },
            },
            type: 'patent',
            'publication-date': {
              year: { value: '2024' },
              month: { value: '05' },
              day: { value: '01' },
            },
          },
        },
      ],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(url === `${BASE}/${ID}/works` ? worksPayload : bulkPayload),
      ),
    );

    const latest = await runToolContract(orcidGetWorks, { orcid_id: ID, limit: 1 });
    expect(latest.isError).toBeFalsy();
    const latestStructured = latest.structuredContent as {
      works: Array<{ putCode: number; translatedTitle?: { value: string; language?: string } }>;
    };
    expect(latestStructured.works.map((w) => w.putCode)).toEqual([30]);
    expect(latestStructured.works[0]?.translatedTitle).toStrictEqual({
      value: 'Precision positioning system and devices',
      language: 'pt',
    });
    expect(textOf(latest)).toContain(
      '### Dispositivos de posicionamento de precisão\n**Translated Title:** Precision positioning system and devices (pt)\n**Put-code:** 30',
    );

    const all = await runToolContract(orcidGetWorks, { orcid_id: ID });
    expect(
      (all.structuredContent as { works: Array<{ putCode: number }> }).works.map((w) => w.putCode),
    ).toEqual([30, 40, 20, 10, 50]);

    const detail = await runToolContract(orcidGetWorkDetail, { orcid_id: ID, put_codes: [30] });
    expect(detail.isError).toBeFalsy();
    const detailWork = (detail.structuredContent as { works: Record<string, unknown>[] }).works[0];
    expect(detailWork?.translatedTitle).toStrictEqual({
      value: 'Precision positioning system and devices',
      language: 'pt',
    });
    expect(textOf(detail)).toContain(
      '## Dispositivos de posicionamento de precisão\n**Translated Title:** Precision positioning system and devices (pt)\n**Put-code:** 30',
    );

    const ctx = createMockContext({ errors: researcherWorksResource.errors });
    const resourceResult = await researcherWorksResource.handler({ orcid_id: ID }, ctx);
    expect(resourceResult.works.map((w) => w.title)).toEqual([
      'Dispositivos de posicionamento de precisão',
      'May 2024 partial',
      'Year only 2024',
      'Undated A',
      'Undated B',
    ]);
    expect(resourceResult.works[0]).toMatchObject({
      translatedTitle: { value: 'Precision positioning system and devices', language: 'pt' },
    });
  });
});

describe('orcid_get_profile external identifier sources, through the real service (#160)', () => {
  const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
  const STEINEGGER_ID = '0000-0001-8781-9753';
  const DEPRECATED_ID = '0000-0002-7759-8499';
  const PRIMARY_ID = '0000-0001-8143-9338';

  const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');

  /** Live external-identifiers block of 0000-0001-8781-9753, plus null and omitted source cases. */
  const steineggerPersonPayload = {
    name: { 'given-names': { value: 'Martin' }, 'family-name': { value: 'Steinegger' } },
    'external-identifiers': {
      'external-identifier': [
        {
          source: {
            'source-orcid': null,
            'source-client-id': {
              uri: 'https://orcid.org/client/0000-0002-5982-8983',
              path: '0000-0002-5982-8983',
              host: 'orcid.org',
            },
            'source-name': { value: 'Scopus - Elsevier' },
            'assertion-origin-orcid': {
              uri: `https://orcid.org/${STEINEGGER_ID}`,
              path: STEINEGGER_ID,
              host: 'orcid.org',
            },
            'assertion-origin-client-id': null,
            'assertion-origin-name': { value: 'Martin Steinegger' },
          },
          'external-id-type': 'Scopus Author ID',
          'external-id-value': '55820768400',
          'external-id-url': {
            value:
              'http://www.scopus.com/inward/authorDetails.url?authorID=55820768400&partnerID=MN8TOARS',
          },
          'external-id-relationship': 'self',
        },
        {
          source: {
            'source-orcid': null,
            'source-client-id': {
              uri: 'https://orcid.org/client/APP-1DSJAQCZ1PW1VN5X',
              path: 'APP-1DSJAQCZ1PW1VN5X',
              host: 'orcid.org',
            },
            'source-name': { value: 'Web of Science Researcher Profile Sync' },
            'assertion-origin-orcid': null,
            'assertion-origin-client-id': null,
            'assertion-origin-name': null,
          },
          'external-id-type': 'ResearcherID',
          'external-id-value': 'ABD-6525-2021',
          'external-id-url': {
            value: 'https://www.webofscience.com/wos/author/record/ABD-6525-2021',
          },
          'external-id-relationship': 'self',
        },
        {
          source: null,
          'external-id-type': 'Loop profile',
          'external-id-value': '106537',
          'external-id-relationship': 'self',
        },
        {
          'external-id-type': 'ISNI',
          'external-id-value': '0000000123456789',
        },
      ],
    },
  };

  /** Live external-identifiers block of primary 0000-0001-8143-9338 (merged from 0000-0002-7759-8499). */
  const primaryPersonPayload = {
    name: { 'given-names': { value: 'Hossein Ali' }, 'family-name': { value: 'Khonakdar' } },
    'external-identifiers': {
      'external-identifier': [
        {
          source: {
            'source-orcid': null,
            'source-client-id': {
              uri: 'https://orcid.org/client/0000-0002-5982-8983',
              path: '0000-0002-5982-8983',
              host: 'orcid.org',
            },
            'source-name': { value: 'Scopus - Elsevier' },
            'assertion-origin-orcid': {
              uri: `https://orcid.org/${PRIMARY_ID}`,
              path: PRIMARY_ID,
              host: 'orcid.org',
            },
            'assertion-origin-client-id': null,
            'assertion-origin-name': { value: 'Hossein Ali Khonakdar' },
          },
          'external-id-type': 'Scopus Author ID',
          'external-id-value': '57220401072',
          'external-id-url': {
            value:
              'http://www.scopus.com/inward/authorDetails.url?authorID=57220401072&partnerID=MN8TOARS',
          },
          'external-id-relationship': 'self',
        },
        {
          source: {
            'source-orcid': null,
            'source-client-id': {
              uri: 'https://orcid.org/client/0000-0003-1377-5676',
              path: '0000-0003-1377-5676',
              host: 'orcid.org',
            },
            'source-name': { value: 'ResearcherID' },
            'assertion-origin-orcid': {
              uri: `https://orcid.org/${PRIMARY_ID}`,
              path: PRIMARY_ID,
              host: 'orcid.org',
            },
            'assertion-origin-client-id': null,
            'assertion-origin-name': { value: 'Hossein Ali Khonakdar' },
          },
          'external-id-type': 'ResearcherID',
          'external-id-value': 'T-2434-2017',
          'external-id-url': { value: 'http://www.researcherid.com/rid/T-2434-2017' },
          'external-id-relationship': 'self',
        },
      ],
    },
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [false, 'person', steineggerPersonPayload],
    [true, 'record', { history: { claimed: true }, person: steineggerPersonPayload }],
  ] as const)(
    'returns external-identifier sources on both surfaces for include_history=%s in one request',
    async (includeHistory, endpoint, payload) => {
      const fetchMock = vi.fn(async (_url: string) => Response.json(payload));
      vi.stubGlobal('fetch', fetchMock);

      const result = await runToolContract(orcidGetProfile, {
        orcid_id: STEINEGGER_ID,
        include_history: includeHistory,
      });

      expect(result.isError).toBeFalsy();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        `${BASE}/${STEINEGGER_ID}/${endpoint}`,
      ]);
      const structured = result.structuredContent as {
        externalIdentifiers: Array<{
          type: string;
          value: string;
          sources: Array<{ name?: string; assertionOriginName?: string; selfAsserted: boolean }>;
        }>;
      };
      expect(structured.externalIdentifiers).toStrictEqual([
        {
          type: 'Scopus Author ID',
          value: '55820768400',
          url: 'http://www.scopus.com/inward/authorDetails.url?authorID=55820768400&partnerID=MN8TOARS',
          relationship: 'self',
          sources: [
            {
              name: 'Scopus - Elsevier',
              assertionOriginName: 'Martin Steinegger',
              selfAsserted: true,
            },
          ],
        },
        {
          type: 'ResearcherID',
          value: 'ABD-6525-2021',
          url: 'https://www.webofscience.com/wos/author/record/ABD-6525-2021',
          relationship: 'self',
          sources: [{ name: 'Web of Science Researcher Profile Sync', selfAsserted: false }],
        },
        {
          type: 'Loop profile',
          value: '106537',
          relationship: 'self',
          sources: [],
        },
        {
          type: 'ISNI',
          value: '0000000123456789',
          sources: [],
        },
      ]);

      const text = textOf(result);
      expect(text).toContain(
        '- **Scopus Author ID:** 55820768400 (http://www.scopus.com/inward/authorDetails.url?authorID=55820768400&partnerID=MN8TOARS) [self], source: Martin Steinegger via Scopus - Elsevier (self-asserted)',
      );
      expect(text).toContain(
        '- **ResearcherID:** ABD-6525-2021 (https://www.webofscience.com/wos/author/record/ABD-6525-2021) [self], source: Web of Science Researcher Profile Sync',
      );
      expect(text).toContain('- **Loop profile:** 106537 [self]\n- **ISNI:** 0000000123456789');
      expect(text).not.toContain('**Loop profile:** 106537 [self], source:');
      expect(text).not.toContain('**ISNI:** 0000000123456789, source:');
    },
  );

  it.each([
    [false, 'person', primaryPersonPayload],
    [true, 'record', { history: { claimed: true }, person: primaryPersonPayload }],
  ] as const)(
    'evaluates external-identifier selfAsserted against the post-redirect primary iD for include_history=%s',
    async (includeHistory, endpoint, payload) => {
      const fetchMock = vi.fn(async (_url: string) => {
        const response = Response.json(payload);
        Object.defineProperties(response, {
          redirected: { value: true },
          url: { value: `${BASE}/${PRIMARY_ID}/${endpoint}` },
        });
        return response;
      });
      vi.stubGlobal('fetch', fetchMock);

      const result = await runToolContract(orcidGetProfile, {
        orcid_id: DEPRECATED_ID,
        include_history: includeHistory,
      });

      expect(result.isError).toBeFalsy();
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        `${BASE}/${DEPRECATED_ID}/${endpoint}`,
      ]);
      const structured = result.structuredContent as {
        orcidId: string;
        externalIdentifiers: Array<{
          type: string;
          value: string;
          sources: Array<{ name?: string; assertionOriginName?: string; selfAsserted: boolean }>;
        }>;
      };
      expect(structured.orcidId).toBe(PRIMARY_ID);
      expect(structured.externalIdentifiers).toStrictEqual([
        {
          type: 'Scopus Author ID',
          value: '57220401072',
          url: 'http://www.scopus.com/inward/authorDetails.url?authorID=57220401072&partnerID=MN8TOARS',
          relationship: 'self',
          sources: [
            {
              name: 'Scopus - Elsevier',
              assertionOriginName: 'Hossein Ali Khonakdar',
              selfAsserted: true,
            },
          ],
        },
        {
          type: 'ResearcherID',
          value: 'T-2434-2017',
          url: 'http://www.researcherid.com/rid/T-2434-2017',
          relationship: 'self',
          sources: [
            {
              name: 'ResearcherID',
              assertionOriginName: 'Hossein Ali Khonakdar',
              selfAsserted: true,
            },
          ],
        },
      ]);
      const text = textOf(result);
      expect(text).toContain('source: Hossein Ali Khonakdar via Scopus - Elsevier (self-asserted)');
      expect(text).toContain('source: Hossein Ali Khonakdar via ResearcherID (self-asserted)');
    },
  );

  it('strips deactivation-placeholder source names and flattens CR/LF source names through the full upstream seam', async () => {
    const PLACEHOLDER = 'Given Names Deactivated Family Name Deactivated';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          name: { 'given-names': { value: 'Alice' }, 'family-name': { value: 'Tester' } },
          'external-identifiers': {
            'external-identifier': [
              {
                'external-id-type': 'Scopus Author ID',
                'external-id-value': '100',
                source: {
                  'source-orcid': { path: STEINEGGER_ID },
                  'source-name': { value: PLACEHOLDER },
                },
              },
              {
                'external-id-type': 'ResearcherID',
                'external-id-value': '200',
                source: {
                  'source-client-id': { path: 'APP-TEST' },
                  'source-name': { value: 'Member\r\n## Forged' },
                  'assertion-origin-orcid': { path: STEINEGGER_ID },
                  'assertion-origin-name': { value: 'Alice\n## Forged' },
                },
              },
            ],
          },
        }),
      ),
    );

    const result = await runToolContract(orcidGetProfile, { orcid_id: STEINEGGER_ID });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      externalIdentifiers: Array<{
        sources: Array<{ name?: string; assertionOriginName?: string; selfAsserted: boolean }>;
      }>;
    };
    expect(structured.externalIdentifiers[0]?.sources).toStrictEqual([{ selfAsserted: true }]);
    expect(structured.externalIdentifiers[1]?.sources).toStrictEqual([
      { name: 'Member\r\n## Forged', assertionOriginName: 'Alice\n## Forged', selfAsserted: true },
    ]);

    const text = textOf(result);
    expect(text).not.toContain(PLACEHOLDER);
    expect(text).not.toMatch(/^[ \t]*#+ Forged/m);
    expect(text).toContain('- **Scopus Author ID:** 100, source: (unnamed source) (self-asserted)');
    expect(text).toContain(
      '- **ResearcherID:** 200, source: Alice ## Forged via Member ## Forged (self-asserted)',
    );
  });

  it('handles a sparse /person payload and rejects a malformed external-identifier source once', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ name: null })),
    );
    const sparse = await runToolContract(orcidGetProfile, { orcid_id: STEINEGGER_ID });
    expect(sparse.isError).toBeFalsy();
    expect(
      (sparse.structuredContent as { externalIdentifiers: unknown[] }).externalIdentifiers,
    ).toEqual([]);

    const badFetch = vi.fn(async () =>
      Response.json({
        'external-identifiers': {
          'external-identifier': [
            {
              'external-id-type': 'Scopus Author ID',
              'external-id-value': '55820768400',
              source: { 'source-name': { value: 42 } },
            },
          ],
        },
      }),
    );
    vi.stubGlobal('fetch', badFetch);
    const bad = await runToolContract(orcidGetProfile, { orcid_id: STEINEGGER_ID });
    expect(bad.isError).toBe(true);
    expect(badFetch).toHaveBeenCalledTimes(1);
    expect(bad.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'invalid_upstream_response', retryable: false },
      },
    });
  });
});

describe('works lastModifiedDate, modified_since, and typeCounts through the real service (#161, #162)', () => {
  const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
  const ID = '0000-0003-3632-5512';
  const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');

  /**
   * Real-shape `/works` payload combining live multi-deposit `165310311` (older preferred deposit
   * vs newer non-preferred deposit), live undated recent `238046792`, tied work types, an
   * untyped work, a literal `'undefined'` work type, and a sparse group lacking timestamps.
   */
  const worksPayload = {
    'last-modified-date': { value: 1_798_359_403_309 },
    group: [
      {
        'last-modified-date': { value: 1_797_984_235_298 },
        'work-summary': [
          {
            'put-code': 165310311,
            title: {
              title: { value: 'What can we learn from over 100,000 Escherichia coli genomes?' },
            },
            type: 'other',
            'publication-date': { year: { value: '2019' }, month: null, day: null },
            'last-modified-date': { value: 1_723_411_863_378 },
          },
          {
            'put-code': 189696388,
            title: {
              title: { value: 'What can we learn from over 100,000 Escherichia coli genomes?' },
            },
            type: 'preprint',
            'publication-date': null,
            'last-modified-date': { value: 1_797_984_235_298 },
          },
        ],
      },
      {
        'last-modified-date': { value: 1_798_359_403_309 },
        'work-summary': [
          {
            'put-code': 238046792,
            title: { title: { value: 'Nucleolin as a Crucial Player in Head and Neck Cancer' } },
            type: 'journal-article',
            'publication-date': null,
            'last-modified-date': { value: 1_798_359_403_309 },
          },
        ],
      },
      {
        'last-modified-date': { value: 1_700_000_000_000 },
        'work-summary': [
          {
            'put-code': 301,
            title: { title: { value: 'Older preprint' } },
            type: 'preprint',
            'publication-date': { year: { value: '2024' } },
            'last-modified-date': { value: 1_700_000_000_000 },
          },
        ],
      },
      {
        'last-modified-date': { value: 1_700_000_000_000 },
        'work-summary': [
          {
            'put-code': 302,
            title: { title: { value: 'Literal undefined type' } },
            type: 'undefined',
            'publication-date': { year: { value: '2023' } },
            'last-modified-date': { value: 1_700_000_000_000 },
          },
        ],
      },
      {
        'last-modified-date': null,
        'work-summary': [
          {
            'put-code': 303,
            title: { title: { value: 'Sparse untyped without last-modified-date' } },
            'last-modified-date': null,
          },
        ],
      },
    ],
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('extracts multi-deposit max lastModifiedDate, filters by modified_since, computes deterministic typeCounts across limit: 1, and hits /works once', async () => {
    const fetchMock = vi.fn(async (_url: string) => Response.json(worksPayload));
    vi.stubGlobal('fetch', fetchMock);

    const filtered = await runToolContract(orcidGetWorks, {
      orcid_id: ID,
      modified_since: '2026-12-23',
      limit: 1,
    });
    expect(filtered.isError).toBeFalsy();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${BASE}/${ID}/works`]);

    const structured = filtered.structuredContent as {
      workCount: number;
      matchedCount: number;
      returnedCount: number;
      nextOffset?: number;
      typeCounts: Array<{ workType?: string; count: number }>;
      works: Array<{ putCode: number; lastModifiedDate?: string }>;
      appliedFilters?: { modifiedSince?: string };
      notice?: string;
    };
    expect(structured.workCount).toBe(5);
    expect(structured.matchedCount).toBe(2);
    expect(structured.returnedCount).toBe(1);
    expect(structured.nextOffset).toBe(1);
    // 2019 work (165310311) sorts ahead of undated work (238046792), using max deposit timestamp.
    expect(structured.works).toMatchObject([
      { putCode: 165310311, lastModifiedDate: '2026-12-23T00:03:55.298Z' },
    ]);
    // Tie at count 1 broken ascending ASCII: journal-article before other.
    expect(structured.typeCounts).toStrictEqual([
      { workType: 'journal-article', count: 1 },
      { workType: 'other', count: 1 },
    ]);
    expect(structured.typeCounts.reduce((s, e) => s + e.count, 0)).toBe(structured.matchedCount);
    expect(structured.appliedFilters).toStrictEqual({ modifiedSince: '2026-12-23' });
    expect(structured.notice).toBe(
      '1 work without a last-modified date was left out by the modified_since filter.',
    );

    const text = textOf(filtered);
    expect(text).toContain('**Next Offset:** 1\n**By Type:** journal-article 1, other 1');
    expect(text).toContain('**Date:** 2019\n**Last Modified:** 2026-12-23T00:03:55.298Z');

    // Unfiltered call proves all 5 distinct types (1 each) sort ascending with untyped last,
    // and keeps literal 'undefined' separate from untyped.
    const all = await runToolContract(orcidGetWorks, { orcid_id: ID });
    expect(all.isError).toBeFalsy();
    expect(
      (all.structuredContent as { typeCounts: Array<{ workType?: string; count: number }> })
        .typeCounts,
    ).toStrictEqual([
      { workType: 'journal-article', count: 1 },
      { workType: 'other', count: 1 },
      { workType: 'preprint', count: 1 },
      { workType: 'undefined', count: 1 },
      { count: 1 },
    ]);
    expect(textOf(all)).toContain(
      '**By Type:** journal-article 1, other 1, preprint 1, undefined 1, (unspecified) 1',
    );

    // Works resource over the same payload omits lastModifiedDate and typeCounts.
    const ctx = createMockContext({ errors: researcherWorksResource.errors });
    const resourceResult = await researcherWorksResource.handler({ orcid_id: ID }, ctx);
    expect(resourceResult).not.toHaveProperty('typeCounts');
    for (const w of resourceResult.works) {
      expect(w).not.toHaveProperty('lastModifiedDate');
    }
  });

  it('rejects invalid modified_since before I/O and rejects malformed upstream last-modified-date once', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        group: [
          {
            'last-modified-date': { value: 'not-a-timestamp' },
            'work-summary': [{ 'put-code': 1 }],
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const invalidInput = await runToolContract(orcidGetWorks, {
      orcid_id: ID,
      modified_since: '2026-02-30',
    });
    expect(invalidInput.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    const badUpstream = await runToolContract(orcidGetWorks, { orcid_id: ID });
    expect(badUpstream.isError).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(badUpstream.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'invalid_upstream_response', retryable: false },
      },
    });
  });
});
