/**
 * @fileoverview Endpoint validation at the real fetch/retry/normalization seam.
 * @module tests/services/orcid/upstream-validation.test
 */
import { config } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createInMemoryStorage,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { orcidSearchResearchers } from '@/mcp-server/tools/definitions/search-researchers.tool.js';
import { initOrcidService, OrcidService } from '@/services/orcid/orcid-service.js';

const id = '0000-0002-1825-0097';
const methods = [
  (s: OrcidService) => s.expandedSearch({ q: 'x' }, createMockContext()),
  (s: OrcidService) => s.getPerson(id, createMockContext()),
  (s: OrcidService) => s.getWorks(id, createMockContext()),
  (s: OrcidService) => s.getAffiliations(id, ['employment'], createMockContext()),
  (s: OrcidService) => s.getFundings(id, createMockContext()),
  (s: OrcidService) => s.getPeerReviews(id, createMockContext()),
  (s: OrcidService) => s.getWorkDetails(id, [1], createMockContext()),
  (s: OrcidService) => s.getResearchResources(id, createMockContext()),
  (s: OrcidService) => s.getResearchResourceDetail(id, 1, createMockContext()),
  (s: OrcidService) => s.getFundingDetail(id, 1, createMockContext()),
  (s: OrcidService) => s.getRecord(id, createMockContext()),
  (s: OrcidService) => s.getPeerReviewDetail(id, 1, createMockContext()),
  (s: OrcidService) => s.csvSearch({ q: 'x' }, createMockContext()),
];
afterEach(() => vi.unstubAllGlobals());

