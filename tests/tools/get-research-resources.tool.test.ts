/**
 * @fileoverview Tests for orcidGetResearchResources tool.
 * @module tests/tools/get-research-resources.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidGetResearchResources } from '@/mcp-server/tools/definitions/get-research-resources.tool.js';

const mockGetResearchResources = vi.fn();
const mockGetPerson = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', async () => {
  const { served } = await import('../helpers/served-record.js');
  const normalizeOrcidId = (id: string) => id.replace(/^https?:\/\/orcid\.org\//, '').trim();
  return {
    getOrcidService: () => ({
      getResearchResources: served(mockGetResearchResources, normalizeOrcidId),
      getPerson: served(mockGetPerson, normalizeOrcidId),
    }),
    normalizeOrcidId,
  };
});

/** Minimal NormalizedPerson stand-in proving the record exists (empty-result path). */
const existingPerson = {
  keywords: [],
  researcherUrls: [],
  externalIdentifiers: [],
  emails: [],
  countries: [],
};

/** The empty-section notice an empty summary carries. */
const EMPTY_NOTICE =
  'No research resources found. This ORCID section is sparsely populated — most researchers have no entries. Resources are typically deposited by allocation systems (e.g. ACCESS, XSEDE) rather than self-reported.';

/** The sentence an empty summary opens with when its /person merge check could not run. */
const UNCHECKED_NOTICE =
  'ORCID iD 0000-0002-1825-0097 could not be checked for a merge into another iD, so its existence and this empty result are unconfirmed; call again before relying on this answer.';

const sampleResources = [
  {
    putCode: 8093,
    title:
      'Requesting Resources for a course on Deep Learning in Medical Imaging at Marshall University',
    hostOrganization: {
      name: 'Advanced Cyberinfrastructure Coordination Ecosystem: Services & Support',
      city: 'Alexandria',
      country: 'US',
      disambiguatedId: 'https://ror.org/01v6d0b34',
      disambiguationSource: 'ROR',
    },
    externalIds: [
      {
        type: 'uri',
        value: 'https://www.xras.org/public/requests/195990-ACCESS-CIS250068',
        relationship: 'self',
      },
    ],
    startDate: '2025-01-24',
    endDate: '2026-01-23',
    url: 'https://www.xras.org/public/requests/195990-ACCESS-CIS250068',
    sources: [{ name: 'ACCESS', selfAsserted: false }],
  },
];

describe('orcidGetResearchResources sources', () => {
  it('characterizes the unchanged summary record and first-host contract', async () => {
    mockGetResearchResources.mockResolvedValueOnce(sampleResources);
    const result = await runToolContract(orcidGetResearchResources, {
      orcid_id: '0000-0002-4788-2309',
    });
    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { resources: unknown[] }).resources[0]).toEqual(
      sampleResources[0],
    );
    expect(result.content.map((b) => (b.type === 'text' ? b.text : '')).join('')).toContain(
      '**Host:** Advanced Cyberinfrastructure',
    );
  });

  it('carries the depositing system on both result surfaces', async () => {
    mockGetResearchResources.mockResolvedValueOnce([
      { putCode: 8093, externalIds: [], sources: [{ name: 'ACCESS', selfAsserted: false }] },
    ]);

    const result = await runToolContract(orcidGetResearchResources, {
      orcid_id: '0000-0002-4788-2309',
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      resources: { sources: { name?: string; selfAsserted: boolean }[] }[];
    };
    expect(structured.resources[0]?.sources).toEqual([{ name: 'ACCESS', selfAsserted: false }]);
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('**Sources:** ACCESS');
  });
});

