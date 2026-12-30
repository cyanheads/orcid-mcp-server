/**
 * @fileoverview A record ORCID withholds — locked (9018), not yet claimed (9036), or deactivated
 * (9044) — fails every record tool and resource with a declared reason instead of a bare HTTP
 * 409 or an unconfirmed empty answer. Runs the real handlers and service against a faked
 * upstream answering as ORCID does for the locked record 0000-0003-0623-0061: 409 on every
 * endpoint that checks the record, while `/services` and `/research-resources` answer empty,
 * `/research-resource/{put-code}` answers 404 and `/works/{put-codes}` a per-code error, leaving the lock to the
 * `/person` probe those paths already send. The error-code → reason mapping itself is tabled in
 * `tests/services/orcid/orcid-service.test.ts`; these cases prove the wiring.
 * @module tests/integration/withheld-record.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  type FetchMockHarness,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getServerConfig } from '@/config/server-config.js';
import { researcherProfileResource } from '@/mcp-server/resources/definitions/researcher-profile.resource.js';
import { researcherWorksResource } from '@/mcp-server/resources/definitions/researcher-works.resource.js';
import { orcidGetAffiliations } from '@/mcp-server/tools/definitions/get-affiliations.tool.js';
import { orcidGetFunding } from '@/mcp-server/tools/definitions/get-funding.tool.js';
import { orcidGetPeerReviews } from '@/mcp-server/tools/definitions/get-peer-reviews.tool.js';
import { orcidGetProfile } from '@/mcp-server/tools/definitions/get-profile.tool.js';
import { orcidGetResearchResources } from '@/mcp-server/tools/definitions/get-research-resources.tool.js';
import { orcidGetWorkDetail } from '@/mcp-server/tools/definitions/get-work-detail.tool.js';
import { orcidGetWorks } from '@/mcp-server/tools/definitions/get-works.tool.js';
import captured from './fixtures/deprecated-id.json' with { type: 'json' };
import { initOrcidServiceForTests } from './orcid-api-fixtures.js';

/** A record ORCID has locked, as the live API answered on 2026-12-16. */
const LOCKED = '0000-0003-0623-0061';
/** Constructed, checksum-valid iDs whose record checks answer the named 409. */
const UNCLAIMED = '0000-0003-9036-0036';
const DEACTIVATED = '0000-0003-9044-0044';
/** Constructed, checksum-valid iD whose every endpoint answers a 409 no public read returns. */
const OTHER_CONFLICT = '0000-0003-9021-002X';

const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');

/** ORCID's 409 body for `code`, with the developer text and links it carries. */
const conflict = (id: string, code: number, userMessage: string) =>
  Response.json(
    {
      'response-code': 409,
      'developer-message': `409 Conflict: ${userMessage} ORCID ${id} Full validation error: ${id}`,
      'user-message': userMessage,
      'error-code': code,
      'more-info': 'https://members.orcid.org/api/resources/troubleshooting',
    },
    { status: 409 },
  );

const LOCKED_MESSAGE = 'ORCID has locked this record, so its public data is unavailable.';
const LOCKED_HINT =
  "Treat this record's public data as unavailable; a retry fails the same way while ORCID keeps the record locked.";

/** The three entries every record tool and resource declares, identically. */
const WITHHELD_CONTRACT = [
  {
    reason: 'record_locked',
    code: JsonRpcErrorCode.Conflict,
    when: 'ORCID has locked the record and withholds its public data.',
    recovery: LOCKED_HINT,
    retryable: false,
    thrownBy: 'service',
  },
  {
    reason: 'record_unclaimed',
    code: JsonRpcErrorCode.Conflict,
    when: "The record was created on the researcher's behalf and not yet claimed, and ORCID withholds it during its waiting period.",
    recovery:
      "Call again after the researcher claims the record or ORCID's waiting period for it ends; a retry now fails the same way.",
    retryable: false,
    thrownBy: 'service',
  },
  {
    reason: 'record_deactivated',
    code: JsonRpcErrorCode.Conflict,
    when: 'ORCID has deactivated the record and withholds its public data.',
    recovery:
      "Treat this record's public data as unavailable; a retry fails the same way while the record stays deactivated.",
    retryable: false,
    thrownBy: 'service',
  },
] as const;

