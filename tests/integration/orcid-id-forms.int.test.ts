/**
 * @fileoverview ORCID iD caller forms end to end (#57, #94): every accepted `orcid_id` form —
 * hyphenated and 16-character unhyphenated, lowercase check digit, scheme-less, `www.` host,
 * trailing slash, surrounding whitespace — runs the real schema, handler, service, and
 * normalizer against a faked upstream that answers only the canonical uppercase-`X` hyphenated
 * path, so a form that reached the API un-normalized fails the request. Resources take the
 * bare iD (hyphenated or 16-character unhyphenated) in either check-digit case.
 * @module tests/integration/orcid-id-forms.int.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { FetchMockHarness } from '@cyanheads/mcp-ts-core/testing';
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import { orcidSearchResearchers } from '@/mcp-server/tools/definitions/search-researchers.tool.js';
import { initOrcidServiceForTests } from './orcid-api-fixtures.js';

const CANONICAL_ID = '0000-0001-9161-999X';
const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');

const PERSON = {
  name: { 'given-names': { value: 'Jennifer' }, 'family-name': { value: 'Doudna' } },
};
const WORKS = {
  group: [
    {
      'work-summary': [
        {
          'put-code': 1,
          title: { title: { value: 'A programmable dual-RNA-guided DNA endonuclease' } },
          type: 'journal-article',
        },
      ],
    },
  ],
};

let http: FetchMockHarness;

beforeAll(() => {
  // Only the canonical path routes; any other request throws, failing the call.
  http = createFetchMock([
    {
      method: 'GET',
      match: `${BASE}/${CANONICAL_ID}/person`,
      respond: () => Response.json(PERSON),
    },
    { method: 'GET', match: `${BASE}/${CANONICAL_ID}/works`, respond: () => Response.json(WORKS) },
    {
      method: 'GET',
      match: (request) => request.url.startsWith(`${BASE}/${CANONICAL_ID}/works/`),
      respond: () => Response.json({ bulk: [] }),
    },
    {
      method: 'GET',
      match: (request) =>
        [
          'employments',
          'educations',
          'invited-positions',
          'distinctions',
          'memberships',
          'qualifications',
          'services',
        ].some((section) => request.url === `${BASE}/${CANONICAL_ID}/${section}`),
      respond: () => Response.json({ 'last-modified-date': null, 'affiliation-group': [] }),
    },
    {
      method: 'GET',
      match: (request) =>
        ['fundings', 'peer-reviews', 'research-resources'].some(
          (section) => request.url === `${BASE}/${CANONICAL_ID}/${section}`,
        ),
      respond: () => Response.json({ group: [] }),
    },
  ]);
  http.install();
  initOrcidServiceForTests();
});

afterAll(() => {
  http.restore();
});

/** Every accepted tool form the advertised JSON Schema pattern must also admit. */
const PATTERN_FORMS = [
  '0000-0001-9161-999x',
  'orcid.org/0000-0001-9161-999X',
  'https://www.orcid.org/0000-0001-9161-999X',
  'https://orcid.org/0000-0001-9161-999X/',
  // Regression: these forms resolve today and keep resolving.
  CANONICAL_ID,
  'https://orcid.org/0000-0001-9161-999X',
  'http://orcid.org/0000-0001-9161-999X',
  // 16-character unhyphenated forms (#94).
  '000000019161999X',
  '000000019161999x',
  'https://orcid.org/000000019161999X',
  'http://orcid.org/000000019161999x',
  'https://www.orcid.org/000000019161999X/',
  'orcid.org/000000019161999X/',
];

