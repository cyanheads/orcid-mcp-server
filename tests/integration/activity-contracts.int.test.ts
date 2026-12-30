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

/** `YYYY-MM` or `YYYY-MM-DD` as ORCID publishes a date. */
const orcidDate = (date: string) => {
  const [year, month, day] = date.split('-');
  return { year: { value: year }, month: { value: month }, day: day ? { value: day } : null };
};

/** One funding deposit as `/fundings` lists it, reduced to the fields under test and titled by its code. */
const fundingDeposit = (
  putCode: number,
  grantNumber: string | undefined,
  source: object,
  start?: string,
  end?: string,
) => ({
  'put-code': putCode,
  title: { title: { value: `Award ${putCode}` } },
  type: 'grant',
  'external-ids': {
    'external-id': grantNumber
      ? [
          {
            'external-id-type': 'grant_number',
            'external-id-value': grantNumber,
            'external-id-url': null,
            'external-id-relationship': 'self',
          },
        ]
      : [],
  },
  'start-date': start ? orcidDate(start) : null,
  'end-date': end ? orcidDate(end) : null,
  source,
});

/** iD whose record holds one award deposited three times, for three award periods. */
const RENEWED_AWARD_ID = '0000-0002-3489-8176';
const DAVID_POTTER = {
  'source-orcid': { path: RENEWED_AWARD_ID },
  'source-name': { value: 'David Potter' },
};
/**
 * Two of the 22 groups GET /v3.0/0000-0002-3489-8176/fundings lists. The three deposits tie on
 * `display-index`, and ORCID reorders such ties between responses; this is one order it served,
 * with neither the lowest put-code nor the earliest period first.
 */
const RENEWED_AWARD_FUNDINGS = {
  group: [
    { 'funding-summary': [fundingDeposit(285499, 'AA02371 NIAAA', DAVID_POTTER, '1976-10')] },
    {
      'funding-summary': [
        fundingDeposit(285523, 'EY06338 NEI', DAVID_POTTER, '1994-08', '1998-07'),
        fundingDeposit(285511, 'EY06338 NEI', DAVID_POTTER, '1985-01'),
        fundingDeposit(285513, 'EY06338 NEI', DAVID_POTTER, '1991-08', '1994-07'),
      ],
    },
  ],
};

/** iD whose record lists the same awards under the full and the core NIH project number. */
const NIH_AWARDS_ID = '0000-0003-4028-424X';
const PAUL_HAMILTON = {
  'source-orcid': { path: NIH_AWARDS_ID },
  'source-name': { value: 'Paul Hamilton' },
};
const DIMENSIONS_WIZARD = {
  'source-client-id': { path: '0000-0003-2174-0924' },
  'source-name': { value: 'DimensionsWizard' },
  'assertion-origin-orcid': { path: NIH_AWARDS_ID },
  'assertion-origin-name': { value: 'Paul Hamilton' },
};
/** Four of the 24 groups GET /v3.0/0000-0003-4028-424X/fundings lists. */
const NIH_AWARDS_FUNDINGS = {
  group: [
    {
      'funding-summary': [fundingDeposit(730743, undefined, PAUL_HAMILTON, '2019-09', '2022-08')],
    },
    {
      'funding-summary': [
        fundingDeposit(217039, '1R43DK077393-01', DIMENSIONS_WIZARD, '2006-09-30', '2008-09-29'),
        fundingDeposit(191954, '1R43DK077393-01', DIMENSIONS_WIZARD, '2006-09-30', '2008-09-29'),
      ],
    },
    {
      'funding-summary': [
        fundingDeposit(217042, '1559771', DIMENSIONS_WIZARD, '2015-09-15', '2016-05-31'),
        fundingDeposit(191955, '1559771', DIMENSIONS_WIZARD, '2015-09-15', '2016-05-31'),
      ],
    },
    {
      'funding-summary': [
        fundingDeposit(730715, 'R43DK077393', DIMENSIONS_WIZARD, '2006-09-30', '2008-09-29'),
      ],
    },
  ],
};

/** Checksum-valid iD whose /person probe fails with HTTP 400 (non-transient). */
const PROBE_FAIL_ID = '0000-0003-0000-0003';
/** Checksum-valid iD whose /person probe aborts mid-flight. */
const PROBE_ABORT_ID = '0009-0000-0000-0009';

