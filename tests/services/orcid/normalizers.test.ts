/**
 * @fileoverview Tests for ORCID normalizer functions. Pure unit tests — no external calls.
 * @module tests/services/orcid/normalizers.test
 */

import { assert, describe, expect, it } from 'vitest';
import {
  compareWorksNewestFirst,
  normalizeAffiliationSection,
  normalizeBulkWorks,
  normalizeExpandedSearch,
  normalizeFundings,
  normalizePeerReviewDetail,
  normalizePeerReviews,
  normalizePerson,
  normalizeRecord,
  normalizeWorks,
  sortWorksNewestFirst,
} from '@/services/orcid/normalizers.js';
import type {
  AffiliationSectionType,
  AffiliationSummaryKey,
  RawAffiliationSection,
  RawBulkWorksResponse,
  RawExpandedSearchResponse,
  RawFundingsResponse,
  RawPeerReviewDetail,
  RawPeerReviewsResponse,
  RawPerson,
  RawRecord,
  RawWorksResponse,
} from '@/services/orcid/types.js';

/** The requested ORCID iD every fixture is normalized against. */
const ORCID_ID = '0000-0002-1825-0097';

// ---------------------------------------------------------------------------
// normalizePerson
// ---------------------------------------------------------------------------

describe('normalizePerson', () => {
  it('extracts all fields from a full person record', () => {
    const raw: RawPerson = {
      name: {
        'given-names': { value: 'Jennifer' },
        'family-name': { value: 'Doudna' },
        'credit-name': { value: 'Jennifer A. Doudna' },
      },
      biography: { content: 'Biochemist at UC Berkeley.' },
      keywords: { keyword: [{ content: 'CRISPR' }, { content: 'RNA biology' }] },
      'researcher-urls': {
        'researcher-url': [{ 'url-name': 'Lab', url: { value: 'https://doudnalab.org' } }],
      },
      'external-identifiers': {
        'external-identifier': [
          {
            'external-id-type': 'Scopus Author ID',
            'external-id-value': '6603342255',
            'external-id-url': {
              value: 'https://www.scopus.com/authid/detail.uri?authorId=6603342255',
            },
            'external-id-relationship': 'self',
          },
        ],
      },
      emails: {
        email: [{ email: 'jdoudna@berkeley.edu', primary: true, verified: true }],
      },
      addresses: {
        address: [{ country: { value: 'US' }, primary: true }],
      },
    };

    const result = normalizePerson(raw, ORCID_ID);

    expect(result.givenNames).toBe('Jennifer');
    expect(result.familyName).toBe('Doudna');
    expect(result.creditName).toBe('Jennifer A. Doudna');
    expect(result.biography).toBe('Biochemist at UC Berkeley.');
    expect(result.keywords).toEqual(['CRISPR', 'RNA biology']);
    expect(result.researcherUrls).toEqual([{ name: 'Lab', url: 'https://doudnalab.org' }]);
    expect(result.externalIdentifiers).toHaveLength(1);
    const [scopusId] = result.externalIdentifiers;
    assert(scopusId);
    expect(scopusId.type).toBe('Scopus Author ID');
    expect(scopusId.value).toBe('6603342255');
    expect(scopusId.relationship).toBe('self');
    expect(scopusId.sources).toEqual([]);
    expect(result.emails).toStrictEqual([
      { email: 'jdoudna@berkeley.edu', primary: true, verified: true },
    ]);
    expect(result.countries).toEqual(['US']);
  });

  it("relays each email's verified flag exactly as published, with no key when absent", () => {
    const raw: RawPerson = {
      emails: {
        email: [
          { email: 'person@example.org', primary: true, verified: true },
          { email: 'person.alt@example.org', primary: false, verified: false },
          { email: 'person.old@example.org' },
        ],
      },
    };

    expect(normalizePerson(raw, ORCID_ID).emails).toStrictEqual([
      { email: 'person@example.org', primary: true, verified: true },
      { email: 'person.alt@example.org', primary: false, verified: false },
      { email: 'person.old@example.org' },
    ]);
  });

  it('keeps other names in upstream (descending display-index) order', () => {
    // ORCID returns other-name[] by descending display-index; the order is kept as-is.
    const raw: RawPerson = {
      'other-names': {
        'other-name': [
          { content: 'Josiah Stinkney Carberry', 'display-index': 3 },
          { content: 'J. Carberry', 'display-index': 2 },
          { content: 'J. S. Carberry', 'display-index': 1 },
        ],
      },
    };

    expect(normalizePerson(raw, ORCID_ID).otherNames).toEqual([
      'Josiah Stinkney Carberry',
      'J. Carberry',
      'J. S. Carberry',
    ]);
  });

  it('returns no other names for an empty other-name list', () => {
    const raw: RawPerson = { 'other-names': { 'other-name': [] } };
    expect(normalizePerson(raw, ORCID_ID).otherNames).toEqual([]);
  });

  it('drops other names and keywords blank after trimming, keeping the rest verbatim and in order', () => {
    const raw: RawPerson = {
      'other-names': {
        'other-name': [
          { content: 'J. Carberry', 'display-index': 3 },
          { content: '   ', 'display-index': 2 },
          { content: ' J. S. Carberry ', 'display-index': 1 },
          { content: '\t\r\n' },
        ],
      },
      keywords: {
        keyword: [{ content: 'psychoceramics' }, { content: '  ' }, { content: 'ionics ' }],
      },
    };

    const result = normalizePerson(raw, ORCID_ID);

    expect(result.otherNames).toEqual(['J. Carberry', ' J. S. Carberry ']);
    expect(result.keywords).toEqual(['psychoceramics', 'ionics ']);
  });

  it('returns safe defaults for a sparse record (all fields missing)', () => {
    const result = normalizePerson({}, ORCID_ID);

    expect(result.givenNames).toBeUndefined();
    expect(result.familyName).toBeUndefined();
    expect(result.creditName).toBeUndefined();
    expect(result.otherNames).toEqual([]);
    expect(result.biography).toBeUndefined();
    expect(result.keywords).toEqual([]);
    expect(result.researcherUrls).toEqual([]);
    expect(result.externalIdentifiers).toEqual([]);
    expect(result.emails).toEqual([]);
    expect(result.countries).toEqual([]);
  });

  it('omits researcher URLs that have no url value', () => {
    const raw: RawPerson = {
      'researcher-urls': {
        'researcher-url': [
          { 'url-name': 'No URL here' },
          { url: { value: 'https://example.com' } },
        ],
      },
    };
    const result = normalizePerson(raw, ORCID_ID);
    expect(result.researcherUrls).toHaveLength(1);
    const [researcherUrl] = result.researcherUrls;
    assert(researcherUrl);
    expect(researcherUrl.url).toBe('https://example.com');
    expect(researcherUrl.name).toBeUndefined();
  });

  it('trims whitespace-only biography to undefined', () => {
    const raw: RawPerson = { biography: { content: '   ' } };
    const result = normalizePerson(raw, ORCID_ID);
    expect(result.biography).toBeUndefined();
  });
});

describe('normalizePerson — the deactivation placeholder (#125)', () => {
  /** `/person` of 0000-0003-4809-810X, reactivated with ORCID's placeholder name in place. */
  const placeholder: RawPerson = {
    name: {
      'given-names': { value: 'Given Names Deactivated' },
      'family-name': { value: 'Family Name Deactivated' },
      'credit-name': { value: 'R. Quiroz' },
    },
    'other-names': { 'other-name': [{ content: 'Rodrigo Quiroz' }] },
    keywords: { keyword: [{ content: 'Oceanography' }] },
    addresses: { address: [{ country: { value: 'CL' } }] },
  };

  it('omits both name fields, marks the name a placeholder, and keeps every other field', () => {
    expect(normalizePerson(placeholder, ORCID_ID)).toStrictEqual({
      namePlaceholder: true,
      creditName: 'R. Quiroz',
      otherNames: ['Rodrigo Quiroz'],
      keywords: ['Oceanography'],
      researcherUrls: [],
      externalIdentifiers: [],
      emails: [],
      countries: ['CL'],
    });
  });

  it('reads the pair through surrounding whitespace', () => {
    const person = normalizePerson(
      {
        name: {
          'given-names': { value: ' Given Names Deactivated' },
          'family-name': { value: 'Family Name Deactivated ' },
        },
      },
      ORCID_ID,
    );
    expect(person.namePlaceholder).toBe(true);
    expect(person).not.toHaveProperty('givenNames');
    expect(person).not.toHaveProperty('familyName');
  });

  it('marks the person section of /record the same way', () => {
    expect(normalizeRecord({ person: placeholder }, ORCID_ID).person).toStrictEqual(
      normalizePerson(placeholder, ORCID_ID),
    );
  });

  it.each([
    ['only the given names are the placeholder', 'Given Names Deactivated', 'Quiroz'],
    ['only the family name is the placeholder', 'Rodrigo', 'Family Name Deactivated'],
    [
      'the word sits inside a longer name',
      'Given Names Deactivated Rodrigo',
      'Family Name Deactivated',
    ],
    ['the pair differs in letter case', 'given names deactivated', 'family name deactivated'],
  ])('keeps the name as published when %s', (_label, given, family) => {
    const person = normalizePerson(
      {
        name: { 'given-names': { value: given }, 'family-name': { value: family } },
      },
      ORCID_ID,
    );
    expect(person.givenNames).toBe(given);
    expect(person.familyName).toBe(family);
    expect(person).not.toHaveProperty('namePlaceholder');
  });
});

// ---------------------------------------------------------------------------
// normalizeRecord
// ---------------------------------------------------------------------------

