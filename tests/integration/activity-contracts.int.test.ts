/**
 * @fileoverview Tool-contract coverage for the ORCID activity-section tools —
 * affiliations, funding, peer reviews, and research resources. Each case runs the
 * production pipeline (input parse, real handler, output parse, format, enrichment,
 * error envelope) against a faked ORCID upstream, for both the success envelope and
 * every declared error reason.
 * @module tests/integration/activity-contracts.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createMockContext,
  type FetchMockHarness,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { toolContractSuite } from '@cyanheads/mcp-ts-core/testing/vitest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getServerConfig } from '@/config/server-config.js';
import { orcidGetAffiliations } from '@/mcp-server/tools/definitions/get-affiliations.tool.js';
import { orcidGetFunding } from '@/mcp-server/tools/definitions/get-funding.tool.js';
import { orcidGetPeerReviews } from '@/mcp-server/tools/definitions/get-peer-reviews.tool.js';
import { orcidGetResearchResources } from '@/mcp-server/tools/definitions/get-research-resources.tool.js';
import {
  createOrcidFetchMock,
  initOrcidServiceForTests,
  MISSING_ID,
  RESEARCHER_ID,
} from './orcid-api-fixtures.js';

const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');

/** Captured live from GET /v3.0/0000-0001-5577-1222/peer-review/157557. */
const OPEN_PEER_REVIEW_DETAIL = {
  'put-code': 157557,
  source: {
    'source-orcid': null,
    'source-client-id': {
      uri: 'https://orcid.org/client/0000-0003-0835-9299',
      path: '0000-0003-0835-9299',
      host: 'orcid.org',
    },
    'source-name': { value: 'F1000' },
    'assertion-origin-orcid': null,
    'assertion-origin-client-id': null,
    'assertion-origin-name': null,
  },
  'reviewer-role': 'reviewer',
  'review-identifiers': {
    'external-id': [
      {
        'external-id-type': 'doi',
        'external-id-value': '10.3410/f.727825233.793536368',
        'external-id-url': { value: 'https://f1000.com/prime/727825233#eval793536368' },
        'external-id-relationship': 'self',
      },
    ],
  },
  'review-url': { value: 'https://f1000.com/prime/727825233#eval793536368' },
  'review-type': 'evaluation',
  'review-completion-date': {
    year: { value: '2017' },
    month: { value: '11' },
    day: { value: '03' },
  },
  'review-group-id': 'orcid-generated:F1000Prime-Recommendations',
  'subject-external-identifier': {
    'external-id-type': 'doi',
    'external-id-value': '10.1097/ICO.0000000000001292',
    'external-id-url': { value: 'http://dx.doi.org/10.1097/ICO.0000000000001292' },
    'external-id-relationship': 'self',
  },
  'subject-container-name': { value: 'F1000' },
  'subject-type': 'journal-article',
  'subject-name': {
    title: {
      value:
        'Peripheral endothelial cell count is a predictor of disease severity in advanced fuchs endothelial corneal dystrophy. Syed ZA, Tran JA, Jurkunas UV. Cornea. 2017 Oct; 36(10):1166-1171',
    },
    subtitle: null,
    'translated-title': null,
  },
  'subject-url': { value: 'http://f1000.com/prime/727825233' },
  'convening-organization': {
    name: 'F1000',
    address: { city: 'London', region: null, country: 'GB' },
    'disambiguated-organization': null,
  },
};

/** Captured live from GET /v3.0/0000-0001-8143-9338/peer-review/28868358. */
const BLIND_PEER_REVIEW_DETAIL = {
  'put-code': 28868358,
  source: {
    'source-orcid': null,
    'source-client-id': {
      uri: 'https://orcid.org/client/0000-0002-7423-0090',
      path: '0000-0002-7423-0090',
      host: 'orcid.org',
    },
    'source-name': { value: 'Elsevier Editorial ' },
    'assertion-origin-orcid': null,
    'assertion-origin-client-id': null,
    'assertion-origin-name': null,
  },
  'reviewer-role': 'reviewer',
  'review-identifiers': {
    'external-id': [
      {
        'external-id-type': 'source-work-id',
        'external-id-value': '49f088ad-f6c8-4091-80d9-69b35a927597',
        'external-id-url': { value: '' },
        'external-id-relationship': 'self',
      },
    ],
  },
  'review-url': null,
  'review-type': 'review',
  'review-completion-date': { year: { value: '2026' }, month: null, day: null },
  'review-group-id': 'issn:0169-409X',
  'subject-external-identifier': null,
  'subject-container-name': null,
  'subject-type': null,
  'subject-name': null,
  'subject-url': null,
  'convening-organization': {
    name: 'Elsevier, Inc.',
    address: { city: 'New York', region: 'NY', country: 'US' },
    'disambiguated-organization': {
      'disambiguated-organization-identifier': '5953',
      'disambiguation-source': 'RINGGOLD',
    },
  },
};