describe('orcid_get_profile — orcid_id caller forms (#57, #94)', () => {
  it.each([...PATTERN_FORMS, ' 0000-0001-9161-999X ', ' 000000019161999X '])(
    'resolves %j to the canonical iD over the uppercase-X upstream path',
    async (orcidId) => {
      const before = http.calls.length;
      const result = await runToolContract(orcidGetProfile, { orcid_id: orcidId });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        orcidId: CANONICAL_ID,
        orcidUri: `https://orcid.org/${CANONICAL_ID}`,
        familyName: 'Doudna',
      });
      const text = result.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('\n');
      expect(text).toContain(`## ORCID Profile: ${CANONICAL_ID}`);
      expect(text).toContain(`**ORCID URI:** https://orcid.org/${CANONICAL_ID}`);
      const requests = http.calls.slice(before).map((call) => new URL(call.request.url).pathname);
      expect(requests).toEqual([new URL(`${BASE}/${CANONICAL_ID}/person`).pathname]);
    },
  );

  it.each([
    '0000-0000-0000-0000',
    '0000-0002-1825-009x',
    '0000000000000000',
    '000000021825009x',
    'https://orcid.org/0000000000000000',
  ])('rejects %j with only the checksum message, before any upstream call', async (orcidId) => {
    const before = http.calls.length;
    const result = await runToolContract(orcidGetProfile, { orcid_id: orcidId });

    expect(result.isError).toBe(true);
    const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    expect(text).toContain(
      'The ORCID iD is invalid — its ISO 7064 check digit does not match. Verify the iD and try again.',
    );
    expect(text).not.toContain('Must be a valid ORCID iD');
    expect(http.calls.length).toBe(before);
  });

  it.each([
    'not-an-orcid',
    '',
    '   ',
    '00000001916199',
    '00000001916199990',
    '0000-00019161-999X',
    '0000-0001-9161999X',
    '0000 0001 9161 999X',
    'HTTPS://ORCID.ORG/0000-0001-9161-999X',
    'HTTPS://ORCID.ORG/000000019161999X',
  ])('rejects %j with only the shape message, before any upstream call', async (orcidId) => {
    const before = http.calls.length;
    const result = await runToolContract(orcidGetProfile, { orcid_id: orcidId });

    expect(result.isError).toBe(true);
    const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    expect(text).toContain(
      'Must be a valid ORCID iD (e.g. 0000-0001-2345-6789) or full ORCID URI.',
    );
    expect(text).not.toContain('ISO 7064');
    expect(http.calls.length).toBe(before);
  });

  it('advertises an inputSchema pattern that admits every accepted form', () => {
    const inputSchema = z.toJSONSchema(orcidGetProfile.input) as unknown as {
      properties: { orcid_id: { pattern: string } };
    };
    const pattern = new RegExp(inputSchema.properties.orcid_id.pattern);
    for (const form of PATTERN_FORMS) expect(pattern.test(form)).toBe(true);
  });
});

describe('every orcid_id tool — canonical upstream path (#57, #94)', () => {
  const tools = [
    { definition: orcidGetProfile, extra: {} },
    { definition: orcidGetWorks, extra: {} },
    { definition: orcidGetWorkDetail, extra: { put_codes: [1] } },
    { definition: orcidGetAffiliations, extra: {} },
    { definition: orcidGetFunding, extra: {} },
    { definition: orcidGetPeerReviews, extra: {} },
    { definition: orcidGetResearchResources, extra: {} },
  ];

  for (const { definition, extra } of tools) {
    it.each([
      '0000-0001-9161-999x',
      CANONICAL_ID,
      'https://orcid.org/0000-0001-9161-999X',
      'http://orcid.org/0000-0001-9161-999X',
      '000000019161999X',
      '000000019161999x',
      ' 000000019161999X ',
      'https://orcid.org/000000019161999X',
      'http://orcid.org/000000019161999x',
      'https://www.orcid.org/000000019161999X/',
      'orcid.org/000000019161999X/',
    ])(
      `${definition.name} sends %j as the canonical hyphenated uppercase-X iD`,
      async (orcidId) => {
        const before = http.calls.length;
        const result = await runToolContract(definition, { orcid_id: orcidId, ...extra });

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          orcidId: CANONICAL_ID,
          orcidUri: `https://orcid.org/${CANONICAL_ID}`,
        });
        const text = result.content
          .map((block) => (block.type === 'text' ? block.text : ''))
          .join('\n');
        expect(text).toContain(CANONICAL_ID);
        const urls = http.calls.slice(before).map((call) => call.request.url);
        expect(urls.length).toBeGreaterThan(0);
        for (const url of urls) expect(url.startsWith(`${BASE}/${CANONICAL_ID}/`)).toBe(true);
      },
    );
  }
});