/** Live researcher whose Nature reviews split across electronic (`1476-4687`) and print (`0028-0836`) ISSNs. */
const NATURE_PAIR_ID = '0000-0001-8211-9715';
/** Captured live from GET /v3.0/0000-0001-8211-9715/peer-reviews. */
const NATURE_PAIR_PEER_REVIEWS = {
  group: [
    {
      'external-ids': {
        'external-id': [
          { 'external-id-type': 'peer-review', 'external-id-value': 'issn:1476-4687' },
        ],
      },
      'peer-review-group': [
        {
          'peer-review-summary': [
            {
              'put-code': 27595551,
              'reviewer-role': 'reviewer',
              'review-type': 'review',
              'completion-date': { year: { value: '2026' }, month: null, day: null },
              'review-group-id': 'issn:1476-4687',
              'convening-organization': {
                name: 'SpringerNature',
                address: { city: 'London', region: 'England', country: 'GB' },
              },
              'external-ids': {
                'external-id': [
                  {
                    'external-id-type': 'source-work-id',
                    'external-id-value': '229057c19f3a80810ce720cdfb65c97e',
                    'external-id-url': { value: '' },
                    'external-id-relationship': 'self',
                  },
                ],
              },
              source: { 'source-name': { value: 'Nature Publishing Group' } },
            },
          ],
        },
      ],
    },
    {
      'external-ids': {
        'external-id': [
          { 'external-id-type': 'peer-review', 'external-id-value': 'issn:0028-0836' },
        ],
      },
      'peer-review-group': [
        {
          'peer-review-summary': [
            {
              'put-code': 28503746,
              'reviewer-role': 'reviewer',
              'review-type': 'review',
              'completion-date': { year: { value: '2026' }, month: null, day: null },
              'review-group-id': 'issn:0028-0836',
              'convening-organization': {
                name: 'Clarivate PLC',
                address: { city: 'London', region: null, country: 'GB' },
              },
              'external-ids': {
                'external-id': [
                  {
                    'external-id-type': 'other-id',
                    'external-id-value': 'N3pG4jAC',
                    'external-id-url': {
                      value: 'https://publons.com/wos-op/review/author/N3pG4jAC/',
                    },
                    'external-id-relationship': 'self',
                  },
                ],
              },
              'review-url': { value: 'https://publons.com/wos-op/review/author/N3pG4jAC/' },
              source: { 'source-name': { value: 'Web of Science Researcher Profiles' } },
            },
          ],
        },
      ],
    },
  ],
};