let http: FetchMockHarness;

beforeAll(() => {
  http = createFetchMock([
    ...[LOCKED, UNCLAIMED, DEACTIVATED].map((id) => ({
      match: `${BASE}/${id}/services`,
      respond: () => Response.json({ 'affiliation-group': [] }),
    })),
    {
      match: `${BASE}/${LOCKED}/research-resources`,
      respond: () => Response.json({ 'last-modified-date': null, group: [] }),
    },
    {
      match: `${BASE}/${LOCKED}/research-resource/1`,
      respond: () =>
        Response.json(
          { 'response-code': 404, 'developer-message': '404 Not Found', 'error-code': 9016 },
          { status: 404 },
        ),
    },
    {
      match: `${BASE}/${LOCKED}/works/1`,
      respond: () => Response.json({ bulk: captured.bulkErrors.bulk.slice(0, 1) }),
    },
    {
      match: (request) => request.url.startsWith(`${BASE}/${LOCKED}/`),
      respond: () => conflict(LOCKED, 9018, 'The ORCID record is locked.'),
    },
    {
      match: (request) => request.url.startsWith(`${BASE}/${UNCLAIMED}/`),
      respond: () =>
        conflict(
          UNCLAIMED,
          9036,
          'This record has not been claimed, if this is your record you can claim it at https://orcid.org/resend-claim.',
        ),
    },
    {
      match: (request) => request.url.startsWith(`${BASE}/${DEACTIVATED}/`),
      respond: () => conflict(DEACTIVATED, 9044, 'The ORCID record is deactivated.'),
    },
    {
      match: (request) => request.url.startsWith(`${BASE}/${OTHER_CONFLICT}/`),
      respond: () => conflict(OTHER_CONFLICT, 9021, 'Some write-path conflict.'),
    },
  ]);
  http.install();
  initOrcidServiceForTests();
});

afterAll(() => http.restore());

/** Index of the first upstream request the current test made. */
let firstCall = 0;
beforeEach(() => {
  firstCall = http.calls.length;
});

/** Paths (after the API base) of the upstream requests the current test made, in order. */
const requested = () => http.calls.slice(firstCall).map((c) => c.request.url.slice(BASE.length));

const text = (result: { content: { type: string; text?: string }[] }) =>
  result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');

describe('a record ORCID has locked', () => {
  it.each([
    ['orcid_get_profile', orcidGetProfile, {}, ['/person']],
    [
      'orcid_get_profile with include_history',
      orcidGetProfile,
      { include_history: true },
      ['/record'],
    ],
    ['orcid_get_works', orcidGetWorks, {}, ['/works']],
    ['orcid_get_affiliations', orcidGetAffiliations, {}, ['/employments', '/educations']],
    ['orcid_get_funding', orcidGetFunding, {}, ['/fundings']],
    ['orcid_get_funding with put_code', orcidGetFunding, { put_code: 1 }, ['/funding/1']],
    ['orcid_get_peer_reviews', orcidGetPeerReviews, {}, ['/peer-reviews']],
    [
      'orcid_get_peer_reviews with put_code',
      orcidGetPeerReviews,
      { put_code: 1 },
      ['/peer-review/1'],
    ],
    // Nonredirecting sections read the lock from the /person probe after an empty answer.
    [
      'affiliation services',
      orcidGetAffiliations,
      { types: ['services'] },
      ['/services', '/person'],
    ],
    [
      'orcid_get_research_resources',
      orcidGetResearchResources,
      {},
      ['/research-resources', '/person'],
    ],
    [
      'orcid_get_research_resources with put_code',
      orcidGetResearchResources,
      { put_code: 1 },
      ['/research-resource/1', '/person'],
    ],
    ['orcid_get_work_detail', orcidGetWorkDetail, { put_codes: [1] }, ['/works/1', '/person']],
  ] as const)(
    '%s fails record_locked with a recovery that does not invite a retry',
    async (_name, definition, extra, paths) => {
      const result = await runToolContract(definition as typeof orcidGetProfile, {
        orcid_id: LOCKED,
        ...extra,
      });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.Conflict,
          message: LOCKED_MESSAGE,
          data: { reason: 'record_locked', retryable: false, recovery: { hint: LOCKED_HINT } },
        },
      });
      expect(text(result)).toContain(LOCKED_MESSAGE);
      expect(text(result)).toContain(LOCKED_HINT);
      // No extra request beyond what the path already sends.
      expect(requested()).toEqual(paths.map((p) => `/${LOCKED}${p}`));
      const wire = JSON.stringify(result);
      for (const absent of [
        'call again',
        'could not be checked',
        'Full validation error',
        'members.orcid.org',
        'HTTP 409',
        'fetch_failed',
      ]) {
        expect(wire).not.toContain(absent);
      }
    },
  );

  it.each([
    ['profile', researcherProfileResource],
    ['works', researcherWorksResource],
  ] as const)('the %s resource fails record_locked', async (_name, definition) => {
    const ctx = createMockContext({ errors: definition.errors });
    const params = definition.params!.parse({ orcid_id: LOCKED });

    await expect(
      (definition.handler as (p: unknown, c: unknown) => Promise<unknown>)(params, ctx),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.Conflict,
      message: LOCKED_MESSAGE,
      data: { reason: 'record_locked', retryable: false },
    });
  });
});