/** Checksum-valid iD whose /person probe fails with HTTP 400 (non-transient). */
const PROBE_FAIL_ID = '0000-0003-0000-0003';
/** Checksum-valid iD whose /person probe aborts mid-flight. */
const PROBE_ABORT_ID = '0009-0000-0000-0009';

const notFoundJson = () =>
  Response.json(
    {
      'response-code': 404,
      'developer-message': '404 Not Found: The resource was not found.',
      'error-code': 9016,
    },
    { status: 404 },
  );

let http: FetchMockHarness;

beforeAll(() => {
  http = createOrcidFetchMock();
  http.route(
    {
      method: 'GET',
      match: `${BASE}/${RESEARCHER_ID}/peer-review/157557`,
      respond: () => Response.json(OPEN_PEER_REVIEW_DETAIL),
    },
    {
      method: 'GET',
      match: `${BASE}/${RESEARCHER_ID}/peer-review/28868358`,
      respond: () => Response.json(BLIND_PEER_REVIEW_DETAIL),
    },
    {
      method: 'GET',
      match: `${BASE}/${RESEARCHER_ID}/peer-review/999999999`,
      respond: notFoundJson,
    },
    {
      method: 'GET',
      match: `${BASE}/${MISSING_ID}/peer-review/12345`,
      respond: notFoundJson,
    },
    {
      method: 'GET',
      match: `${BASE}/${PROBE_FAIL_ID}/peer-review/42`,
      respond: notFoundJson,
    },
    {
      method: 'GET',
      match: `${BASE}/${PROBE_FAIL_ID}/person`,
      respond: () => new Response('', { status: 400 }),
    },
  );
  http.install();
  initOrcidServiceForTests();
});

afterAll(() => {
  http.restore();
});