/** Live researcher carrying both ISSN groups (including `2214-109X`) and `fundref:` non-ISSN groups. */
const MIXED_PEER_REVIEWS_ID = '0000-0003-0637-599X';
/** Representative subset of live groups from GET /v3.0/0000-0003-0637-599X/peer-reviews plus F1000 non-ISSN. */
const MIXED_PEER_REVIEWS = {
  group: [
    {
      'external-ids': {
        'external-id': [
          { 'external-id-type': 'peer-review', 'external-id-value': 'issn:2214-109X' },
        ],
      },
      'peer-review-group': [
        {
          'peer-review-summary': [
            {
              'put-code': 29540662,
              'reviewer-role': 'reviewer',
              'review-type': 'review',
              'completion-date': { year: { value: '2026' }, month: null, day: null },
              'review-group-id': 'issn:2214-109X',
              'convening-organization': {
                name: 'Elsevier, Inc.',
                address: { city: 'New York', region: 'NY', country: 'US' },
              },
              source: { 'source-name': { value: 'Elsevier Editorial ' } },
            },
          ],
        },
        {
          'peer-review-summary': [
            {
              'put-code': 20385937,
              'reviewer-role': 'reviewer',
              'review-type': 'review',
              'completion-date': { year: { value: '2024' }, month: null, day: null },
              'review-group-id': 'issn:2214-109X',
              'convening-organization': {
                name: 'Elsevier, Inc.',
                address: { city: 'New York', region: 'NY', country: 'US' },
              },
              source: { 'source-name': { value: 'Elsevier Editorial ' } },
            },
          ],
        },
      ],
    },
    {
      'external-ids': {
        'external-id': [
          { 'external-id-type': 'peer-review', 'external-id-value': 'fundref:10.13039/100010269' },
        ],
      },
      'peer-review-group': [
        {
          'peer-review-summary': [
            {
              'put-code': 27808975,
              'reviewer-role': 'reviewer',
              'review-type': 'review',
              'completion-date': { year: { value: '2026' }, month: null, day: null },
              'review-group-id': 'fundref:10.13039/100010269',
              'convening-organization': {
                name: 'Wellcome Trust',
                address: { city: 'London', region: null, country: 'GB' },
              },
              source: { 'source-name': { value: 'Wellcome Funding' } },
            },
          ],
        },
      ],
    },
    {
      'external-ids': {
        'external-id': [
          {
            'external-id-type': 'peer-review',
            'external-id-value': 'orcid-generated:F1000Prime-Recommendations',
          },
        ],
      },
      'peer-review-group': [
        {
          'peer-review-summary': [
            {
              'put-code': 157557,
              'reviewer-role': 'reviewer',
              'review-type': 'evaluation',
              'completion-date': {
                year: { value: '2017' },
                month: { value: '11' },
                day: { value: '03' },
              },
              'review-group-id': 'orcid-generated:F1000Prime-Recommendations',
              'convening-organization': {
                name: 'F1000',
                address: { city: 'London', region: null, country: 'GB' },
              },
              source: { 'source-name': { value: 'F1000' } },
            },
          ],
        },
      ],
    },
    {
      'external-ids': {
        'external-id': [
          { 'external-id-type': 'peer-review', 'external-id-value': 'issn:1476-4687' },
        ],
      },
      'peer-review-group': [
        {
          'peer-review-summary': [
            {
              'put-code': 28562529,
              'reviewer-role': 'reviewer',
              'review-type': 'review',
              'completion-date': { year: { value: '2026' }, month: null, day: null },
              'review-group-id': 'issn:1476-4687',
              'convening-organization': {
                name: 'SpringerNature',
                address: { city: 'London', region: 'England', country: 'GB' },
              },
              source: { 'source-name': { value: 'Nature Publishing Group' } },
            },
          ],
        },
      ],
    },
  ],
};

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
    {
      method: 'GET',
      match: `${BASE}/${RENEWED_AWARD_ID}/fundings`,
      respond: () => Response.json(RENEWED_AWARD_FUNDINGS),
    },
    {
      method: 'GET',
      match: `${BASE}/${NIH_AWARDS_ID}/fundings`,
      respond: () => Response.json(NIH_AWARDS_FUNDINGS),
    },
    {
      method: 'GET',
      match: `${BASE}/${NATURE_PAIR_ID}/peer-reviews`,
      respond: () => Response.json(NATURE_PAIR_PEER_REVIEWS),
    },
    {
      method: 'GET',
      match: `${BASE}/${MIXED_PEER_REVIEWS_ID}/peer-reviews`,
      respond: () => Response.json(MIXED_PEER_REVIEWS),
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
    {
      name: 'lists every deposit of a renewed award with its own put-code and dates (#112)',
      input: { orcid_id: RENEWED_AWARD_ID },
      expected: { view: 'summary', fundingCount: 2, totalCount: 2 },
      assert: (result) => {
        const source = { name: 'David Potter', selfAsserted: true };
        const { funding } = result.structuredContent as { funding: Record<string, unknown>[] };
        expect(funding[0]).toMatchObject({ putCode: 285499 });
        expect(funding[0]).not.toHaveProperty('deposits');
        expect(funding[1]).toMatchObject({
          putCode: 285511,
          title: 'Award 285511',
          startDate: '1985-01',
          periods: [
            { startDate: '1985-01' },
            { startDate: '1991-08', endDate: '1994-07' },
            { startDate: '1994-08', endDate: '1998-07' },
          ],
          sources: [source],
        });
        expect(funding[1]).not.toHaveProperty('endDate');
        expect(funding[1]?.deposits).toStrictEqual([
          { putCode: 285511, source, startDate: '1985-01' },
          { putCode: 285513, source, startDate: '1991-08', endDate: '1994-07' },
          { putCode: 285523, source, startDate: '1994-08', endDate: '1998-07' },
        ]);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain(
          '**Periods:** Start: 1985-01; 1991-08 – 1994-07; 1994-08 – 1998-07\n',
        );
        expect(text.match(/^\*\*Deposits:\*\*.*$/gm)).toEqual([
          '**Deposits:** 285511 (Start: 1985-01) from David Potter (self-asserted); 285513 (1991-08 – 1994-07) from David Potter (self-asserted); 285523 (1994-08 – 1998-07) from David Potter (self-asserted)',
        ]);
      },
    },
    {
      name: 'returns only the award a full grant number matches, deposits included (#112, #114)',
      input: { orcid_id: NIH_AWARDS_ID, grant_number: '1r43dk077393' },
      expected: { view: 'summary', fundingCount: 1, totalCount: 4 },
      assert: (result) => {
        expect(result.structuredContent).not.toHaveProperty('notice');
        const { funding } = result.structuredContent as { funding: Record<string, unknown>[] };
        const source = {
          name: 'DimensionsWizard',
          assertionOriginName: 'Paul Hamilton',
          selfAsserted: true,
        };
        const dates = { startDate: '2006-09-30', endDate: '2008-09-29' };
        expect(funding).toHaveLength(1);
        expect(funding[0]?.deposits).toStrictEqual([
          { putCode: 191954, source, ...dates },
          { putCode: 217039, source, ...dates },
        ]);
        expect(funding[0]).not.toHaveProperty('periods');
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain(
          '**Total Funding Records:** 4\n**Matched Funding Records:** 1\n**Returned:** 1 (offset 0)\n**Truncated:** No\n',
        );
        expect(text).toContain(
          '**Deposits:** 191954 (2006-09-30 – 2008-09-29) from Paul Hamilton via DimensionsWizard (self-asserted); 217039 (2006-09-30 – 2008-09-29) from Paul Hamilton via DimensionsWizard (self-asserted)\n',
        );
        expect(text).not.toContain('**Periods:**');
        expect(text).not.toContain('730715');
      },
    },
    {
      name: 'does not match a whole part inside a longer one (#114)',
      input: { orcid_id: NIH_AWARDS_ID, grant_number: 'R43DK077393' },
      expected: { fundingCount: 1, totalCount: 4 },
      assert: (result) =>
        expect(result.structuredContent).toMatchObject({ funding: [{ putCode: 730715 }] }),
    },
    {
      name: 'returns no award and says so when no grant number matches (#114)',
      input: { orcid_id: NIH_AWARDS_ID, grant_number: '1R99XX000000' },
      expected: { fundingCount: 0, totalCount: 4, funding: [] },
      assert: (result) => {
        const notice =
          'No funding group on this record lists a grant number matching "1R99XX000000" (totalCount 4). An award can be deposited without its number, so omit grant_number and page through every group before ruling it out.';
        expect(result.structuredContent).toHaveProperty('notice', notice);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain(
          '**Total Funding Records:** 4\n**Matched Funding Records:** 0\n**Returned:** 0 (offset 0)\n**Truncated:** No',
        );
        expect(text).toContain(`\n\n> ${notice}`);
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
      name: 'reports a filter value no grant number can match (#114)',
      input: { orcid_id: NIH_AWARDS_ID, grant_number: '...' },
      code: JsonRpcErrorCode.InvalidParams,
      reason: 'unsearchable_value',
    },
  ],
});

