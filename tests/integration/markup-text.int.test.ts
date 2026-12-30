/**
 * @fileoverview End-to-end coverage of the plain-text boundary: upstream text is faked at the
 * `fetch` boundary, so the real service and normalizers run. Titles and abstracts with inline
 * markup (#37) are checked for clean text on the works, work-detail, funding, and
 * research-resource tools and the works resource; the deposited citation is the one field
 * relayed verbatim. Markup a record stores entity-encoded (#126) is checked on the works and
 * work-detail tools and the works resource. Organization, institution, and biography text carrying character
 * references (#120) is checked for decoded text on every tool and resource that returns it.
 * @module tests/integration/markup-text.int.test
 */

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
import {
  createOrcidFetchMock,
  initOrcidServiceForTests,
  MARKUP_BIBTEX,
  MARKUP_ID,
} from './orcid-api-fixtures.js';

const CLEAN_TITLE = 'Amplified genome editing by in vivo editor production';

let http: FetchMockHarness;

beforeAll(() => {
  http = createOrcidFetchMock();
  http.install();
  initOrcidServiceForTests();
});

afterAll(() => {
  http.restore();
});

const textOf = (result: { content: { type: string; text?: string }[] }) =>
  result.content.map((block) => block.text ?? '').join('');

describe('markup in ORCID free text', () => {
  it('orcid_get_works returns the cleaned title and journal on both surfaces', async () => {
    const result = await runToolContract(orcidGetWorks, { orcid_id: MARKUP_ID });
    const [work] = (
      result.structuredContent as { works: { title?: string; journalTitle?: string }[] }
    ).works;

    expect(work?.title).toBe(CLEAN_TITLE);
    expect(work?.journalTitle).toBe('bioRxiv');
    const text = textOf(result);
    expect(text).toContain(`### ${CLEAN_TITLE}`);
    expect(text).toContain('**Journal:** bioRxiv');
    expect(text).not.toMatch(/<\/?i>/);
  });

  it('orcid_get_work_detail cleans the title, subtitle, and abstract but not the citation', async () => {
    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: MARKUP_ID,
      put_codes: [215_949_395],
    });
    const [work] = (
      result.structuredContent as {
        works: {
          title?: string;
          subtitle?: string;
          abstract?: string;
          citation?: { value: string };
        }[];
      }
    ).works;

    expect(work?.title).toBe(CLEAN_TITLE);
    expect(work?.subtitle).toBe('in Arabidopsis');
    expect(work?.abstract).toBe('Background Group I introns. Results Heavy atoms.');
    expect(work?.citation?.value).toBe(MARKUP_BIBTEX);

    const text = textOf(result);
    expect(text).toContain(`## ${CLEAN_TITLE}`);
    expect(text).toContain('**Subtitle:** in Arabidopsis');
    expect(text).toContain('**Abstract:**\n> Background Group I introns. Results Heavy atoms.');
    // The citation renders verbatim inside its fenced block — the only markup left.
    expect(text).toContain(`\`\`\`\n${MARKUP_BIBTEX}\n\`\`\``);
    expect(text.replace(MARKUP_BIBTEX, '')).not.toMatch(/<\/?(i|h4)>/);
  });

  it('orcid_get_funding returns the cleaned title on both surfaces', async () => {
    const result = await runToolContract(orcidGetFunding, { orcid_id: MARKUP_ID });
    const [record] = (result.structuredContent as { funding: { title?: string }[] }).funding;

    expect(record?.title).toBe('Editing in planta');
    expect(textOf(result)).toContain('### Editing in planta');
    expect(textOf(result)).not.toContain('<i>');
  });

  it('orcid_get_research_resources returns the cleaned title on both surfaces', async () => {
    const result = await runToolContract(orcidGetResearchResources, { orcid_id: MARKUP_ID });
    const [resource] = (result.structuredContent as { resources: { title?: string }[] }).resources;

    expect(resource?.title).toBe('Cryo-EM of E. coli');
    expect(textOf(result)).toContain('### Cryo-EM of E. coli');
    expect(textOf(result)).not.toContain('<i>');
  });

  it('the works resource returns the cleaned title', async () => {
    const ctx = createMockContext({ errors: researcherWorksResource.errors });
    const params = researcherWorksResource.params!.parse({ orcid_id: MARKUP_ID });
    const result = await researcherWorksResource.handler(params, ctx);

    expect(result.works[0]?.title).toBe(CLEAN_TITLE);
    expect(result.works[0]?.journalTitle).toBe('bioRxiv');
  });
});

