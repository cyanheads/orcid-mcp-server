/**
 * @fileoverview A record ORCID reactivated without restoring its name still carries the
 * placeholder ORCID writes on deactivation, "Given Names Deactivated" / "Family Name Deactivated".
 * The profile tool, the profile resource, search, and the resolver report that name as unknown —
 * never as the person's name, never graded as a name match — through the real service and
 * normalizers against a faked upstream answering with what ORCID returned for
 * 0000-0003-4809-810X on 2026-12-16. Routes match by path, so the cases hold whatever query a
 * search sends; each search case compares its requests with the same page carrying real names.
 * @module tests/integration/deactivation-placeholder.int.test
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
import { orcidGetProfile } from '@/mcp-server/tools/definitions/get-profile.tool.js';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import { orcidSearchResearchers } from '@/mcp-server/tools/definitions/search-researchers.tool.js';
import { initOrcidServiceForTests } from './orcid-api-fixtures.js';

const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');

/** Reactivated with ORCID's placeholder name and no credit name. */
const PLACEHOLDER = '0000-0003-4809-810X';
/** Constructed, checksum-valid: a placeholder record that publishes a credit name. */
const CREDITED = '0000-0003-9044-0044';
/** Constructed, checksum-valid: deprecated, merged into {@link PLACEHOLDER}. */
const MERGED = '0000-0003-9036-0036';
const CARBERRY = '0000-0002-1825-0097';

const PLACEHOLDER_NAME = {
  'given-names': { value: 'Given Names Deactivated' },
  'family-name': { value: 'Family Name Deactivated' },
  'credit-name': null,
  source: null,
  visibility: 'public',
  path: PLACEHOLDER,
};

/** `/person` of {@link PLACEHOLDER} as ORCID served it. */
const PERSON = {
  name: PLACEHOLDER_NAME,
  'other-names': { 'other-name': [] },
  biography: null,
  'researcher-urls': { 'researcher-url': [] },
  emails: { email: [] },
  addresses: { address: [{ country: { value: 'CL' }, visibility: 'public', 'put-code': 266758 }] },
  keywords: { keyword: [] },
  'external-identifiers': { 'external-identifier': [] },
};

const HISTORY = {
  'creation-method': 'MEMBER_REFERRED',
  'submission-date': { value: 1415357313461 },
  'last-modified-date': { value: 1465226976952 },
  claimed: true,
  'deactivation-date': null,
  'verified-email': true,
  'verified-primary-email': true,
};

/** One search page as ORCID's expanded search returned it: two placeholder rows and Carberry. */
const searchPage = (names: 'placeholder' | 'real') => ({
  'num-found': 3,
  'expanded-result': [
    {
      'orcid-id': PLACEHOLDER,
      'given-names': names === 'placeholder' ? 'Given Names Deactivated' : 'Rodrigo',
      'family-names': names === 'placeholder' ? 'Family Name Deactivated' : 'Quiroz',
      'credit-name': null,
      'other-name': [],
      email: [],
      'institution-name': [
        'Pontificia Universidad Católica de Valparaíso',
        'Universidad Viña del Mar',
      ],
    },
    {
      'orcid-id': CARBERRY,
      'given-names': 'Josiah',
      'family-names': 'Carberry',
      'credit-name': null,
      'other-name': [],
      email: [],
      'institution-name': ['Brown University'],
    },
    {
      'orcid-id': CREDITED,
      'given-names': names === 'placeholder' ? 'Given Names Deactivated' : 'Wenjie',
      'family-names': names === 'placeholder' ? 'Family Name Deactivated' : 'Hou',
      'credit-name': 'W. Hou',
      'other-name': [],
      email: [],
      'institution-name': [],
    },
  ],
});

const CSV = [
  'orcid,current-institution-affiliation-name,past-institution-affiliation-name',
  `${PLACEHOLDER},Universidad Viña del Mar,"Pontificia Universidad Católica de Valparaíso"`,
  `${CARBERRY},Brown University,`,
  `${CREDITED},,`,
].join('\n');

