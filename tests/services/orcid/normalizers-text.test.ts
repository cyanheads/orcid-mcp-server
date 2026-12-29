/**
 * @fileoverview Free-text boundary of the normalizers. Inline markup ORCID relays from
 * depositing systems is stripped from work, funding, and research-resource titles and
 * abstracts, whether deposited as tags (#37) or entity-encoded (#126); organization,
 * department, role, institution, and biography text has its character references decoded and
 * keeps any tag-shaped text (#120). Unmarked text, identifiers, and the deposited citation pass
 * through untouched. Title fixtures are verbatim values from the live record
 * 0000-0001-9161-999X unless a comment names another; organization and biography fixtures quote
 * the live records each test names.
 * @module tests/services/orcid/normalizers-text.test
 */

import { assert, describe, expect, it } from 'vitest';
import {
  normalizeAffiliationSection,
  normalizeBulkWorks,
  normalizeExpandedSearch,
  normalizeFundingDetail,
  normalizeFundings,
  normalizePeerReviews,
  normalizePerson,
  normalizeResearchResourceDetail,
  normalizeResearchResources,
  normalizeWorkDetail,
  normalizeWorks,
} from '@/services/orcid/normalizers.js';
import type {
  RawAffiliationSection,
  RawWorkDetail,
  RawWorkSummary,
} from '@/services/orcid/types.js';

/** Live title of put-code 215949395 — doubled spaces around the `<i>` pair. */
const IN_VIVO_TITLE = 'Amplified genome editing by  <i>in vivo</i>  editor production';
/** Live title of put-code 215949974 — a trailing `<i>` pair. */
const ARABIDOPSIS_TITLE =
  'Viral delivery of an RNA-guided genome editor for transgene-free germline editing in  <i>Arabidopsis</i>';
/** Live title of put-code 216781564 — a `<sup>` pair with no surrounding whitespace. */
const ISOTOPE_TITLE =
  "Attachment of a <sup>32</sup>P-phosphate to the 3' Terminus of a DNA Oligonucleotide.";
/** Live title of put-code 216781565 — an `<i>` pair closing directly against the full stop. */
const HERITABLE_TITLE =
  'Reactions to the National Academies/Royal Society Report on <i>Heritable Human Genome Editing</i>.';
/** Excerpt of the live abstract of put-code 211108320 — `<h4>` headings fused to prose. */
const H4_ABSTRACT =
  '<h4>Background</h4>Group I self-splicing introns can now be examined in detail.<h4>Results</h4>Heavy-atom derivatives reveal folding of the entire domain.<h4>Conclusions</h4>Bound at specific sites.';
/** Live title of put-code 236928091 on 0009-0004-7328-8268 — its markup stored encoded. */
const ENCODED_TITLE =
  'Phase p, T - diagram of layered CuCr&lt;sub&gt;0.9&lt;/sub&gt;In&lt;sub&gt;0.1&lt;/sub&gt;P&lt;sub&gt;2&lt;/sub&gt;S&lt;sub&gt;6&lt;/sub&gt; crystals';
/** Live deposited BibTeX of put-code 215949395, markup included. */
const IN_VIVO_BIBTEX =
  '@article{PPR:PPR1226445,\n\ttitle = {Amplified genome editing by  <i>in vivo</i>  editor production},\n\tauthor = {Ngo W and Doudna JA},\n\tdoi = {10.64898/2026.01.13.699115}\n}';

/** The requested iD — the record the captured strings come from. */
const ORCID_ID = '0000-0001-9161-999X';

function summaryWith(fields: Partial<RawWorkSummary>) {
  return normalizeWorks(
    { group: [{ 'work-summary': [{ 'put-code': 1, ...fields }] }] },
    ORCID_ID,
  )[0];
}

function detailWith(fields: Partial<RawWorkDetail>) {
  return normalizeWorkDetail({ 'put-code': 1, ...fields }, ORCID_ID);
}

