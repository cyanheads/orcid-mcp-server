/**
 * @fileoverview Tests for the `sources` every activity normalizer and person external-identifier
 * normalizer reports: who asserted each item on the ORCID record, and whether that party is the
 * requested researcher; and for the `deposits` of a grouped work or award, the put-codes behind
 * it (#111, #112, #160). Pure unit tests over raw payload shapes captured from the live public
 * API — no external calls.
 * @module tests/services/orcid/normalizers-sources.test
 */

import { assert, describe, expect, it } from 'vitest';
import {
  normalizeAffiliationSection,
  normalizeBulkWorks,
  normalizeFundings,
  normalizePeerReviews,
  normalizePerson,
  normalizeRecord,
  normalizeResearchResources,
  normalizeWorkDetail,
  normalizeWorks,
} from '@/services/orcid/normalizers.js';
import type {
  RawAffiliationSection,
  RawFundingsResponse,
  RawPeerReviewsResponse,
  RawPerson,
  RawResearchResourcesResponse,
  RawSource,
  RawWorksResponse,
} from '@/services/orcid/types.js';

/** The requested record: 0000-0003-3632-5512 (David Ussery). */
const RESEARCHER = '0000-0003-3632-5512';

const orcidPath = (path: string) => ({ uri: `https://orcid.org/${path}`, path, host: 'orcid.org' });
const clientPath = (path: string) => ({
  uri: `https://orcid.org/client/${path}`,
  path,
  host: 'orcid.org',
});

/** Scopus adding a work through search-and-link, on the researcher's behalf (live shape). */
const SCOPUS_FOR_RESEARCHER: RawSource = {
  'source-orcid': null,
  // Member clients can carry ORCID-format paths; this one must never read as the researcher.
  'source-client-id': clientPath('0000-0002-5982-8983'),
  'source-name': { value: 'Scopus - Elsevier' },
  'assertion-origin-orcid': orcidPath(RESEARCHER),
  'assertion-origin-client-id': null,
  'assertion-origin-name': { value: 'David Ussery' },
};

/** The university's research information system asserting on its own account (live shape). */
const OSU_SYSTEM: RawSource = {
  'source-orcid': null,
  'source-client-id': clientPath('APP-WWZS4Y8XMSMO4K10'),
  'source-name': { value: "Oklahoma State University's Research Information Management System" },
  'assertion-origin-orcid': null,
  'assertion-origin-client-id': null,
  'assertion-origin-name': null,
};

/** Crossref auto-update: a client whose path is ORCID-format, with no assertion origin. */
const CROSSREF: RawSource = {
  'source-orcid': null,
  'source-client-id': clientPath('0000-0001-9884-1913'),
  'source-name': { value: 'Crossref' },
  'assertion-origin-orcid': null,
  'assertion-origin-client-id': null,
  'assertion-origin-name': null,
};

/** The researcher entering an item on orcid.org. */
const RESEARCHER_ENTERED: RawSource = {
  'source-orcid': orcidPath(RESEARCHER),
  'source-client-id': null,
  'source-name': { value: 'David Ussery' },
  'assertion-origin-orcid': null,
  'assertion-origin-client-id': null,
  'assertion-origin-name': null,
};

const SCOPUS_ENTRY = {
  name: 'Scopus - Elsevier',
  assertionOriginName: 'David Ussery',
  selfAsserted: true,
};
const OSU_ENTRY = {
  name: "Oklahoma State University's Research Information Management System",
  selfAsserted: false,
};