const DEACTIVATED = `ORCID iD ${PLACEHOLDER} was deactivated: ORCID replaced the name on this record with a placeholder, so the person's name is not available.`;
const DEACTIVATED_PAGE = `ORCID's search index lists ORCID iDs ${PLACEHOLDER} and ${CREDITED} under the placeholder name ORCID writes on deactivation, so no names are given for them here; orcid_get_profile shows each record's current state.`;

/** Which names the search routes answer with; switched per test. */
let names: 'placeholder' | 'real' = 'placeholder';
let http: FetchMockHarness;

beforeAll(() => {
  http = createFetchMock([
    { match: `${BASE}/${PLACEHOLDER}/person`, respond: () => Response.json(PERSON) },
    {
      match: `${BASE}/${PLACEHOLDER}/record`,
      respond: () => Response.json({ person: PERSON, history: HISTORY }),
    },
    {
      match: `${BASE}/${MERGED}/person`,
      respond: () => {
        const response = Response.json(PERSON);
        Object.defineProperties(response, {
          redirected: { value: true },
          url: { value: `${BASE}/${PLACEHOLDER}/person` },
        });
        return response;
      },
    },
    {
      match: (request) => request.url.startsWith(`${BASE}/expanded-search/`),
      respond: () => Response.json(searchPage(names)),
    },
    {
      match: (request) => request.url.startsWith(`${BASE}/csv-search/`),
      respond: () => new Response(CSV, { headers: { 'Content-Type': 'text/csv' } }),
    },
  ]);
  http.install();
  initOrcidServiceForTests();
});

afterAll(() => http.restore());

let firstCall = 0;
beforeEach(() => {
  names = 'placeholder';
  firstCall = http.calls.length;
});

/** URLs (after the API base) of the upstream requests the current test made, in order. */
const requested = () => http.calls.slice(firstCall).map((c) => c.request.url.slice(BASE.length));

const text = (result: { content: { type: string; text?: string }[] }) =>
  result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');

/** Run `call` on the placeholder page and on the same page with real names; both request lists. */
async function againstRealNames<T>(call: () => Promise<T>) {
  const placeholder = await call();
  const placeholderRequests = requested();
  firstCall = http.calls.length;
  names = 'real';
  const real = await call();
  return { placeholder, real, placeholderRequests, realRequests: requested() };
}

describe('orcid_get_profile', () => {
  const EMPTY = `This profile has no public other names, biography, keywords, researcher URLs, external identifiers, or email addresses. Researchers set ORCID visibility per field, so a section can be private rather than empty.`;

  it('omits the placeholder, says why, and keeps name out of the sections that may be private', async () => {
    const result = await runToolContract(orcidGetProfile, { orcid_id: PLACEHOLDER });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      orcidId: PLACEHOLDER,
      orcidUri: `https://orcid.org/${PLACEHOLDER}`,
      otherNames: [],
      keywords: [],
      researcherUrls: [],
      externalIdentifiers: [],
      emails: [],
      countries: ['CL'],
      notice: `${DEACTIVATED} ${EMPTY}`,
    });
    expect(text(result)).not.toContain('Given Names Deactivated');
    expect(text(result)).not.toContain('**Name:**');
    expect(requested()).toEqual([`/${PLACEHOLDER}/person`]);
  });

  it('says the same with include_history, from /record alone', async () => {
    const result = await runToolContract(orcidGetProfile, {
      orcid_id: PLACEHOLDER,
      include_history: true,
    });

    expect(result.structuredContent).toMatchObject({
      notice: `${DEACTIVATED} ${EMPTY}`,
      history: { claimed: true, creationMethod: 'MEMBER_REFERRED' },
    });
    expect(result.structuredContent).not.toHaveProperty('familyName');
    expect(requested()).toEqual([`/${PLACEHOLDER}/record`]);
  });

  it('names the primary iD after the merged-iD sentence when a deprecated iD lands on the placeholder', async () => {
    const result = await runToolContract(orcidGetProfile, { orcid_id: MERGED });

    expect((result.structuredContent as { notice: string }).notice).toBe(
      `ORCID iD ${MERGED} is deprecated: ORCID merged it into ${PLACEHOLDER}, and this response reports that primary record. Use ${PLACEHOLDER} in later calls. ${DEACTIVATED} ${EMPTY}`,
    );
  });
});