describe('the other records ORCID withholds', () => {
  it.each([
    [
      UNCLAIMED,
      'record_unclaimed',
      "ORCID does not serve this record yet: it was created on the researcher's behalf and has not been claimed.",
    ],
    [
      DEACTIVATED,
      'record_deactivated',
      'ORCID has deactivated this record, so its public data is unavailable.',
    ],
  ] as const)('%s fails %s with its declared recovery', async (id, reason, message) => {
    const result = await runToolContract(orcidGetWorks, { orcid_id: id });
    const entry = WITHHELD_CONTRACT.find((e) => e.reason === reason);

    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Conflict,
        message,
        data: { reason, retryable: false, recovery: { hint: entry?.recovery } },
      },
    });
    expect(JSON.stringify(result)).not.toContain('resend-claim');
    const affiliations = await runToolContract(orcidGetAffiliations, {
      orcid_id: id,
      types: ['services'],
    });
    expect(affiliations.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.Conflict, data: { reason, retryable: false } },
    });
    expect(text(affiliations)).toContain(message);
  });

  it('orcid_get_work_detail passes a withheld record on the bulk request itself through, not as fetch_failed', async () => {
    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: DEACTIVATED,
      put_codes: [1],
    });

    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.Conflict, data: { reason: 'record_deactivated' } },
    });
    expect(requested()).toEqual([`/${DEACTIVATED}/works/1`]);
  });
});

describe('a 409 that does not say ORCID withholds the record', () => {
  it('keeps the generic Conflict on a redirecting section', async () => {
    const result = await runToolContract(orcidGetProfile, { orcid_id: OTHER_CONFLICT });

    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.Conflict, message: 'ORCID returned HTTP 409.' },
    });
    expect(
      (result.structuredContent as { error: { data: Record<string, unknown> } }).error.data,
    ).not.toHaveProperty('reason');
  });

  it('keeps fetch_failed on orcid_get_work_detail', async () => {
    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: OTHER_CONFLICT,
      put_codes: [1],
    });

    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InternalError, data: { reason: 'fetch_failed' } },
    });
  });
});

describe('the withheld-record contract', () => {
  it.each([
    ['orcid_get_profile', orcidGetProfile.errors],
    ['orcid_get_works', orcidGetWorks.errors],
    ['orcid_get_work_detail', orcidGetWorkDetail.errors],
    ['orcid_get_affiliations', orcidGetAffiliations.errors],
    ['orcid_get_funding', orcidGetFunding.errors],
    ['orcid_get_peer_reviews', orcidGetPeerReviews.errors],
    ['orcid_get_research_resources', orcidGetResearchResources.errors],
    ['the profile resource', researcherProfileResource.errors],
    ['the works resource', researcherWorksResource.errors],
  ] as const)('%s declares the three withheld-record reasons', (_name, errors) => {
    const declared = (errors ?? []).filter((entry) => entry.reason.startsWith('record_'));
    expect(declared).toEqual(WITHHELD_CONTRACT);
  });
});