describe('normalizeWorks sources', () => {
  it('reports a search-and-link deposit as asserted by the researcher, via the tool', () => {
    const raw: RawWorksResponse = {
      group: [{ 'work-summary': [{ 'put-code': 165310276, source: SCOPUS_FOR_RESEARCHER }] }],
    };
    const [work] = normalizeWorks(raw, RESEARCHER);
    assert(work);
    expect(work.sources).toEqual([SCOPUS_ENTRY]);
  });

  it('lists every distinct source in the group, the representative summary’s first', () => {
    // Put-code 165310393: Scopus on the researcher's behalf, then the university system.
    const raw: RawWorksResponse = {
      group: [
        {
          'work-summary': [
            { 'put-code': 165310393, source: SCOPUS_FOR_RESEARCHER },
            { 'put-code': 189697125, source: OSU_SYSTEM },
          ],
        },
      ],
    };
    const [work] = normalizeWorks(raw, RESEARCHER);
    assert(work);
    expect(work.putCode).toBe(165310393);
    expect(work.sources).toEqual([SCOPUS_ENTRY, OSU_ENTRY]);
  });

  it('lists a source that deposited twice once, keyed on source and assertion-origin IDs', () => {
    const scopusForColleague: RawSource = {
      ...SCOPUS_FOR_RESEARCHER,
      'assertion-origin-orcid': orcidPath('0000-0002-1825-0097'),
      'assertion-origin-name': { value: 'A Colleague' },
    };
    const raw: RawWorksResponse = {
      group: [
        {
          'work-summary': [
            { source: OSU_SYSTEM },
            { source: SCOPUS_FOR_RESEARCHER },
            { source: OSU_SYSTEM },
            // Same client, different assertion origin: a distinct asserting party.
            { source: scopusForColleague },
            { source: SCOPUS_FOR_RESEARCHER },
            // No source at all contributes nothing.
            {},
          ],
        },
      ],
    };
    const [work] = normalizeWorks(raw, RESEARCHER);
    assert(work);
    expect(work.sources).toEqual([
      OSU_ENTRY,
      SCOPUS_ENTRY,
      { name: 'Scopus - Elsevier', assertionOriginName: 'A Colleague', selfAsserted: false },
    ]);
  });
});

describe('selfAsserted', () => {
  const sourcesOf = (source: RawSource | undefined) => {
    const raw: RawWorksResponse = { group: [{ 'work-summary': [{ ...(source && { source }) }] }] };
    const [work] = normalizeWorks(raw, RESEARCHER);
    assert(work);
    return work.sources;
  };

  it('is true when the source is the requested iD itself', () => {
    expect(sourcesOf(RESEARCHER_ENTERED)).toEqual([{ name: 'David Ussery', selfAsserted: true }]);
  });

  it('is false for a member client with no assertion origin, even with an ORCID-format path', () => {
    expect(sourcesOf(CROSSREF)).toEqual([{ name: 'Crossref', selfAsserted: false }]);
  });

  it('is false when another researcher entered the item', () => {
    const other: RawSource = {
      ...RESEARCHER_ENTERED,
      'source-orcid': orcidPath('0000-0002-1825-0097'),
    };
    expect(sourcesOf(other)?.[0]?.selfAsserted).toBe(false);
  });

  it('follows the assertion origin over the source when one is recorded', () => {
    // A member asserting on behalf of another member: the origin is a client, not the iD.
    const onBehalfOfClient: RawSource = {
      ...RESEARCHER_ENTERED,
      'assertion-origin-client-id': clientPath('APP-ABCDEFGHIJKLMNOP'),
      'assertion-origin-name': { value: 'A Funder' },
    };
    expect(sourcesOf(onBehalfOfClient)).toEqual([
      { name: 'David Ussery', assertionOriginName: 'A Funder', selfAsserted: false },
    ]);
  });

  it('keeps selfAsserted when the source name is null, and leaves name absent', () => {
    expect(sourcesOf({ ...RESEARCHER_ENTERED, 'source-name': null })).toEqual([
      { selfAsserted: true },
    ]);
  });

  it('yields no sources for a summary with no source block', () => {
    expect(sourcesOf(undefined)).toEqual([]);
    const raw = { group: [{ 'work-summary': [{ source: null }] }] } as unknown as RawWorksResponse;
    expect(normalizeWorks(raw, RESEARCHER)[0]?.sources).toEqual([]);
  });
});