describe('every orcid_id tool — orcid input alias (#164)', () => {
  const tools = [
    { definition: orcidGetProfile, extra: {} },
    { definition: orcidGetWorks, extra: {} },
    { definition: orcidGetWorkDetail, extra: { put_codes: [1] } },
    { definition: orcidGetAffiliations, extra: {} },
    { definition: orcidGetFunding, extra: {} },
    { definition: orcidGetPeerReviews, extra: {} },
    { definition: orcidGetResearchResources, extra: {} },
  ];

  for (const { definition, extra } of tools) {
    const callTool = (args: Record<string, unknown>) =>
      runToolContract(definition as Parameters<typeof runToolContract>[0], args);

    it(`${definition.name} accepts orcid alias (bare, URI, unhyphenated) and uppercase ORCID`, async () => {
      const canonical = await callTool({ orcid_id: CANONICAL_ID, ...extra });
      expect(canonical.isError).toBeFalsy();

      for (const [key, value] of [
        ['orcid', CANONICAL_ID],
        ['orcid', 'https://orcid.org/0000-0001-9161-999X'],
        ['orcid', '000000019161999x'],
        ['ORCID', CANONICAL_ID],
      ] as const) {
        const before = http.calls.length;
        const aliased = await callTool({ [key]: value, ...extra });

        expect(aliased.isError).toBeFalsy();
        expect(aliased.structuredContent).toEqual(canonical.structuredContent);
        expect(aliased.content).toEqual(canonical.content);
        const urls = http.calls.slice(before).map((call) => call.request.url);
        expect(urls.length).toBeGreaterThan(0);
        for (const url of urls) expect(url.startsWith(`${BASE}/${CANONICAL_ID}/`)).toBe(true);
      }
    });

    it(`${definition.name} rejects malformed and checksum-invalid orcid values before I/O`, async () => {
      const before = http.calls.length;
      const malformed = await callTool({ orcid: 'not-an-id', ...extra });
      expect(malformed.isError).toBe(true);
      const malformedText = malformed.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('');
      expect(malformedText).toContain(
        'Must be a valid ORCID iD (e.g. 0000-0001-2345-6789) or full ORCID URI.',
      );

      const badChecksum = await callTool({
        orcid: '0000-0000-0000-0000',
        ...extra,
      });
      expect(badChecksum.isError).toBe(true);
      const checksumText = badChecksum.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('');
      expect(checksumText).toContain(
        'The ORCID iD is invalid — its ISO 7064 check digit does not match. Verify the iD and try again.',
      );
      expect(http.calls.length).toBe(before);
    });

    it(`${definition.name} rejects orcid alongside orcid_id, orcidId, or ORCID before I/O`, async () => {
      const before = http.calls.length;
      const withCanonical = await callTool({
        orcid: CANONICAL_ID,
        orcid_id: CANONICAL_ID,
        ...extra,
      });
      expect(withCanonical.isError).toBe(true);
      expect(
        withCanonical.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
      ).toContain('orcid is an alias of orcid_id; send one of them, not both.');

      const withCamel = await callTool({
        orcid: CANONICAL_ID,
        orcidId: CANONICAL_ID,
        ...extra,
      });
      expect(withCamel.isError).toBe(true);
      expect(
        withCamel.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
      ).toContain('orcid_id');

      const withUpper = await callTool({
        orcid: CANONICAL_ID,
        ORCID: CANONICAL_ID,
        ...extra,
      });
      expect(withUpper.isError).toBe(true);
      expect(
        withUpper.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
      ).toContain('orcid_id');
      expect(http.calls.length).toBe(before);
    });

    it(`${definition.name} leaves advertised inputSchema unchanged (no orcid property)`, () => {
      const schema = z.toJSONSchema(definition.input) as unknown as {
        properties: Record<string, unknown>;
      };
      expect(schema.properties).toHaveProperty('orcid_id');
      expect(schema.properties).not.toHaveProperty('orcid');
    });
  }

  it('keeps orcid rejected as an unrecognized key on search and resolver tools', async () => {
    const before = http.calls.length;
    const searchResult = await runToolContract(
      orcidSearchResearchers as Parameters<typeof runToolContract>[0],
      {
        orcid: CANONICAL_ID,
        family_name: 'Doudna',
      },
    );
    expect(searchResult.isError).toBe(true);
    expect(
      searchResult.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
    ).toContain('orcid');

    const resolveResult = await runToolContract(
      orcidResolveResearcher as Parameters<typeof runToolContract>[0],
      {
        orcid: CANONICAL_ID,
        name: 'Jennifer Doudna',
      },
    );
    expect(resolveResult.isError).toBe(true);
    expect(
      resolveResult.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
    ).toContain('orcid');
    expect(http.calls.length).toBe(before);
  });
});