describe('normalizeRecord', () => {
  /** `/record` of 0000-0001-5406-5852, history as ORCID published it. */
  const history: RawRecord['history'] = {
    'creation-method': 'MEMBER_REFERRED',
    'submission-date': { value: 1525931892742 },
    'last-modified-date': { value: 1576636012219 },
    claimed: true,
    'verified-email': true,
    'verified-primary-email': true,
  };

  it('converts the history timestamps to ISO 8601 and keeps every other value as published', () => {
    expect(normalizeRecord({ history, person: {} }, ORCID_ID).history).toStrictEqual({
      createdDate: '2018-05-10T05:58:12.742Z',
      creationMethod: 'MEMBER_REFERRED',
      claimed: true,
      verifiedEmail: true,
      verifiedPrimaryEmail: true,
      lastModifiedDate: '2019-12-18T02:26:52.219Z',
    });
  });

  it('keeps false flags and leaves out every field ORCID did not publish', () => {
    expect(
      normalizeRecord(
        {
          history: {
            'creation-method': 'API',
            'submission-date': {},
            claimed: false,
            'verified-email': false,
          },
        },
        ORCID_ID,
      ).history,
    ).toStrictEqual({ creationMethod: 'API', claimed: false, verifiedEmail: false });
    expect(normalizeRecord({ history: {} }, ORCID_ID).history).toStrictEqual({});
  });

  it('returns no history when the record carries none', () => {
    expect(normalizeRecord({ person: {} }, ORCID_ID)).not.toHaveProperty('history');
  });

  it('normalizes the person section exactly as normalizePerson does, forwarding orcidId', () => {
    const person: RawPerson = {
      name: { 'family-name': { value: 'Menezes' } },
      'external-identifiers': {
        'external-identifier': [
          {
            'external-id-type': 'Scopus Author ID',
            'external-id-value': '7007156898',
            source: {
              'source-client-id': { path: '0000-0002-5982-8983' },
              'source-name': { value: 'Scopus - Elsevier' },
              'assertion-origin-orcid': { path: ORCID_ID },
              'assertion-origin-name': { value: 'Josiah Carberry' },
            },
          },
        ],
      },
      emails: { email: [{ email: 'person@example.org', primary: true, verified: true }] },
      addresses: { address: [{ country: { value: 'US' } }] },
    };
    const recordPerson = normalizeRecord({ history, person }, ORCID_ID).person;
    expect(recordPerson).toStrictEqual(normalizePerson(person, ORCID_ID));
    expect(recordPerson.externalIdentifiers[0]?.sources).toStrictEqual([
      { name: 'Scopus - Elsevier', assertionOriginName: 'Josiah Carberry', selfAsserted: true },
    ]);
    expect(normalizeRecord({ history }, ORCID_ID).person).toStrictEqual(
      normalizePerson({}, ORCID_ID),
    );
  });
});

// ---------------------------------------------------------------------------
// normalizeWorks
// ---------------------------------------------------------------------------