describe('a source name that is ORCID’s deactivation placeholder', () => {
  const PLACEHOLDER = 'Given Names Deactivated Family Name Deactivated';
  const sourcesOf = (source: RawSource) => {
    const raw: RawWorksResponse = { group: [{ 'work-summary': [{ source }] }] };
    return normalizeWorks(raw, RESEARCHER)[0]?.sources;
  };

  it('leaves out a placeholder source name, keeping selfAsserted (live on 0000-0003-4809-810X)', () => {
    expect(sourcesOf({ ...RESEARCHER_ENTERED, 'source-name': { value: PLACEHOLDER } })).toEqual([
      { selfAsserted: true },
    ]);
    expect(
      sourcesOf({ ...RESEARCHER_ENTERED, 'source-name': { value: `  ${PLACEHOLDER} ` } }),
    ).toEqual([{ selfAsserted: true }]);
  });

  it('leaves out a placeholder assertion-origin name the same way', () => {
    const onBehalf: RawSource = {
      ...CROSSREF,
      'assertion-origin-orcid': orcidPath(RESEARCHER),
      'assertion-origin-name': { value: PLACEHOLDER },
    };
    expect(sourcesOf(onBehalf)).toEqual([{ name: 'Crossref', selfAsserted: true }]);
  });

  it.each([
    'Given Names Deactivated',
    'Family Name Deactivated',
    'Given Names Deactivated Family Name Deactivated Jr',
    'given names deactivated family name deactivated',
  ])('keeps %j as published', (value) => {
    expect(sourcesOf({ ...RESEARCHER_ENTERED, 'source-name': { value } })).toEqual([
      { name: value, selfAsserted: true },
    ]);
  });
});

describe('sources on the other activity normalizers', () => {
  it('normalizeAffiliationSection: an employment asserted by the university system', () => {
    // Put-code 30902661 on 0000-0003-3632-5512.
    const raw: RawAffiliationSection = {
      'affiliation-group': [
        {
          summaries: [
            {
              'employment-summary': {
                'put-code': 30902661,
                organization: { name: 'Oklahoma State University' },
                source: OSU_SYSTEM,
              },
            },
            { 'employment-summary': { organization: { name: 'Elsewhere' } } },
          ],
        },
      ],
    };
    const [osu, sourceless] = normalizeAffiliationSection(raw, 'employment', RESEARCHER);
    assert(osu && sourceless);
    expect(osu.sources).toEqual([OSU_ENTRY]);
    expect(sourceless.sources).toEqual([]);
  });

  it('normalizeFundings: every distinct source in the funding group, the representative’s first', () => {
    const dimensions: RawSource = {
      'source-client-id': clientPath('0000-0003-2174-0924'),
      'source-name': { value: 'DimensionsWizard' },
      'assertion-origin-orcid': orcidPath(RESEARCHER),
      'assertion-origin-name': { value: 'David Ussery' },
    };
    const raw: RawFundingsResponse = {
      group: [
        {
          'funding-summary': [
            { source: RESEARCHER_ENTERED },
            { source: dimensions },
            { source: dimensions },
          ],
        },
      ],
    };
    const [record] = normalizeFundings(raw, RESEARCHER);
    assert(record);
    expect(record.sources).toEqual([
      { name: 'David Ussery', selfAsserted: true },
      { name: 'DimensionsWizard', assertionOriginName: 'David Ussery', selfAsserted: true },
    ]);
  });

  it('normalizePeerReviews: a review imported by Web of Science', () => {
    const wos: RawSource = {
      'source-client-id': clientPath('APP-945VYTN20B7BZXYT'),
      'source-name': { value: 'Web of Science Researcher Profile Sync' },
    };
    const raw: RawPeerReviewsResponse = {
      group: [{ 'peer-review-group': [{ 'peer-review-summary': [{ source: wos }, {}] }] }],
    };
    const [imported, sourceless] = normalizePeerReviews(raw, RESEARCHER);
    assert(imported && sourceless);
    expect(imported.sources).toEqual([
      { name: 'Web of Science Researcher Profile Sync', selfAsserted: false },
    ]);
    expect(sourceless.sources).toEqual([]);
  });

  it('normalizeResearchResources: an allocation deposited by its allocation system', () => {
    const access: RawSource = {
      'source-client-id': clientPath('APP-7M3CGDKMQE36J56N'),
      'source-name': { value: 'ACCESS' },
    };
    const raw: RawResearchResourcesResponse = {
      group: [{ 'research-resource-summary': [{ 'put-code': 7001, source: access }] }],
    };
    const [resource] = normalizeResearchResources(raw, RESEARCHER);
    assert(resource);
    expect(resource.sources).toEqual([{ name: 'ACCESS', selfAsserted: false }]);
  });

  it('normalizeWorkDetail and normalizeBulkWorks: the put-code’s own source', () => {
    const detail = normalizeWorkDetail({ 'put-code': 220918354, source: CROSSREF }, RESEARCHER);
    expect(detail.sources).toEqual([{ name: 'Crossref', selfAsserted: false }]);

    const [entry] = normalizeBulkWorks(
      { bulk: [{ work: { 'put-code': 165310276, source: SCOPUS_FOR_RESEARCHER } }] },
      RESEARCHER,
    );
    assert(entry?.type === 'work');
    expect(entry.detail.sources).toEqual([SCOPUS_ENTRY]);
  });
});