describe('work text boundary — unchanged behavior', () => {
  it('passes unmarked text through byte-identical, doubled and edge spaces included', () => {
    const unmarked = 'Cas9  specificity: 5′ ends & 3′ ends, a<b, x > y';
    const summary = summaryWith({
      title: { title: { value: unmarked } },
      'journal-title': { value: `  ${unmarked}` },
    });
    assert(summary);
    expect(summary.title).toBe(unmarked);
    expect(summary.journalTitle).toBe(`  ${unmarked}`);

    const detail = detailWith({
      title: { title: { value: unmarked }, subtitle: { value: unmarked } },
      'journal-title': { value: unmarked },
      'short-description': unmarked,
    });
    expect(detail.title).toBe(unmarked);
    expect(detail.subtitle).toBe(unmarked);
    expect(detail.journalTitle).toBe(unmarked);
    expect(detail.abstract).toBe(unmarked);
  });

  it('keeps the deposited citation value byte-identical, markup and all', () => {
    const detail = detailWith({
      title: { title: { value: IN_VIVO_TITLE } },
      citation: { 'citation-type': 'bibtex', 'citation-value': IN_VIVO_BIBTEX },
    });
    expect(detail.citation).toEqual({ type: 'bibtex', value: IN_VIVO_BIBTEX });
  });

  it('leaves an absent title, subtitle, journal, and abstract absent', () => {
    const summary = summaryWith({});
    assert(summary);
    expect(summary).not.toHaveProperty('title');
    expect(summary).not.toHaveProperty('journalTitle');

    const detail = detailWith({});
    for (const key of ['title', 'subtitle', 'journalTitle', 'abstract']) {
      expect(detail).not.toHaveProperty(key);
    }
  });

  it('leaves URLs and identifier values untouched', () => {
    const summary = summaryWith({
      url: { value: 'https://example.org/a?b=<i>&c=1' },
      'external-ids': {
        'external-id': [{ 'external-id-type': 'other-id', 'external-id-value': '<i>x</i>' }],
      },
    });
    assert(summary);
    expect(summary.url).toBe('https://example.org/a?b=<i>&c=1');
    expect(summary.externalIds[0]?.value).toBe('<i>x</i>');
  });
});