describe('ORCID endpoint boundaries', () => {
  it('characterizes empty search and sparse funding without inventing values', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ 'num-found': 0, 'expanded-result': null }))
        .mockResolvedValueOnce(Response.json({ group: [{ 'funding-summary': [{}] }] })),
    );
    const service = new OrcidService(config, createInMemoryStorage());
    expect(await service.expandedSearch({ q: 'x' }, createMockContext())).toEqual({
      results: [],
      numFound: 0,
    });
    expect(await service.getFundings(id, createMockContext())).toEqual({
      orcidId: id,
      data: [{ grantNumbers: [], externalIds: [], sources: [] }],
    });
  });

  it.each(methods.map((call, index) => ({ call, index })))(
    'rejects error documents once at endpoint $index',
    async ({ call }) => {
      const fetchMock = vi.fn(async () =>
        Response.json({ 'response-code': 503, 'user-message': 'secret upstream body' }),
      );
      vi.stubGlobal('fetch', fetchMock);
      await expect(call(new OrcidService(config, createInMemoryStorage()))).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'invalid_upstream_response', retryable: false },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    null,
    [],
    'wrong',
    {},
    { name: {} },
    { group: [{ 'work-summary': [{ title: { title: { value: 'Sibling work' } } }] }] },
    { group: 'wrong' },
    { group: [{ 'funding-summary': [{ title: { title: { value: 12 } } }] }] },
  ])('rejects incompatible funding shape %#', async (payload) => {
    const fetchMock = vi.fn(async () => Response.json(payload));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      new OrcidService(config, createInMemoryStorage()).getFundings(id, createMockContext()),
    ).rejects.toMatchObject({ data: { reason: 'invalid_upstream_response', retryable: false } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('preserves the upstream reason through the actual tool error envelope', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ 'expanded-result': [{ 'institution-name': [12] }], 'num-found': 1 }),
      ),
    );
    initOrcidService(config, createInMemoryStorage());
    const result = await runToolContract(orcidSearchResearchers, { family_name: 'Test' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'invalid_upstream_response', retryable: false },
      },
    });
    expect(JSON.stringify(result)).not.toContain('pub.orcid.org');
    expect(JSON.stringify(result)).not.toContain('institution-name');
    expect(JSON.stringify(result.content)).toContain('ORCID');
  });

  it.each([
    [1, { name: { 'given-names': { value: 42 } } }],
    [
      2,
      {
        group: [
          {
            'work-summary': [{ 'external-ids': { 'external-id': [{ 'external-id-value': [] }] } }],
          },
        ],
      },
    ],
    [
      3,
      {
        'affiliation-group': [
          {
            summaries: [{ 'employment-summary': { organization: { address: { country: 42 } } } }],
          },
        ],
      },
    ],
    [
      3,
      {
        'affiliation-group': [
          { summaries: [{ 'employment-summary': { 'last-modified-date': { value: 1.5 } } }] },
        ],
      },
    ],
    [
      5,
      {
        group: [
          {
            'peer-review-group': [
              { 'peer-review-summary': [{ 'completion-date': { year: { value: 2020 } } }] },
            ],
          },
        ],
      },
    ],
    [
      5,
      {
        group: [
          {
            'peer-review-group': [{ 'peer-review-summary': [{ 'review-group-id': 42 }] }],
          },
        ],
      },
    ],
    [
      5,
      {
        group: [
          {
            'peer-review-group': [
              {
                'peer-review-summary': [
                  { 'external-ids': { 'external-id': [{ 'external-id-value': [] }] } },
                ],
              },
            ],
          },
        ],
      },
    ],
    [
      6,
      {
        bulk: [{ work: { contributors: { contributor: [{ 'credit-name': { value: false } }] } } }],
      },
    ],
    [
      7,
      {
        group: [
          { 'research-resource-summary': [{ proposal: { hosts: { organization: [false] } } }] },
        ],
      },
    ],
    [8, { 'put-code': 1, 'resource-item': [{ hosts: { organization: [{ name: [] }] } }] }],
    [9, { 'put-code': 1, amount: { value: 0 } }],
    [9, { 'put-code': 1, 'short-description': { content: 'wrong' } }],
    [9, { 'put-code': 1, contributors: { contributor: 'wrong' } }],
    [9, { 'put-code': 1, contributors: { contributor: [{ 'credit-name': { value: 5 } }] } }],
    [
      9,
      {
        'put-code': 1,
        contributors: { contributor: [{ 'contributor-orcid': { path: ['0000-0002-1825-0097'] } }] },
      },
    ],
    [
      9,
      {
        'put-code': 1,
        contributors: { contributor: [{ 'contributor-attributes': { 'contributor-role': 1 } }] },
      },
    ],
    [9, { 'put-code': 1, 'organization-defined-type': 'BRIDGE Grant Program' }],
    [9, { 'put-code': 1, 'organization-defined-type': { value: 5 } }],
    [10, { 'activities-summary': {}, path: '/0000-0002-1825-0097' }],
    [10, { history: { claimed: 'true' } }],
    [10, { history: { 'verified-email': 1 } }],
    [10, { history: { 'creation-method': { value: 'API' } } }],
    [10, { history: { 'submission-date': { value: '1525931892742' } } }],
    [10, { history: { 'last-modified-date': { value: 1.5 } } }],
    [10, { history: { 'submission-date': { value: 8.64e15 + 1 } } }],
    [10, { history: {}, person: { name: { 'given-names': { value: 42 } } } }],
    [
      10,
      { history: {}, person: { emails: { email: [{ email: 'a@example.org', verified: 'yes' }] } } },
    ],
    [11, {}],
    [11, { 'put-code': 0 }],
    [11, { 'put-code': 1, 'review-completion-date': { year: { value: 2020 } } }],
    [11, { 'put-code': 1, 'review-group-id': 42 }],
    [11, { 'put-code': 1, 'review-identifiers': { 'external-id': 'wrong' } }],
    [11, { 'put-code': 1, 'subject-name': { title: { value: 42 } } }],
    [11, { 'put-code': 1, 'subject-type': 99 }],
    [11, { 'put-code': 1, 'subject-container-name': 'F1000' }],
    [11, { 'put-code': 1, 'subject-external-identifier': [] }],
    [
      2,
      {
        group: [
          {
            'work-summary': [
              { title: { 'translated-title': { value: 'Hi', 'language-code': 42 } } },
            ],
          },
        ],
      },
    ],
    [
      6,
      {
        bulk: [{ work: { title: { 'translated-title': { value: 42 } } } }],
      },
    ],
    [
      9,
      {
        'put-code': 1,
        title: { 'translated-title': { value: 'Hi', 'language-code': 42 } },
      },
    ],
    [11, { 'put-code': 1, 'subject-url': { value: 5 } }],
  ] as const)('rejects malformed nested consumed fields at endpoint %s', async (index, payload) => {
    const fetchMock = vi.fn(async () => Response.json(payload));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      methods[index]!(new OrcidService(config, createInMemoryStorage())),
    ).rejects.toMatchObject({ data: { reason: 'invalid_upstream_response', retryable: false } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing affiliation-group', {}],
    ['null affiliation-group', { 'affiliation-group': null }],
    ['non-array affiliation-group', { 'affiliation-group': 'wrong' }],
    [
      'legacy /activities wrapper',
      { employments: { 'affiliation-group': [] }, path: `/${id}/activities` },
    ],
    ['group missing summaries', { 'affiliation-group': [{}] }],
    ['empty summary entry', { 'affiliation-group': [{ summaries: [{}] }] }],
    [
      'null summary value',
      { 'affiliation-group': [{ summaries: [{ 'employment-summary': null }] }] },
    ],
    [
      'sibling summary key',
      {
        'affiliation-group': [
          { summaries: [{ 'education-summary': { 'role-title': 'Wrong section' } }] },
        ],
      },
    ],
    [
      'mixed expected and sibling summary keys',
      {
        'affiliation-group': [
          {
            summaries: [
              {
                'employment-summary': { 'role-title': 'Professor' },
                'education-summary': { 'role-title': 'PhD' },
              },
            ],
          },
        ],
      },
    ],
  ] as const)(
    'rejects incompatible affiliation section shape (%s) once without retrying (#149)',
    async (_label, payload) => {
      const fetchMock = vi.fn(async () => Response.json(payload));
      vi.stubGlobal('fetch', fetchMock);
      await expect(
        new OrcidService(config, createInMemoryStorage()).getAffiliations(
          id,
          ['employment'],
          createMockContext(),
        ),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'invalid_upstream_response', retryable: false },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['employment', 'education-summary'],
    ['education', 'employment-summary'],
    ['invited-positions', 'employment-summary'],
    ['distinctions', 'service-summary'],
    ['memberships', 'distinction-summary'],
    ['qualifications', 'membership-summary'],
    ['services', 'qualification-summary'],
  ] as const)(
    'accepts empty section and rejects wrong sibling key on %s endpoint (#149)',
    async (type, wrongKey) => {
      const emptyFetch = vi.fn(async () =>
        Response.json({
          'last-modified-date': null,
          'affiliation-group': [],
          path: `/${id}/${type}`,
        }),
      );
      vi.stubGlobal('fetch', emptyFetch);
      expect(
        await new OrcidService(config, createInMemoryStorage()).getAffiliations(
          id,
          [type],
          createMockContext(),
        ),
      ).toEqual({ orcidId: id, data: [] });
      expect(emptyFetch).toHaveBeenCalledTimes(1);

      const wrongFetch = vi.fn(async () =>
        Response.json({
          'affiliation-group': [{ summaries: [{ [wrongKey]: { 'role-title': 'Wrong' } }] }],
        }),
      );
      vi.stubGlobal('fetch', wrongFetch);
      await expect(
        new OrcidService(config, createInMemoryStorage()).getAffiliations(
          id,
          [type],
          createMockContext(),
        ),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'invalid_upstream_response', retryable: false },
      });
      expect(wrongFetch).toHaveBeenCalledTimes(1);
    },
  );

  it("carries each affiliation entry's last-modified-date as ISO 8601 UTC in all seven sections, omitting a null or absent one (#123, #149)", async () => {
    const sections = [
      ['employments', 'employment-summary'],
      ['educations', 'education-summary'],
      ['invited-positions', 'invited-position-summary'],
      ['distinctions', 'distinction-summary'],
      ['memberships', 'membership-summary'],
      ['qualifications', 'qualification-summary'],
      ['services', 'service-summary'],
    ] as const;
    const bySection = new Map(
      sections.map(([section, key], i) => [
        section,
        {
          'last-modified-date': { value: 1629745273902 + i },
          'affiliation-group': [
            {
              summaries: [
                {
                  [key]: {
                    'role-title': `dated ${i}`,
                    'last-modified-date': { value: 1629745273902 + i },
                  },
                },
                { [key]: { 'role-title': `null ${i}`, 'last-modified-date': null } },
                {
                  [key]: { 'role-title': `null value ${i}`, 'last-modified-date': { value: null } },
                },
                { [key]: { 'role-title': `absent ${i}` } },
              ],
            },
          ],
          path: `/${id}/${section}`,
        },
      ]),
    );
    const fetchMock = vi.fn(async (url: string) => {
      const segment = url.split('/').at(-1) as (typeof sections)[number][0];
      const payload = bySection.get(segment);
      if (!payload) throw new Error(`Unexpected URL: ${url}`);
      return Response.json(payload);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { data } = await new OrcidService(config, createInMemoryStorage()).getAffiliations(
      id,
      ['all'],
      createMockContext(),
    );
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(data.map((a) => [a.role, a.lastModifiedDate])).toEqual(
      sections.flatMap((_, i) => [
        [`dated ${i}`, `2021-08-23T19:01:13.90${2 + i}Z`],
        [`null ${i}`, undefined],
        [`null value ${i}`, undefined],
        [`absent ${i}`, undefined],
      ]),
    );
    for (const a of data.filter((a) => !a.role?.startsWith('dated'))) {
      expect(a).not.toHaveProperty('lastModifiedDate');
    }
  });

  it('reads only the history and person of a record, whatever shape its activities summary takes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          'activities-summary': { works: { group: 'wrong' }, fundings: [42], 'peer-reviews': null },
          history: {
            'creation-method': null,
            'completion-date': { value: 1352727077585 },
            'submission-date': null,
            'last-modified-date': { value: null },
            claimed: null,
            source: { 'source-name': { value: 'Member' } },
            'deactivation-date': null,
            'verified-email': true,
            'verified-primary-email': null,
          },
          person: { name: null, emails: null },
          preferences: { locale: 'en' },
        }),
      ),
    );
    expect(
      await new OrcidService(config, createInMemoryStorage()).getRecord(id, createMockContext()),
    ).toStrictEqual({
      orcidId: id,
      data: {
        person: {
          otherNames: [],
          keywords: [],
          researcherUrls: [],
          externalIdentifiers: [],
          emails: [],
          countries: [],
        },
        history: { verifiedEmail: true },
      },
    });
  });

  it('accepts null leaves and unknown metadata and preserves per-record bulk errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            name: null,
            biography: { content: null },
            emails: null,
            extra: { future: true },
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            bulk: [
              { work: { 'put-code': 1, title: null, contributors: null } },
              {
                error: { 'response-code': 404, 'developer-message': "'2' is not a valid put code" },
              },
            ],
          }),
        ),
    );
    const service = new OrcidService(config, createInMemoryStorage());
    expect(await service.getPerson(id, createMockContext())).toMatchObject({
      orcidId: id,
      data: { otherNames: [], emails: [] },
    });
    expect(await service.getWorkDetails(id, [1, 2], createMockContext())).toEqual({
      orcidId: id,
      data: [
        { type: 'work', detail: { putCode: 1, externalIds: [], contributors: [], sources: [] } },
        { type: 'error', putCode: 2, message: "'2' is not a valid put code" },
      ],
    });
  });

  it('accepts null subject fields on a blind peer-review detail record (#98)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          'put-code': 28868358,
          'reviewer-role': 'reviewer',
          'review-type': 'review',
          'review-completion-date': { year: { value: '2026' }, month: null, day: null },
          'review-group-id': 'issn:0169-409X',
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
          'subject-external-identifier': null,
          'subject-container-name': null,
          'subject-type': null,
          'subject-name': null,
          'subject-url': null,
        }),
      ),
    );
    expect(
      await new OrcidService(config, createInMemoryStorage()).getPeerReviewDetail(
        id,
        28868358,
        createMockContext(),
      ),
    ).toStrictEqual({
      orcidId: id,
      data: {
        putCode: 28868358,
        reviewerRole: 'reviewer',
        reviewType: 'review',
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
        sources: [],
      },
    });
  });

  it('preserves translated-title value and language-code through upstream validation on works, work detail, fundings, and funding detail (#150)', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            group: [
              {
                'work-summary': [
                  {
                    'put-code': 25058551,
                    title: {
                      title: { value: 'Dispositivos de posicionamento de precisão' },
                      'translated-title': {
                        value: 'Precision positioning system and devices',
                        'language-code': 'pt',
                      },
                    },
                  },
                ],
              },
            ],
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            bulk: [
              {
                work: {
                  'put-code': 25058551,
                  title: {
                    title: { value: 'Dispositivos de posicionamento de precisão' },
                    'translated-title': {
                      value: 'Precision positioning system and devices',
                      'language-code': 'pt',
                    },
                  },
                },
              },
            ],
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            group: [
              {
                'funding-summary': [
                  {
                    'put-code': 637355,
                    title: {
                      title: { value: 'Entwicklung eines neuartigen Abutmentsystems' },
                      'translated-title': {
                        value: 'Development of a new type of abutment system',
                        'language-code': 'en',
                      },
                    },
                  },
                ],
              },
            ],
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            'put-code': 637355,
            title: {
              title: { value: 'Entwicklung eines neuartigen Abutmentsystems' },
              'translated-title': {
                value: 'Development of a new type of abutment system',
                'language-code': null,
              },
            },
          }),
        ),
    );

    const service = new OrcidService(config, createInMemoryStorage());
    const works = await service.getWorks(id, createMockContext());
    expect(works.data[0]?.translatedTitle).toStrictEqual({
      value: 'Precision positioning system and devices',
      language: 'pt',
    });

    const bulk = await service.getWorkDetails(id, [25058551], createMockContext());
    expect(bulk.data[0]).toMatchObject({
      type: 'work',
      detail: {
        translatedTitle: { value: 'Precision positioning system and devices', language: 'pt' },
      },
    });

    const fundings = await service.getFundings(id, createMockContext());
    expect(fundings.data[0]?.translatedTitle).toStrictEqual({
      value: 'Development of a new type of abutment system',
      language: 'en',
    });

    const detail = await service.getFundingDetail(id, 637355, createMockContext());
    expect(detail.data.translatedTitle).toStrictEqual({
      value: 'Development of a new type of abutment system',
    });
  });
});