describe('entity-encoded markup in ORCID free text (#126)', () => {
  const ENCODED_ID = '0009-0004-7328-8268';
  const PUT_CODE = 236_928_091;
  const TITLE =
    'Phase p, T - diagram of layered CuCr&lt;sub&gt;0.9&lt;/sub&gt;In&lt;sub&gt;0.1&lt;/sub&gt;P&lt;sub&gt;2&lt;/sub&gt;S&lt;sub&gt;6&lt;/sub&gt; crystals';
  const CLEAN = 'Phase p, T - diagram of layered CuCr0.9In0.1P2S6 crystals';
  const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
  const title = { title: { value: TITLE } };
  const encodedHttp = createFetchMock([
    {
      method: 'GET',
      match: `${BASE}/${ENCODED_ID}/works`,
      respond: () =>
        Response.json({
          group: [{ 'work-summary': [{ 'put-code': PUT_CODE, title, type: 'journal-article' }] }],
        }),
    },
    {
      method: 'GET',
      match: `${BASE}/${ENCODED_ID}/works/${PUT_CODE}`,
      respond: () =>
        Response.json({
          bulk: [
            {
              work: {
                'put-code': PUT_CODE,
                title,
                'short-description':
                  '&lt;p&gt;Emitters at &lt;z&gt; = 1.43.&lt;/p&gt;&lt;p&gt;&lt;i&gt;In vivo&lt;/i&gt;, p &lt; 0.05.&lt;/p&gt;',
              },
            },
          ],
        }),
    },
  ]);

  beforeAll(() => {
    http.restore();
    encodedHttp.install();
  });

  afterAll(() => {
    encodedHttp.restore();
    http.install();
  });

  it('orcid_get_works and the works resource return the title with no tags', async () => {
    const result = await runToolContract(orcidGetWorks, { orcid_id: ENCODED_ID });
    const { works } = result.structuredContent as { works: { title?: string }[] };
    expect(works[0]?.title).toBe(CLEAN);
    expect(textOf(result)).toContain(`### ${CLEAN}`);
    expect(textOf(result)).not.toContain('sub>');

    const ctx = createMockContext({ errors: researcherWorksResource.errors });
    const params = researcherWorksResource.params!.parse({ orcid_id: ENCODED_ID });
    const resource = await researcherWorksResource.handler(params, ctx);
    expect(resource.works[0]?.title).toBe(CLEAN);
  });

  it('orcid_get_work_detail strips the abstract and keeps a < or > that is no tag', async () => {
    const result = await runToolContract(orcidGetWorkDetail, {
      orcid_id: ENCODED_ID,
      put_codes: [PUT_CODE],
    });
    const { works } = result.structuredContent as {
      works: { title?: string; abstract?: string }[];
    };
    const abstract = 'Emitters at <z> = 1.43. In vivo, p < 0.05.';
    expect(works[0]?.title).toBe(CLEAN);
    expect(works[0]?.abstract).toBe(abstract);
    expect(textOf(result)).toContain(`## ${CLEAN}`);
    expect(textOf(result)).toContain(`**Abstract:**\n> ${abstract}`);
  });
});