describe('organization, institution, and biography text (#120)', () => {
  /** One employment entry carrying `organization`, `department`, and `role` as given. */
  function employmentWith(summary: Record<string, unknown>) {
    const [affiliation] = normalizeAffiliationSection(
      {
        'affiliation-group': [{ summaries: [{ 'employment-summary': summary }] }],
      } as RawAffiliationSection,
      'employment',
      ORCID_ID,
    );
    assert(affiliation);
    return affiliation;
  }

  it('passes text with no reference through byte-identical, tag-shaped text included', () => {
    const affiliation = employmentWith({
      'department-name': '  Genetics & Genomics <of> Plants',
      'role-title': 'Professor, Chair of Genetics & Genomics of Plants',
      organization: {
        name: 'Foo <Bar> Ltd',
        address: { city: 'São Paulo', region: 'a < b', country: 'BR' },
      },
    });
    expect(affiliation.organization).toEqual({
      name: 'Foo <Bar> Ltd',
      city: 'São Paulo',
      region: 'a < b',
      country: 'BR',
    });
    expect(affiliation.department).toBe('  Genetics & Genomics <of> Plants');
    expect(affiliation.role).toBe('Professor, Chair of Genetics & Genomics of Plants');

    const [result] = normalizeExpandedSearch({
      'expanded-result': [
        { 'orcid-id': ORCID_ID, 'institution-name': ['Universidad Manuela Beltrán', 'MIT'] },
      ],
    }).results;
    expect(result?.institutionNames).toEqual(['Universidad Manuela Beltrán', 'MIT']);

    expect(
      normalizePerson({ biography: { content: '  Line one.\n\nLine <two>.  ' } }, ORCID_ID),
    ).toEqual(expect.objectContaining({ biography: 'Line one.\n\nLine <two>.' }));
  });

  it('keeps the funding description, subtype, and work citation as deposited', () => {
    const record = normalizeFundingDetail(
      {
        'put-code': 1,
        'short-description': 'Drug&amp;ndash;drug <i>interactions</i> &#x00E7;',
        'organization-defined-type': { value: 'R&amp;D grant' },
      },
      ORCID_ID,
    );
    expect(record.description).toBe('Drug&amp;ndash;drug <i>interactions</i> &#x00E7;');
    expect(record.organizationDefinedType).toBe('R&amp;D grant');

    const detail = detailWith({
      citation: { 'citation-type': 'bibtex', 'citation-value': 'title = {Epstein&ndash;Barr}' },
    });
    expect(detail.citation?.value).toBe('title = {Epstein&ndash;Barr}');
  });

  it('decodes organization name, city, region, department, and role, keeping tag-shaped text', () => {
    // 0000-0002-1453-7963's education entry; the department and role are constructed.
    const affiliation = employmentWith({
      'department-name': 'Genetics &amp;amp; Genomics &lt;of&gt; Plants',
      'role-title': 'Professor &ndash; Chair',
      organization: {
        name: 'Universidad Nacional Aut&#x00F3;noma de M&#x00E9;xico',
        address: { city: 'Ciudad de M&#xE9;xico', region: '&Icirc;le-de-France', country: 'MX' },
        'disambiguated-organization': {
          'disambiguated-organization-identifier': 'https://ror.org/01tmp8f25?a=1&amp;b=2',
          'disambiguation-source': 'ROR',
        },
      },
    });
    expect(affiliation.organization).toEqual({
      name: 'Universidad Nacional Autónoma de México',
      city: 'Ciudad de México',
      region: 'Île-de-France',
      country: 'MX',
      disambiguatedId: 'https://ror.org/01tmp8f25?a=1&amp;b=2',
      disambiguationSource: 'ROR',
    });
    expect(affiliation.department).toBe('Genetics & Genomics <of> Plants');
    expect(affiliation.role).toBe('Professor – Chair');
  });

  it('decodes every organization a funding, peer review, or research resource carries', () => {
    // 0000-0002-3544-0626's funder.
    const fapesp =
      'Funda&#x00E7;&#x00E3;o de Amparo &#x00E0; Pesquisa do Estado de S&#x00E3;o Paulo';
    const decoded = 'Fundação de Amparo à Pesquisa do Estado de São Paulo';
    const org = { name: fapesp, address: { city: 'S&#x00E3;o Paulo', country: 'BR' } };

    const [funding] = normalizeFundings(
      { group: [{ 'funding-summary': [{ organization: org }] }] },
      ORCID_ID,
    );
    expect(funding?.funder).toEqual({ name: decoded, city: 'São Paulo', country: 'BR' });

    const [review] = normalizePeerReviews(
      {
        group: [
          { 'peer-review-group': [{ 'peer-review-summary': [{ 'convening-organization': org }] }] },
        ],
      },
      ORCID_ID,
    );
    expect(review?.conveningOrganization?.name).toBe(decoded);

    const detail = normalizeResearchResourceDetail(
      {
        'put-code': 7001,
        proposal: { hosts: { organization: [org] } },
        'resource-item': [{ 'resource-name': 'Beamline', hosts: { organization: [org] } }],
      },
      ORCID_ID,
    );
    expect(detail.hostOrganization?.name).toBe(decoded);
    expect(detail.proposalHosts?.[0]?.name).toBe(decoded);
    expect(detail.items[0]?.hosts[0]?.name).toBe(decoded);
  });

  it('decodes search institution names, then drops the duplicates decoding makes', () => {
    // 0000-0001-9171-2553 lists `Rodriguez Franco &amp; cia S.C.S.`.
    const [result] = normalizeExpandedSearch({
      'expanded-result': [
        {
          'orcid-id': ORCID_ID,
          'institution-name': [
            'Rodriguez Franco &amp; cia S.C.S.',
            'Universidad Nacional Aut&#x00F3;noma de M&#x00E9;xico',
            'Rodriguez Franco & cia S.C.S.',
            'Nanjing University of Information Science &amp;amp; Technology',
            'Foo &lt;Bar&gt; Ltd',
          ],
        },
      ],
    }).results;
    expect(result?.institutionNames).toEqual([
      'Rodriguez Franco & cia S.C.S.',
      'Universidad Nacional Autónoma de México',
      'Nanjing University of Information Science & Technology',
      'Foo <Bar> Ltd',
    ]);
  });

  it('decodes the biography, decode only, and trims after decoding', () => {
    // A line of 0009-0009-7578-7104's biography.
    const line =
      '2020 - 2022 &nbsp;&nbsp;&nbsp;&nbsp; Project Team Lead, Government &amp; Enterprise';
    expect(
      normalizePerson({ biography: { content: `${line}\n&lt;b&gt;x&lt;/b&gt;` } }, ORCID_ID)
        .biography,
    ).toBe(
      '2020 - 2022 \u00A0\u00A0\u00A0\u00A0 Project Team Lead, Government & Enterprise\n<b>x</b>',
    );
    expect(
      normalizePerson({ biography: { content: ' &nbsp; ' } }, ORCID_ID).biography,
    ).toBeUndefined();
  });
});

