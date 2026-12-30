/**
 * @fileoverview Tests for orcidGetAffiliations tool.
 * @module tests/tools/get-affiliations.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidGetAffiliations } from '@/mcp-server/tools/definitions/get-affiliations.tool.js';
import { normalizeAffiliationSection } from '@/services/orcid/normalizers.js';

const mockGetAffiliations = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', async () => {
  const { served } = await import('../helpers/served-record.js');
  const normalizeOrcidId = (id: string) => id.replace(/^https?:\/\/orcid\.org\//, '').trim();
  return {
    getOrcidService: () => ({ getAffiliations: served(mockGetAffiliations, normalizeOrcidId) }),
    normalizeOrcidId,
  };
});

// An unrouted fetch fails loudly; each test layers the responses it expects.
beforeEach(() => {
  mockGetAffiliations.mockReset();
  mockGetAffiliations.mockRejectedValue(new Error('unmocked fetch'));
});

const sampleAffiliations = [
  {
    type: 'employment',
    organization: {
      name: 'UC Berkeley',
      city: 'Berkeley',
      country: 'US',
      disambiguatedId: 'https://ror.org/01an7q238',
      disambiguationSource: 'ROR',
    },
    department: 'Molecular and Cell Biology',
    role: 'Professor',
    startDate: '2002',
    externalIds: [],
    sources: [{ name: 'UC Berkeley Research Information System', selfAsserted: false }],
  },
  {
    type: 'education',
    organization: { name: 'Harvard University' },
    role: 'PhD',
    startDate: '1985',
    endDate: '1989',
    externalIds: [],
    sources: [],
  },
];

describe('orcidGetAffiliations sources', () => {
  it('carries who asserted each affiliation on both result surfaces', async () => {
    mockGetAffiliations.mockResolvedValueOnce([
      {
        type: 'employment',
        organization: { name: 'Oklahoma State University' },
        externalIds: [],
        sources: [
          {
            name: "Oklahoma State University's Research Information Management System",
            selfAsserted: false,
          },
        ],
      },
      {
        type: 'employment',
        organization: { name: 'Oklahoma State University' },
        externalIds: [],
        sources: [{ name: 'David Ussery', selfAsserted: true }],
      },
    ]);

    const result = await runToolContract(orcidGetAffiliations, { orcid_id: '0000-0003-3632-5512' });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      affiliations: { sources: { name?: string; selfAsserted: boolean }[] }[];
    };
    expect(structured.affiliations[0]?.sources).toEqual([
      {
        name: "Oklahoma State University's Research Information Management System",
        selfAsserted: false,
      },
    ]);
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain(
      "  Sources: Oklahoma State University's Research Information Management System\n",
    );
    expect(text).toContain('  Sources: David Ussery (self-asserted)\n');
  });
});

describe('orcidGetAffiliations', () => {
  it('defaults to a page of 25 and counts every selected type in canonical order', async () => {
    mockGetAffiliations.mockResolvedValueOnce([
      ...Array.from({ length: 25 }, () => sampleAffiliations[0]),
      { type: 'services', role: 'Editor', sources: [], externalIds: [] },
    ]);
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: '0000-0002-1825-0097',
      types: ['services', 'all'],
    });
    expect(result.structuredContent).toMatchObject({
      affiliationCount: 25,
      totalCount: 26,
      offset: 0,
      nextOffset: 25,
      truncated: true,
      typeCounts: [
        { type: 'employment', count: 25 },
        { type: 'education', count: 0 },
        { type: 'invited-positions', count: 0 },
        { type: 'distinctions', count: 0 },
        { type: 'memberships', count: 0 },
        { type: 'qualifications', count: 0 },
        { type: 'services', count: 1 },
      ],
    });
    const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    expect(text).toContain('**Total Affiliations:** 26');
    expect(text).toContain('**Truncated:** Yes');
    expect(text).toContain('**Next Offset:** 25');
    expect(text).not.toContain('Role: Editor');
  });
  it('retains all in a unique first-occurrence echo and empty-result notice on both surfaces', async () => {
    mockGetAffiliations.mockResolvedValueOnce([]);
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: '0000-0002-1825-0097',
      types: ['education', 'all', 'employment', 'all', 'education'],
    });
    expect(result.structuredContent).toMatchObject({
      requestedTypes: ['education', 'all', 'employment'],
      affiliationCount: 0,
      affiliations: [],
    });
    const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    expect(text).toContain('**Types Requested:** education, all, employment');
    expect(text).toContain('**Total Affiliations:** 0');
    expect(text).toContain('No affiliations found');
    expect(mockGetAffiliations.mock.calls[0]?.[1]).toEqual(['education', 'all', 'employment']);
  });
  it('normalizes repeated selectors and echoes unique selectors on both surfaces', async () => {
    mockGetAffiliations.mockImplementationOnce(async (_id, types) => {
      expect(types).toEqual(['employment']);
      return normalizeAffiliationSection(
        {
          'affiliation-group': [
            {
              summaries: [
                {
                  'employment-summary': {
                    organization: { name: 'Same University' },
                    'role-title': 'First',
                  },
                },
                {
                  'employment-summary': {
                    organization: { name: 'Same University' },
                    'role-title': 'Second',
                  },
                },
              ],
            },
          ],
        },
        'employment',
        '0000-0002-1825-0097',
      );
    });
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: '0000-0002-1825-0097',
      types: ['employment', 'employment'],
    });
    expect(result.structuredContent).toMatchObject({
      requestedTypes: ['employment'],
      affiliationCount: 2,
      affiliations: [{ role: 'First' }, { role: 'Second' }],
    });
    const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    expect(text).toContain('**Types Requested:** employment\n');
    expect(text).toContain('**Total Affiliations:** 2');
    expect(text.match(/\*\*Same University\*\*/g)).toHaveLength(2);
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns affiliations for default types (employment + education)', async () => {
    mockGetAffiliations.mockResolvedValueOnce(sampleAffiliations);

    const ctx = createMockContext({ errors: orcidGetAffiliations.errors });
    const input = orcidGetAffiliations.input.parse({ orcid_id: '0000-0002-1825-0097' });
    const result = await orcidGetAffiliations.handler(input, ctx);

    expect(result.orcidId).toBe('0000-0002-1825-0097');
    expect(result.orcidUri).toBe('https://orcid.org/0000-0002-1825-0097');
    expect(result.affiliationCount).toBe(2);
    expect(result.requestedTypes).toEqual(['employment', 'education']);
    expect(result.affiliations).toHaveLength(2);
    const emp = result.affiliations[0];
    assert(emp);
    expect(emp.type).toBe('employment');
    expect(emp.organization?.name).toBe('UC Berkeley');
    expect(emp.organization?.disambiguatedId).toBe('https://ror.org/01an7q238');
    expect(emp.role).toBe('Professor');
    expect(emp.startDate).toBe('2002');
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('passes requested types to the service', async () => {
    mockGetAffiliations.mockResolvedValueOnce([]);

    const ctx = createMockContext({ errors: orcidGetAffiliations.errors });
    const input = orcidGetAffiliations.input.parse({
      orcid_id: '0000-0002-1825-0097',
      types: ['all'],
    });
    await orcidGetAffiliations.handler(input, ctx);

    expect(mockGetAffiliations).toHaveBeenCalled();
    const [, types] = mockGetAffiliations.mock.calls[0]!;
    expect(types).toEqual(['all']);
  });

  it('adds notice enrichment when no affiliations found', async () => {
    mockGetAffiliations.mockResolvedValueOnce([]);

    const ctx = createMockContext({ errors: orcidGetAffiliations.errors });
    const input = orcidGetAffiliations.input.parse({
      orcid_id: '0000-0002-1825-0097',
      types: ['employment'],
    });
    const result = await orcidGetAffiliations.handler(input, ctx);
    const enrichment = getEnrichment(ctx);

    expect(result.affiliationCount).toBe(0);
    expect(enrichment.notice).toBeDefined();
    expect(enrichment.notice).toContain('employment');
  });

  it('handles sparse affiliation with no organization details', async () => {
    mockGetAffiliations.mockResolvedValueOnce([
      { type: 'memberships', externalIds: [], sources: [] },
    ]);

    const ctx = createMockContext({ errors: orcidGetAffiliations.errors });
    const input = orcidGetAffiliations.input.parse({
      orcid_id: '0000-0002-1825-0097',
      types: ['memberships'],
    });
    const result = await orcidGetAffiliations.handler(input, ctx);

    const membership = result.affiliations[0];
    assert(membership);
    expect(membership.type).toBe('memberships');
    expect(membership.organization).toBeUndefined();
    expect(membership.role).toBeUndefined();
  });

  it('propagates non-404 service errors', async () => {
    mockGetAffiliations.mockRejectedValueOnce(new Error('API error'));

    const ctx = createMockContext({ errors: orcidGetAffiliations.errors });
    const input = orcidGetAffiliations.input.parse({ orcid_id: '0000-0002-1825-0097' });
    await expect(orcidGetAffiliations.handler(input, ctx)).rejects.toThrow('API error');
  });

  it('rejects an explicitly empty types array with invalid_arguments and a next step (#34)', async () => {
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: '0000-0002-1825-0097',
      types: [],
    });

    expect(result.isError).toBe(true);
    const error = (
      result.structuredContent as {
        error: { code: number; data: { reason: string; recovery: { hint: string } } };
      }
    ).error;
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.data.reason).toBe('invalid_arguments');
    expect(error.data.recovery.hint).toMatch(/omit types/i);
    expect(error.data.recovery.hint).toContain('"all"');
    expect(mockGetAffiliations).not.toHaveBeenCalled();
  });

  it('still applies the employment/education default when types is omitted', () => {
    expect(orcidGetAffiliations.input.parse({ orcid_id: '0000-0002-1825-0097' }).types).toEqual([
      'employment',
      'education',
    ]);
  });

  it('rejects malformed ORCID iD at input validation', () => {
    expect(() => orcidGetAffiliations.input.parse({ orcid_id: 'not-a-valid-orcid' })).toThrow();
    expect(() => orcidGetAffiliations.input.parse({ orcid_id: '' })).toThrow();
  });

  it('accepts bare and URI forms of a valid ORCID iD', () => {
    expect(() =>
      orcidGetAffiliations.input.parse({ orcid_id: '0000-0002-1825-0097' }),
    ).not.toThrow();
    expect(() =>
      orcidGetAffiliations.input.parse({ orcid_id: 'https://orcid.org/0000-0002-1825-0097' }),
    ).not.toThrow();
  });

  it('fails with profile_not_found and the contract recovery hint on 404', async () => {
    mockGetAffiliations.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.NotFound, 'ORCID returned HTTP 404 Not Found.'),
    );

    const result = await runToolContract(orcidGetAffiliations, {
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

  it('formats affiliations grouped by type with org details', () => {
    const output = orcidGetAffiliations.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      affiliationCount: 2,
      totalCount: 2,
      typeCounts: [
        { type: 'employment', count: 1 },
        { type: 'education', count: 1 },
      ],
      offset: 0,
      truncated: false,
      affiliations: sampleAffiliations,
      requestedTypes: ['employment', 'education'],
    });

    const blocks = orcidGetAffiliations.format!(output);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.type).toBe('text');
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('0000-0002-1825-0097');
    expect(text).toContain('UC Berkeley');
    expect(text).toContain('Professor');
    expect(text).toContain('2002');
    expect(text).toContain('https://ror.org/01an7q238');
    expect(text).toContain('Harvard University');
    expect(text).toContain('employment');
    expect(text).toContain('education');
    expect(text).toContain('**Total Affiliations:** 2');
  });

  it('omits the date line entirely for an affiliation with neither date', () => {
    const output = orcidGetAffiliations.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      affiliationCount: 1,
      totalCount: 1,
      typeCounts: [{ type: 'qualifications', count: 1 }],
      offset: 0,
      truncated: false,
      affiliations: [
        {
          type: 'qualifications',
          organization: { name: 'University of Oxford' },
          externalIds: [],
          sources: [],
        },
      ],
      requestedTypes: ['qualifications'],
    });

    const text = (orcidGetAffiliations.format!(output)[0] as { text: string }).text;
    // `present` here would assert an ongoing appointment ORCID never stated.
    expect(text).toContain('University of Oxford');
    expect(text).not.toContain('Dates:');
    expect(text).not.toContain('present');
  });

  it('renders a start-only entry of every type as its start date, never as present (#123)', () => {
    const types = [
      'employment',
      'education',
      'invited-positions',
      'distinctions',
      'memberships',
      'qualifications',
      'services',
    ];
    const output = orcidGetAffiliations.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      affiliationCount: types.length,
      totalCount: types.length,
      typeCounts: types.map((type) => ({ type, count: 1 })),
      offset: 0,
      truncated: false,
      affiliations: types.map((type, i) => ({
        type,
        organization: { name: `Org ${i}` },
        startDate: `200${i}-02-01`,
        externalIds: [],
        sources: [],
      })),
      requestedTypes: ['all'],
    });

    const text = (orcidGetAffiliations.format!(output)[0] as { text: string }).text;
    expect(text.match(/^ {2}Dates: .*$/gm)).toEqual(
      types.map((_, i) => `  Dates: Start: 200${i}-02-01`),
    );
    expect(text).not.toContain('present');
  });

  it('carries when each entry last changed on ORCID on both surfaces, omitted when ORCID sends none (#123)', async () => {
    const id = '0000-0002-6739-0176';
    mockGetAffiliations.mockResolvedValueOnce(
      normalizeAffiliationSection(
        {
          'affiliation-group': [
            {
              summaries: [
                {
                  'employment-summary': {
                    'role-title': 'Dottorandi',
                    'start-date': {
                      year: { value: '2018' },
                      month: { value: '11' },
                      day: { value: '01' },
                    },
                    'end-date': null,
                    organization: { name: 'Politecnico di MILANO' },
                    'last-modified-date': { value: 1629745273902 },
                  },
                },
                {
                  'employment-summary': {
                    'role-title': 'Undated change',
                    organization: { name: 'Politecnico di Milano' },
                    'last-modified-date': null,
                  },
                },
              ],
            },
          ],
        },
        'employment',
        id,
      ),
    );

    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: id,
      types: ['employment'],
    });

    expect(result.isError).toBeFalsy();
    const { affiliations } = result.structuredContent as { affiliations: object[] };
    expect(affiliations[0]).toMatchObject({
      role: 'Dottorandi',
      startDate: '2018-11-01',
      lastModifiedDate: '2021-08-23T19:01:13.902Z',
    });
    expect(affiliations[0]).not.toHaveProperty('endDate');
    expect(affiliations[1]).not.toHaveProperty('lastModifiedDate');
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain(
      '**Politecnico di MILANO**\n  Role: Dottorandi\n  Dates: Start: 2018-11-01\n  Last modified: 2021-08-23T19:01:13.902Z\n',
    );
    expect(text.match(/Last modified:/g)).toHaveLength(1);
    expect(text).not.toContain('present');
  });

  it('renders a closed range when both dates are present', () => {
    const output = orcidGetAffiliations.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      affiliationCount: 1,
      totalCount: 1,
      typeCounts: [{ type: 'education', count: 1 }],
      offset: 0,
      truncated: false,
      affiliations: [
        {
          type: 'education',
          organization: { name: 'Harvard University' },
          startDate: '1985',
          endDate: '1989',
          externalIds: [],
          sources: [],
        },
      ],
      requestedTypes: ['education'],
    });

    const text = (orcidGetAffiliations.format!(output)[0] as { text: string }).text;
    expect(text).toContain('Dates: 1985 – 1989');
    expect(text).not.toContain('present');
  });

  it('labels an end date when no start date was deposited', async () => {
    const id = '0000-0002-1825-0097';
    mockGetAffiliations.mockResolvedValueOnce(
      normalizeAffiliationSection(
        {
          'affiliation-group': [
            {
              summaries: [
                {
                  'employment-summary': {
                    'end-date': { year: { value: '2020' }, month: { value: '05' } },
                  },
                },
              ],
            },
          ],
        },
        'employment',
        id,
      ),
    );
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: id,
      types: ['employment'],
    });
    expect(result.isError).toBeFalsy();
    const [affiliation] = (result.structuredContent as { affiliations: object[] }).affiliations;
    expect(affiliation).toHaveProperty('endDate', '2020-05');
    expect(affiliation).not.toHaveProperty('startDate');
    expect(JSON.stringify(result.content)).toContain('Dates: End: 2020-05');
  });

  it('formats empty affiliations', () => {
    const output = orcidGetAffiliations.output.parse({
      orcidId: '0000-0002-1825-0097',
      orcidUri: 'https://orcid.org/0000-0002-1825-0097',
      affiliationCount: 0,
      totalCount: 0,
      typeCounts: [{ type: 'employment', count: 0 }],
      offset: 0,
      truncated: false,
      affiliations: [],
      requestedTypes: ['employment'],
    });

    const blocks = orcidGetAffiliations.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('**Total Affiliations:** 0');
  });

  it('exposes and renders organization region and affiliation externalIds on both surfaces, flattening line breaks (#93)', async () => {
    const forgedRegion = 'IN\r\n## Forged';
    const forgedType = 'issn\r\n## Forged';
    const forgedValue = '0021-9258\r\n## Forged';
    const forgedUrl = 'https://portal.issn.org/resource/ISSN/0021-9258\r\n## Forged';
    const forgedRel = 'self\r\n## Forged';
    mockGetAffiliations.mockResolvedValueOnce([
      {
        type: 'services',
        organization: {
          name: 'Journal of Biological Chemistry',
          city: 'Rockville',
          region: forgedRegion,
          country: 'US',
        },
        role: 'JBC Editorial Board Member',
        externalIds: [
          { type: forgedType, value: forgedValue, url: forgedUrl, relationship: forgedRel },
        ],
        sources: [],
      },
      {
        type: 'employment',
        organization: {
          name: 'Purdue University',
          city: 'West Lafayette',
          region: 'IN',
          country: 'US',
        },
        externalIds: [],
        sources: [],
      },
    ]);

    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: '0000-0002-1477-3165',
      types: ['services', 'employment'],
    });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      affiliations: { organization?: { region?: string }; externalIds: unknown[] }[];
    };
    expect(structured.affiliations[0]?.organization?.region).toBe(forgedRegion);
    expect(structured.affiliations[0]?.externalIds).toEqual([
      { type: forgedType, value: forgedValue, url: forgedUrl, relationship: forgedRel },
    ]);
    expect(structured.affiliations[1]?.organization?.region).toBe('IN');
    expect(structured.affiliations[1]?.externalIds).toEqual([]);
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('  Region: IN ## Forged\n');
    expect(text).toContain('  Region: IN\n');
    expect(text).toContain(
      '  IDs: issn ## Forged:0021-9258 ## Forged (https://portal.issn.org/resource/ISSN/0021-9258 ## Forged) [self ## Forged]\n',
    );
    expect(text.match(/^ {2}IDs:/gm)).toHaveLength(1);
    expect(text).not.toMatch(/^[ \t]*#+ Forged/m);
  });
});
