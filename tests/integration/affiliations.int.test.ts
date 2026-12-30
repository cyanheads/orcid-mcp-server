/**
 * @fileoverview Affiliation reads across sections that resolve record state and ones that don't.
 * @module tests/integration/affiliations.int.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getServerConfig } from '@/config/server-config.js';
import { orcidGetAffiliations } from '@/mcp-server/tools/definitions/get-affiliations.tool.js';
import { initOrcidServiceForTests } from './orcid-api-fixtures.js';

const OLD = '0000-0002-7759-8499';
const ID = '0000-0001-8143-9338';
const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
const empty = { 'affiliation-group': [] };
const summary = (key: string, role: string) => ({
  [key]: {
    'role-title': role,
    source: { 'source-orcid': { path: ID }, 'source-name': { value: 'Researcher' } },
  },
});
const services = {
  'affiliation-group': [
    { summaries: [summary('service-summary', 'Editor'), summary('service-summary', 'Chair')] },
  ],
};
const text = (result: { content: { type: string; text?: string }[] }) =>
  result.content.map((block) => block.text).join('\n');

let http: ReturnType<typeof createFetchMock>;
const paths = () => http.calls.map((call) => call.request.url.slice(BASE.length));

function redirected(body: unknown, path: string, id = ID) {
  return Object.defineProperties(Response.json(body), {
    redirected: { value: true },
    url: { value: `${BASE}/${id}/${path}` },
  });
}

beforeEach(() => {
  http = createFetchMock([
    ...['services', 'memberships', 'distinctions', 'invited-positions', 'qualifications'].map(
      (section) => ({
        match: `${BASE}/${OLD}/${section}`,
        respond: () => Response.json(empty),
      }),
    ),
    {
      match: `${BASE}/${OLD}/employments`,
      respond: () =>
        redirected(
          { 'affiliation-group': [{ summaries: [summary('employment-summary', 'Professor')] }] },
          'employments',
        ),
    },
    { match: `${BASE}/${OLD}/educations`, respond: () => redirected(empty, 'educations') },
    { match: `${BASE}/${ID}/services`, respond: () => Response.json(services) },
    { match: `${BASE}/${ID}/educations`, respond: () => Response.json(empty) },
    { match: `${BASE}/${ID}/memberships`, respond: () => Response.json(empty) },
  ]);
  http.install();
  initOrcidServiceForTests();
});
afterEach(() => http.restore());

describe('affiliation identity', () => {
  it('pages across the boundary after resolving a merged iD, even with the redirect last', async () => {
    const input = {
      orcid_id: `https://orcid.org/${OLD}`,
      types: ['services', 'memberships', 'services', 'employment'] as const,
    };
    for (const [offset, role] of ['Editor', 'Chair', 'Professor'].entries()) {
      const result = await runToolContract(orcidGetAffiliations, {
        ...input,
        types: [...input.types],
        limit: 1,
        offset,
      });
      expect(result.structuredContent).toMatchObject({
        orcidId: ID,
        affiliationCount: 1,
        totalCount: 3,
        offset,
        requestedTypes: ['services', 'memberships', 'employment'],
        typeCounts: [
          { type: 'services', count: 2 },
          { type: 'memberships', count: 0 },
          { type: 'employment', count: 1 },
        ],
        affiliations: [{ role, sources: [{ selfAsserted: true }] }],
        truncated: offset < 2,
      });
      expect(text(result)).toContain(`Role: ${role}`);
      expect(text(result)).toContain('**By Type:** services 2, memberships 0, employment 1');
      expect(text(result)).toContain(`**Returned:** 1 (offset ${offset})`);
      if (offset < 2) {
        expect(result.structuredContent).toMatchObject({ nextOffset: offset + 1 });
        expect(text(result)).toContain(`**Next Offset:** ${offset + 1}`);
      } else {
        expect(result.structuredContent).not.toHaveProperty('nextOffset');
        expect(text(result)).not.toContain('Next Offset');
      }
    }
    expect(paths()).not.toContain(`/${OLD}/person`);
  });

  it.each([2, 3])(
    'resolves before offset %i and composes the clamp, merge and past-end notices',
    async (offset) => {
      http.route({
        match: `${BASE}/${OLD}/person`,
        respond: () => redirected({ name: null }, 'person'),
      });
      const result = await runToolContract(orcidGetAffiliations, {
        orcid_id: OLD,
        types: ['services'],
        offset,
        limit: 1001,
      });
      expect(result.structuredContent).toMatchObject({
        orcidId: ID,
        totalCount: 2,
        affiliationCount: 0,
        affiliations: [],
        truncated: false,
        typeCounts: [{ type: 'services', count: 2 }],
      });
      expect(result.structuredContent).not.toHaveProperty('nextOffset');
      for (const part of ['is deprecated', 'effective cap 1000', 'totalCount (2)']) {
        expect(result.structuredContent).toMatchObject({ notice: expect.stringContaining(part) });
        expect(text(result)).toContain(part);
      }
      expect(text(result)).not.toContain('No affiliations found');
      expect(paths()).toEqual([`/${OLD}/services`, `/${OLD}/person`, `/${ID}/services`]);
    },
  );

  it('does not probe an empty page of an otherwise populated section', async () => {
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: ID,
      types: ['services'],
      offset: 2,
    });
    expect(result.structuredContent).toMatchObject({ totalCount: 2, affiliationCount: 0 });
    expect(paths()).toEqual([`/${ID}/services`]);
  });

  it('replays only the unresolved sections of all under the primary iD', async () => {
    const sections = ['invited-positions', 'distinctions', 'qualifications'];
    http.route(
      ...sections.map((section) => ({
        match: `${BASE}/${ID}/${section}`,
        respond: () => Response.json(empty),
      })),
    );
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: OLD,
      types: ['all'],
    });
    expect(result.structuredContent).toMatchObject({
      orcidId: ID,
      orcidUri: `https://orcid.org/${ID}`,
      affiliations: [
        { role: 'Professor' },
        { role: 'Editor', sources: [{ selfAsserted: true }] },
        { role: 'Chair' },
      ],
      notice: expect.stringContaining(OLD),
    });
    expect(text(result)).toContain(`https://orcid.org/${ID}`);
    expect(text(result)).toContain(OLD);
    expect(text(result)).toContain('Researcher (self-asserted)');
    const unresolved = [
      'invited-positions',
      'distinctions',
      'memberships',
      'qualifications',
      'services',
    ];
    expect(paths()).toEqual([
      ...['employments', 'educations', ...unresolved].map((s) => `/${OLD}/${s}`),
      ...unresolved.map((s) => `/${ID}/${s}`),
    ]);
  });

  it('resolves an empty nonredirecting selection once even when the primary is empty', async () => {
    http.route({
      match: `${BASE}/${OLD}/person`,
      respond: () => redirected({ name: null }, 'person'),
    });
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: OLD,
      types: ['memberships'],
    });
    expect(result.structuredContent).toMatchObject({
      orcidId: ID,
      notice: expect.stringContaining('is deprecated'),
    });
    expect(text(result)).toContain('No affiliations found');
    expect(text(result)).toContain(OLD);
    expect(paths()).toEqual([`/${OLD}/memberships`, `/${OLD}/person`, `/${ID}/memberships`]);
  });

  it('distinguishes a missing profile from an empty public selection', async () => {
    http.route({
      match: `${BASE}/${OLD}/person`,
      respond: () => new Response(null, { status: 404 }),
    });
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: OLD,
      types: ['services'],
    });
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.NotFound,
        data: {
          reason: 'profile_not_found',
          recovery: { hint: expect.stringContaining('orcid_search_researchers') },
        },
      },
    });
    expect(text(result)).toContain('orcid_search_researchers');
  });

  it('qualifies an empty selection when the identity check fails', async () => {
    http.route({
      match: `${BASE}/${ID}/person`,
      respond: () => new Response(null, { status: 403 }),
    });
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: ID,
      types: ['memberships'],
    });
    expect(result.structuredContent).toMatchObject({
      affiliationCount: 0,
      notice: expect.stringContaining('this empty result are unconfirmed'),
    });
    expect(text(result)).toContain('call again before relying on this answer');
  });

  it('propagates cancellation while checking an empty selection', async () => {
    const controller = new AbortController();
    http.route({
      match: `${BASE}/${OLD}/person`,
      respond: () => {
        controller.abort();
        throw controller.signal.reason;
      },
    });
    const result = await runToolContract(
      orcidGetAffiliations,
      { orcid_id: OLD, types: ['services'] },
      { context: { signal: controller.signal } },
    );
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(paths()).toEqual([`/${OLD}/services`, `/${OLD}/person`]);
  });

  it('rejects a replay redirect to a different primary', async () => {
    http.route({
      match: `${BASE}/${ID}/distinctions`,
      respond: () => redirected(empty, 'distinctions', '0000-0002-1825-0097'),
    });
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: OLD,
      types: ['distinctions', 'education'],
    });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_upstream_response', retryable: false } },
    });
    expect(paths().at(-1)).toBe(`/${ID}/distinctions`);
  });

  it('keeps summaries in a group distinct and skips /person on a populated section', async () => {
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: ID,
      types: ['services', 'memberships', 'services'],
    });
    expect(result.structuredContent).toMatchObject({
      requestedTypes: ['services', 'memberships'],
      affiliations: [{ role: 'Editor' }, { role: 'Chair' }],
    });
    expect(text(result)).toContain('Researcher (self-asserted)');
    expect(paths()).toEqual([`/${ID}/services`, `/${ID}/memberships`]);
  });

  it('accepts an empty education alongside an empty membership without a probe', async () => {
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: ID,
      types: ['memberships', 'education'],
    });
    expect(result.structuredContent).toMatchObject({ orcidId: ID, affiliationCount: 0 });
    expect(text(result)).toContain('No affiliations found');
    expect(paths()).toEqual([`/${ID}/memberships`, `/${ID}/educations`]);
  });
});