describe('work text boundary — markup is stripped to plain text', () => {
  it.each([
    [IN_VIVO_TITLE, 'Amplified genome editing by in vivo editor production'],
    [
      ARABIDOPSIS_TITLE,
      'Viral delivery of an RNA-guided genome editor for transgene-free germline editing in Arabidopsis',
    ],
    [ISOTOPE_TITLE, "Attachment of a 32P-phosphate to the 3' Terminus of a DNA Oligonucleotide."],
    [
      HERITABLE_TITLE,
      'Reactions to the National Academies/Royal Society Report on Heritable Human Genome Editing.',
    ],
  ])('cleans the work-summary title %j', (raw, expected) => {
    const summary = summaryWith({ title: { title: { value: raw } } });
    assert(summary);
    expect(summary.title).toBe(expected);
  });

  it('cleans the work-detail title, subtitle, and journal title', () => {
    const detail = detailWith({
      title: {
        title: { value: IN_VIVO_TITLE },
        subtitle: { value: 'in  <i>Arabidopsis</i> thaliana' },
      },
      'journal-title': { value: '<b>Nature</b>  <i>Chemical Biology</i>' },
    });
    expect(detail.title).toBe('Amplified genome editing by in vivo editor production');
    expect(detail.subtitle).toBe('in Arabidopsis thaliana');
    expect(detail.journalTitle).toBe('Nature Chemical Biology');
  });

  it('keeps a word boundary at every removed tag of the <h4> abstract', () => {
    const detail = detailWith({ 'short-description': H4_ABSTRACT });
    expect(detail.abstract).toBe(
      'Background Group I self-splicing introns can now be examined in detail. Results Heavy-atom derivatives reveal folding of the entire domain. Conclusions Bound at specific sites.',
    );
  });

  it('cleans titles reached through the bulk works endpoint, citation untouched', () => {
    const [entry] = normalizeBulkWorks(
      {
        bulk: [
          {
            work: {
              'put-code': 215949395,
              title: { title: { value: IN_VIVO_TITLE } },
              citation: { 'citation-type': 'bibtex', 'citation-value': IN_VIVO_BIBTEX },
            },
          },
        ],
      },
      ORCID_ID,
    );
    assert(entry?.type === 'work');
    expect(entry.detail.title).toBe('Amplified genome editing by in vivo editor production');
    expect(entry.detail.citation?.value).toBe(IN_VIVO_BIBTEX);
  });

  it('decodes named and repeatedly encoded references, keeping a decoded name that is no tag (#120)', () => {
    const summary = summaryWith({
      title: { title: { value: 'Protein &amp; RNA: &amp;lt;tag&amp;gt; &#946;-sheet &#x3B1;' } },
      // 0000-0002-7459-2956 deposited this title with `&amp;ndash;`.
      'journal-title': { value: 'drug&amp;ndash;herb/drug&amp;ndash;drug interactions' },
    });
    assert(summary);
    expect(summary.title).toBe('Protein & RNA: <tag> β-sheet α');
    expect(summary.journalTitle).toBe('drug–herb/drug–drug interactions');
  });

  it('strips encoded markup from every work text field, and no other < or > (#126)', () => {
    const clean = 'Phase p, T - diagram of layered CuCr0.9In0.1P2S6 crystals';
    const detail = detailWith({
      title: {
        title: { value: ENCODED_TITLE },
        subtitle: { value: 'Emitters at &lt;z&gt; = 1.43' },
      },
      'journal-title': { value: '&lt;i&gt;Ferroelectrics&lt;/i&gt;' },
      'short-description':
        '&lt;p&gt;&lt;b&gt;Aim&lt;/b&gt;&lt;/p&gt;&lt;p&gt;TiO&lt;inf&gt;2&lt;/inf&gt; at p &lt; 0.05&lt;/p&gt;',
      citation: { 'citation-type': 'bibtex', 'citation-value': ENCODED_TITLE },
    });
    expect(detail.title).toBe(clean);
    expect(detail.subtitle).toBe('Emitters at <z> = 1.43');
    expect(detail.journalTitle).toBe('Ferroelectrics');
    expect(detail.abstract).toBe('Aim TiO2 at p < 0.05');
    expect(detail.citation?.value).toBe(ENCODED_TITLE);
    expect(summaryWith({ title: { title: { value: ENCODED_TITLE } } })?.title).toBe(clean);
  });

  it('keeps encoded markup in an organization name as text (#126)', () => {
    const [funding] = normalizeFundings(
      {
        group: [
          {
            'funding-summary': [
              {
                title: { title: { value: 'CO&lt;sub&gt;2&lt;/sub&gt; capture' } },
                organization: { name: 'CO&lt;sub&gt;2&lt;/sub&gt; Value Europe' },
              },
            ],
          },
        ],
      },
      ORCID_ID,
    );
    expect(funding?.title).toBe('CO2 capture');
    expect(funding?.funder?.name).toBe('CO<sub>2</sub> Value Europe');
  });

  it('drops a title that is nothing but markup rather than returning an empty string', () => {
    const summary = summaryWith({ title: { title: { value: '<i> </i>' } } });
    assert(summary);
    expect(summary).not.toHaveProperty('title');
  });

  it('cleans funding titles', () => {
    const [record] = normalizeFundings(
      {
        group: [
          {
            'funding-summary': [
              { title: { title: { value: 'Editing  <i>in planta</i>  genomes' } } },
            ],
          },
        ],
      },
      ORCID_ID,
    );
    assert(record);
    expect(record.title).toBe('Editing in planta genomes');
  });

  it('cleans research-resource titles', () => {
    const [resource] = normalizeResearchResources(
      {
        group: [
          {
            'research-resource-summary': [
              {
                'put-code': 7001,
                proposal: { title: { title: { value: 'Cryo-EM of <i>E. coli</i> ribosomes' } } },
              },
            ],
          },
        ],
      },
      ORCID_ID,
    );
    assert(resource);
    expect(resource.title).toBe('Cryo-EM of E. coli ribosomes');
  });
});