describe('deposits of a grouped item (#111, #112)', () => {
  const works = (summaries: object[]): RawWorksResponse => ({
    group: [{ 'work-summary': summaries }],
  });
  const fundings = (summaries: object[]): RawFundingsResponse => ({
    group: [{ 'funding-summary': summaries }],
  });

  it('normalizeWorks: lists every deposit in upstream order, the preferred one first', () => {
    const [work] = normalizeWorks(
      works([
        { 'put-code': 99110823, source: CROSSREF },
        { 'put-code': 12, source: OSU_SYSTEM },
      ]),
      RESEARCHER,
    );
    expect(work?.putCode).toBe(99110823);
    expect(work?.deposits).toEqual([
      { putCode: 99110823, source: { name: 'Crossref', selfAsserted: false } },
      {
        putCode: 12,
        source: {
          name: "Oklahoma State University's Research Information Management System",
          selfAsserted: false,
        },
      },
    ]);
  });

  it('normalizeWorks: keeps two deposits from one source, which `sources` names once', () => {
    const [work] = normalizeWorks(
      works([
        { 'put-code': 1, source: SCOPUS_FOR_RESEARCHER },
        { 'put-code': 2, source: SCOPUS_FOR_RESEARCHER },
      ]),
      RESEARCHER,
    );
    expect(work?.deposits?.map((d) => d.putCode)).toEqual([1, 2]);
    expect(work?.sources).toEqual([SCOPUS_ENTRY]);
  });

  it.each([
    ['one deposit', [{ 'put-code': 1, source: CROSSREF }]],
    ['one deposit beside a summary with no put-code', [{ 'put-code': 1 }, { source: CROSSREF }]],
  ])('leaves deposits absent for %s', (_label, summaries) => {
    const [work] = normalizeWorks(works(summaries), RESEARCHER);
    const [award] = normalizeFundings(fundings(summaries), RESEARCHER);
    assert(work && award);
    expect(work).not.toHaveProperty('deposits');
    expect(award).not.toHaveProperty('deposits');
  });

  it('normalizeFundings: gives each deposit its own dates and source, and neither when absent', () => {
    const [award] = normalizeFundings(
      fundings([
        { 'put-code': 285511, 'start-date': { year: { value: '1985' }, month: { value: '01' } } },
        {
          'put-code': 285513,
          'start-date': { year: { value: '1991' }, month: { value: '08' } },
          'end-date': { year: { value: '1994' }, month: { value: '07' } },
          source: RESEARCHER_ENTERED,
        },
        { 'put-code': 285523, 'start-date': null, 'end-date': null, source: null },
      ]),
      RESEARCHER,
    );
    expect(award?.deposits).toEqual([
      { putCode: 285511, startDate: '1985-01' },
      {
        putCode: 285513,
        startDate: '1991-08',
        endDate: '1994-07',
        source: { name: 'David Ussery', selfAsserted: true },
      },
      { putCode: 285523 },
    ]);
    expect(award?.periods).toHaveLength(2);
  });

  it('normalizeFundings: lists deposits that share their dates, which record no periods', () => {
    const dates = { 'start-date': { year: { value: '2006' } } };
    const [award] = normalizeFundings(
      fundings([
        { 'put-code': 191954, ...dates },
        { 'put-code': 217039, ...dates },
      ]),
      RESEARCHER,
    );
    assert(award);
    expect(award.deposits).toEqual([
      { putCode: 191954, startDate: '2006' },
      { putCode: 217039, startDate: '2006' },
    ]);
    expect(award).not.toHaveProperty('periods');
  });

  // ORCID served the first two orders for one unedited award, minutes apart.
  it.each([[[285523, 285511, 285513]], [[285511, 285513, 285523]], [[285513, 285523, 285511]]])(
    'normalizeFundings: builds tied deposits %j from the lowest put-code',
    (served) => {
      const [award] = normalizeFundings(
        fundings(
          served.map((code) => ({
            'put-code': code,
            'display-index': '1',
            title: { title: { value: `Award ${code}` } },
            source: code === 285511 ? OSU_SYSTEM : CROSSREF,
          })),
        ),
        RESEARCHER,
      );
      assert(award);
      expect(award).toMatchObject({ putCode: 285511, title: 'Award 285511' });
      expect(award.deposits?.map((d) => d.putCode)).toEqual([285511, 285513, 285523]);
      expect(award.sources[0]?.name).toBe(
        "Oklahoma State University's Research Information Management System",
      );
    },
  );

  it('normalizeFundings: puts the highest display-index first, whatever its put-code', () => {
    const [award] = normalizeFundings(
      fundings([
        { 'put-code': 3, 'display-index': '-1' },
        { 'put-code': 9, 'display-index': '10' },
        { 'put-code': 4 },
        { 'put-code': 5, 'display-index': '2' },
        { 'put-code': 2, 'display-index': '0' },
      ]),
      RESEARCHER,
    );
    expect(award?.deposits?.map((d) => d.putCode)).toEqual([9, 5, 2, 4, 3]);
  });
});