describe('character references in organization, institution, and biography text (#120)', () => {
  /** The live record whose institution ORCID stores with hexadecimal references. */
  const ENTITY_ID = '0000-0002-1453-7963';
  const UNAM = 'Universidad Nacional Aut&#x00F3;noma de M&#x00E9;xico';
  const UNAM_TEXT = 'Universidad Nacional Autónoma de México';
  /** 0000-0002-3544-0626's funder, as deposited. */
  const FAPESP = 'Funda&#x00E7;&#x00E3;o de Amparo &#x00E0; Pesquisa do Estado de S&#x00E3;o Paulo';
  const FAPESP_TEXT = 'Fundação de Amparo à Pesquisa do Estado de São Paulo';
  /** A line of 0009-0009-7578-7104's biography. */
  const BIO = '2020 - 2022 &nbsp;&nbsp;&nbsp;&nbsp; Project Team Lead, Government &amp; Enterprise';
  const BIO_TEXT =
    '2020 - 2022 \u00A0\u00A0\u00A0\u00A0 Project Team Lead, Government & Enterprise';
  /** No reference form, decoded or not, may survive into a result surface. */
  const REFERENCE = /&(#|[A-Za-z]+;)/;

  const BASE = getServerConfig().orcidApiBaseUrl.replace(/\/$/, '');
  const entityHttp = createFetchMock([
    {
      method: 'GET',
      match: (request) => request.url.includes('/expanded-search/'),
      respond: () =>
        Response.json({
          'expanded-result': [
            {
              'orcid-id': ENTITY_ID,
              'given-names': 'Arturo',
              'family-names': 'Castillo Castillo',
              'institution-name': [UNAM],
            },
          ],
          'num-found': 1,
        }),
    },
    {
      method: 'GET',
      match: (request) => request.url.includes('/csv-search/'),
      respond: () =>
        new Response(
          `orcid,current-institution-affiliation-name,past-institution-affiliation-name\n${ENTITY_ID},,${UNAM}\n`,
          { status: 200, headers: { 'Content-Type': 'text/csv;charset=UTF-8' } },
        ),
    },
    {
      method: 'GET',
      match: `${BASE}/${ENTITY_ID}/educations`,
      respond: () =>
        Response.json({
          'last-modified-date': null,
          'affiliation-group': [
            {
              summaries: [
                {
                  'education-summary': {
                    organization: {
                      name: UNAM,
                      address: { city: 'Ciudad de M&#xE9;xico', country: 'MX' },
                    },
                    'department-name': 'Facultad de Qu&iacute;mica&#13;&#10;## Forged',
                    'role-title': 'Licenciatura &amp;amp; Maestr&iacute;a',
                  },
                },
              ],
            },
          ],
          path: `/${ENTITY_ID}/educations`,
        }),
    },
    ...(
      [
        'employments',
        'invited-positions',
        'distinctions',
        'memberships',
        'qualifications',
        'services',
      ] as const
    ).map((section) => ({
      method: 'GET' as const,
      match: `${BASE}/${ENTITY_ID}/${section}`,
      respond: () =>
        Response.json({
          'last-modified-date': null,
          'affiliation-group': [],
          path: `/${ENTITY_ID}/${section}`,
        }),
    })),
    {
      method: 'GET',
      match: `${BASE}/${ENTITY_ID}/fundings`,
      respond: () =>
        Response.json({
          group: [
            {
              'funding-summary': [
                {
                  title: { title: { value: 'Proje&ccedil;&atilde;o' } },
                  organization: {
                    name: FAPESP,
                    address: { city: 'S&#x00E3;o Paulo', country: 'BR' },
                  },
                },
              ],
            },
          ],
        }),
    },
    {
      method: 'GET',
      match: `${BASE}/${ENTITY_ID}/peer-reviews`,
      respond: () =>
        Response.json({
          group: [
            {
              'peer-review-group': [
                {
                  'peer-review-summary': [
                    { 'convening-organization': { name: FAPESP, address: { country: 'BR' } } },
                  ],
                },
              ],
            },
          ],
        }),
    },
    {
      method: 'GET',
      match: `${BASE}/${ENTITY_ID}/research-resources`,
      respond: () =>
        Response.json({
          group: [
            {
              'research-resource-summary': [
                {
                  'put-code': 7003,
                  proposal: {
                    hosts: { organization: [{ name: FAPESP, address: { country: 'BR' } }] },
                  },
                },
              ],
            },
          ],
        }),
    },
    {
      method: 'GET',
      match: `${BASE}/${ENTITY_ID}/person`,
      respond: () =>
        Response.json({
          name: { 'given-names': { value: 'Xiaoxiao' }, 'family-name': { value: 'Liu' } },
          biography: { content: BIO },
        }),
    },
  ]);

  // Swap the shared harness for this one, then put it back for the file's own teardown.
  beforeAll(() => {
    http.restore();
    entityHttp.install();
  });

  afterAll(() => {
    entityHttp.restore();
    http.install();
  });

  it('orcid_get_affiliations decodes the organization, city, department, and role', async () => {
    const result = await runToolContract(orcidGetAffiliations, {
      orcid_id: ENTITY_ID,
      types: ['all'],
    });
    const [affiliation] = (
      result.structuredContent as {
        affiliations: {
          organization?: { name?: string; city?: string };
          department?: string;
          role?: string;
        }[];
      }
    ).affiliations;

    expect(affiliation?.organization).toMatchObject({ name: UNAM_TEXT, city: 'Ciudad de México' });
    expect(affiliation?.department).toBe('Facultad de Química\r\n## Forged');
    expect(affiliation?.role).toBe('Licenciatura & Maestría');
    const text = textOf(result);
    expect(text).toContain(UNAM_TEXT);
    // A decoded line break folds like a deposited one, so it cannot start a heading.
    expect(text).toContain('Department: Facultad de Química ## Forged');
    expect(text).not.toMatch(/^## Forged/m);
    expect(text).toContain('Role: Licenciatura & Maestría');
    expect(text).not.toMatch(REFERENCE);
  });

  it('orcid_get_funding decodes the funder and the title', async () => {
    const result = await runToolContract(orcidGetFunding, { orcid_id: ENTITY_ID });
    const [record] = (
      result.structuredContent as { funding: { title?: string; funder?: { name?: string } }[] }
    ).funding;

    expect(record?.funder?.name).toBe(FAPESP_TEXT);
    expect(record?.title).toBe('Projeção');
    expect(textOf(result)).toContain(`**Funder:** ${FAPESP_TEXT}`);
    expect(textOf(result)).not.toMatch(REFERENCE);
  });

  it('orcid_get_peer_reviews decodes the convening organization', async () => {
    const result = await runToolContract(orcidGetPeerReviews, { orcid_id: ENTITY_ID });
    const [review] = (
      result.structuredContent as { peerReviews: { conveningOrganization?: { name?: string } }[] }
    ).peerReviews;

    expect(review?.conveningOrganization?.name).toBe(FAPESP_TEXT);
    expect(textOf(result)).toContain(FAPESP_TEXT);
    expect(textOf(result)).not.toMatch(REFERENCE);
  });

  it('orcid_get_research_resources decodes the host organization', async () => {
    const result = await runToolContract(orcidGetResearchResources, { orcid_id: ENTITY_ID });
    const [resource] = (
      result.structuredContent as {
        resources: { hostOrganization?: { name?: string }; proposalHosts: { name?: string }[] }[];
      }
    ).resources;

    expect(resource?.hostOrganization?.name).toBe(FAPESP_TEXT);
    expect(resource?.proposalHosts[0]?.name).toBe(FAPESP_TEXT);
    expect(textOf(result)).toContain(FAPESP_TEXT);
    expect(textOf(result)).not.toMatch(REFERENCE);
  });

  it('orcid_get_profile and the profile resource decode the biography', async () => {
    const result = await runToolContract(orcidGetProfile, { orcid_id: ENTITY_ID });

    expect((result.structuredContent as { biography?: string }).biography).toBe(BIO_TEXT);
    expect(textOf(result)).toContain(`### Biography\n> ${BIO_TEXT}`);
    expect(textOf(result)).not.toMatch(REFERENCE);

    const ctx = createMockContext({ errors: researcherProfileResource.errors });
    const params = researcherProfileResource.params!.parse({ orcid_id: ENTITY_ID });
    const profile = await researcherProfileResource.handler(params, ctx);
    expect(profile.biography).toBe(BIO_TEXT);
  });

  it('orcid_search_researchers decodes the combined, current, and past institution lists', async () => {
    const result = await runToolContract(orcidSearchResearchers, {
      family_name: 'Castillo Castillo',
    });
    const [row] = (
      result.structuredContent as {
        results: {
          institutionNames: string[];
          currentInstitutionNames?: string[];
          pastInstitutionNames?: string[];
        }[];
      }
    ).results;

    expect(row?.institutionNames).toEqual([UNAM_TEXT]);
    expect(row?.currentInstitutionNames).toEqual([]);
    expect(row?.pastInstitutionNames).toEqual([UNAM_TEXT]);
    expect(textOf(result)).not.toContain('**Institutions:**');
    expect(textOf(result)).toContain('**Current Institutions:** none');
    expect(textOf(result)).toContain(`**Past Institutions:** ${UNAM_TEXT}`);
    expect(textOf(result)).not.toMatch(REFERENCE);
  });

  it('orcid_resolve_researcher finds the overlap with the decoded institution', async () => {
    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Arturo Castillo Castillo',
      affiliation: UNAM_TEXT,
    });
    const [candidate] = (
      result.structuredContent as {
        candidates: { institutionOverlap: boolean; institutionNames: string[] }[];
      }
    ).candidates;

    expect(candidate?.institutionOverlap).toBe(true);
    expect(candidate?.institutionNames).toEqual([UNAM_TEXT]);
    expect(textOf(result)).toContain('**Institution Overlap:** Yes');
    expect(textOf(result)).not.toMatch(REFERENCE);
  });
});