describe('normalizeWorks', () => {
  // Key names and nesting mirror a captured GET /v3.0/0000-0001-9161-999X/works
  // work-summary: the type is a bare `type`, and unset siblings arrive as null.
  it('extracts the preferred (first) summary per work group', () => {
    const raw: RawWorksResponse = {
      group: [
        {
          'work-summary': [
            {
              'put-code': 220823089,
              title: {
                title: {
                  value: 'Structure and evolution-guided design of minimal RNA-guided nucleases',
                },
                subtitle: null,
                'translated-title': null,
              },
              type: 'journal-article',
              'publication-date': {
                year: { value: '2026' },
                month: { value: '07' },
                day: { value: '16' },
              },
              'journal-title': { value: 'Science' },
              url: { value: 'https://www.science.org/doi/10.1126/science.aed6123' },
              'external-ids': {
                'external-id': [
                  {
                    'external-id-type': 'doi',
                    'external-id-value': '10.1126/science.aed6123',
                    'external-id-url': { value: 'https://doi.org/10.1126/science.aed6123' },
                    'external-id-relationship': 'self',
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const works = normalizeWorks(raw, ORCID_ID);

    expect(works).toHaveLength(1);
    const [work] = works;
    assert(work);
    expect(work.putCode).toBe(220823089);
    expect(work.title).toBe(
      'Structure and evolution-guided design of minimal RNA-guided nucleases',
    );
    expect(work.workType).toBe('journal-article');
    expect(work.publicationDate).toBe('2026-07-16');
    expect(work.journalTitle).toBe('Science');
    expect(work.url).toBe('https://www.science.org/doi/10.1126/science.aed6123');
    expect(work.externalIds).toHaveLength(1);
    const [doi] = work.externalIds;
    assert(doi);
    expect(doi.type).toBe('doi');
    expect(doi.value).toBe('10.1126/science.aed6123');
  });

  it('reads workType from the bare `type` key ORCID emits, not `work-type`', () => {
    const raw = {
      group: [
        {
          'work-summary': [{ type: 'dataset', 'work-type': 'journal-article', 'external-ids': {} }],
        },
      ],
    } as unknown as RawWorksResponse;

    // The legacy `work-type` key is decoy data: no live payload carries it, and reading
    // it would silently mistype every work summary.
    const [work] = normalizeWorks(raw, ORCID_ID);
    assert(work);
    expect(work.workType).toBe('dataset');
  });

  it('omits workType when the summary carries no type', () => {
    const raw: RawWorksResponse = {
      group: [{ 'work-summary': [{ title: { title: { value: 'Untyped' } }, 'external-ids': {} }] }],
    };
    const [work] = normalizeWorks(raw, ORCID_ID);
    assert(work);
    expect(work.workType).toBeUndefined();
  });

  it('returns empty array for empty group list', () => {
    expect(normalizeWorks({}, ORCID_ID)).toEqual([]);
    expect(normalizeWorks({ group: [] }, ORCID_ID)).toEqual([]);
  });

  it('skips groups with no work-summary', () => {
    const raw: RawWorksResponse = { group: [{ 'work-summary': [] }] };
    expect(normalizeWorks(raw, ORCID_ID)).toEqual([]);
  });

  it('normalizes year-only publication date', () => {
    const raw: RawWorksResponse = {
      group: [
        {
          'work-summary': [{ 'publication-date': { year: { value: '2020' } }, 'external-ids': {} }],
        },
      ],
    };
    const [work] = normalizeWorks(raw, ORCID_ID);
    assert(work);
    expect(work.publicationDate).toBe('2020');
  });

  it('omits external ids with missing type or value', () => {
    const raw: RawWorksResponse = {
      group: [
        {
          'work-summary': [
            {
              'external-ids': {
                'external-id': [
                  { 'external-id-type': 'doi' }, // missing value
                  { 'external-id-value': '123' }, // missing type
                  { 'external-id-type': 'pmid', 'external-id-value': '12345678' },
                ],
              },
            },
          ],
        },
      ],
    };
    const [work] = normalizeWorks(raw, ORCID_ID);
    assert(work);
    expect(work.externalIds).toHaveLength(1);
    const [pmid] = work.externalIds;
    assert(pmid);
    expect(pmid.type).toBe('pmid');
  });

  it('computes lastModifiedDate as the max across group and all work-summary deposits (#161)', () => {
    // Mirrors live 0000-0003-3632-5512 put-code 165310311: preferred deposit is from 2024,
    // second deposit and group timestamp are 2026-12-23T00:03:55.298Z, third is 2022.
    const raw: RawWorksResponse = {
      group: [
        {
          'last-modified-date': { value: 1_797_984_235_298 },
          'work-summary': [
            {
              'put-code': 165310311,
              title: { title: { value: 'Multi-deposit with newer non-preferred deposit' } },
              type: 'other',
              'publication-date': { year: { value: '2019' } },
              'last-modified-date': { value: 1_723_411_863_378 },
            },
            {
              'put-code': 189696388,
              type: 'preprint',
              'last-modified-date': { value: 1_797_984_235_298 },
            },
            {
              'put-code': 59673902,
              type: 'other',
              'last-modified-date': { value: 1_653_775_351_131 },
            },
          ],
        },
        {
          // No group-level timestamp: still takes the max across non-preferred summaries.
          'work-summary': [
            {
              'put-code': 201,
              title: { title: { value: 'Summary-only multi-deposit' } },
              'last-modified-date': { value: 1_700_000_000_000 },
            },
            {
              'put-code': 202,
              'last-modified-date': { value: 1_798_359_403_309 },
            },
          ],
        },
        {
          // Group-only timestamp; summaries carry null / omitted timestamps.
          'last-modified-date': { value: 1_798_485_693_062 },
          'work-summary': [
            {
              'put-code': 203,
              title: { title: { value: 'Group-only timestamp' } },
              'last-modified-date': null,
            },
          ],
        },
        {
          // Epoch 0 is a valid timestamp, not falsy/absent.
          'work-summary': [
            {
              'put-code': 204,
              'last-modified-date': { value: 0 },
            },
          ],
        },
        {
          // Null and omitted timestamps everywhere: omit lastModifiedDate completely.
          'last-modified-date': null,
          'work-summary': [
            {
              'put-code': 205,
              'last-modified-date': null,
            },
            {
              'put-code': 206,
              'last-modified-date': {},
            },
          ],
        },
      ],
    };

    const works = normalizeWorks(raw, ORCID_ID);

    expect(works).toHaveLength(5);
    expect(works[0]?.lastModifiedDate).toBe('2026-12-23T00:03:55.298Z');
    expect(works[1]?.lastModifiedDate).toBe('2026-12-27T08:16:43.309Z');
    expect(works[2]?.lastModifiedDate).toBe('2026-12-28T19:21:33.062Z');
    expect(works[3]?.lastModifiedDate).toBe('1970-01-01T00:00:00.000Z');
    expect(works[4]).not.toHaveProperty('lastModifiedDate');
  });
});

describe('normalizeWorks group identifiers', () => {
  /** A raw identifier carrying ORCID's `external-id-normalized` block, as the live API emits. */
  const rawId = (
    type: string,
    value: string,
    opts: { normalized?: string; url?: string; relationship?: string } = {},
  ) => ({
    'external-id-type': type,
    'external-id-value': value,
    'external-id-normalized': { value: opts.normalized ?? value, transient: true },
    'external-id-url': opts.url ? { value: opts.url } : null,
    'external-id-relationship': opts.relationship ?? 'self',
  });

  // Mirrors the live group holding put-code 220918354 on 0000-0003-3632-5512: a Crossref
  // representative with the DOI alone, beside an institutional import that also holds the
  // PMID, PMCID, a part-of ISSN, and its own source-work-id. The group-level list unions
  // the self identifiers of every summary.
  const doi = '10.64898/2026.07.15.738563';
  const doiUrl = `https://doi.org/${doi}`;
  const liveGroup: RawWorksResponse = {
    group: [
      {
        'external-ids': {
          'external-id': [
            rawId('pmc', 'PMC13405260', { normalized: '13405260' }),
            rawId('doi', doi, { url: doiUrl }),
            rawId('pmid', '42523422'),
            rawId('source-work-id', '766428'),
          ],
        },
        'work-summary': [
          {
            'put-code': 220918354,
            title: { title: { value: 'Preprint deposited by Crossref' } },
            'external-ids': { 'external-id': [rawId('doi', doi, { url: doiUrl })] },
          },
          {
            'put-code': 221801320,
            title: { title: { value: 'Same work from the institutional system' } },
            'external-ids': {
              'external-id': [
                rawId('pmid', '42523422'),
                rawId('pmc', 'PMC13405260', { normalized: '13405260' }),
                rawId('doi', doi),
                rawId('issn', '2692-8205', { relationship: 'part-of' }),
                rawId('source-work-id', '766428'),
              ],
            },
          },
        ],
      },
    ],
  };

  it('appends group-level identifiers the representative summary lacks, after its own', () => {
    const [work] = normalizeWorks(liveGroup, ORCID_ID);
    assert(work);
    expect(work.putCode).toBe(220918354);
    expect(work.title).toBe('Preprint deposited by Crossref');
    expect(work.externalIds).toEqual([
      { type: 'doi', value: doi, url: doiUrl, relationship: 'self' },
      { type: 'pmc', value: 'PMC13405260', relationship: 'self' },
      { type: 'pmid', value: '42523422', relationship: 'self' },
    ]);
  });

  it('skips a group-level source-work-id but keeps the representative summary’s own', () => {
    const raw: RawWorksResponse = {
      group: [
        {
          'external-ids': {
            'external-id': [rawId('source-work-id', '766428'), rawId('pmid', '42523422')],
          },
          'work-summary': [
            {
              'put-code': 221801320,
              'external-ids': { 'external-id': [rawId('source-work-id', 'osu-1')] },
            },
            {
              'put-code': 220918354,
              'external-ids': { 'external-id': [rawId('source-work-id', '766428')] },
            },
          ],
        },
      ],
    };
    const [work] = normalizeWorks(raw, ORCID_ID);
    assert(work);
    expect(work.externalIds).toEqual([
      { type: 'source-work-id', value: 'osu-1', relationship: 'self' },
      { type: 'pmid', value: '42523422', relationship: 'self' },
    ]);
  });

  it('does not reach into other summaries for a part-of identifier', () => {
    const [work] = normalizeWorks(liveGroup, ORCID_ID);
    assert(work);
    // The ISSN lives only on the institutional summary, never at group level.
    expect(work.externalIds.some((id) => id.type === 'issn')).toBe(false);
    expect(work.externalIds).toHaveLength(3);
  });

  it('keeps a case-variant DOI once, in the representative summary’s spelling', () => {
    const raw: RawWorksResponse = {
      group: [
        {
          'external-ids': {
            'external-id': [
              rawId('doi', '10.1186/s13063-025-09270-2', {
                url: 'https://doi.org/10.1186/s13063-025-09270-2',
              }),
              rawId('wosuid', 'WOS:001654148000001', { normalized: 'wos:001654148000001' }),
            ],
          },
          'work-summary': [
            {
              'external-ids': {
                'external-id': [
                  rawId('doi', '10.1186/S13063-025-09270-2', {
                    normalized: '10.1186/s13063-025-09270-2',
                    url: 'https://doi.org/10.1186/S13063-025-09270-2',
                  }),
                ],
              },
            },
          ],
        },
      ],
    };
    const [work] = normalizeWorks(raw, ORCID_ID);
    assert(work);
    expect(work.externalIds).toEqual([
      {
        type: 'doi',
        value: '10.1186/S13063-025-09270-2',
        url: 'https://doi.org/10.1186/S13063-025-09270-2',
        relationship: 'self',
      },
      { type: 'wosuid', value: 'WOS:001654148000001', relationship: 'self' },
    ]);
  });

  it('matches on the trimmed raw value when ORCID sends no normalized value', () => {
    const raw: RawWorksResponse = {
      group: [
        {
          'external-ids': {
            'external-id': [
              { 'external-id-type': 'pmid', 'external-id-value': ' 22745249 ' },
              { 'external-id-type': 'pmid', 'external-id-value': '99999999' },
            ],
          },
          'work-summary': [
            {
              'external-ids': {
                'external-id': [{ 'external-id-type': 'pmid', 'external-id-value': '22745249' }],
              },
            },
          ],
        },
      ],
    };
    const [work] = normalizeWorks(raw, ORCID_ID);
    assert(work);
    expect(work.externalIds).toEqual([
      { type: 'pmid', value: '22745249' },
      { type: 'pmid', value: '99999999' },
    ]);
  });

  it('keeps a group-level self identifier that shares a value with a part-of identifier', () => {
    const raw: RawWorksResponse = {
      group: [
        {
          'external-ids': { 'external-id': [rawId('isbn', '9780306406157')] },
          'work-summary': [
            {
              'external-ids': {
                'external-id': [rawId('isbn', '9780306406157', { relationship: 'part-of' })],
              },
            },
          ],
        },
      ],
    };
    const [work] = normalizeWorks(raw, ORCID_ID);
    assert(work);
    expect(work.externalIds).toEqual([
      { type: 'isbn', value: '9780306406157', relationship: 'part-of' },
      { type: 'isbn', value: '9780306406157', relationship: 'self' },
    ]);
  });

  it('returns the representative’s own list unchanged when the group adds nothing new', () => {
    const own = [
      rawId('doi', '10.1126/science.aed6123', {
        url: 'https://doi.org/10.1126/science.aed6123',
      }),
      rawId('issn', '0036-8075', { relationship: 'part-of' }),
      { 'external-id-type': 'pmid', 'external-id-value': '41000000' },
    ];
    const expected = [
      {
        type: 'doi',
        value: '10.1126/science.aed6123',
        url: 'https://doi.org/10.1126/science.aed6123',
        relationship: 'self',
      },
      { type: 'issn', value: '0036-8075', relationship: 'part-of' },
      { type: 'pmid', value: '41000000' },
    ];
    const groupAddsNothing: RawWorksResponse = {
      group: [
        {
          'external-ids': {
            'external-id': [
              rawId('doi', '10.1126/science.aed6123'),
              rawId('issn', '0036-8075', { relationship: 'part-of' }),
              rawId('source-work-id', 'abc'),
            ],
          },
          'work-summary': [
            { 'external-ids': { 'external-id': own } },
            { 'external-ids': { 'external-id': [rawId('doi', '10.1126/science.aed6123')] } },
          ],
        },
      ],
    };
    const noGroupList: RawWorksResponse = {
      group: [{ 'work-summary': [{ 'external-ids': { 'external-id': own } }] }],
    };
    const emptyGroupList: RawWorksResponse = {
      group: [
        {
          'external-ids': { 'external-id': [] },
          'work-summary': [{ 'external-ids': { 'external-id': own } }],
        },
      ],
    };

    for (const raw of [groupAddsNothing, noGroupList, emptyGroupList]) {
      const [work] = normalizeWorks(raw, ORCID_ID);
      assert(work);
      expect(work.externalIds).toEqual(expected);
    }
  });

  it('collects internal normalizedDois across representative, part-of, and group-level DOIs (#91)', () => {
    const raw: RawWorksResponse = {
      group: [
        {
          'external-ids': {
            'external-id': [
              rawId('doi', '10.1074/JBC.REV120.007034', {
                normalized: '10.1074/jbc.rev120.007034',
              }),
              rawId('doi', '10.9000/GROUP-ONLY', {
                normalized: '10.9000/group-only',
              }),
              rawId('pmid', '22745249'),
            ],
          },
          'work-summary': [
            {
              'put-code': 165310276,
              'external-ids': {
                'external-id': [
                  rawId('doi', '10.1074/jbc.REV120.007034', {
                    normalized: '10.1074/jbc.rev120.007034',
                  }),
                  // Fallback without external-id-normalized, including www.doi.org prefix.
                  {
                    'external-id-type': 'doi',
                    'external-id-value': 'https://www.doi.org/10.26502/ANU.2644-2833050',
                    'external-id-relationship': 'self',
                  },
                  // Book chapter DOI with part-of relationship.
                  rawId('doi', '10.1007/978-3-319-71135-5_7', {
                    normalized: '10.1007/978-3-319-71135-5_7',
                    relationship: 'part-of',
                  }),
                  // Prefixed fallback when external-id-normalized is blank.
                  {
                    'external-id-type': 'doi',
                    'external-id-value': 'DOI: 10.5555/Fallback.1',
                    'external-id-normalized': { value: '   ', transient: true },
                  },
                  rawId('issn', '0021-9258', { relationship: 'part-of' }),
                ],
              },
            },
          ],
        },
        {
          'work-summary': [
            {
              'put-code': 165310277,
              'external-ids': {
                'external-id': [rawId('pmid', '99999999')],
              },
            },
          ],
        },
      ],
    };

    const [withDois, withoutDois] = normalizeWorks(raw, ORCID_ID);
    assert(withDois);
    assert(withoutDois);
    expect(withDois.normalizedDois).toEqual([
      '10.1074/jbc.rev120.007034',
      '10.26502/anu.2644-2833050',
      '10.1007/978-3-319-71135-5_7',
      '10.5555/fallback.1',
      '10.9000/group-only',
    ]);
    expect(withoutDois.normalizedDois).toEqual([]);
  });

  describe('escaped DOI punctuation (#121)', () => {
    const SICI = '10.1002/(SICI)1097-4644(20000201)76:2<194::AID-JCB4>3.0.CO;2-U';
    const SICI_ESCAPED = '10.1002/(SICI)1097-4644(20000201)76:2&lt;194::AID-JCB4&gt;3.0.CO;2-U';
    const SICI_PERCENT = '10.1002/(SICI)1097-4644(20000201)76:2%3C194::AID-JCB4%3E3.0.CO;2-U';
    /** ORCID's normalized value: references decoded, percent escapes kept, lowercased. */
    const orcidNormalized = (value: string) =>
      value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').toLowerCase();

    it('returns each DOI decoded and every URL and other identifier as deposited', () => {
      const urlOf = 'https://doi.org/10.1002/(SICI)1097-4644(20000201)76:2&lt;194';
      const raw: RawWorksResponse = {
        group: [
          {
            'work-summary': [
              {
                'external-ids': {
                  'external-id': [
                    rawId('doi', SICI_ESCAPED, {
                      normalized: orcidNormalized(SICI_ESCAPED),
                      url: urlOf,
                    }),
                    rawId('source-work-id', 'a&lt;b%3Cc'),
                    {
                      'external-id-type': 'doi',
                      'external-id-value': 'https://doi.org/10.1177%2F002248718303400302',
                    },
                  ],
                },
              },
            ],
          },
        ],
      };
      const [work] = normalizeWorks(raw, ORCID_ID);
      assert(work);
      expect(work.externalIds).toEqual([
        { type: 'doi', value: SICI, url: urlOf, relationship: 'self' },
        { type: 'source-work-id', value: 'a&lt;b%3Cc', relationship: 'self' },
        { type: 'doi', value: 'https://doi.org/10.1177/002248718303400302' },
      ]);
    });

    it('lists a DOI once when the group holds it in several escapings', () => {
      const raw: RawWorksResponse = {
        group: [
          {
            'external-ids': {
              'external-id': [
                rawId('doi', SICI_ESCAPED, { normalized: orcidNormalized(SICI_ESCAPED) }),
                rawId('doi', SICI_PERCENT, { normalized: orcidNormalized(SICI_PERCENT) }),
                rawId('doi', SICI.toUpperCase(), { normalized: SICI.toLowerCase() }),
                rawId('pmid', '10681575'),
              ],
            },
            'work-summary': [
              {
                'external-ids': {
                  'external-id': [
                    rawId('doi', SICI_ESCAPED, { normalized: orcidNormalized(SICI_ESCAPED) }),
                    rawId('doi', SICI_PERCENT, { normalized: orcidNormalized(SICI_PERCENT) }),
                  ],
                },
              },
            ],
          },
        ],
      };
      const [work] = normalizeWorks(raw, ORCID_ID);
      assert(work);
      expect(work.externalIds).toEqual([
        { type: 'doi', value: SICI, relationship: 'self' },
        { type: 'pmid', value: '10681575', relationship: 'self' },
      ]);
      expect(work.normalizedDois).toEqual([SICI.toLowerCase()]);
    });

    it('keys a DOI by its decoded deposit as well as by ORCID’s normalized value', () => {
      const raw: RawWorksResponse = {
        group: [
          {
            'work-summary': [
              {
                'external-ids': {
                  'external-id': [
                    rawId('doi', SICI_PERCENT, { normalized: orcidNormalized(SICI_PERCENT) }),
                    // ORCID sends no normalized value for a percent-encoded prefix slash.
                    {
                      'external-id-type': 'doi',
                      'external-id-value': '10.1177%2F002248718303400302',
                    },
                    // ORCID's normalized value ends at the ampersand.
                    rawId('doi', '10.1207/s15327051hci2001&amp;2_7', {
                      normalized: '10.1207/s15327051hci2001',
                    }),
                  ],
                },
              },
            ],
          },
        ],
      };
      const [work] = normalizeWorks(raw, ORCID_ID);
      assert(work);
      expect(work.normalizedDois).toEqual([
        SICI.toLowerCase(),
        '10.1177/002248718303400302',
        '10.1207/s15327051hci2001',
        '10.1207/s15327051hci2001&2_7',
      ]);
    });

    it('lists two DOIs of the representative’s own that differ only after an ampersand', () => {
      // ORCID's normalized value ends at the ampersand, so every entry here carries the same one.
      const truncated = '10.1207/s15327051hci2001';
      const raw: RawWorksResponse = {
        group: [
          {
            'external-ids': {
              'external-id': [
                rawId('doi', '10.1207/s15327051hci2001&2_7', { normalized: truncated }),
                rawId('doi', '10.1207/s15327051hci2001&3_1', { normalized: truncated }),
              ],
            },
            'work-summary': [
              {
                'external-ids': {
                  'external-id': [
                    rawId('doi', '10.1207/S15327051HCI2001&amp;2_7', { normalized: truncated }),
                    rawId('doi', '10.1207/s15327051hci2001&3_1', { normalized: truncated }),
                    // The first DOI again, behind a doi.org prefix: still one identifier.
                    rawId('doi', 'https://doi.org/10.1207/s15327051hci2001&2_7', {
                      normalized: truncated,
                    }),
                  ],
                },
              },
            ],
          },
        ],
      };
      const [work] = normalizeWorks(raw, ORCID_ID);
      assert(work);
      expect(work.externalIds).toEqual([
        { type: 'doi', value: '10.1207/S15327051HCI2001&2_7', relationship: 'self' },
        { type: 'doi', value: '10.1207/s15327051hci2001&3_1', relationship: 'self' },
      ]);
    });

    it('strips trailing period/comma from normalizedDois and deduplicates while preserving deposited externalIds (#157)', () => {
      const raw: RawWorksResponse = {
        group: [
          {
            'external-ids': {
              'external-id': [
                rawId('doi', '10.1371/journal.ppat.1004429.', {
                  normalized: '10.1371/journal.ppat.1004429.',
                }),
                rawId('doi', '10.1371/journal.ppat.1004429', {
                  normalized: '10.1371/journal.ppat.1004429',
                }),
              ],
            },
            'work-summary': [
              {
                'put-code': 1,
                'external-ids': {
                  'external-id': [
                    rawId('doi', '10.1371/journal.ppat.1004429.', {
                      normalized: '10.1371/journal.ppat.1004429.',
                    }),
                  ],
                },
              },
            ],
          },
        ],
      };
      const [work] = normalizeWorks(raw, ORCID_ID);
      assert(work);
      expect(work.externalIds).toEqual([
        { type: 'doi', value: '10.1371/journal.ppat.1004429.', relationship: 'self' },
      ]);
      expect(work.normalizedDois).toEqual(['10.1371/journal.ppat.1004429']);
    });
  });
});

// ---------------------------------------------------------------------------
// normalizeAffiliationSection
// ---------------------------------------------------------------------------

describe('normalizeAffiliationSection', () => {
  // Shape mirrors a captured GET /v3.0/0000-0002-7635-3473/{employments,educations}: every
  // `summaries[]` entry is a single-key object wrapping the summary under its
  // singular-type key, and unset fields arrive as explicit null.
  const employmentsRaw: RawAffiliationSection = {
    'affiliation-group': [
      {
        summaries: [
          {
            'employment-summary': {
              'put-code': 1310507,
              'department-name': 'Faculty of Biology',
              'role-title': 'Professor, Chair of Genetics & Genomics of Plants',
              'start-date': {
                year: { value: '2003' },
                month: { value: '02' },
                day: { value: '01' },
              },
              'end-date': null,
              organization: {
                name: 'Universität Bielefeld',
                address: { city: 'Bielefeld', region: 'Nordrhein-Westfalen', country: 'DE' },
                'disambiguated-organization': {
                  'disambiguated-organization-identifier': '235712',
                  'disambiguation-source': 'RINGGOLD',
                },
              },
              url: { value: 'https://www.uni-bielefeld.de/biologie/ggp/' },
            },
          },
        ],
      },
    ],
  };

  const educationsRaw: RawAffiliationSection = {
    'affiliation-group': [
      {
        summaries: [
          {
            'education-summary': {
              'put-code': 1309856,
              'department-name': 'Botany Department',
              'role-title': 'Visiting scientist / postdoc',
              'start-date': {
                year: { value: '1994' },
                month: { value: '01' },
                day: { value: '01' },
              },
              'end-date': {
                year: { value: '1994' },
                month: { value: '12' },
                day: { value: '31' },
              },
              organization: {
                name: 'University of Glasgow',
                address: { city: 'Glasgow', region: 'Glasgow', country: 'GB' },
                'disambiguated-organization': {
                  'disambiguated-organization-identifier': '3526',
                  'disambiguation-source': 'RINGGOLD',
                },
              },
              url: null,
            },
          },
        ],
      },
    ],
  };

  it('unwraps the singular-type key and returns employment fields', () => {
    const result = normalizeAffiliationSection(employmentsRaw, 'employment', ORCID_ID);
    expect(result).toHaveLength(1);
    const [employment] = result;
    assert(employment);
    expect(employment.type).toBe('employment');
    expect(employment.role).toBe('Professor, Chair of Genetics & Genomics of Plants');
    expect(employment.department).toBe('Faculty of Biology');
    expect(employment.organization?.name).toBe('Universität Bielefeld');
    expect(employment.organization?.city).toBe('Bielefeld');
    expect(employment.organization?.region).toBe('Nordrhein-Westfalen');
    expect(employment.organization?.country).toBe('DE');
    expect(employment.organization?.disambiguatedId).toBe('235712');
    expect(employment.organization?.disambiguationSource).toBe('RINGGOLD');
    expect(employment.startDate).toBe('2003-02-01');
    expect(employment.endDate).toBeUndefined();
    expect(employment.url).toBe('https://www.uni-bielefeld.de/biologie/ggp/');
    expect(employment.externalIds).toEqual([]);
  });

  it('normalizes education section fields', () => {
    const result = normalizeAffiliationSection(educationsRaw, 'education', ORCID_ID);
    expect(result).toHaveLength(1);
    const [education] = result;
    assert(education);
    expect(education.type).toBe('education');
    expect(education.organization?.name).toBe('University of Glasgow');
    expect(education.endDate).toBe('1994-12-31');
  });

  it('returns empty array when affiliation-group is empty', () => {
    const result = normalizeAffiliationSection({ 'affiliation-group': [] }, 'employment', ORCID_ID);
    expect(result).toEqual([]);
  });

  it('unwraps every section under its own singular key', () => {
    // The section names are plural-ish while the wrapper keys are singular, so this
    // mapping cannot be derived by trimming an `s` — each pairing is asserted.
    const sections: Array<[AffiliationSummaryKey, AffiliationSectionType]> = [
      ['employment-summary', 'employment'],
      ['education-summary', 'education'],
      ['invited-position-summary', 'invited-positions'],
      ['distinction-summary', 'distinctions'],
      ['membership-summary', 'memberships'],
      ['qualification-summary', 'qualifications'],
      ['service-summary', 'services'],
    ];

    for (const [wrapperKey, requestedType] of sections) {
      const payload: RawAffiliationSection = {
        'affiliation-group': [
          { summaries: [{ [wrapperKey]: { 'role-title': `role-${requestedType}` } }] },
        ],
      };

      const result = normalizeAffiliationSection(payload, requestedType, ORCID_ID);
      expect(result).toHaveLength(1);
      const [affiliation] = result;
      assert(affiliation);
      expect(affiliation.type).toBe(requestedType);
      expect(affiliation.role).toBe(`role-${requestedType}`);
    }
  });

  it('skips a summaries entry wrapped under a different key', () => {
    const payload: RawAffiliationSection = {
      'affiliation-group': [
        { summaries: [{ 'education-summary': { 'role-title': 'Wrong section' } }] },
      ],
    };

    // A mis-keyed entry yields nothing rather than a stub carrying only `type`.
    expect(normalizeAffiliationSection(payload, 'employment', ORCID_ID)).toEqual([]);
  });

  it('preserves absence for a summary with no dates or department', () => {
    // Captured from a live qualification record — ORCID sends explicit nulls.
    const payload: RawAffiliationSection = {
      'affiliation-group': [
        {
          summaries: [
            {
              'qualification-summary': {
                'department-name': null,
                'role-title': null,
                'start-date': null,
                'end-date': null,
                organization: {
                  name: 'University of Oxford ',
                  address: { city: 'Oxford', region: null, country: 'GB' },
                  'disambiguated-organization': null,
                },
              },
            },
          ],
        },
      ],
    };

    const result = normalizeAffiliationSection(payload, 'qualifications', ORCID_ID);
    expect(result).toHaveLength(1);
    const [qualification] = result;
    assert(qualification);
    expect(qualification.organization?.name).toBe('University of Oxford ');
    expect(qualification.organization?.country).toBe('GB');
    expect(qualification.organization?.region).toBeUndefined();
    expect(qualification.organization).not.toHaveProperty('region');
    expect(qualification.organization?.disambiguatedId).toBeUndefined();
    expect(qualification.department).toBeUndefined();
    expect(qualification.role).toBeUndefined();
    expect(qualification.startDate).toBeUndefined();
    expect(qualification.endDate).toBeUndefined();
    expect(qualification.externalIds).toEqual([]);
  });

  it('extracts deposited externalIds uniformly across all seven affiliation sections (#93)', () => {
    const sections: Array<[AffiliationSummaryKey, AffiliationSectionType]> = [
      ['employment-summary', 'employment'],
      ['education-summary', 'education'],
      ['invited-position-summary', 'invited-positions'],
      ['distinction-summary', 'distinctions'],
      ['membership-summary', 'memberships'],
      ['qualification-summary', 'qualifications'],
      ['service-summary', 'services'],
    ];

    for (const [wrapperKey, requestedType] of sections) {
      const payload: RawAffiliationSection = {
        'affiliation-group': [
          {
            summaries: [
              {
                [wrapperKey]: {
                  organization: {
                    name: 'Journal of Biological Chemistry',
                    address: { city: 'Rockville', region: 'MD', country: 'US' },
                  },
                  'external-ids': {
                    'external-id': [
                      {
                        'external-id-type': 'issn',
                        'external-id-value': '0021-9258',
                        'external-id-url': {
                          value: 'https://portal.issn.org/resource/ISSN/0021-9258',
                        },
                        'external-id-relationship': 'self',
                      },
                    ],
                  },
                },
              },
            ],
          },
        ],
      };

      const [affiliation] = normalizeAffiliationSection(payload, requestedType, ORCID_ID);
      assert(affiliation);
      expect(affiliation.organization?.region).toBe('MD');
      expect(affiliation.externalIds).toEqual([
        {
          type: 'issn',
          value: '0021-9258',
          url: 'https://portal.issn.org/resource/ISSN/0021-9258',
          relationship: 'self',
        },
      ]);
    }
  });

  it('omits organization.region when address.region is empty, null, or absent (#93)', () => {
    const payload: RawAffiliationSection = {
      'affiliation-group': [
        {
          summaries: [
            {
              'employment-summary': {
                organization: { name: 'Empty Region', address: { region: '', country: 'US' } },
              },
            },
            {
              'employment-summary': {
                organization: { name: 'Null Region', address: { region: null, country: 'US' } },
              },
            },
            {
              'employment-summary': {
                organization: { name: 'No Region', address: { country: 'US' } },
              },
            },
          ],
        },
      ],
    };
    const results = normalizeAffiliationSection(payload, 'employment', ORCID_ID);
    expect(results).toHaveLength(3);
    for (const item of results) {
      expect(item.organization).not.toHaveProperty('region');
    }
  });
});

// ---------------------------------------------------------------------------
// normalizeFundings
// ---------------------------------------------------------------------------

describe('normalizeFundings', () => {
  it('extracts funding records with grant numbers', () => {
    const raw: RawFundingsResponse = {
      group: [
        {
          'funding-summary': [
            {
              title: { title: { value: 'CRISPR Development Grant' } },
              type: 'grant',
              organization: {
                name: 'NIH',
                address: { country: 'US' },
                'disambiguated-organization': {
                  'disambiguated-organization-identifier': 'https://doi.org/10.13039/100000002',
                  'disambiguation-source': 'FUNDREF',
                },
              },
              'start-date': { year: { value: '2015' } },
              'end-date': { year: { value: '2020' } },
              'external-ids': {
                'external-id': [
                  { 'external-id-type': 'grant_number', 'external-id-value': 'R01GM123456' },
                ],
              },
              url: { value: 'https://grantome.com/grant/NIH/R01-GM123456' },
            },
          ],
        },
      ],
    };

    const records = normalizeFundings(raw, ORCID_ID);

    expect(records).toHaveLength(1);
    const [record] = records;
    assert(record);
    expect(record.title).toBe('CRISPR Development Grant');
    expect(record.type).toBe('grant');
    expect(record.funder?.name).toBe('NIH');
    expect(record.funder?.country).toBe('US');
    expect(record.funder?.disambiguatedId).toBe('https://doi.org/10.13039/100000002');
    expect(record.funder?.disambiguationSource).toBe('FUNDREF');
    expect(record.grantNumbers).toEqual(['R01GM123456']);
    expect(record.startDate).toBe('2015');
    expect(record.endDate).toBe('2020');
    expect(record.url).toBe('https://grantome.com/grant/NIH/R01-GM123456');
  });

  it('returns empty grantNumbers when no grant_number external ids', () => {
    const raw: RawFundingsResponse = {
      group: [
        {
          'funding-summary': [
            {
              title: { title: { value: 'Award' } },
              'external-ids': {
                'external-id': [{ 'external-id-type': 'doi', 'external-id-value': '10.1/abc' }],
              },
            },
          ],
        },
      ],
    };

    const [record] = normalizeFundings(raw, ORCID_ID);
    assert(record);
    expect(record.grantNumbers).toEqual([]);
    expect(record.externalIds).toEqual([{ type: 'doi', value: '10.1/abc' }]);
  });

  it('preserves grant DOIs, resolver URLs, and relationships in externalIds while keeping grantNumbers unchanged (#90)', () => {
    // Mirrors 0000-0002-5567-3347 put-code 1901341 and 0000-0003-3508-696X put-code 555152.
    const raw: RawFundingsResponse = {
      group: [
        {
          'funding-summary': [
            {
              'put-code': 1901341,
              title: { title: { value: 'ACS Research Scholar Grant' } },
              organization: {
                name: 'American Cancer Society',
                address: { city: 'Atlanta', region: 'GA', country: 'US' },
              },
              'external-ids': {
                'external-id': [
                  {
                    'external-id-type': 'grant_number',
                    'external-id-value': 'RSG-22-070-01-TBE',
                    'external-id-url': null,
                    'external-id-relationship': 'self',
                  },
                  {
                    'external-id-type': 'doi',
                    'external-id-value': '10.53354/pc.gr.153695',
                    'external-id-url': { value: 'https://doi.org/10.53354/pc.gr.153695' },
                    'external-id-relationship': 'self',
                  },
                ],
              },
            },
            {
              // Secondary summary external-ids must not leak into the preferred summary (#56).
              'put-code': 1901342,
              'external-ids': {
                'external-id': [
                  { 'external-id-type': 'doi', 'external-id-value': '10.9999/secondary-only' },
                ],
              },
            },
          ],
        },
        {
          'funding-summary': [
            {
              'put-code': 555152,
              'external-ids': {
                'external-id': [
                  {
                    'external-id-type': 'grant_number',
                    'external-id-value': '13/ US/B2546',
                    'external-id-relationship': 'part-of',
                  },
                ],
              },
            },
          ],
        },
        {
          'funding-summary': [{ 'put-code': 1, 'external-ids': null }],
        },
      ],
    };

    const [acs, partOf, sparse] = normalizeFundings(raw, ORCID_ID);
    assert(acs && partOf && sparse);
    expect(acs.funder?.region).toBe('GA');
    expect(acs.grantNumbers).toEqual(['RSG-22-070-01-TBE']);
    expect(acs.externalIds).toEqual([
      { type: 'grant_number', value: 'RSG-22-070-01-TBE', relationship: 'self' },
      {
        type: 'doi',
        value: '10.53354/pc.gr.153695',
        url: 'https://doi.org/10.53354/pc.gr.153695',
        relationship: 'self',
      },
    ]);
    expect(partOf.grantNumbers).toEqual(['13/ US/B2546']);
    expect(partOf.externalIds).toEqual([
      { type: 'grant_number', value: '13/ US/B2546', relationship: 'part-of' },
    ]);
    expect(sparse.grantNumbers).toEqual([]);
    expect(sparse.externalIds).toEqual([]);
  });

  it('returns empty array for empty funding response', () => {
    expect(normalizeFundings({}, ORCID_ID)).toEqual([]);
    expect(normalizeFundings({ group: [] }, ORCID_ID)).toEqual([]);
  });

  /** A funding summary with a year-month date pair, as ORCID emits it. */
  const fundingVersion = (
    title: string,
    start: [string, string] | null,
    end: [string, string] | null,
  ) => ({
    title: { title: { value: title } },
    type: 'grant',
    ...(start && { 'start-date': { year: { value: start[0] }, month: { value: start[1] } } }),
    ...(end && { 'end-date': { year: { value: end[0] }, month: { value: end[1] } } }),
    organization: { name: 'National Institutes of Health', address: { country: 'US' } },
    'external-ids': {
      'external-id': [{ 'external-id-type': 'grant_number', 'external-id-value': 'EY06338 NEI' }],
    },
  });

  it('returns one record per funding group, listing distinct award periods by start date', () => {
    // Mirrors the live EY06338 NEI group on 0000-0002-3489-8176: three researcher-entered
    // versions of one grant, the preferred one first, one with a variant title.
    const raw: RawFundingsResponse = {
      group: [
        {
          'funding-summary': [
            fundingVersion(
              'Dopamine and alpha-2 agonists: Potential anti glaucoma drugs',
              ['1991', '08'],
              ['1994', '07'],
            ),
            fundingVersion(
              'Dopamine and alpha-2 agonists: Potential anti glaucoma drugs',
              ['1985', '01'],
              null,
            ),
            fundingVersion(
              'Dopamine and a-2 and 11 agonists: Potential anti glaucoma drugs',
              ['1994', '08'],
              ['1998', '07'],
            ),
          ],
        },
        {
          'funding-summary': [
            {
              title: { title: { value: 'Unrelated award' } },
              'start-date': { year: { value: '2001' } },
              'external-ids': {
                'external-id': [{ 'external-id-type': 'grant_number', 'external-id-value': 'X1' }],
              },
            },
          ],
        },
      ],
    };

    const records = normalizeFundings(raw, ORCID_ID);

    expect(records).toHaveLength(2);
    const [grant, other] = records;
    assert(grant && other);
    expect(grant).toEqual({
      title: 'Dopamine and alpha-2 agonists: Potential anti glaucoma drugs',
      type: 'grant',
      funder: { name: 'National Institutes of Health', country: 'US' },
      startDate: '1991-08',
      endDate: '1994-07',
      grantNumbers: ['EY06338 NEI'],
      externalIds: [{ type: 'grant_number', value: 'EY06338 NEI' }],
      periods: [
        { startDate: '1985-01' },
        { startDate: '1991-08', endDate: '1994-07' },
        { startDate: '1994-08', endDate: '1998-07' },
      ],
      sources: [],
    });
    expect(other.periods).toBeUndefined();
  });

  it('collapses a duplicate deposit to one record without periods', () => {
    // Mirrors 0000-0002-1665-4768: DimensionsWizard deposited each grant twice, identically.
    const deposit = {
      title: { title: { value: 'CDC2 MODULATORS--NIM1 AND WEE1' } },
      type: 'grant',
      'start-date': { year: { value: '1992' }, month: { value: '09' }, day: { value: '30' } },
      'end-date': null,
      organization: { name: 'National Institute of General Medical Sciences' },
      'external-ids': {
        'external-id': [{ 'external-id-type': 'grant_number', 'external-id-value': 'F32GM015204' }],
      },
      url: { value: 'https://grants.uberresearch.com/100000057/F32GM015204' },
    };
    const raw = {
      group: [{ 'funding-summary': [{ ...deposit }, { ...deposit }] }],
    } as unknown as RawFundingsResponse;

    const records = normalizeFundings(raw, ORCID_ID);

    expect(records).toHaveLength(1);
    const [record] = records;
    assert(record);
    expect(record.grantNumbers).toEqual(['F32GM015204']);
    expect(record.startDate).toBe('1992-09-30');
    expect(record.url).toBe('https://grants.uberresearch.com/100000057/F32GM015204');
    expect(record.periods).toBeUndefined();
  });

  it('takes every field from the preferred version, and counts only dated versions as periods', () => {
    const raw: RawFundingsResponse = {
      group: [
        {
          'funding-summary': [
            {
              title: { title: { value: 'Training grant appointment' } },
              type: 'salary-award',
              'start-date': { year: { value: '2016' }, month: { value: '07' } },
              'end-date': { year: { value: '2017' }, month: { value: '06' } },
              organization: { name: 'NIGMS' },
              'external-ids': {
                'external-id': [
                  { 'external-id-type': 'grant_number', 'external-id-value': 'T32GM008231' },
                ],
              },
              url: { value: 'https://example.org/appointment' },
            },
            {
              title: { title: { value: 'Whole training program' } },
              type: 'grant',
              'start-date': { year: { value: '1990' }, month: { value: '07' } },
              'end-date': { year: { value: '2020' }, month: { value: '06' } },
              organization: { name: 'National Institute of General Medical Sciences' },
              'external-ids': {
                'external-id': [
                  { 'external-id-type': 'grant_number', 'external-id-value': 'T32GM008231-30' },
                ],
              },
              url: { value: 'https://example.org/program' },
            },
            // Neither date: contributes no period.
            { title: { title: { value: 'Undated version' } }, 'external-ids': {} },
          ],
        },
      ],
    };

    const [record] = normalizeFundings(raw, ORCID_ID);
    assert(record);
    expect(record.title).toBe('Training grant appointment');
    expect(record.type).toBe('salary-award');
    expect(record.funder).toEqual({ name: 'NIGMS' });
    expect(record.startDate).toBe('2016-07');
    expect(record.endDate).toBe('2017-06');
    expect(record.grantNumbers).toEqual(['T32GM008231']);
    expect(record.url).toBe('https://example.org/appointment');
    expect(record.periods).toEqual([
      { startDate: '1990-07', endDate: '2020-06' },
      { startDate: '2016-07', endDate: '2017-06' },
    ]);
  });

  it('omits periods when only one version carries a date', () => {
    const raw: RawFundingsResponse = {
      group: [
        {
          'funding-summary': [
            { 'start-date': { year: { value: '2010' } }, 'external-ids': {} },
            { title: { title: { value: 'Undated' } }, 'external-ids': {} },
          ],
        },
      ],
    };
    const records = normalizeFundings(raw, ORCID_ID);
    expect(records).toHaveLength(1);
    const [record] = records;
    assert(record);
    expect(record.startDate).toBe('2010');
    expect(record.periods).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// normalizePeerReviews
// ---------------------------------------------------------------------------

describe('normalizePeerReviews', () => {
  // Shape mirrors a captured GET /v3.0/0000-0002-7635-3473/peer-reviews: the group
  // identifier is typed `peer-review` and carries the ISSN inside the value.
  it('strips the issn: prefix off the peer-review-typed group identifier', () => {
    const raw: RawPeerReviewsResponse = {
      group: [
        {
          'external-ids': {
            'external-id': [
              {
                'external-id-type': 'peer-review',
                'external-id-value': 'issn:1476-4687',
              },
            ],
          },
          'peer-review-group': [
            {
              'peer-review-summary': [
                {
                  'put-code': 8060938,
                  'reviewer-role': 'reviewer',
                  'review-type': 'review',
                  'completion-date': { year: { value: '2023' }, month: null, day: null },
                  'convening-organization': {
                    name: 'SpringerNature',
                    address: { city: 'London', region: 'England', country: 'GB' },
                    'disambiguated-organization': {
                      'disambiguated-organization-identifier': 'grid.497262.c',
                      'disambiguation-source': 'GRID',
                    },
                  },
                  'review-url': null,
                },
              ],
            },
          ],
        },
      ],
    };

    const reviews = normalizePeerReviews(raw, ORCID_ID);

    expect(reviews).toHaveLength(1);
    const [review] = reviews;
    assert(review);
    expect(review.putCode).toBe(8060938);
    expect(review.reviewerRole).toBe('reviewer');
    expect(review.reviewType).toBe('review');
    expect(review.completionDate).toBe('2023');
    expect(review.conveningOrganization?.name).toBe('SpringerNature');
    expect(review.conveningOrganization?.region).toBe('England');
    expect(review.conveningOrganization?.country).toBe('GB');
    expect(review.reviewUrl).toBeUndefined();
    expect(review.groupId).toBe('issn:1476-4687');
    expect(review.groupIssn).toBe('1476-4687');
    expect(review.externalIds).toEqual([]);
  });

  it('leaves groupIssn absent for a non-ISSN group identifier while preserving groupId', () => {
    // Captured from 0000-0001-5531-9244: ORCID also issues `orcid-generated:` group
    // keys, which are not ISSNs and must not be reported as one.
    const raw: RawPeerReviewsResponse = {
      group: [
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
                  'reviewer-role': 'reviewer',
                  'review-type': 'evaluation',
                  'convening-organization': { name: 'F1000' },
                },
              ],
            },
          ],
        },
      ],
    };

    const reviews = normalizePeerReviews(raw, ORCID_ID);
    expect(reviews).toHaveLength(1);
    const [review] = reviews;
    assert(review);
    expect(review.conveningOrganization?.name).toBe('F1000');
    expect(review.groupId).toBe('orcid-generated:F1000Prime-Recommendations');
    expect(review.groupIssn).toBeUndefined();
    expect(review.externalIds).toEqual([]);
  });

  it('extracts putCode, summary review-group-id, and externalIds from live non-ISSN summaries (#98)', () => {
    // Mirrors live captures from 0000-0001-5577-1222 (orcid-generated) and 0000-0001-8996-5463
    // (fundref, publons).
    const raw: RawPeerReviewsResponse = {
      group: [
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
                  'review-url': { value: 'https://f1000.com/prime/727825233#eval793536368' },
                  'external-ids': {
                    'external-id': [
                      {
                        'external-id-type': 'doi',
                        'external-id-value': '10.3410/f.727825233.793536368',
                        'external-id-url': {
                          value: 'https://f1000.com/prime/727825233#eval793536368',
                        },
                        'external-id-relationship': 'self',
                      },
                    ],
                  },
                  'convening-organization': {
                    name: 'F1000',
                    address: { city: 'London', region: null, country: 'GB' },
                  },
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
                'external-id-value': 'fundref:10.13039/501100001824',
              },
            ],
          },
          'peer-review-group': [
            {
              'peer-review-summary': [
                {
                  'put-code': 3174438,
                  'reviewer-role': 'reviewer',
                  'review-type': 'review',
                  'completion-date': { year: { value: '2020' }, month: null, day: null },
                  'review-group-id': 'fundref:10.13039/501100001824',
                  'external-ids': {
                    'external-id': [
                      {
                        'external-id-type': 'other-id',
                        'external-id-value': '1176',
                        'external-id-url': null,
                        'external-id-relationship': 'self',
                      },
                    ],
                  },
                  'convening-organization': {
                    name: 'Czech Science Foundation',
                    address: { city: 'Prague', region: null, country: 'CZ' },
                  },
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
                'external-id-value': 'publons:The-Company-of-Biologists',
              },
            ],
          },
          'peer-review-group': [
            {
              'peer-review-summary': [
                {
                  'put-code': 99987,
                  'reviewer-role': 'reviewer',
                  'review-type': 'review',
                  'review-group-id': 'publons:The-Company-of-Biologists',
                  'external-ids': {
                    'external-id': [
                      {
                        'external-id-type': 'other-id',
                        'external-id-value': 'PSpogd4C',
                        'external-id-url': { value: '' },
                        'external-id-relationship': 'self',
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const [f1000, fundref, publons] = normalizePeerReviews(raw, ORCID_ID);
    assert(f1000 && fundref && publons);
    expect(f1000.putCode).toBe(157557);
    expect(f1000.groupId).toBe('orcid-generated:F1000Prime-Recommendations');
    expect(f1000.groupIssn).toBeUndefined();
    expect(f1000.externalIds).toEqual([
      {
        type: 'doi',
        value: '10.3410/f.727825233.793536368',
        url: 'https://f1000.com/prime/727825233#eval793536368',
        relationship: 'self',
      },
    ]);
    expect(fundref.putCode).toBe(3174438);
    expect(fundref.groupId).toBe('fundref:10.13039/501100001824');
    expect(fundref.groupIssn).toBeUndefined();
    expect(fundref.externalIds).toEqual([
      { type: 'other-id', value: '1176', relationship: 'self' },
    ]);
    expect(publons.putCode).toBe(99987);
    expect(publons.groupId).toBe('publons:The-Company-of-Biologists');
    expect(publons.groupIssn).toBeUndefined();
    expect(publons.externalIds).toEqual([
      { type: 'other-id', value: 'PSpogd4C', relationship: 'self' },
    ]);
  });

  it('returns empty array for sparse peer reviews response', () => {
    expect(normalizePeerReviews({}, ORCID_ID)).toEqual([]);
    expect(normalizePeerReviews({ group: [] }, ORCID_ID)).toEqual([]);
  });

  it('omits groupId and groupIssn when the group carries no external ids', () => {
    const raw: RawPeerReviewsResponse = {
      group: [
        {
          'external-ids': { 'external-id': [] },
          'peer-review-group': [{ 'peer-review-summary': [{ 'reviewer-role': 'editor' }] }],
        },
      ],
    };
    const [review] = normalizePeerReviews(raw, ORCID_ID);
    assert(review);
    expect(review.groupId).toBeUndefined();
    expect(review.groupIssn).toBeUndefined();
    expect(review.externalIds).toEqual([]);
  });

  it('prefers an issn: group external id over earlier non-issn entries when summary review-group-id is absent', () => {
    const raw: RawPeerReviewsResponse = {
      group: [
        {
          'external-ids': {
            'external-id': [
              { 'external-id-type': 'peer-review', 'external-id-value': 'orcid-generated:custom' },
              { 'external-id-type': 'peer-review', 'external-id-value': 'issn:1476-4687' },
            ],
          },
          'peer-review-group': [{ 'peer-review-summary': [{ 'reviewer-role': 'reviewer' }] }],
        },
        {
          'external-ids': {
            'external-id': [
              {
                'external-id-type': 'peer-review',
                'external-id-value': 'fundref:10.13039/100000001',
              },
            ],
          },
          'peer-review-group': [{ 'peer-review-summary': [{ 'reviewer-role': 'reviewer' }] }],
        },
      ],
    };
    const [journal, nonJournal] = normalizePeerReviews(raw, ORCID_ID);
    assert(journal && nonJournal);
    expect(journal.groupId).toBe('issn:1476-4687');
    expect(journal.groupIssn).toBe('1476-4687');
    expect(nonJournal.groupId).toBe('fundref:10.13039/100000001');
    expect(nonJournal.groupIssn).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// normalizePeerReviewDetail
// ---------------------------------------------------------------------------

describe('normalizePeerReviewDetail', () => {
  it('normalizes an open-evaluation detail with review-identifiers, review-completion-date, and all five subject fields (#98)', () => {
    // Captured live from GET /v3.0/0000-0001-5577-1222/peer-review/157557.
    const raw: RawPeerReviewDetail = {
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

    const detail = normalizePeerReviewDetail(raw, '0000-0001-5577-1222');
    expect(detail).toStrictEqual({
      putCode: 157557,
      reviewerRole: 'reviewer',
      reviewType: 'evaluation',
      completionDate: '2017-11-03',
      conveningOrganization: { name: 'F1000', city: 'London', country: 'GB' },
      reviewUrl: 'https://f1000.com/prime/727825233#eval793536368',
      groupId: 'orcid-generated:F1000Prime-Recommendations',
      externalIds: [
        {
          type: 'doi',
          value: '10.3410/f.727825233.793536368',
          url: 'https://f1000.com/prime/727825233#eval793536368',
          relationship: 'self',
        },
      ],
      sources: [{ name: 'F1000', selfAsserted: false }],
      subjectName:
        'Peripheral endothelial cell count is a predictor of disease severity in advanced fuchs endothelial corneal dystrophy. Syed ZA, Tran JA, Jurkunas UV. Cornea. 2017 Oct; 36(10):1166-1171',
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
  });

  it('normalizes a blind-review detail omitting all five subject fields and empty external-id-url values (#98)', () => {
    // Captured live from GET /v3.0/0000-0001-8143-9338/peer-review/28868358.
    const raw: RawPeerReviewDetail = {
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

    const detail = normalizePeerReviewDetail(raw, '0000-0001-8143-9338');
    expect(detail).toStrictEqual({
      putCode: 28868358,
      reviewerRole: 'reviewer',
      reviewType: 'review',
      completionDate: '2026',
      conveningOrganization: {
        name: 'Elsevier, Inc.',
        city: 'New York',
        region: 'NY',
        country: 'US',
        disambiguatedId: '5953',
        disambiguationSource: 'RINGGOLD',
      },
      groupId: 'issn:0169-409X',
      groupIssn: '0169-409X',
      externalIds: [
        {
          type: 'source-work-id',
          value: '49f088ad-f6c8-4091-80d9-69b35a927597',
          relationship: 'self',
        },
      ],
      sources: [{ name: 'Elsevier Editorial ', selfAsserted: false }],
    });
    expect(detail).not.toHaveProperty('subjectName');
    expect(detail).not.toHaveProperty('subjectType');
    expect(detail).not.toHaveProperty('subjectContainerName');
    expect(detail).not.toHaveProperty('subjectExternalId');
    expect(detail).not.toHaveProperty('subjectUrl');
  });

  it('strips inline markup from subjectName and subjectContainerName and omits sparse fields', () => {
    const detail = normalizePeerReviewDetail(
      {
        'put-code': 42,
        'subject-name': { title: { value: 'Effects  <i>in vivo</i>  of CO<sub>2</sub>' } },
        'subject-container-name': { value: '<i>Nature</i>  Communications' },
        'subject-external-identifier': { 'external-id-type': 'doi' },
      },
      ORCID_ID,
    );
    expect(detail).toStrictEqual({
      putCode: 42,
      externalIds: [],
      sources: [],
      subjectName: 'Effects in vivo of CO2',
      subjectContainerName: 'Nature Communications',
    });
  });
});

// ---------------------------------------------------------------------------
// normalizeExpandedSearch
// ---------------------------------------------------------------------------

describe('normalizeExpandedSearch', () => {
  it('normalizes a full search response', () => {
    const raw: RawExpandedSearchResponse = {
      'num-found': 3,
      'expanded-result': [
        {
          'orcid-id': '0000-0001-9522-8779',
          'given-names': 'Jennifer',
          'family-names': 'Doudna',
          'credit-name': 'Jennifer A. Doudna',
          'other-name': ['J. Doudna'],
          email: ['jdoudna@example.edu'],
          'institution-name': ['UC Berkeley', 'Innovative Genomics Institute'],
        },
      ],
    };

    const result = normalizeExpandedSearch(raw);

    expect(result.numFound).toBe(3);
    expect(result.results).toHaveLength(1);
    const [r] = result.results;
    assert(r);
    expect(r.orcidId).toBe('0000-0001-9522-8779');
    expect(r.givenNames).toBe('Jennifer');
    expect(r.familyNames).toBe('Doudna');
    expect(r.creditName).toBe('Jennifer A. Doudna');
    expect(r.otherNames).toEqual(['J. Doudna']);
    expect(r.emails).toEqual(['jdoudna@example.edu']);
    expect(r.institutionNames).toEqual(['UC Berkeley', 'Innovative Genomics Institute']);
  });

  it('keeps every other name in upstream order', () => {
    // Neither sorted nor reverse-sorted, so a sort or a reversal changes it.
    const raw: RawExpandedSearchResponse = {
      'num-found': 1,
      'expanded-result': [
        {
          'orcid-id': '0000-0001-9522-8779',
          'other-name': ['Jennifer Anne Doudna', 'Дудна', 'J. A. Doudna'],
        },
      ],
    };

    expect(normalizeExpandedSearch(raw).results[0]?.otherNames).toEqual([
      'Jennifer Anne Doudna',
      'Дудна',
      'J. A. Doudna',
    ]);
  });

  it('skips results with no orcid-id', () => {
    const raw: RawExpandedSearchResponse = {
      'num-found': 1,
      'expanded-result': [
        { 'given-names': 'Anonymous' }, // no orcid-id
        { 'orcid-id': '0000-0002-1825-0097', 'given-names': 'Josiah' },
      ],
    };
    const result = normalizeExpandedSearch(raw);
    expect(result.results).toHaveLength(1);
    const [match] = result.results;
    assert(match);
    expect(match.orcidId).toBe('0000-0002-1825-0097');
  });

  it('defaults numFound to 0 and arrays to empty for minimal response', () => {
    const result = normalizeExpandedSearch({});
    expect(result.numFound).toBe(0);
    expect(result.results).toEqual([]);
  });

  it('handles result with only orcid-id (all optional fields absent)', () => {
    const raw: RawExpandedSearchResponse = {
      'num-found': 1,
      'expanded-result': [{ 'orcid-id': '0000-0002-1825-0097' }],
    };
    const result = normalizeExpandedSearch(raw);
    const [r] = result.results;
    assert(r);
    expect(r.orcidId).toBe('0000-0002-1825-0097');
    expect(r.givenNames).toBeUndefined();
    expect(r.otherNames).toEqual([]);
    expect(r.emails).toEqual([]);
    expect(r.institutionNames).toEqual([]);
  });
});

describe('normalizeExpandedSearch — the deactivation placeholder (#125)', () => {
  it('omits both name fields of a placeholder row and marks it, leaving the other rows unmarked', () => {
    const result = normalizeExpandedSearch({
      'num-found': 2,
      'expanded-result': [
        // As ORCID's expanded search returned 0000-0003-4809-810X on 2026-12-16.
        {
          'orcid-id': '0000-0003-4809-810X',
          'given-names': 'Given Names Deactivated',
          'family-names': 'Family Name Deactivated',
          'credit-name': 'R. Quiroz',
          'other-name': ['Rodrigo Quiroz'],
          email: [],
          'institution-name': ['Universidad Viña del Mar'],
        },
        { 'orcid-id': '0000-0002-1825-0097', 'given-names': 'Josiah', 'family-names': 'Carberry' },
      ],
    });

    expect(result.numFound).toBe(2);
    expect(result.results[0]).toStrictEqual({
      orcidId: '0000-0003-4809-810X',
      namePlaceholder: true,
      creditName: 'R. Quiroz',
      otherNames: ['Rodrigo Quiroz'],
      emails: [],
      institutionNames: ['Universidad Viña del Mar'],
    });
    expect(result.results[1]).not.toHaveProperty('namePlaceholder');
    expect(result.results[1]?.familyNames).toBe('Carberry');
  });

  it.each([
    ['only the given names are the placeholder', 'Given Names Deactivated', 'Quiroz'],
    ['only the family name is the placeholder', 'Rodrigo', 'Family Name Deactivated'],
    ['the word sits inside a longer name', 'Rodrigo Deactivated', 'Family Name Deactivated'],
  ])('keeps the name as published when %s', (_label, given, family) => {
    const [row] = normalizeExpandedSearch({
      'expanded-result': [
        { 'orcid-id': '0000-0003-4809-810X', 'given-names': given, 'family-names': family },
      ],
    }).results;
    expect(row?.givenNames).toBe(given);
    expect(row?.familyNames).toBe(family);
    expect(row).not.toHaveProperty('namePlaceholder');
  });
});

// ---------------------------------------------------------------------------
// normalizeBulkWorks
// ---------------------------------------------------------------------------

describe('normalizeBulkWorks', () => {
  it('extracts the failing put-code from developer-message when no put-code field is present', () => {
    // Mirrors the live bulk response: invalid put-codes against an existing profile
    // return HTTP 200 with per-entry errors that carry the failing code only inside the
    // validation text — never in a `put-code` field.
    const raw: RawBulkWorksResponse = {
      bulk: [
        {
          error: {
            'response-code': 400,
            'developer-message':
              "400 Bad Request: The put code provided is not valid. Full validation error: '999999999' is not a valid put code",
            'error-code': 9034,
          },
        },
        {
          error: {
            'response-code': 400,
            'developer-message':
              "400 Bad Request: The put code provided is not valid. Full validation error: '888888888' is not a valid put code",
            'error-code': 9034,
          },
        },
      ],
    };

    const results = normalizeBulkWorks(raw, ORCID_ID);

    expect(results).toHaveLength(2);
    const [first, second] = results;
    assert(second);
    expect(first).toEqual({
      type: 'error',
      putCode: 999999999,
      message:
        "400 Bad Request: The put code provided is not valid. Full validation error: '999999999' is not a valid put code",
    });
    expect(second.type).toBe('error');
    expect((second as { putCode?: number }).putCode).toBe(888888888);
  });

  it('leaves putCode absent when the message carries no extractable code', () => {
    const raw: RawBulkWorksResponse = {
      bulk: [
        {
          error: {
            'response-code': 403,
            'developer-message':
              '403 Forbidden: The work is not public and cannot be accessed with this token.',
            'error-code': 9017,
          },
        },
      ],
    };

    const results = normalizeBulkWorks(raw, ORCID_ID);

    expect(results).toHaveLength(1);
    const [entry] = results;
    assert(entry);
    expect(entry.type).toBe('error');
    expect((entry as { putCode?: number }).putCode).toBeUndefined();
    expect((entry as { message: string }).message).toContain('not public');
  });

  it('normalizes a mixed work + error bulk array, associating the code with its entry', () => {
    const raw: RawBulkWorksResponse = {
      bulk: [
        {
          work: {
            'put-code': 215949386,
            title: { title: { value: 'CRISPR-Cas9' } },
            type: 'journal-article',
          },
        },
        {
          error: {
            'response-code': 400,
            'developer-message':
              "400 Bad Request: The put code provided is not valid. Full validation error: '777777777' is not a valid put code",
            'error-code': 9034,
          },
        },
      ],
    };

    const results = normalizeBulkWorks(raw, ORCID_ID);

    expect(results).toHaveLength(2);
    const [workEntry, errorEntry] = results;
    assert(workEntry);
    assert(errorEntry);
    expect(workEntry.type).toBe('work');
    expect((workEntry as { detail: { putCode: number } }).detail.putCode).toBe(215949386);
    expect(errorEntry.type).toBe('error');
    expect((errorEntry as { putCode?: number }).putCode).toBe(777777777);
  });

  it('prefers an explicit upstream put-code field over message extraction', () => {
    // Forward-compat: if ORCID ever populates the field, it wins over the text fallback.
    const raw: RawBulkWorksResponse = {
      bulk: [
        {
          error: {
            'put-code': 123,
            'response-code': 400,
            'developer-message': "400 Bad Request: '999' is not a valid put code",
            'error-code': 9034,
          },
        },
      ],
    };

    const results = normalizeBulkWorks(raw, ORCID_ID);
    expect((results[0] as { putCode?: number }).putCode).toBe(123);
  });

  it('synthesizes a message and omits putCode when developer-message is absent', () => {
    const raw: RawBulkWorksResponse = {
      bulk: [{ error: { 'error-code': 9042 } }],
    };

    const [entry] = normalizeBulkWorks(raw, ORCID_ID);
    assert(entry);
    expect(entry.type).toBe('error');
    expect((entry as { message: string }).message).toContain('9042');
    expect((entry as { putCode?: number }).putCode).toBeUndefined();
  });

  it('returns an empty array for an empty bulk response', () => {
    expect(normalizeBulkWorks({}, ORCID_ID)).toEqual([]);
    expect(normalizeBulkWorks({ bulk: [] }, ORCID_ID)).toEqual([]);
  });

  it('keeps every work contributor in order with the fields it carries, sequence included', () => {
    const raw: RawBulkWorksResponse = {
      bulk: [
        {
          work: {
            'put-code': 1,
            contributors: {
              contributor: [
                {
                  'credit-name': { value: 'Jinek M' },
                  'contributor-orcid': { path: '0000-0001-9161-999X' },
                  'contributor-email': null,
                  'contributor-attributes': {
                    'contributor-role': 'author',
                    'contributor-sequence': 'first',
                  },
                },
                { 'contributor-attributes': { 'contributor-role': 'editor' } },
                { 'credit-name': { value: '' }, 'contributor-attributes': null },
              ],
            },
          },
        },
      ],
    };

    const [entry] = normalizeBulkWorks(raw, ORCID_ID);

    expect(entry).toStrictEqual({
      type: 'work',
      detail: {
        putCode: 1,
        externalIds: [],
        contributors: [
          { name: 'Jinek M', orcidId: '0000-0001-9161-999X', role: 'author', sequence: 'first' },
          { role: 'editor' },
          {},
        ],
        sources: [],
      },
    });
  });
});

// ---------------------------------------------------------------------------
// sortWorksNewestFirst / compareWorksNewestFirst (#151)
// ---------------------------------------------------------------------------

describe('sortWorksNewestFirst (#151)', () => {
  it('orders full, partial, year-only, and undated works newest first without mutating input', () => {
    const input = [
      { id: 'undated-1', publicationDate: undefined },
      { id: '2023-12-31', publicationDate: '2023-12-31' },
      { id: '2024', publicationDate: '2024' },
      { id: '2024-01', publicationDate: '2024-01' },
      { id: '2024-01-01', publicationDate: '2024-01-01' },
      { id: '2024-04-30', publicationDate: '2024-04-30' },
      { id: '2024-05', publicationDate: '2024-05' },
      { id: '2024-05-01', publicationDate: '2024-05-01' },
      { id: '999', publicationDate: '999' },
      { id: 'unparseable', publicationDate: 'unknown' },
      { id: 'undated-2', publicationDate: undefined },
    ];
    const snapshot = [...input];

    const sorted = sortWorksNewestFirst(input);

    expect(input).toStrictEqual(snapshot);
    expect(sorted.map((w) => w.id)).toEqual([
      '2024-05-01',
      '2024-05',
      '2024-04-30',
      '2024-01-01',
      '2024-01',
      '2024',
      '2023-12-31',
      '999',
      'undated-1',
      'unparseable',
      'undated-2',
    ]);
  });

  it('returns 0 on equal dates and preserves upstream order across dated and undated ties', () => {
    expect(
      compareWorksNewestFirst({ publicationDate: '2024-05' }, { publicationDate: '2024-05' }),
    ).toBe(0);
    expect(compareWorksNewestFirst({}, {})).toBe(0);

    const tied = [
      { id: 'u1' },
      { id: 'a1', publicationDate: '2024-05' },
      { id: 'b1', publicationDate: '2024' },
      { id: 'a2', publicationDate: '2024-05' },
      { id: 'u2' },
      { id: 'b2', publicationDate: '2024' },
      { id: 'a3', publicationDate: '2024-05' },
    ];

    expect(sortWorksNewestFirst(tied).map((w) => w.id)).toEqual([
      'a1',
      'a2',
      'a3',
      'b1',
      'b2',
      'u1',
      'u2',
    ]);
  });
});