describe('translatedTitle normalization (#150)', () => {
  it('attaches translatedTitle with language on work summary, work detail, funding summary, and funding detail', () => {
    const rawTitle = {
      title: { value: 'Dispositivos de posicionamento de precisão' },
      'translated-title': {
        value: '  Precision positioning system and devices  ',
        'language-code': ' pt ',
      },
    };
    const expected = { value: 'Precision positioning system and devices', language: 'pt' };

    expect(summaryWith({ title: rawTitle })?.translatedTitle).toStrictEqual(expected);
    expect(detailWith({ title: rawTitle }).translatedTitle).toStrictEqual(expected);

    const [fundingSummary] = normalizeFundings(
      { group: [{ 'funding-summary': [{ 'put-code': 1, title: rawTitle }] }] },
      ORCID_ID,
    );
    expect(fundingSummary?.translatedTitle).toStrictEqual(expected);

    const fundingDetail = normalizeFundingDetail({ 'put-code': 1, title: rawTitle }, ORCID_ID);
    expect(fundingDetail.translatedTitle).toStrictEqual(expected);
  });

  it.each([undefined, null, '', '   ', '\t\n'])(
    'omits language when language-code is %j while keeping value',
    (languageCode) => {
      const title = {
        title: { value: 'Originaltitel' },
        'translated-title': {
          value: 'Translated Title',
          ...(languageCode !== undefined && {
            'language-code': languageCode as string | undefined,
          }),
        },
      };
      const summary = summaryWith({ title });
      expect(summary?.translatedTitle).toStrictEqual({ value: 'Translated Title' });
      expect(summary?.translatedTitle).not.toHaveProperty('language');
    },
  );

  it('cleans HTML/JATS markup and HTML entities in translated-title value', () => {
    const summary = summaryWith({
      title: {
        title: { value: 'Titre original' },
        'translated-title': {
          value:
            '  Amplified editing in  <i>Arabidopsis</i> &amp;ndash; CO&lt;sub&gt;2&lt;/sub&gt;  ',
          'language-code': 'en',
        },
      },
    });
    expect(summary?.translatedTitle).toStrictEqual({
      value: 'Amplified editing in Arabidopsis – CO2',
      language: 'en',
    });
  });

  it.each([
    ['absent translated-title', { title: { value: 'Title' } }],
    ['null translated-title', { title: { value: 'Title' }, 'translated-title': null }],
    [
      'empty value',
      { title: { value: 'Title' }, 'translated-title': { value: '', 'language-code': 'en' } },
    ],
    [
      'tag-free whitespace-only value',
      {
        title: { value: 'Title' },
        'translated-title': { value: '   \t\n ', 'language-code': 'en' },
      },
    ],
    [
      'markup-only value',
      {
        title: { value: 'Title' },
        'translated-title': { value: '<i>  </i>', 'language-code': 'en' },
      },
    ],
    [
      'entity-whitespace-only value',
      {
        title: { value: 'Title' },
        'translated-title': { value: ' &nbsp; ', 'language-code': 'en' },
      },
    ],
    [
      'exact match to title',
      {
        title: { value: 'Catalytic direct amidation' },
        'translated-title': { value: 'Catalytic direct amidation', 'language-code': 'en' },
      },
    ],
    [
      'match to title after markup and edge-whitespace cleanup',
      {
        title: { value: '  Editing in  <i>Arabidopsis</i>  ' },
        'translated-title': { value: '  Editing in Arabidopsis ', 'language-code': 'en' },
      },
    ],
    [
      'match when title has tag-free edge spaces and translation is trimmed',
      {
        title: { value: '  Plain Title  ' },
        'translated-title': { value: 'Plain Title', 'language-code': 'en' },
      },
    ],
  ])('omits translatedTitle for %s', (_label, title) => {
    const summary = summaryWith({ title });
    expect(summary).not.toHaveProperty('translatedTitle');
    expect(detailWith({ title })).not.toHaveProperty('translatedTitle');
  });

  it('keeps translatedTitle when case differs from title (exact case-sensitive check)', () => {
    const summary = summaryWith({
      title: {
        title: { value: 'Catalytic Direct Amidation' },
        'translated-title': { value: 'catalytic direct amidation', 'language-code': 'en' },
      },
    });
    expect(summary?.translatedTitle).toStrictEqual({
      value: 'catalytic direct amidation',
      language: 'en',
    });
  });

  it('keeps translatedTitle when title is absent', () => {
    const summary = summaryWith({
      title: {
        title: null,
        'translated-title': { value: 'Only a translated title', 'language-code': 'en' },
      },
    });
    expect(summary).not.toHaveProperty('title');
    expect(summary?.translatedTitle).toStrictEqual({
      value: 'Only a translated title',
      language: 'en',
    });
  });

  it('takes translatedTitle from the preferred deposit of a multi-deposit work or funding group', () => {
    const [work] = normalizeWorks(
      {
        group: [
          {
            'work-summary': [
              {
                'put-code': 1,
                title: { title: { value: 'Preferred work' }, 'translated-title': null },
              },
              {
                'put-code': 2,
                title: {
                  title: { value: 'Secondary work' },
                  'translated-title': { value: 'Secondary translation', 'language-code': 'en' },
                },
              },
            ],
          },
        ],
      },
      ORCID_ID,
    );
    expect(work).not.toHaveProperty('translatedTitle');

    const [funding] = normalizeFundings(
      {
        group: [
          {
            'funding-summary': [
              {
                'put-code': 10,
                'display-index': '0',
                title: { title: { value: 'Lower priority' }, 'translated-title': null },
              },
              {
                'put-code': 20,
                'display-index': '1',
                title: {
                  title: { value: 'Förderung' },
                  'translated-title': { value: 'Funding', 'language-code': 'en' },
                },
              },
            ],
          },
        ],
      },
      ORCID_ID,
    );
    expect(funding?.putCode).toBe(20);
    expect(funding?.translatedTitle).toStrictEqual({ value: 'Funding', language: 'en' });
  });

  it('leaves research resources unchanged when proposal title carries translated-title', () => {
    const [resource] = normalizeResearchResources(
      {
        group: [
          {
            'research-resource-summary': [
              {
                'put-code': 7001,
                proposal: {
                  title: {
                    title: { value: 'Original proposal' },
                    'translated-title': { value: 'Translated proposal', 'language-code': 'en' },
                  } as unknown as { title: { value: string } },
                },
              },
            ],
          },
        ],
      },
      ORCID_ID,
    );
    expect(resource?.title).toBe('Original proposal');
    expect(resource).not.toHaveProperty('translatedTitle');
  });
});

