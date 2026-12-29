/**
 * @fileoverview A DOI deposited with escaped punctuation — character references (`&lt;`, or
 * `&amp;lt;` when escaped twice) or percent escapes (`%3C`) — comes back decoded from every tool
 * and resource that returns external identifiers, on both result surfaces, through the real
 * service and normalizers against a faked upstream (#121). Identifiers of other types and every
 * identifier URL stay as deposited.
 * @module tests/integration/doi-escapes.int.test
 */

import {
  createFetchMock,
  createMockContext,
  type FetchMockHarness,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getServerConfig } from '@/config/server-config.js';
import { researcherWorksResource } from '@/mcp-server/resources/definitions/researcher-works.resource.js';
import { orcidGetAffiliations } from '@/mcp-server/tools/definitions/get-affiliations.tool.js';
import { orcidGetFunding } from '@/mcp-server/tools/definitions/get-funding.tool.js';
import { orcidGetPeerReviews } from '@/mcp-server/tools/definitions/get-peer-reviews.tool.js';
import { orcidGetResearchResources } from '@/mcp-server/tools/definitions/get-research-resources.tool.js';
import { orcidGetWorkDetail } from '@/mcp-server/tools/definitions/get-work-detail.tool.js';
import { orcidGetWorks } from '@/mcp-server/tools/definitions/get-works.tool.js';
import { initOrcidServiceForTests } from './orcid-api-fixtures.js';

const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');

/** Constructed, checksum-valid. */
const ID = '0000-0003-1210-1215';

const SICI = '10.1002/(SICI)1097-4644(20000201)76:2<194::AID-JCB4>3.0.CO;2-U';
/** Escaped once, as 0000-0001-5833-5813's Scopus deposit holds it. */
const ESCAPED = '10.1002/(SICI)1097-4644(20000201)76:2&lt;194::AID-JCB4&gt;3.0.CO;2-U';
/** Escaped twice, as 0000-0002-9112-1101 holds a DOI. */
const ESCAPED_TWICE =
  '10.1002/(SICI)1097-4644(20000201)76:2&amp;lt;194::AID-JCB4&amp;gt;3.0.CO;2-U';
/** Percent-encoded, as 0000-0002-6059-7182 holds a DOI. */
const PERCENT = '10.1002/(SICI)1097-4644(20000201)76:2%3C194::AID-JCB4%3E3.0.CO;2-U';

const DEPOSITED_URL = 'https://doi.org/10.1002/(SICI)1097-4644(20000201)76:2%3C194';
const OTHER_VALUE = 'a&lt;b%3Cc';

const doiId = (value: string) => ({
  'external-id-type': 'doi',
  'external-id-value': value,
  'external-id-url': { value: DEPOSITED_URL },
  'external-id-relationship': 'self',
});

/** A DOI in `value`'s spelling beside an identifier of another type carrying the same escapes. */
const ids = (value: string) => ({
  'external-id': [
    doiId(value),
    {
      'external-id-type': 'source-work-id',
      'external-id-value': OTHER_VALUE,
      'external-id-relationship': 'self',
    },
  ],
});

const title = (value: string) => ({ title: { value } });
const funding = {
  'put-code': 2,
  title: title('Funded project'),
  type: 'grant',
  organization: { name: 'Funder' },
  'external-ids': ids(PERCENT),
};
const proposal = (value: string) => ({
  title: title('Allocation'),
  hosts: { organization: [{ name: 'Host' }] },
  'external-ids': ids(value),
});

const UPSTREAM: Record<string, unknown> = {
  works: {
    group: [
      {
        'external-ids': ids(ESCAPED),
        'work-summary': [
          {
            'put-code': 1,
            title: title('Work'),
            type: 'journal-article',
            'external-ids': ids(ESCAPED),
          },
        ],
      },
      {
        'external-ids': {
          'external-id': [
            {
              'external-id-type': 'doi',
              'external-id-value': '10.1371/journal.ppat.1004429.',
              'external-id-normalized': { value: '10.1371/journal.ppat.1004429.' },
              'external-id-relationship': 'self',
            },
          ],
        },
        'work-summary': [
          {
            'put-code': 5,
            title: title('Trailing dot work'),
            type: 'journal-article',
            'external-ids': {
              'external-id': [
                {
                  'external-id-type': 'doi',
                  'external-id-value': '10.1371/journal.ppat.1004429.',
                  'external-id-normalized': { value: '10.1371/journal.ppat.1004429.' },
                  'external-id-relationship': 'self',
                },
              ],
            },
          },
        ],
      },
    ],
  },
  'works/1': {
    bulk: [{ work: { 'put-code': 1, title: title('Work'), 'external-ids': ids(ESCAPED_TWICE) } }],
  },
  fundings: { group: [{ 'funding-summary': [funding] }] },
  'funding/2': funding,
  employments: {
    'last-modified-date': null,
    'affiliation-group': [
      {
        summaries: [
          {
            'employment-summary': {
              organization: { name: 'Employer' },
              'external-ids': ids(ESCAPED),
            },
          },
        ],
      },
    ],
  },
  educations: { 'last-modified-date': null, 'affiliation-group': [] },
  'peer-reviews': {
    group: [
      {
        'peer-review-group': [
          {
            'peer-review-summary': [
              { 'put-code': 3, 'review-group-id': 'issn:0021-9258', 'external-ids': ids(PERCENT) },
            ],
          },
        ],
      },
    ],
  },
  'peer-review/3': {
    'put-code': 3,
    'review-group-id': 'issn:0021-9258',
    'review-identifiers': ids(ESCAPED),
    'subject-external-identifier': doiId(ESCAPED_TWICE),
    'subject-name': title('Reviewed article'),
  },
  'research-resources': {
    group: [{ 'research-resource-summary': [{ 'put-code': 4, proposal: proposal(ESCAPED) }] }],
  },
  'research-resource/4': {
    'put-code': 4,
    proposal: proposal(PERCENT),
    'resource-item': [{ 'resource-name': 'Item', 'external-ids': ids(ESCAPED_TWICE) }],
  },
};