describe('researcher resources — bare orcid_id forms (#57, #94)', () => {
  it.each(['0000-0001-9161-999x', '000000019161999X', '000000019161999x'])(
    'resolves orcid://researcher/%s/profile over the canonical hyphenated uppercase-X path',
    async (orcidId) => {
      const before = http.calls.length;
      const params = researcherProfileResource.params!.parse({ orcid_id: orcidId });
      const ctx = createMockContext({ errors: researcherProfileResource.errors });
      const result = await researcherProfileResource.handler(params, ctx);

      expect(result).toMatchObject({
        orcidId: CANONICAL_ID,
        orcidUri: `https://orcid.org/${CANONICAL_ID}`,
        familyName: 'Doudna',
      });
      const requests = http.calls.slice(before).map((call) => new URL(call.request.url).pathname);
      expect(requests).toEqual([new URL(`${BASE}/${CANONICAL_ID}/person`).pathname]);
    },
  );

  it.each(['0000-0001-9161-999x', '000000019161999X', '000000019161999x'])(
    'resolves orcid://researcher/%s/works over the canonical hyphenated uppercase-X path',
    async (orcidId) => {
      const before = http.calls.length;
      const params = researcherWorksResource.params!.parse({ orcid_id: orcidId });
      const ctx = createMockContext({ errors: researcherWorksResource.errors });
      const result = await researcherWorksResource.handler(params, ctx);

      expect(result).toMatchObject({
        orcidId: CANONICAL_ID,
        orcidUri: `https://orcid.org/${CANONICAL_ID}`,
        workCount: 1,
      });
      const requests = http.calls.slice(before).map((call) => new URL(call.request.url).pathname);
      expect(requests).toEqual([new URL(`${BASE}/${CANONICAL_ID}/works`).pathname]);
    },
  );

  it.each(['0000-0000-0000-0000', '0000000000000000'])(
    'rejects checksum-invalid bare iD %j on profile resource with InvalidParams, before any upstream call',
    async (orcidId) => {
      const before = http.calls.length;
      const params = researcherProfileResource.params!.parse({ orcid_id: orcidId });
      const err = await Promise.resolve(
        researcherProfileResource.handler(
          params,
          createMockContext({ errors: researcherProfileResource.errors }),
        ),
      ).catch((e: unknown) => e);

      expect(err).toMatchObject({
        code: JsonRpcErrorCode.InvalidParams,
        message:
          'The ORCID iD 0000-0000-0000-0000 is invalid — its ISO 7064 check digit does not match. Verify the iD and try again.',
        data: { reason: 'invalid_orcid_id' },
      });
      expect(http.calls.length).toBe(before);
    },
  );

  it.each(['0000-0000-0000-0000', '0000000000000000'])(
    'rejects checksum-invalid bare iD %j on works resource with InvalidParams, before any upstream call',
    async (orcidId) => {
      const before = http.calls.length;
      const params = researcherWorksResource.params!.parse({ orcid_id: orcidId });
      const err = await Promise.resolve(
        researcherWorksResource.handler(
          params,
          createMockContext({ errors: researcherWorksResource.errors }),
        ),
      ).catch((e: unknown) => e);

      expect(err).toMatchObject({
        code: JsonRpcErrorCode.InvalidParams,
        message:
          'The ORCID iD 0000-0000-0000-0000 is invalid — its ISO 7064 check digit does not match. Verify the iD and try again.',
        data: { reason: 'invalid_orcid_id' },
      });
      expect(http.calls.length).toBe(before);
    },
  );

  it.each([
    'https://orcid.org/000000019161999X',
    'orcid.org/000000019161999X',
    '000000019161999X/',
    '0000-00019161-999X',
    '0000 0001 9161 999X',
    '00000001916199',
  ])('rejects malformed or URI-wrapped %j on both resource param schemas', (orcidId) => {
    for (const def of [researcherProfileResource, researcherWorksResource]) {
      const result = def.params!.safeParse({ orcid_id: orcidId });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.map((issue) => issue.message)).toEqual([
          'Must be a bare ORCID iD (e.g. 0000-0001-2345-6789).',
        ]);
      }
    }
  });
});