toolContractSuite(orcidGetAffiliations, {
  success: [
    {
      name: 'returns the default employment and education sections',
      input: { orcid_id: RESEARCHER_ID },
      expected: { affiliationCount: 2, requestedTypes: ['employment', 'education'] },
      assert: (result) => {
        const structured = result.structuredContent as {
          affiliations: {
            type: string;
            role?: string;
            organization?: { disambiguatedId?: string };
            sources: unknown[];
          }[];
        };
        expect(structured.affiliations[0]).toMatchObject({ type: 'employment', role: 'Professor' });
        expect(structured.affiliations[0]?.organization?.disambiguatedId).toBe(
          'https://ror.org/01an7q238',
        );
        expect(structured.affiliations[0]?.sources).toEqual([
          { name: 'UC Berkeley Research Information System', selfAsserted: false },
        ]);
        // Sparse upstream education entry: organization name only, no invented dates or source.
        expect(structured.affiliations[1]).toEqual({
          type: 'education',
          organization: { name: 'Harvard Medical School' },
          externalIds: [],
          sources: [],
        });
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain('  Sources: UC Berkeley Research Information System\n');
      },
    },
    {
      name: 'expands the all selector across every section',
      input: { orcid_id: RESEARCHER_ID, types: ['all'] },
      expected: { affiliationCount: 2, requestedTypes: ['all'] },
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

toolContractSuite(orcidGetFunding, {
  success: [
    {
      name: 'returns one funding item per group, with the periods of its versions',
      input: { orcid_id: RESEARCHER_ID },
      expected: { fundingCount: 1 },
      assert: (result) => {
        const structured = result.structuredContent as {
          funding: {
            title?: string;
            grantNumbers: string[];
            funder?: { name?: string };
            periods?: { startDate?: string; endDate?: string }[];
          }[];
        };
        expect(structured.funding).toHaveLength(1);
        expect(structured.funding[0]?.title).toBe('Genome Editing Program');
        expect(structured.funding[0]?.grantNumbers).toEqual(['R01GM000000']);
        expect((structured.funding[0] as { externalIds?: unknown }).externalIds).toEqual([
          { type: 'grant_number', value: 'R01GM000000' },
        ]);
        expect(structured.funding[0]?.funder?.name).toBe('National Institutes of Health');
        expect(structured.funding[0]?.periods).toEqual([
          { startDate: '2015', endDate: '2020' },
          { startDate: '2020', endDate: '2025' },
        ]);
        expect((structured.funding[0] as { sources?: unknown }).sources).toEqual([
          { name: 'Jennifer Doudna', selfAsserted: true },
          { name: 'DimensionsWizard', assertionOriginName: 'Jennifer Doudna', selfAsserted: true },
        ]);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain('**Periods:** 2015 – 2020; 2020 – 2025');
        expect(text).toContain(
          '**Sources:** Jennifer Doudna (self-asserted); Jennifer Doudna via DimensionsWizard (self-asserted)',
        );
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

toolContractSuite(orcidGetPeerReviews, {
  success: [
    {
      name: 'returns a past-end page with its total and clamp and past-end notices on both surfaces',
      input: { orcid_id: RESEARCHER_ID, offset: 100, limit: 10000 },
      expected: { reviewCount: 0, totalCount: 1, offset: 100, truncated: false, peerReviews: [] },
      assert: (result) => {
        expect(result.structuredContent).not.toHaveProperty('nextOffset');
        const notice =
          'Requested limit 10000; effective cap 1000 reviews. Offset 100 exceeds totalCount (1). Reduce offset to page through the reviews.';
        expect(result.structuredContent).toHaveProperty('notice', notice);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain(`> ${notice}`);
        expect(text).toContain('**Total Reviews:** 1');
      },
    },
    {
      name: 'returns reviews with the ISSN of their journal group',
      input: { orcid_id: RESEARCHER_ID },
      expected: { view: 'summary', reviewCount: 1 },
      assert: (result) => {
        const structured = result.structuredContent as {
          peerReviews: {
            groupId?: string;
            groupIssn?: string;
            reviewerRole?: string;
            externalIds: unknown[];
          }[];
        };
        expect(structured.peerReviews[0]).toMatchObject({
          groupId: 'issn:1476-4687',
          groupIssn: '1476-4687',
          reviewerRole: 'reviewer',
          externalIds: [],
        });
        expect((structured.peerReviews[0] as { sources?: unknown }).sources).toEqual([
          { name: 'Web of Science Researcher Profile Sync', selfAsserted: false },
        ]);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain('**View:** summary');
        expect(text).toContain('### Journal ISSN 1476-4687\n**Convening organization:** Nature');
        expect(text).toContain('**Group ID:** issn:1476-4687');
        expect(text).toContain('**Sources:** Web of Science Researcher Profile Sync');
      },
    },
    {
      name: 'returns open-evaluation detail with all five subject fields and ignores offset/limit (#98)',
      input: { orcid_id: RESEARCHER_ID, put_code: 157557, limit: 5000, offset: 100 },
      expected: {
        view: 'detail',
        reviewCount: 1,
        totalCount: 1,
        offset: 0,
        truncated: false,
      },
      assert: (result) => {
        expect(result.structuredContent).not.toHaveProperty('nextOffset');
        expect(result.structuredContent).not.toHaveProperty('notice');
        const [detail] = (result.structuredContent as { peerReviews: Record<string, unknown>[] })
          .peerReviews;
        expect(detail).toMatchObject({
          putCode: 157557,
          completionDate: '2017-11-03',
          groupId: 'orcid-generated:F1000Prime-Recommendations',
          subjectType: 'journal-article',
          subjectContainerName: 'F1000',
          subjectExternalId: {
            type: 'doi',
            value: '10.1097/ICO.0000000000001292',
            url: 'http://dx.doi.org/10.1097/ICO.0000000000001292',
            relationship: 'self',
          },
          subjectUrl: 'http://f1000.com/prime/727825233',
        });
        expect(detail?.subjectName).toContain('Peripheral endothelial cell count');
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain('**View:** detail');
        expect(text).toContain('**Put-code:** 157557');
        expect(text).toContain('**Group ID:** orcid-generated:F1000Prime-Recommendations');
        expect(text).toContain('**Subject ID:** doi:10.1097/ICO.0000000000001292');
        expect(text).toContain('**Subject URL:** http://f1000.com/prime/727825233');
      },
    },
    {
      name: 'returns blind-review detail without subject fields and omits empty external-id-url (#98)',
      input: { orcid_id: RESEARCHER_ID, put_code: 28868358 },
      expected: { view: 'detail', reviewCount: 1, totalCount: 1, offset: 0, truncated: false },
      assert: (result) => {
        const [detail] = (result.structuredContent as { peerReviews: Record<string, unknown>[] })
          .peerReviews;
        expect(detail).toMatchObject({
          putCode: 28868358,
          completionDate: '2026',
          groupId: 'issn:0169-409X',
          groupIssn: '0169-409X',
          externalIds: [
            {
              type: 'source-work-id',
              value: '49f088ad-f6c8-4091-80d9-69b35a927597',
              relationship: 'self',
            },
          ],
        });
        expect(detail).not.toHaveProperty('subjectName');
        expect(detail).not.toHaveProperty('subjectType');
        expect(detail).not.toHaveProperty('subjectContainerName');
        expect(detail).not.toHaveProperty('subjectExternalId');
        expect(detail).not.toHaveProperty('subjectUrl');
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).not.toContain('**Subject');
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
    {
      name: 'reports profile_not_found when detail 404s for an unknown ORCID iD (#98)',
      input: { orcid_id: MISSING_ID, put_code: 12345 },
      code: JsonRpcErrorCode.NotFound,
      reason: 'profile_not_found',
    },
    {
      name: 'reports peer_review_not_found when detail 404s for an absent put-code on a known iD (#98)',
      input: { orcid_id: RESEARCHER_ID, put_code: 999999999 },
      code: JsonRpcErrorCode.NotFound,
      reason: 'peer_review_not_found',
    },
  ],
});

describe('orcid_get_peer_reviews detail 404 probe edge cases (#98)', () => {
  it('keeps peer_review_not_found with unconfirmed-existence disclosure when /person fails', async () => {
    const result = await runToolContract(orcidGetPeerReviews, {
      orcid_id: PROBE_FAIL_ID,
      put_code: 42,
    });
    const message = `Peer review 42 was not found. Whether ORCID iD ${PROBE_FAIL_ID} exists could not be confirmed, so this not-found answer is unconfirmed; call again before relying on this answer.`;
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.NotFound,
        message,
        data: { reason: 'peer_review_not_found' },
      },
    });
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain(message);
  });

  it('rethrows caller cancellation that lands during the peer-review /person probe', async () => {
    const controller = new AbortController();
    http.route(
      {
        method: 'GET',
        match: `${BASE}/${PROBE_ABORT_ID}/peer-review/42`,
        respond: notFoundJson,
      },
      {
        method: 'GET',
        match: `${BASE}/${PROBE_ABORT_ID}/person`,
        respond: (request) => {
          controller.abort();
          request.signal.throwIfAborted();
          return Response.json({ name: null });
        },
      },
    );
    const ctx = createMockContext({
      errors: orcidGetPeerReviews.errors,
      signal: controller.signal,
    });
    const input = orcidGetPeerReviews.input.parse({ orcid_id: PROBE_ABORT_ID, put_code: 42 });
    await expect(orcidGetPeerReviews.handler(input, ctx)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

toolContractSuite(orcidGetResearchResources, {
  success: [
    {
      name: 'returns hosted research resources',
      input: { orcid_id: RESEARCHER_ID },
      expected: { resourceCount: 1 },
      assert: (result) => {
        const structured = result.structuredContent as {
          resources: { putCode: number; title?: string; hostOrganization?: { name?: string } }[];
        };
        expect(structured.resources[0]).toMatchObject({
          putCode: 7001,
          title: 'ACCESS compute allocation',
        });
        expect(structured.resources[0]?.hostOrganization?.name).toBe(
          'Pittsburgh Supercomputing Center',
        );
        expect((structured.resources[0] as { sources?: unknown }).sources).toEqual([
          { name: 'ACCESS', selfAsserted: false },
        ]);
      },
    },
  ],
  errors: [
    {
      // /research-resources answers 200 with an empty group for an unknown iD, so the
      // handler confirms the record through /person before reporting the contract reason.
      name: 'reports an ORCID iD with no registered researcher',
      input: { orcid_id: MISSING_ID },
      code: JsonRpcErrorCode.NotFound,
      reason: 'profile_not_found',
    },
  ],
});