describe('personal names, keywords, URL labels, contributors, and sources (#145)', () => {
  it('characterizes literal Apos names and raw URLs staying untouched', () => {
    // 0009-0003-9690-9189 (CJ Apos) — literal surname Apos must never be altered.
    const person = normalizePerson(
      {
        name: {
          'given-names': { value: 'CJ' },
          'family-name': { value: 'Apos' },
          'credit-name': { value: 'CJ Apos' },
        },
        'researcher-urls': {
          'researcher-url': [
            { 'url-name': 'Homepage', url: { value: 'https://example.org/?a=1&amp;b=2' } },
          ],
        },
      },
      ORCID_ID,
    );
    expect(person.givenNames).toBe('CJ');
    expect(person.familyName).toBe('Apos');
    expect(person.creditName).toBe('CJ Apos');
    expect(person.researcherUrls).toEqual([
      { name: 'Homepage', url: 'https://example.org/?a=1&amp;b=2' },
    ]);
  });

  it('decodes person names, otherNames, keywords, and researcherUrls[].name (decode only, before blank filter)', () => {
    // Live records 0000-0002-0003-5495 (O&apos;Donnell), 0000-0003-1736-0849 (Chang&apos;an),
    // and 0000-0002-2706-2186 (R&amp;D Management).
    const person = normalizePerson(
      {
        name: {
          'given-names': { value: 'Chang&apos;an' },
          'family-name': { value: 'O&apos;Donnell &lt;Jr&gt;' },
          'credit-name': { value: 'Emmylu O&apos;Donnell &amp; Co.' },
        },
        'other-names': {
          'other-name': [
            { content: 'E. O&apos;Donnell' },
            { content: ' &nbsp; ' },
            { content: '<b>Tag</b> &amp; Name' },
          ],
        },
        keywords: {
          keyword: [
            { content: 'Technology Management;R&amp;D Management;Innovation Management' },
            { content: '&nbsp;&nbsp;' },
            { content: 'CO&lt;sub&gt;2&lt;/sub&gt; &amp;amp; Energy' },
          ],
        },
        'researcher-urls': {
          'researcher-url': [
            {
              'url-name': 'Lab &amp; Publications &lt;2026&gt;',
              url: { value: 'https://example.org/r?x=1&amp;y=2' },
            },
          ],
        },
      },
      ORCID_ID,
    );

    expect(person.givenNames).toBe("Chang'an");
    expect(person.familyName).toBe("O'Donnell <Jr>");
    expect(person.creditName).toBe("Emmylu O'Donnell & Co.");
    expect(person.otherNames).toEqual(["E. O'Donnell", '<b>Tag</b> & Name']);
    expect(person.keywords).toEqual([
      'Technology Management;R&D Management;Innovation Management',
      'CO<sub>2</sub> & Energy',
    ]);
    expect(person.researcherUrls).toEqual([
      { name: 'Lab & Publications <2026>', url: 'https://example.org/r?x=1&amp;y=2' },
    ]);
  });

  it('decodes expanded-search personal names and otherNames, keeping tag-shaped text', () => {
    const [result] = normalizeExpandedSearch({
      'expanded-result': [
        {
          'orcid-id': '0000-0002-0003-5495',
          'given-names': 'Emmylu',
          'family-names': 'O&apos;Donnell',
          'credit-name': 'Emmylu O&apos;Donnell &lt;PhD&gt;',
          'other-name': ['E. O&apos;Donnell', 'O&amp;apos;Donnell'],
          'institution-name': [],
        },
      ],
      'num-found': 1,
    }).results;

    expect(result).toMatchObject({
      givenNames: 'Emmylu',
      familyNames: "O'Donnell",
      creditName: "Emmylu O'Donnell <PhD>",
      otherNames: ["E. O'Donnell", "O'Donnell"],
    });
  });

  it('decodes contributor names in both work detail and funding detail', () => {
    const work = detailWith({
      contributors: {
        contributor: [
          {
            'credit-name': { value: 'Audrey O&apos;Neill &lt;PI&gt;' },
            'contributor-attributes': { 'contributor-role': 'author' },
          },
        ],
      },
    });
    expect(work.contributors[0]?.name).toBe("Audrey O'Neill <PI>");

    const funding = normalizeFundingDetail(
      {
        'put-code': 42,
        contributors: {
          contributor: [{ 'credit-name': { value: 'Chang&apos;an Zhu &amp; Team' } }],
        },
      },
      ORCID_ID,
    );
    expect(funding.contributors?.[0]?.name).toBe("Chang'an Zhu & Team");
  });

  it('decodes source.name and source.assertionOriginName across activity and profile external-id records', () => {
    const source = {
      'source-name': { value: 'Emmylu O&apos;Donnell &amp; Lab' },
      'assertion-origin-name': { value: 'Texas A&amp;M &lt;System&gt;' },
    };
    const summary = summaryWith({ source });
    expect(summary?.sources[0]).toMatchObject({
      name: "Emmylu O'Donnell & Lab",
      assertionOriginName: 'Texas A&M <System>',
    });

    const [funding] = normalizeFundings({ group: [{ 'funding-summary': [{ source }] }] }, ORCID_ID);
    expect(funding?.sources[0]).toMatchObject({
      name: "Emmylu O'Donnell & Lab",
      assertionOriginName: 'Texas A&M <System>',
    });

    const person = normalizePerson(
      {
        'external-identifiers': {
          'external-identifier': [
            { 'external-id-type': 'Scopus Author ID', 'external-id-value': '12345', source },
          ],
        },
      },
      ORCID_ID,
    );
    expect(person.externalIdentifiers[0]?.sources[0]).toMatchObject({
      name: "Emmylu O'Donnell & Lab",
      assertionOriginName: 'Texas A&M <System>',
    });
  });
});