describe('orcidGetResearchResources', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns resources with all fields', async () => {
    mockGetResearchResources.mockResolvedValueOnce(sampleResources);

    const ctx = createMockContext({ errors: orcidGetResearchResources.errors });
    const input = orcidGetResearchResources.input.parse({ orcid_id: '0000-0002-4788-2309' });
    const result = await orcidGetResearchResources.handler(input, ctx);

    expect(result.orcidId).toBe('0000-0002-4788-2309');
    expect(result.orcidUri).toBe('https://orcid.org/0000-0002-4788-2309');
    expect(result.resourceCount).toBe(1);
    const resource = result.resources[0];
    assert(resource);
    expect(resource.putCode).toBe(8093);
    expect(resource.title).toContain('Deep Learning');
    expect(resource.hostOrganization?.name).toContain('Cyberinfrastructure');
    expect(resource.hostOrganization?.country).toBe('US');
    expect(resource.externalIds).toHaveLength(1);
    expect(resource.startDate).toBe('2025-01-24');
    expect(resource.endDate).toBe('2026-01-23');
    expect(resource.url).toContain('xras.org');
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('returns empty list gracefully and sets notice enrichment for an existing record', async () => {
    // Real API response for an existing researcher with no resources: {"group":[],...}.
    // The empty-result path verifies existence via getPerson, which resolves here.
    mockGetResearchResources.mockResolvedValueOnce([]);
    mockGetPerson.mockResolvedValueOnce(existingPerson);

    const ctx = createMockContext({ errors: orcidGetResearchResources.errors });
    const input = orcidGetResearchResources.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetResearchResources.handler(input, ctx);

    expect(result.resourceCount).toBe(0);
    expect(result.resources).toEqual([]);
    expect(mockGetPerson).toHaveBeenCalledTimes(1);
    // A merge check that ran adds no disclosure.
    expect(getEnrichment(ctx).notice).toBe(EMPTY_NOTICE);
  });

  it('throws profile_not_found for a non-existent iD (empty 200 disambiguated via getPerson 404)', async () => {
    // /research-resources returns HTTP 200 {"group":[]} for non-existent iDs (no 404),
    // so the empty result is ambiguous. The existence check via getPerson 404s.
    mockGetResearchResources.mockResolvedValueOnce([]);
    mockGetPerson.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
    );

    const result = await runToolContract(orcidGetResearchResources, {
      orcid_id: '0000-0000-0000-0001',
    });

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; data: { reason: string; recovery: { hint: string } } };
    };
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data.reason).toBe('profile_not_found');
    expect(error.data.recovery.hint).toContain('orcid_search_researchers');
    expect(mockGetResearchResources).toHaveBeenCalledTimes(1);
    expect(mockGetPerson).toHaveBeenCalledTimes(1);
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
    'returns the empty summary opening its notice with the unchecked-merge disclosure when the /person probe is %s',
    async (_label, failure) => {
      mockGetResearchResources.mockResolvedValueOnce([]);
      mockGetPerson.mockRejectedValueOnce(failure);

      const result = await runToolContract(orcidGetResearchResources, {
        orcid_id: '0000-0002-1825-0097',
      });

      expect(result.isError).toBeFalsy();
      // One composed notice: the disclosure, then the empty-section notice.
      expect(result.structuredContent).toEqual({
        view: 'summary',
        orcidId: '0000-0002-1825-0097',
        orcidUri: 'https://orcid.org/0000-0002-1825-0097',
        resourceCount: 0,
        resources: [],
        notice: `${UNCHECKED_NOTICE} ${EMPTY_NOTICE}`,
      });
      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
      expect(text).toContain(`> ${UNCHECKED_NOTICE} ${EMPTY_NOTICE}`);
      // The probe's own failure is never the call's answer.
      expect(JSON.stringify(result)).not.toContain(failure.message);
      expect(mockGetResearchResources).toHaveBeenCalledTimes(1);
      expect(mockGetPerson).toHaveBeenCalledTimes(1);
      expect(mockGetPerson.mock.calls[0]?.[2]).toEqual({ maxWaitMs: 10_000 });
    },
  );

  it('rethrows caller cancellation that lands during the /person probe', async () => {
    const controller = new AbortController();
    mockGetResearchResources.mockResolvedValueOnce([]);
    mockGetPerson.mockImplementationOnce(async () => {
      controller.abort();
      throw controller.signal.reason;
    });

    const ctx = createMockContext({
      errors: orcidGetResearchResources.errors,
      signal: controller.signal,
    });
    const input = orcidGetResearchResources.input.parse({ orcid_id: '0000-0002-1825-0097' });
    await expect(orcidGetResearchResources.handler(input, ctx)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('does not call getPerson when resources are present', async () => {
    mockGetResearchResources.mockResolvedValueOnce(sampleResources);

    const ctx = createMockContext({ errors: orcidGetResearchResources.errors });
    const input = orcidGetResearchResources.input.parse({ orcid_id: '0000-0002-4788-2309' });
    await orcidGetResearchResources.handler(input, ctx);

    expect(mockGetPerson).not.toHaveBeenCalled();
  });

  it('handles sparse resource (no host, no dates, no URL)', async () => {
    // Sparse case: only putCode and externalIds present
    const sparseResource = {
      putCode: 1234,
      externalIds: [],
      sources: [],
    };
    mockGetResearchResources.mockResolvedValueOnce([sparseResource]);

    const ctx = createMockContext({ errors: orcidGetResearchResources.errors });
    const input = orcidGetResearchResources.input.parse({ orcid_id: '0000-0002-4788-2309' });
    const result = await orcidGetResearchResources.handler(input, ctx);

    expect(result.resourceCount).toBe(1);
    const resource = result.resources[0];
    assert(resource);
    expect(resource.putCode).toBe(1234);
    expect(resource.title).toBeUndefined();
    expect(resource.hostOrganization).toBeUndefined();
    expect(resource.startDate).toBeUndefined();
    expect(resource.endDate).toBeUndefined();
    expect(resource.url).toBeUndefined();
    expect(resource.externalIds).toEqual([]);
    expect(() => orcidGetResearchResources.output.parse(result)).not.toThrow();
  });

  it('strips ORCID URI prefix from input', async () => {
    mockGetResearchResources.mockResolvedValueOnce(sampleResources);

    const ctx = createMockContext({ errors: orcidGetResearchResources.errors });
    const input = orcidGetResearchResources.input.parse({
      orcid_id: 'https://orcid.org/0000-0002-4788-2309',
    });
    const result = await orcidGetResearchResources.handler(input, ctx);
    expect(result.orcidId).toBe('0000-0002-4788-2309');
  });

  it('fails with profile_not_found and the contract recovery hint on 404', async () => {
    mockGetResearchResources.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
    );

    const result = await runToolContract(orcidGetResearchResources, {
      orcid_id: '0000-0000-0000-0001',
    });
    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; data: { reason: string; recovery: { hint: string } } };
    };
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.data.reason).toBe('profile_not_found');
    expect(error.data.recovery.hint).toContain('orcid_search_researchers');
  });

  it('propagates non-404 service errors', async () => {
    mockGetResearchResources.mockRejectedValueOnce(new Error('ORCID API unavailable'));

    const ctx = createMockContext({ errors: orcidGetResearchResources.errors });
    const input = orcidGetResearchResources.input.parse({ orcid_id: '0000-0002-4788-2309' });
    await expect(orcidGetResearchResources.handler(input, ctx)).rejects.toThrow(
      'ORCID API unavailable',
    );
  });

  it('rejects invalid ORCID iD at input validation', () => {
    expect(() => orcidGetResearchResources.input.parse({ orcid_id: 'not-valid' })).toThrow();
  });

  it('formats resources with all fields rendered', () => {
    const output = orcidGetResearchResources.output.parse({
      view: 'summary',
      orcidId: '0000-0002-4788-2309',
      orcidUri: 'https://orcid.org/0000-0002-4788-2309',
      resourceCount: 1,
      resources: [
        {
          putCode: 8093,
          title: 'Deep Learning Course Allocation',
          hostOrganization: {
            name: 'ACCESS',
            city: 'Alexandria',
            region: 'Virginia',
            country: 'US',
            disambiguatedId: 'https://ror.org/01v6d0b34',
            disambiguationSource: 'ROR',
          },
          externalIds: [
            {
              type: 'uri',
              value: 'https://www.xras.org/public/requests/195990',
              relationship: 'self',
            },
          ],
          startDate: '2025-01-24',
          endDate: '2026-01-23',
          url: 'https://www.xras.org/public/requests/195990',
          sources: [{ name: 'ACCESS', selfAsserted: false }],
        },
      ],
    });

    const blocks = orcidGetResearchResources.format!(output);
    expect(blocks).toHaveLength(1);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('0000-0002-4788-2309');
    expect(text).toContain('8093');
    expect(text).toContain('Deep Learning Course Allocation');
    expect(text).toContain('ACCESS');
    expect(text).toContain('**Host:** ACCESS, Alexandria, Virginia, US');
    expect(text).toContain('https://ror.org/01v6d0b34');
    expect(text).toContain('2025-01-24');
    expect(text).toContain('2026-01-23');
    expect(text).toContain('xras.org');
    expect(text).toContain('uri:');
    expect(text).toContain('Total Resources:** 1');
  });

  it('formats empty resource list', () => {
    const output = orcidGetResearchResources.output.parse({
      view: 'summary',
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      resourceCount: 0,
      resources: [],
    });

    const blocks = orcidGetResearchResources.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('Total Resources:** 0');
    expect(text).not.toContain('###');
  });

  it('formats untitled resource without crashing', () => {
    const output = orcidGetResearchResources.output.parse({
      view: 'summary',
      orcidId: '0000-0002-4788-2309',
      orcidUri: 'https://orcid.org/0000-0002-4788-2309',
      resourceCount: 1,
      resources: [{ putCode: 1, externalIds: [], sources: [] }],
    });

    const blocks = orcidGetResearchResources.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('(untitled)');
    expect(text).toContain('1');
  });
});