describe('the profile resource', () => {
  it('fails profile_not_found and says the record was deactivated', async () => {
    const ctx = createMockContext({ errors: researcherProfileResource.errors });
    const params = researcherProfileResource.params!.parse({ orcid_id: PLACEHOLDER });

    await expect(researcherProfileResource.handler(params, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      message: `No public name for ORCID iD ${PLACEHOLDER}: the record was deactivated, and ORCID replaced its name with a placeholder.`,
      data: { reason: 'profile_not_found' },
    });
  });
});

describe('orcid_search_researchers', () => {
  it('omits the placeholder names, names every such iD in one sentence, and sends the same requests', async () => {
    const run = () =>
      runToolContract(orcidSearchResearchers, { family_name: 'Family Name Deactivated', rows: 3 });
    const { placeholder, real, placeholderRequests, realRequests } = await againstRealNames(run);

    const page = placeholder.structuredContent as {
      results: Record<string, unknown>[];
      rows: number;
      numFound: number;
      notice?: string;
    };
    expect(page.results.map((r) => r.orcidId)).toEqual([PLACEHOLDER, CARBERRY, CREDITED]);
    expect(page.rows).toBe(3);
    expect(page.numFound).toBe(3);
    expect(page.results[0]).toMatchObject({
      institutionNames: [
        'Pontificia Universidad Católica de Valparaíso',
        'Universidad Viña del Mar',
      ],
      currentInstitutionNames: ['Universidad Viña del Mar'],
    });
    expect(page.results[2]).toMatchObject({ creditName: 'W. Hou' });
    for (const row of [page.results[0], page.results[2]]) {
      expect(row).not.toHaveProperty('givenNames');
      expect(row).not.toHaveProperty('familyNames');
    }
    expect(page.results[1]).toMatchObject({ givenNames: 'Josiah', familyNames: 'Carberry' });
    expect(JSON.stringify(page.results)).not.toContain('Deactivated');
    expect(page.notice).toContain(DEACTIVATED_PAGE);
    // Headings fall back to the credit name, then the iD.
    expect(text(placeholder)).toContain(`### ${PLACEHOLDER}\n`);
    expect(text(placeholder)).toContain('### W. Hou\n');
    expect(text(placeholder)).toContain(DEACTIVATED_PAGE);

    expect(placeholderRequests).toEqual(realRequests);
    expect((real.structuredContent as { notice?: string }).notice ?? '').not.toContain(
      "ORCID's search index lists",
    );
  });
});

describe('orcid_resolve_researcher', () => {
  it('grades the placeholder as no name match, names every such candidate, and sends the same requests', async () => {
    const run = () => runToolContract(orcidResolveResearcher, { name: 'Family Name Deactivated' });
    const { placeholder, real, placeholderRequests, realRequests } = await againstRealNames(run);

    const { candidates, notice } = placeholder.structuredContent as {
      candidates: Record<string, unknown>[];
      notice?: string;
    };
    expect(candidates.map((c) => [c.orcidId, c.nameMatchType])).toEqual([
      [PLACEHOLDER, 'none'],
      [CARBERRY, 'none'],
      [CREDITED, 'none'],
    ]);
    expect(candidates[0]).not.toHaveProperty('familyNames');
    expect(candidates[2]).toMatchObject({ creditName: 'W. Hou' });
    expect(JSON.stringify(candidates)).not.toContain('Deactivated');
    expect(notice).toContain(DEACTIVATED_PAGE);
    expect(text(placeholder)).toContain(`### 1. ${PLACEHOLDER}\n`);

    expect(placeholderRequests).toEqual(realRequests);
    expect((real.structuredContent as { notice?: string }).notice ?? '').not.toContain(
      "ORCID's search index lists",
    );
  });
});