toolContractSuite(orcidGetPeerReviews, {
  success: [
    {
      name: 'returns a past-end page with its total and clamp and past-end notices on both surfaces',
      input: { orcid_id: RESEARCHER_ID, offset: 100, limit: 10000 },
      expected: {
        reviewCount: 0,
        totalCount: 1,
        matchedCount: 1,
        offset: 100,
        truncated: false,
        peerReviews: [],
      },
      assert: (result) => {
        expect(result.structuredContent).not.toHaveProperty('nextOffset');
        const notice =
          'Requested limit 10000; effective cap 1000 reviews. Offset 100 exceeds matchedCount (1). Reduce offset to page through the reviews.';
        expect(result.structuredContent).toHaveProperty('notice', notice);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain(`> ${notice}`);
        expect(text).toContain('**Total Reviews:** 1\n**Matched Reviews:** 1\n');
      },
    },
    {
      name: 'returns reviews with the ISSN of their journal group',
      input: { orcid_id: RESEARCHER_ID },
      expected: { view: 'summary', reviewCount: 1, totalCount: 1, matchedCount: 1 },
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
        expect(text).toContain('**Total Reviews:** 1\n**Matched Reviews:** 1\n');
        expect(text).toContain('### Journal ISSN 1476-4687\n**Convening organization:** Nature');
        expect(text).toContain('**Group ID:** issn:1476-4687');
        expect(text).toContain('**Sources:** Web of Science Researcher Profile Sync');
      },
    },
    {
      name: 'matches print and electronic Nature ISSNs across groups in upstream order (#159)',
      input: { orcid_id: NATURE_PAIR_ID, issns: ['0028-0836', '1476-4687'] },
      expected: {
        view: 'summary',
        reviewCount: 2,
        totalCount: 2,
        matchedCount: 2,
        truncated: false,
      },
      assert: (result) => {
        const { peerReviews } = result.structuredContent as {
          peerReviews: { putCode: number; groupIssn?: string }[];
        };
        expect(peerReviews.map((r) => [r.putCode, r.groupIssn])).toEqual([
          [27595551, '1476-4687'],
          [28503746, '0028-0836'],
        ]);
        expect(result.structuredContent).not.toHaveProperty('notice');
      },
    },
    {
      name: 'filters lowercase x check digit against uppercase groupIssn and drops non-ISSN groups (#159)',
      input: { orcid_id: MIXED_PEER_REVIEWS_ID, issns: ['2214-109x'], limit: 1, offset: 0 },
      expected: {
        view: 'summary',
        reviewCount: 1,
        totalCount: 5,
        matchedCount: 2,
        offset: 0,
        nextOffset: 1,
        truncated: true,
      },
      assert: (result) => {
        const { peerReviews } = result.structuredContent as {
          peerReviews: { putCode: number; groupIssn?: string }[];
        };
        expect(peerReviews).toEqual([
          expect.objectContaining({ putCode: 29540662, groupIssn: '2214-109X' }),
        ]);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain('**Total Reviews:** 5\n**Matched Reviews:** 2\n');
        expect(text).not.toContain('Wellcome Trust');
        expect(text).not.toContain('F1000');
      },
    },
    {
      name: 'returns zero-match notice naming deduplicated canonical ISSNs and totalCount (#159)',
      input: {
        orcid_id: MIXED_PEER_REVIEWS_ID,
        issns: ['00280836', 'ISSN:0028-0836', '0036-8075'],
      },
      expected: {
        view: 'summary',
        reviewCount: 0,
        totalCount: 5,
        matchedCount: 0,
        offset: 0,
        truncated: false,
        peerReviews: [],
      },
      assert: (result) => {
        const notice =
          'No peer review on this record matches ISSNs 0028-0836, 0036-8075 (totalCount 5). Non-ISSN groups (orcid-generated, fundref, publons, ringgold) carry no groupIssn; omit issns to page through every review.';
        expect(result.structuredContent).toHaveProperty('notice', notice);
        const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        expect(text).toContain('**Total Reviews:** 5\n**Matched Reviews:** 0\n');
        expect(text).toContain(`> ${notice}`);
      },
    },
    {
      name: 'returns open-evaluation detail with all five subject fields and ignores offset/limit/issns (#98, #159)',
      input: {
        orcid_id: RESEARCHER_ID,
        put_code: 157557,
        issns: ['1476-4687'],
        limit: 5000,
        offset: 100,
      },
      expected: {
        view: 'detail',
        reviewCount: 1,
        totalCount: 1,
        matchedCount: 1,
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
        expect(text).toContain('**Total Reviews:** 1\n**Matched Reviews:** 1\n');
        expect(text).toContain('**Put-code:** 157557');
        expect(text).toContain('**Group ID:** orcid-generated:F1000Prime-Recommendations');
        expect(text).toContain('**Subject ID:** doi:10.1097/ICO.0000000000001292');
        expect(text).toContain('**Subject URL:** http://f1000.com/prime/727825233');
      },
    },
    {
      name: 'returns blind-review detail without subject fields and omits empty external-id-url (#98)',
      input: { orcid_id: RESEARCHER_ID, put_code: 28868358 },
      expected: {
        view: 'detail',
        reviewCount: 1,
        totalCount: 1,
        matchedCount: 1,
        offset: 0,
        truncated: false,
      },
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

describe('orcid_get_peer_reviews multi-group paging characterization (#159)', () => {
  it('preserves year-only and full dates across review groups before paging', async () => {
    const result = await runToolContract(orcidGetPeerReviews, {
      orcid_id: MIXED_PEER_REVIEWS_ID,
      issns: [],
      offset: 2,
      limit: 2,
    });
    expect(result.structuredContent).toMatchObject({
      totalCount: 5,
      matchedCount: 5,
      nextOffset: 4,
      peerReviews: [
        { groupId: 'fundref:10.13039/100010269', completionDate: '2026' },
        { groupId: 'orcid-generated:F1000Prime-Recommendations', completionDate: '2017-11-03' },
      ],
    });
  });

  it('pages unfiltered ISSN and non-ISSN groups in upstream order across offset/limit slices', async () => {
    const before = http.calls.length;
    const first = await runToolContract(orcidGetPeerReviews, {
      orcid_id: MIXED_PEER_REVIEWS_ID,
      limit: 2,
      offset: 0,
    });
    expect(first.isError).toBeFalsy();
    const p1 = first.structuredContent as {
      totalCount: number;
      matchedCount: number;
      reviewCount: number;
      nextOffset?: number;
      truncated: boolean;
      peerReviews: { putCode?: number; groupId?: string; groupIssn?: string }[];
    };
    expect(p1).toMatchObject({
      totalCount: 5,
      matchedCount: 5,
      reviewCount: 2,
      nextOffset: 2,
      truncated: true,
    });
    expect(p1.peerReviews.map((r) => [r.putCode, r.groupIssn])).toEqual([
      [29540662, '2214-109X'],
      [20385937, '2214-109X'],
    ]);
    expect(http.calls.slice(before)).toHaveLength(1);

    const second = await runToolContract(orcidGetPeerReviews, {
      orcid_id: MIXED_PEER_REVIEWS_ID,
      limit: 2,
      offset: p1.nextOffset,
    });
    expect(second.isError).toBeFalsy();
    const p2 = second.structuredContent as typeof p1;
    expect(p2).toMatchObject({
      totalCount: 5,
      matchedCount: 5,
      reviewCount: 2,
      nextOffset: 4,
      truncated: true,
    });
    expect(p2.peerReviews.map((r) => [r.putCode, r.groupId, r.groupIssn])).toEqual([
      [27808975, 'fundref:10.13039/100010269', undefined],
      [157557, 'orcid-generated:F1000Prime-Recommendations', undefined],
    ]);

    const last = await runToolContract(orcidGetPeerReviews, {
      orcid_id: MIXED_PEER_REVIEWS_ID,
      limit: 2,
      offset: p2.nextOffset,
    });
    expect(last.isError).toBeFalsy();
    const p3 = last.structuredContent as typeof p1;
    expect(p3).toMatchObject({
      totalCount: 5,
      matchedCount: 5,
      reviewCount: 1,
      truncated: false,
    });
    expect(p3).not.toHaveProperty('nextOffset');
    expect(p3.peerReviews.map((r) => [r.putCode, r.groupIssn])).toEqual([[28562529, '1476-4687']]);
  });

  it('rejects invalid issns before making any upstream HTTP request', async () => {
    const before = http.calls.length;
    const result = await runToolContract(orcidGetPeerReviews, {
      orcid_id: MIXED_PEER_REVIEWS_ID,
      issns: ['1476-4688'],
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams },
    });
    expect(http.calls.slice(before)).toHaveLength(0);
  });

  it('aggregates nested groups before paging combined year and ISSN matches (#174)', async () => {
    const before = http.calls.length;
    const args = {
      orcid_id: MIXED_PEER_REVIEWS_ID,
      year_from: 2026,
      year_to: 2026,
      issns: ['2214-109x', '14764687'],
      include_group_counts: true,
      limit: 1,
    };
    for (const [offset, putCode] of [29540662, 28562529].entries()) {
      const page = await runToolContract(orcidGetPeerReviews, { ...args, offset });
      expect(page.structuredContent).toMatchObject({
        totalCount: 5,
        matchedCount: 2,
        reviewCount: 1,
        groupCount: 2,
        truncated: offset === 0,
        peerReviews: [{ putCode }],
        yearCounts: [{ year: 2026, count: 2 }],
        groupCounts: [
          { groupId: 'issn:1476-4687', groupIssn: '1476-4687', count: 1, latestYear: 2026 },
          { groupId: 'issn:2214-109X', groupIssn: '2214-109X', count: 1, latestYear: 2026 },
        ],
      });
      if (offset === 0) expect(page.structuredContent).toHaveProperty('nextOffset', 1);
      else expect(page.structuredContent).not.toHaveProperty('nextOffset');
      expect(page.content).toMatchObject([
        { text: expect.stringContaining('**By Year:** 2026 2') },
      ]);
    }
    expect(http.calls.slice(before)).toHaveLength(2);
  });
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