let http: FetchMockHarness;

beforeAll(() => {
  http = createFetchMock(
    Object.entries(UPSTREAM).map(([path, body]) => ({
      method: 'GET' as const,
      match: `${BASE}/${ID}/${path}`,
      respond: () => Response.json(body),
    })),
  );
  http.install();
  initOrcidServiceForTests();
});

afterAll(() => {
  http.restore();
});

type Identifier = { type: string; value: string; url?: string };

/** Every `{ type, value }` identifier anywhere in a result. */
function identifiers(node: unknown): Identifier[] {
  if (Array.isArray(node)) return node.flatMap(identifiers);
  if (!node || typeof node !== 'object') return [];
  const record = node as Record<string, unknown>;
  const own =
    typeof record.type === 'string' && typeof record.value === 'string'
      ? [record as Identifier]
      : [];
  return [...own, ...Object.values(record).flatMap(identifiers)];
}

/**
 * Each DOI decoded, each other identifier as deposited, and each URL a surface carries as
 * deposited; `count` DOIs in all.
 */
function expectDecodedDois(node: unknown, count: number, { withUrls = true } = {}): void {
  const found = identifiers(node);
  const dois = found.filter((id) => id.type === 'doi');
  expect(dois).toHaveLength(count);
  for (const doi of dois) {
    expect(doi.value).toBe(SICI);
    if (withUrls) expect(doi.url).toBe(DEPOSITED_URL);
  }
  const others = found.filter((id) => id.type === 'source-work-id');
  expect(others.length).toBeGreaterThan(0);
  for (const other of others) expect(other.value).toBe(OTHER_VALUE);
}

const textOf = (result: { content: { type: string; text?: string }[] }) =>
  result.content.map((block) => block.text ?? '').join('');

describe('escaped DOI punctuation on every identifier surface (#121)', () => {
  it.each<[string, () => ReturnType<typeof runToolContract>, number]>([
    ['orcid_get_works', () => runToolContract(orcidGetWorks, { orcid_id: ID, dois: [SICI] }), 1],
    [
      'orcid_get_work_detail',
      () => runToolContract(orcidGetWorkDetail, { orcid_id: ID, put_codes: [1] }),
      1,
    ],
    ['orcid_get_funding', () => runToolContract(orcidGetFunding, { orcid_id: ID }), 1],
    [
      'orcid_get_funding with put_code',
      () => runToolContract(orcidGetFunding, { orcid_id: ID, put_code: 2 }),
      1,
    ],
    ['orcid_get_affiliations', () => runToolContract(orcidGetAffiliations, { orcid_id: ID }), 1],
    ['orcid_get_peer_reviews', () => runToolContract(orcidGetPeerReviews, { orcid_id: ID }), 1],
    [
      'orcid_get_peer_reviews with put_code, its subject identifier included',
      () => runToolContract(orcidGetPeerReviews, { orcid_id: ID, put_code: 3 }),
      2,
    ],
    [
      'orcid_get_research_resources',
      () => runToolContract(orcidGetResearchResources, { orcid_id: ID }),
      1,
    ],
    [
      'orcid_get_research_resources with put_code, its items included',
      () => runToolContract(orcidGetResearchResources, { orcid_id: ID, put_code: 4 }),
      2,
    ],
  ])('%s returns each DOI decoded on both surfaces', async (_label, call, count) => {
    const result = await call();
    expect(result.isError).toBeFalsy();
    expectDecodedDois(result.structuredContent, count);
    const text = textOf(result);
    expect(text).toContain(`doi:${SICI}`);
    expect(text).toContain(`source-work-id:${OTHER_VALUE}`);
    expect(text).toContain(DEPOSITED_URL);
    for (const spelling of [ESCAPED, ESCAPED_TWICE, PERCENT]) {
      expect(text).not.toContain(`doi:${spelling}`);
    }
  });

  it('the works resource returns each DOI decoded', async () => {
    const ctx = createMockContext({ errors: researcherWorksResource.errors });
    const params = researcherWorksResource.params!.parse({ orcid_id: ID });
    const result = await researcherWorksResource.handler(params, ctx);
    expectDecodedDois({ works: result.works.filter((w) => w.title === 'Work') }, 1, {
      withUrls: false,
    });
  });

  it('orcid_get_works matches trailing-period DOIs while preserving deposited externalIds (#157)', async () => {
    const result = await runToolContract(orcidGetWorks, {
      orcid_id: ID,
      dois: ['10.1371/journal.ppat.1004429', '10.1371/journal.ppat.1004429.,', '10.1000/missing.'],
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      matchedCount: 1,
      appliedFilters: { dois: ['10.1371/journal.ppat.1004429', '10.1000/missing'] },
      unmatchedDois: ['10.1000/missing'],
      works: [
        {
          putCode: 5,
          externalIds: [
            { type: 'doi', value: '10.1371/journal.ppat.1004429.', relationship: 'self' },
          ],
        },
      ],
    });
    const text = textOf(result);
    expect(text).toContain('doi:10.1371/journal.ppat.1004429.');
    expect(text).toContain('10.1000/missing');
  });

  it('orcid_get_works rejects dot/comma-only DOI suffixes before any fetch (#157)', async () => {
    const before = http.calls.length;
    const result = await runToolContract(orcidGetWorks, {
      orcid_id: ID,
      dois: ['10.1234/.'],
    });
    expect(result.isError).toBe(true);
    expect(http.calls.length).toBe(before);
  });
});