describe('normalizePerson and normalizeRecord external-identifier sources (#160)', () => {
  const STEINEGGER = '0000-0001-8781-9753';
  const steineggerPerson: RawPerson = {
    'external-identifiers': {
      'external-identifier': [
        {
          'external-id-type': 'Scopus Author ID',
          'external-id-value': '55820768400',
          'external-id-url': {
            value:
              'http://www.scopus.com/inward/authorDetails.url?authorID=55820768400&partnerID=MN8TOARS',
          },
          'external-id-relationship': 'self',
          source: {
            'source-orcid': null,
            'source-client-id': clientPath('0000-0002-5982-8983'),
            'source-name': { value: 'Scopus - Elsevier' },
            'assertion-origin-orcid': orcidPath(STEINEGGER),
            'assertion-origin-client-id': null,
            'assertion-origin-name': { value: 'Martin Steinegger' },
          },
        },
        {
          'external-id-type': 'ResearcherID',
          'external-id-value': 'ABD-6525-2021',
          'external-id-url': {
            value: 'https://www.webofscience.com/wos/author/record/ABD-6525-2021',
          },
          'external-id-relationship': 'self',
          source: {
            'source-orcid': null,
            'source-client-id': clientPath('APP-1DSJAQCZ1PW1VN5X'),
            'source-name': { value: 'Web of Science Researcher Profile Sync' },
            'assertion-origin-orcid': null,
            'assertion-origin-client-id': null,
            'assertion-origin-name': null,
          },
        },
      ],
    },
  };

  it('normalizes self-asserted via member and member-asserted sources on both /person and /record', () => {
    const expected = [
      {
        type: 'Scopus Author ID',
        value: '55820768400',
        url: 'http://www.scopus.com/inward/authorDetails.url?authorID=55820768400&partnerID=MN8TOARS',
        relationship: 'self',
        sources: [
          {
            name: 'Scopus - Elsevier',
            assertionOriginName: 'Martin Steinegger',
            selfAsserted: true,
          },
        ],
      },
      {
        type: 'ResearcherID',
        value: 'ABD-6525-2021',
        url: 'https://www.webofscience.com/wos/author/record/ABD-6525-2021',
        relationship: 'self',
        sources: [{ name: 'Web of Science Researcher Profile Sync', selfAsserted: false }],
      },
    ];

    expect(normalizePerson(steineggerPerson, STEINEGGER).externalIdentifiers).toStrictEqual(
      expected,
    );
    expect(
      normalizeRecord({ person: steineggerPerson }, STEINEGGER).person.externalIdentifiers,
    ).toStrictEqual(expected);
  });

  it('yields sources: [] when source is null or omitted', () => {
    const raw: RawPerson = {
      'external-identifiers': {
        'external-identifier': [
          { 'external-id-type': 'Scopus Author ID', 'external-id-value': '1', source: null },
          { 'external-id-type': 'ResearcherID', 'external-id-value': '2' },
        ],
      },
    };
    const ids = normalizePerson(raw, RESEARCHER).externalIdentifiers;
    expect(ids).toStrictEqual([
      { type: 'Scopus Author ID', value: '1', sources: [] },
      { type: 'ResearcherID', value: '2', sources: [] },
    ]);
  });

  it('compares selfAsserted against the resolved primary orcidId rather than a deprecated iD', () => {
    const DEPRECATED = '0000-0002-7759-8499';
    const PRIMARY = '0000-0001-8143-9338';
    const primaryPerson: RawPerson = {
      'external-identifiers': {
        'external-identifier': [
          {
            'external-id-type': 'Scopus Author ID',
            'external-id-value': '57220401072',
            source: {
              'source-orcid': null,
              'source-client-id': clientPath('0000-0002-5982-8983'),
              'source-name': { value: 'Scopus - Elsevier' },
              'assertion-origin-orcid': orcidPath(PRIMARY),
              'assertion-origin-client-id': null,
              'assertion-origin-name': { value: 'Hossein Ali Khonakdar' },
            },
          },
          {
            'external-id-type': 'ResearcherID',
            'external-id-value': 'T-2434-2017',
            source: {
              'source-orcid': null,
              'source-client-id': clientPath('0000-0003-1377-5676'),
              'source-name': { value: 'ResearcherID' },
              'assertion-origin-orcid': orcidPath(PRIMARY),
              'assertion-origin-client-id': null,
              'assertion-origin-name': { value: 'Hossein Ali Khonakdar' },
            },
          },
        ],
      },
    };

    const againstPrimary = normalizePerson(primaryPerson, PRIMARY).externalIdentifiers;
    expect(againstPrimary.map((id) => id.sources[0]?.selfAsserted)).toEqual([true, true]);
    expect(
      normalizeRecord({ person: primaryPerson }, PRIMARY).person.externalIdentifiers.map(
        (id) => id.sources[0]?.selfAsserted,
      ),
    ).toEqual([true, true]);

    const againstDeprecated = normalizePerson(primaryPerson, DEPRECATED).externalIdentifiers;
    expect(againstDeprecated.map((id) => id.sources[0]?.selfAsserted)).toEqual([false, false]);
  });

  it('strips deactivation-placeholder source and origin names while keeping selfAsserted', () => {
    const PLACEHOLDER = 'Given Names Deactivated Family Name Deactivated';
    const raw: RawPerson = {
      'external-identifiers': {
        'external-identifier': [
          {
            'external-id-type': 'Scopus Author ID',
            'external-id-value': '111',
            source: {
              ...RESEARCHER_ENTERED,
              'source-name': { value: PLACEHOLDER },
            },
          },
          {
            'external-id-type': 'ResearcherID',
            'external-id-value': '222',
            source: {
              ...SCOPUS_FOR_RESEARCHER,
              'assertion-origin-name': { value: ` ${PLACEHOLDER} ` },
            },
          },
        ],
      },
    };
    const [direct, viaMember] = normalizePerson(raw, RESEARCHER).externalIdentifiers;
    assert(direct && viaMember);
    expect(direct.sources).toStrictEqual([{ selfAsserted: true }]);
    expect(viaMember.sources).toStrictEqual([{ name: 'Scopus - Elsevier', selfAsserted: true }]);
  });
});
