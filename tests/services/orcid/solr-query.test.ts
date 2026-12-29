/**
 * @fileoverview Tests for the shared Solr/Lucene query-value escaper (#18), the DOI/PMID
 * URL-prefix stripper (#44), the `doi-self` regex clause (#84), the ROR ID grammar,
 * normalizer, and check digits (#55), the name-word splitter and initial test (#53), the
 * searchable-character check (#110), and the grant-number matcher (#114).
 * @module tests/services/orcid/solr-query.test
 */

import { describe, expect, it } from 'vitest';
import {
  DOI_INPUT_PATTERN,
  DOI_VALUE_PATTERN,
  doiInputClause,
  doiSelfClause,
  escapeSolrValue,
  fullNameSpellings,
  grantNumberMatcher,
  hasValidDoiSuffix,
  ISSN_INPUT_PATTERN,
  ISSN_PATTERN,
  isExclusionOnlyQuery,
  isGrantNumberPrefix,
  isInitial,
  isSearchableValue,
  isValidIssn,
  isValidRorId,
  joinHyphenatedName,
  normalizeDoi,
  normalizeIssn,
  normalizeRorId,
  PMID_INPUT_PATTERN,
  personalNameExtras,
  phraseSpellings,
  pmidSelfClause,
  ROR_ID_PATTERN,
  splitNameWords,
  stripIdentifierPrefix,
  toNfc,
} from '@/services/orcid/solr-query.js';
import { expectLinearCpu } from '../../helpers/cpu-growth.js';

describe('escapeSolrValue', () => {
  it('escapes an embedded double quote', () => {
    expect(escapeSolrValue('O"Connor')).toBe('O\\"Connor');
  });

  it('escapes a backslash', () => {
    // Input is the 3-char string a\b; output backslash-escapes the backslash.
    expect(escapeSolrValue('a\\b')).toBe('a\\\\b');
  });

  it('escapes every Lucene reserved character individually', () => {
    // Reserved set: \ + - ! ( ) { } [ ] ^ " ~ * ? : | & /
    expect(escapeSolrValue('+')).toBe('\\+');
    expect(escapeSolrValue('-')).toBe('\\-');
    expect(escapeSolrValue('!')).toBe('\\!');
    expect(escapeSolrValue('(')).toBe('\\(');
    expect(escapeSolrValue(')')).toBe('\\)');
    expect(escapeSolrValue('{')).toBe('\\{');
    expect(escapeSolrValue('}')).toBe('\\}');
    expect(escapeSolrValue('[')).toBe('\\[');
    expect(escapeSolrValue(']')).toBe('\\]');
    expect(escapeSolrValue('^')).toBe('\\^');
    expect(escapeSolrValue('"')).toBe('\\"');
    expect(escapeSolrValue('~')).toBe('\\~');
    expect(escapeSolrValue('*')).toBe('\\*');
    expect(escapeSolrValue('?')).toBe('\\?');
    expect(escapeSolrValue(':')).toBe('\\:');
    expect(escapeSolrValue('|')).toBe('\\|');
    expect(escapeSolrValue('&')).toBe('\\&');
    expect(escapeSolrValue('/')).toBe('\\/');
  });

  it('escapes reserved chars in a punctuation-heavy DOI, leaving < > ; literal', () => {
    expect(escapeSolrValue('10.1002/(SICI)1099-0844(199912)17:4<290::AID-CBF849>3.0.CO;2-P')).toBe(
      '10.1002\\/\\(SICI\\)1099\\-0844\\(199912\\)17\\:4<290\\:\\:AID\\-CBF849>3.0.CO;2\\-P',
    );
  });

  it('is a no-op for plain values with no reserved characters', () => {
    expect(escapeSolrValue('Jennifer Doudna')).toBe('Jennifer Doudna');
    expect(escapeSolrValue('University of California')).toBe('University of California');
    expect(escapeSolrValue('22745249')).toBe('22745249');
  });

  it('leaves an apostrophe untouched (not a Lucene reserved char)', () => {
    expect(escapeSolrValue("O'Brien")).toBe("O'Brien");
  });

  it('returns an empty string unchanged', () => {
    expect(escapeSolrValue('')).toBe('');
  });

  it('sends a decomposed letter in its composed form (#117)', () => {
    expect(escapeSolrValue('Joa\u0303o Magueijo')).toBe('João Magueijo');
    expect(escapeSolrValue('Joa\u0303o Magueijo')).toBe(escapeSolrValue('João Magueijo'));
  });
});

describe('toNfc (#117)', () => {
  it.each([
    ['Joa\u0303o', 'João'],
    ['Jose\u0301', 'José'],
    ['Ива\u0306н', 'Ив\u04D1н'],
    ['João', 'João'],
    ['King’s', 'King’s'],
    ['Ω', 'Ω'],
  ])('composes %j to %j', (input, expected) => {
    expect(toNfc(input)).toBe(expected);
  });

  it('keeps every mark of a run of 30 or fewer', () => {
    const run = `a${'\u0301'.repeat(30)}`;
    expect(toNfc(run)).toBe(run.normalize('NFC'));
  });

  it('separates each further 30 marks of a longer run with U+034F, as Stream-Safe Text Format does', () => {
    expect(toNfc(`a${'\u0301'.repeat(31)}`)).toBe(`á${'\u0301'.repeat(29)}\u034F\u0301`);
    expect(toNfc(`a${'\u0301'.repeat(61)}`)).toBe(
      `á${'\u0301'.repeat(29)}\u034F${'\u0301'.repeat(30)}\u034F\u0301`,
    );
  });

  // The searchable check runs on the value as sent, so ORCID never drops a clause it reports.
  it('leaves isSearchableValue unchanged for every precomposed and decomposed letter but one', () => {
    const changed: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const char = String.fromCodePoint(cp);
      for (const form of new Set([char, char.normalize('NFD')])) {
        if (isSearchableValue(form) !== isSearchableValue(toNfc(form))) changed.push(form);
      }
    }
    // ↔ is indexed as an emoji; ORCID drops the ↮ it composes to with U+0338.
    expect(changed).toEqual(['\u2194\u0338']);
  });
});

describe('phraseSpellings (#117)', () => {
  it.each([
    ['Kings College London', '"Kings College London"'],
    ['CRISPR', '"CRISPR"'],
    ['Московский университет', '"Московский университет"'],
    ['山中 伸弥', '"山中 伸弥"'],
  ])('leaves %j, with nothing to fold and no apostrophe, as one phrase', (value, expected) => {
    expect(phraseSpellings(value)).toBe(expected);
  });

  it.each([
    ["King's College London", `("King's College London" OR "King’s College London")`],
    ['King’s College London', `("King’s College London" OR "King's College London")`],
    ["Alzheimer's disease", `("Alzheimer's disease" OR "Alzheimer’s disease")`],
  ])('ORs both apostrophes of %j, as typed first', (value, expected) => {
    expect(phraseSpellings(value)).toBe(expected);
  });

  it.each([
    ['Université de Montréal', '("Université de Montréal" OR "Universite de Montreal")'],
    ['Łódź', '("Łódź" OR "Lodz")'],
    ['Søren', '("Søren" OR "Soren")'],
    ['Straße', '("Straße" OR "Strasse")'],
  ])('ORs %j with its folded spelling, as typed first', (value, expected) => {
    expect(phraseSpellings(value)).toBe(expected);
  });

  it('ORs four spellings for an accented value with an apostrophe', () => {
    expect(phraseSpellings('Université d’Évry')).toBe(
      `("Université d’Évry" OR "Université d'Évry" OR "Universite d’Evry" OR "Universite d'Evry")`,
    );
  });

  it('keeps a value mixing both apostrophes as typed, beside each single-apostrophe spelling', () => {
    expect(phraseSpellings("King’s College's")).toBe(
      `("King’s College's" OR "King's College's" OR "King’s College’s")`,
    );
  });

  it('composes a decomposed value before spelling it', () => {
    expect(phraseSpellings('Joa\u0303o')).toBe('("João" OR "Joao")');
  });

  it('applies the suffix to every phrase', () => {
    expect(phraseSpellings("O'Brien", '~1')).toBe(`("O'Brien"~1 OR "O’Brien"~1)`);
    expect(phraseSpellings('Jose Garcia', '^4')).toBe('"Jose Garcia"^4');
  });

  it('escapes every spelling', () => {
    expect(phraseSpellings('Ö"Brien (Bonn)')).toBe(
      '("Ö\\"Brien \\(Bonn\\)" OR "O\\"Brien \\(Bonn\\)")',
    );
  });

  it.each([
    ['Université d’Évry', '', '"Université d’Évry"'],
    ["King's College London", '', `"King's College London"`],
    ["O'Brien", '~1', `"O'Brien"~1`],
    ['Joa\u0303o', '^4', '"João"^4'],
    ['Ö"Brien (Bonn)', '', '"Ö\\"Brien \\(Bonn\\)"'],
    ['CRISPR', '', '"CRISPR"'],
  ])('sends %j with suffix %j only as typed when asked: %s', (value, suffix, expected) => {
    expect(phraseSpellings(value, suffix, 'typed')).toBe(expected);
  });

  describe('cost stays linear in input length', () => {
    const shapes: [string, (n: number) => string][] = [
      ['one long line ending in a break', (n) => `${'§1 x'.repeat(n / 4)}\ny`],
      ['breaks throughout', (n) => '  \r\n'.repeat(n / 4)],
      ['mark run 1', (n) => `e${'\u0301\u0308'.repeat(n / 2)}`],
      ['mark run 2', (n) => `e${'\u0301\u0323'.repeat(n / 2)}`],
      ['mark run 3', (n) => `ø${'\u0323\u0301\u0334'.repeat(n / 3)}`],
      ['decomposed letters', (n) => 'e\u0301'.repeat(n / 2)],
      ['accents and apostrophes', (n) => "é'’ø".repeat(n / 4)],
      ['reserved characters', (n) => '\\"()'.repeat(n / 4)],
    ];

    it.each(shapes)('toNfc grows linearly on %s', { timeout: 0 }, (_, build) => {
      expectLinearCpu(toNfc, build, { microsPerChar: 1 });
    });

    it.each(shapes)('escapeSolrValue grows linearly on %s', { timeout: 0 }, (_, build) => {
      expectLinearCpu(escapeSolrValue, build, { microsPerChar: 1 });
    });

    it.each(shapes)('phraseSpellings grows linearly on %s', { timeout: 0 }, (_, build) => {
      expectLinearCpu(phraseSpellings, build, { microsPerChar: 2 });
    });

    const dashShapes: [string, (n: number) => string][] = [
      ['long dash run', (n) => '-'.repeat(n)],
      ['alternating hyphenated words', (n) => 'ab-cd '.repeat(n / 6)],
      ['alternating initials with dashes', (n) => 'J-L '.repeat(n / 4)],
      ['single long multi-hyphenated word', (n) => 'ab-'.repeat(n / 3)],
      ['dashes and apostrophes', (n) => "O'a-b ".repeat(n / 6)],
      ['one long hyphenated line ending in a break', (n) => `${'ab-cd '.repeat(n / 6)}\ny`],
      ['breaks throughout with dashes', (n) => 'a-b\r\n'.repeat(n / 5)],
    ];

    it.each(dashShapes)(
      'joinHyphenatedName and personal-name spellings grow linearly on %s',
      { timeout: 0 },
      (_, build) => {
        expectLinearCpu(joinHyphenatedName, build, { microsPerChar: 3 });
        expectLinearCpu(
          (v) =>
            phraseSpellings(v, '', 'all', { personalName: true, joinedWeights: { typed: '^4' } }),
          build,
          { microsPerChar: 6 },
        );
        expectLinearCpu(
          (v) => fullNameSpellings(v, '', 'all', { typed: '^16', joined: '^4' }),
          build,
          { microsPerChar: 4 },
        );
        expectLinearCpu(personalNameExtras, build, { microsPerChar: 6 });
      },
    );
  });

  describe('personal-name dash joining (#144) and &apos; spellings (#145)', () => {
    it.each([
      ['Xiao-Ming', 'XiaoMing'],
      ['Xiao–Ming', 'XiaoMing'],
      ['Xiao‑Ming', 'XiaoMing'],
      ['Xiao—Ming', 'XiaoMing'],
      ['Al-Mansoor', 'AlMansoor'],
      ['Jean-Pierre', 'JeanPierre'],
      ["O'Brien-Smith", "O'BrienSmith"],
      ["Jean-Luc O'Neill", "JeanLuc O'Neill"],
      ["Wa'el-Al-Hadi", "Wa'elAlHadi"],
      ['Xiao-Ming Al-Mansoor', 'XiaoMing AlMansoor'],
      ['J.-L. Smith-Jones', 'J.-L. SmithJones'],
      ['A-Young', 'AYoung'],
    ])('joinHyphenatedName joins %j to %j', (input, expected) => {
      expect(joinHyphenatedName(input)).toBe(expected);
    });

    it.each([
      'Xiaoming',
      'Doudna - J.',
      'Suharto -',
      '- Doudna',
      'J.-L.',
      'J-L',
      'J.-L. Picard',
      'C-H Wang',
      'É.‑L. Durand',
      'J.-A.-B. Smith',
      'J.-Luc',
      '---',
    ])('joinHyphenatedName leaves %j unjoined', (input) => {
      expect(joinHyphenatedName(input)).toBeUndefined();
    });

    it('keeps non-personal hyphenated values unchanged when personalName is false', () => {
      expect(phraseSpellings('Max-Planck-Institute')).toBe(String.raw`"Max\-Planck\-Institute"`);
      expect(phraseSpellings('COVID-19')).toBe(String.raw`"COVID\-19"`);
      expect(phraseSpellings("King's College")).toBe(`("King's College" OR "King’s College")`);
    });

    it('composes dash joining, apostrophes, &apos;, and boosts for personal names', () => {
      expect(
        phraseSpellings("O'Brien-Smith", '', 'all', {
          personalName: true,
          joinedWeights: { typed: '^4' },
        }),
      ).toBe(
        String.raw`("O'Brien\-Smith"^4 OR "O’Brien\-Smith"^4 OR "O\&apos;Brien\-Smith"^4 OR "O'BrienSmith" OR "O’BrienSmith" OR "O\&apos;BrienSmith")`,
      );
      expect(fullNameSpellings("O'Brien-Smith", '', 'all', { typed: '^16', joined: '^4' })).toBe(
        String.raw`("O'Brien\-Smith"^16 OR "O\&apos;Brien\-Smith"^16 OR "O'BrienSmith"^4 OR "O\&apos;BrienSmith"^4)`,
      );
      expect(fullNameSpellings("O'Brien-Smith", '', 'typed', { typed: '^16', joined: '^4' })).toBe(
        String.raw`"O'Brien\-Smith"`,
      );
    });

    it('emits plain personalNameExtras for &apos; and joined forms only', () => {
      expect(personalNameExtras('Jennifer Doudna')).toBeUndefined();
      expect(personalNameExtras("O'Neill")).toBe(String.raw`"O\&apos;Neill"`);
      expect(personalNameExtras('Xiao-Ming')).toBe('"XiaoMing"');
      expect(personalNameExtras("O'Brien-Smith", '~2')).toBe(
        String.raw`("O\&apos;Brien\-Smith"~2 OR "O'BrienSmith"~2 OR "O’BrienSmith"~2 OR "O\&apos;BrienSmith"~2)`,
      );
    });
  });
});

describe('stripIdentifierPrefix', () => {
  it.each([
    ['https://doi.org/10.5555/12345680'],
    ['http://doi.org/10.5555/12345680'],
    ['https://dx.doi.org/10.5555/12345680'],
    ['http://dx.doi.org/10.5555/12345680'],
    ['doi:10.5555/12345680'],
    ['DOI:10.5555/12345680'],
    ['HTTPS://DOI.ORG/10.5555/12345680'],
    ['doi.org/10.5555/12345680'],
    ['dx.doi.org/10.5555/12345680'],
    ['doi: 10.5555/12345680'],
    ['  https://doi.org/10.5555/12345680\t'],
    ['10.5555/12345680'],
  ])('reduces DOI %j to the bare identifier', (value) => {
    expect(stripIdentifierPrefix('doi', value)).toBe('10.5555/12345680');
  });

  it('never changes the case of the DOI body', () => {
    expect(stripIdentifierPrefix('doi', 'HTTPS://DX.DOI.ORG/10.1371/journal.PMED.0020124')).toBe(
      '10.1371/journal.PMED.0020124',
    );
  });

  it('strips one prefix only, leaving a repeated one in place', () => {
    expect(stripIdentifierPrefix('doi', 'doi:doi:10.1/x')).toBe('doi:10.1/x');
  });

  it('does not strip a prefix that appears after the start', () => {
    expect(stripIdentifierPrefix('doi', 'see https://doi.org/10.1/x')).toBe(
      'see https://doi.org/10.1/x',
    );
  });

  it.each([
    ['https://pubmed.ncbi.nlm.nih.gov/22745249/'],
    ['https://pubmed.ncbi.nlm.nih.gov/22745249'],
    ['http://pubmed.ncbi.nlm.nih.gov/22745249/'],
    ['https://www.ncbi.nlm.nih.gov/pubmed/22745249'],
    ['https://ncbi.nlm.nih.gov/pubmed/22745249/'],
    ['HTTPS://WWW.NCBI.NLM.NIH.GOV/PUBMED/22745249'],
    ['pubmed.ncbi.nlm.nih.gov/22745249/'],
    ['https://pubmed.ncbi.nlm.nih.gov/22745249/?from_single_result=22745249'],
    ['https://pubmed.ncbi.nlm.nih.gov/22745249#affiliation-1'],
    ['PMID: 22745249'],
    ['pmid:22745249'],
    [' 22745249 '],
    ['https://pubmed.ncbi.nlm.nih.gov/ 22745249'],
    ['PubMed: 23822820'],
    ['PubMed:23822820'],
    ['PubMed ID: 23822820'],
    ['PubMed-ID: 23822820'],
    ['PubMedID: 23822820'],
    ['PubMed PMID: 23822820'],
    ['PubMed PMID 23822820'],
    ['PubMed ID 23822820'],
    ['PubMed 23822820'],
    ['PMID 24438108'],
    ['pmid  24438108'],
    ['22745249.'],
    [' 22745249. '],
    ['PubMed: 23822820.'],
    ['PubMed PMID: 23822820. '],
  ])('reduces PMID %j to the bare identifier', (value) => {
    const expected = /\d+/.exec(value)![0];
    expect(PMID_INPUT_PATTERN.test(value)).toBe(true);
    expect(stripIdentifierPrefix('pmid', value)).toBe(expected);
  });

  it.each([
    'PMID:',
    'PMID',
    'PubMed:',
    'PubMed',
    'PubMed ID:',
    'PubMed-ID:',
    'PubMed PMID:',
    'PMC3286950',
    '123 OR y',
    '22745249.5',
    '22745249..',
    '22745249.?a=b',
    'PMID:PMID:22745249',
    'PMID24438108',
  ])('rejects invalid PMID input %j', (value) => {
    expect(PMID_INPUT_PATTERN.test(value)).toBe(false);
  });

  it("applies each kind's prefixes only to that kind", () => {
    expect(stripIdentifierPrefix('pmid', 'doi:123')).toBe('doi:123');
    expect(stripIdentifierPrefix('doi', 'PMID:10.1/x')).toBe('PMID:10.1/x');
    expect(stripIdentifierPrefix('doi', 'https://pubmed.ncbi.nlm.nih.gov/123/')).toBe(
      'https://pubmed.ncbi.nlm.nih.gov/123/',
    );
  });

  it.each([
    ['doi', 'https://doi.org/'],
    ['doi', 'doi:'],
    ['doi', '  DOI:  '],
    ['pmid', 'https://pubmed.ncbi.nlm.nih.gov/'],
    ['pmid', 'https://www.ncbi.nlm.nih.gov/pubmed/'],
    ['pmid', 'PMID:'],
    ['pmid', 'PubMed:'],
    ['pmid', 'PubMed ID:'],
    ['pmid', 'PubMed-ID:'],
    ['pmid', 'PubMed PMID:'],
    ['pmid', 'https://pubmed.ncbi.nlm.nih.gov/?term=crispr'],
    ['doi', ''],
    ['pmid', '   '],
  ] as const)('normalizes a %s that is only a prefix (%j) to empty', (kind, value) => {
    expect(stripIdentifierPrefix(kind, value)).toBe('');
  });

  describe('escaped DOI punctuation (#121)', () => {
    /** The DOI of the issue's first reproduction, as registered. */
    const SICI = '10.1002/(SICI)1097-4644(20000201)76:2<194::AID-JCB4>3.0.CO;2-U';

    it.each([
      // Character references, an encoded-ampersand chain of any depth included.
      ['10.1002/(SICI)1097-4644(20000201)76:2&lt;194::AID-JCB4&gt;3.0.CO;2-U'],
      ['10.1002/(SICI)1097-4644(20000201)76:2&amp;lt;194::AID-JCB4&amp;gt;3.0.CO;2-U'],
      [
        '10.1002/(SICI)1097-4644(20000201)76:2&amp;amp;amp;lt;194::AID-JCB4&amp;amp;amp;gt;3.0.CO;2-U',
      ],
      ['10.1002/(SICI)1097-4644(20000201)76:2&#60;194::AID-JCB4&#62;3.0.CO;2-U'],
      ['10.1002/(SICI)1097-4644(20000201)76:2&amp;#60;194::AID-JCB4&amp;#62;3.0.CO;2-U'],
      // Percent escapes of DOI punctuation, in either hex case.
      ['10.1002/(SICI)1097-4644(20000201)76:2%3C194::AID-JCB4%3E3.0.CO;2-U'],
      ['10.1002/(SICI)1097-4644(20000201)76:2%3c194::AID-JCB4%3e3.0.CO;2-U'],
      ['10.1002%2F%28SICI%291097-4644%2820000201%2976%3A2%3C194%3a%3AAID-JCB4%3E3.0.CO%3B2-U'],
      // Both kinds in one value, behind a prefix the strip removes.
      ['https://doi.org/10.1002/(SICI)1097-4644(20000201)76:2%3C194::AID-JCB4&gt;3.0.CO;2-U'],
      ['doi:10.1002/(SICI)1097-4644(20000201)76:2&amp;lt;194::AID-JCB4%3e3.0.CO;2-U'],
    ])('reduces %s to the registered DOI', (value) => {
      expect(stripIdentifierPrefix('doi', value)).toBe(SICI);
      expect(normalizeDoi(value)).toBe(SICI.toLowerCase());
    });

    it.each([
      ['10.1002/(SICI)1097-0142(19960315)77:6<1066::AID-CNCR10>3.0.CO;2-%23', '2-#'],
      ['10.1890/0012-9658(2002)083%5B1234:ABCD%5D2.0.CO;2', '083[1234:ABCD]2.0.CO;2'],
      ['10.1890/0012-9658(2002)083%5b1234:ABCD%5d2.0.CO;2', '083[1234:ABCD]2.0.CO;2'],
      ['10.1177%2F002248718303400302', '10.1177/002248718303400302'],
      ['https://doi.org/10.1177%2f002248718303400302', '10.1177/002248718303400302'],
      ['10.1000/a&amp;b', '10.1000/a&b'],
      ['10.1000/a&ndash;b', '10.1000/a–b'],
    ])('decodes %s', (value, decoded) => {
      expect(stripIdentifierPrefix('doi', value).endsWith(decoded)).toBe(true);
      expect(stripIdentifierPrefix('doi', value)).not.toMatch(/%(?:23|2F|5B|5D)|&amp;|&ndash;/i);
    });

    it.each([
      '10.1000/a%20b',
      '10.1000/100%25',
      '10.1000/%41BC',
      '10.1000/caf%C3%A9',
      '10.1000/%253C',
      '10.1000/%3G',
      '10.1000/50%',
      '10.1000/x%3',
      '10.1000/a&lt',
      '10.1000/a&notanentity;',
    ])('keeps %s literal', (value) => {
      expect(stripIdentifierPrefix('doi', value)).toBe(value);
    });

    it('decodes percent escapes once', () => {
      expect(stripIdentifierPrefix('doi', '10.1000/%253C%3C')).toBe('10.1000/%253C<');
    });

    it('keeps a PMID as it is', () => {
      expect(stripIdentifierPrefix('pmid', '%3C22745249')).toBe('%3C22745249');
    });
  });

  describe('cost stays linear in input length', () => {
    /** Best-of-three wall-clock for stripping `value`. */
    function timeFor(kind: 'doi' | 'pmid', value: string): number {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 3; i++) {
        const start = performance.now();
        for (let j = 0; j < 20; j++) stripIdentifierPrefix(kind, value);
        best = Math.min(best, performance.now() - start);
      }
      return best;
    }

    /** Worst-case shapes: repeated prefix openers, near-miss openers, and long slash runs. */
    const shapes: [string, 'doi' | 'pmid', (size: number) => string][] = [
      ['repeated DOI prefixes', 'doi', (n) => 'https://doi.org/'.repeat(n / 16)],
      ['near-miss DOI openers', 'doi', (n) => 'https://dx.doi.or'.repeat(n / 17)],
      ['repeated doi: openers', 'doi', (n) => 'doi:'.repeat(n / 4)],
      ['repeated PMID prefixes', 'pmid', (n) => 'https://pubmed.ncbi.nlm.nih.gov/'.repeat(n / 32)],
      ['a long slash run', 'pmid', (n) => `https://pubmed.ncbi.nlm.nih.gov/${'/'.repeat(n)}x`],
      ['long whitespace padding', 'doi', (n) => `${' '.repeat(n)}doi:10.1/x${' '.repeat(n)}`],
      ['a long PMID query string', 'pmid', (n) => `PMID:1${'/?#'.repeat(n / 3)}`],
    ];

    it.each(shapes)('%s: 5k and 80k characters', (_, kind, build) => {
      const [t5, t80] = [5_000, 80_000].map((size) => timeFor(kind, build(size)));

      // 16x the input may cost ~16x the time; quadratic growth would be ~256x, so a 64x bound
      // leaves room for load noise while still failing a quadratic scan. The 1 ms floor keeps
      // timer noise on the small case from inflating the ratio.
      expect(t80! / Math.max(t5!, 1)).toBeLessThan(64);
      expect(t80!).toBeLessThan(500);
    });
  });
});

describe('doiSelfClause (#84)', () => {
  /** The prefix group: every form `stripIdentifierPrefix` strips, in any letter case, or none. */
  const PREFIX = String.raw`(([hH][tT][tT][pP][sS]?\:\/\/)?([dD][xX]\.|[wW][wW][wW]\.)?[dD][oO][iI]\.[oO][rR][gG]\/|[dD][oO][iI]\:)?`;

  /** A DOI's slash: as itself or percent-encoded in either hex case (#121). */
  const SLASH = String.raw`(\/|\%2[fF])`;

  /** The Lucene regex between the slashes of a `doi-self:/…/` clause. */
  function regexBody(clause: string): string {
    const match = /^doi-self:\/(.*)\/$/s.exec(clause);
    if (!match) throw new Error(`not a doi-self regex clause: ${clause}`);
    return match[1]!;
  }

  /**
   * Whether the clause matches a `doi-self` value as Lucene matches it: against the whole
   * value, and with the only constructs the clause uses — a backslash before a character other
   * than a letter or digit, `[xX]` classes, and `( | )?` groups — meaning what they mean in a
   * JS regex without the `u` flag.
   */
  const matches = (clause: string, deposit: string) =>
    new RegExp(`^(?:${regexBody(clause)})$`).test(deposit);

  describe('the separator after the registrant (#132)', () => {
    it.each([
      ['10.1177%2F002248718303400302', '10.1177/002248718303400302'],
      ['10.1177%2f002248718303400302', '10.1177/002248718303400302'],
      ['doi:10.1177%2F002248718303400302', '10.1177/002248718303400302'],
      [' https://doi.org/10.1177%2f002248718303400302 ', '10.1177/002248718303400302'],
      // A registrant can have dotted parts.
      ['10.1000.10/123', '10.1000.10/123'],
      ['10.1000.10.2%2F123', '10.1000.10.2/123'],
    ])('accepts %s and builds the clauses of %s', (value, bare) => {
      expect(DOI_INPUT_PATTERN.test(value)).toBe(true);
      expect(DOI_VALUE_PATTERN.test(value)).toBe(true);
      expect(normalizeDoi(value)).toBe(bare);
      expect(doiInputClause(value)).toBe(doiInputClause(bare));
      expect(doiInputClause(value, 'typed')).toBe(doiInputClause(bare, 'typed'));
    });

    it('decodes only the separator in the typed clause', () => {
      expect(doiInputClause('10.1000%2Fa%2Fb%3Cc', 'typed')).toBe(
        doiSelfClause('10.1000/a%2Fb%3Cc', 'typed'),
      );
    });

    it.each([
      '10.1177%2F',
      '10.1177%2',
      '10.1177%252F0022487',
      '10.1177%3A0022487',
      '10..1177/0022487',
      '10.1177.abc/0022487',
      '10.%2F0022487',
      '%2F0022487',
    ])('rejects %s', (value) => {
      expect(DOI_INPUT_PATTERN.test(value)).toBe(false);
      expect(DOI_VALUE_PATTERN.test(value)).toBe(false);
    });
  });

  it.each(['https://www.doi.org/', 'http://www.doi.org/', 'www.doi.org/', 'HTTPS://WWW.DOI.ORG/'])(
    'round-trips a deposited DOI through %s (#102)',
    (prefix) => {
      const doi = '10.26502/ANU.2644-2833050';
      const deposit = `${prefix}${doi}`;
      expect(DOI_INPUT_PATTERN.test(deposit)).toBe(true);
      expect(DOI_VALUE_PATTERN.test(deposit)).toBe(true);
      expect(stripIdentifierPrefix('doi', deposit)).toBe(doi);
      expect(normalizeDoi(deposit)).toBe('10.26502/anu.2644-2833050');
      expect(matches(doiSelfClause(doi), deposit)).toBe(true);
      expect(matches(doiSelfClause(doi), `${deposit}.v1`)).toBe(false);
    },
  );

  /**
   * Whether `token`, from its opening `/` through a closing one, is one regex term under the
   * query grammar (`"/" (~["*","/"] | "\\/") (~["/"] | "\\/")* "/"`): a first character other
   * than `*`, and every `/` inside it written as `\/`.
   */
  function isRegexTerm(token: string): boolean {
    const inner = token.slice(1, -1);
    if (token.length < 3 || !token.endsWith('/') || inner.startsWith('*')) return false;
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '/' && inner[i - 1] !== '\\') return false;
    }
    return true;
  }

  /**
   * Where the regex term opening at `start` ends: the query parser's tokenizer takes the
   * longest token, so the last `/` that still closes a well-formed term.
   */
  function regexTermEnd(query: string, start: number): number {
    let end = -1;
    for (let i = query.indexOf('/', start + 1); i !== -1; i = query.indexOf('/', i + 1)) {
      if (isRegexTerm(query.slice(start, i + 1))) end = i + 1;
    }
    return end;
  }

  describe('trailing period and comma tolerance (#157)', () => {
    it.each([
      ['10.1126/science.1225829.', '10.1126/science.1225829'],
      ['10.1126/science.1225829,', '10.1126/science.1225829'],
      ['10.1126/science.1225829..', '10.1126/science.1225829'],
      ['10.1126/science.1225829.,', '10.1126/science.1225829'],
      ['10.1126/science.1225829. ', '10.1126/science.1225829'],
      [' https://doi.org/10.1126/SCIENCE.1225829., ', '10.1126/SCIENCE.1225829'],
      ['doi:10.1177%2F002248718303400302.,', '10.1177/002248718303400302'],
      ['10.1000/.1', '10.1000/.1'],
      ['10.1000/.1.', '10.1000/.1'],
      ['10.1000/abc.', '10.1000/abc'],
    ])('strips trailing period/comma from %j to %j', (value, expected) => {
      expect(DOI_INPUT_PATTERN.test(value)).toBe(true);
      expect(DOI_VALUE_PATTERN.test(value)).toBe(true);
      expect(stripIdentifierPrefix('doi', value)).toBe(expected);
      expect(normalizeDoi(value)).toBe(expected.toLowerCase());
      expect(doiInputClause(value)).toBe(doiInputClause(expected));
      expect(doiInputClause(value, 'typed')).toBe(doiInputClause(expected, 'typed'));
    });

    it.each([
      '10.1000/abc;',
      '10.1000/abc)',
      '10.1000/abc>',
      '10.1000/abc%2E',
      '10.1000/abc%2C',
      '10.1000/abc%2e',
      '10.1000/abc%2c',
    ])('keeps non-period/comma trailing punctuation and percent escapes literal in %j', (value) => {
      expect(DOI_INPUT_PATTERN.test(value)).toBe(true);
      expect(DOI_VALUE_PATTERN.test(value)).toBe(true);
      expect(stripIdentifierPrefix('doi', value)).toBe(value);
      expect(normalizeDoi(value)).toBe(value.toLowerCase());
    });

    it.each([
      '10.1234/.',
      '10.1234/,',
      '10.1234/..',
      '10.1234/.,',
      '10.1234/.,.',
      'doi:10.1234/.',
      'https://doi.org/10.1234/,',
      '10.1234%2F.',
      '10.1234%2f,',
    ])('rejects dot/comma-only DOI suffix %j', (value) => {
      expect(DOI_INPUT_PATTERN.test(value)).toBe(false);
      expect(DOI_VALUE_PATTERN.test(value)).toBe(false);
      expect(hasValidDoiSuffix(value)).toBe(false);
    });

    it.each([
      '10.1234/&#46;',
      '10.1234/&#44;',
      '10.1234/&#x2e;',
      '10.1234/&#x2E;',
      '10.1234/&#x2c;',
      '10.1234/&period;',
      '10.1234/&comma;',
      '10.1234/&amp;#46;',
      '10.1234/&#46;&#44;',
      '10.1234/&#46;.',
      '10.1234/&#32;',
      '10.1234/&#x20;',
      '10.1234/&nbsp;',
      '10.1234/&#32;.',
      '10.1234/&#32;.&#32;.',
      'doi:10.1234/&#46;',
      'https://doi.org/10.1234/&#44;',
      '10.1234%2F&#46;',
    ])(
      'rejects entity-encoded empty/dot/comma/space-only DOI suffix %j via hasValidDoiSuffix',
      (value) => {
        expect(hasValidDoiSuffix(value)).toBe(false);
      },
    );

    it.each([
      '10.1000/a&lt;b&gt;c',
      '10.1000/a&amp;b',
      '10.1000/a&#46;1',
      '10.1000/&#46;1',
      '10.1000/abc&#46;',
      '10.1000/abc%2E',
      '10.1000/abc%2C',
      '10.1000/abc;',
      '10.1000/abc)',
      '10.1000/abc>',
      '10.1000/.1',
      '10.1177%2F002248718303400302',
    ])('accepts valid DOI %j via hasValidDoiSuffix', (value) => {
      expect(DOI_INPUT_PATTERN.test(value)).toBe(true);
      expect(DOI_VALUE_PATTERN.test(value)).toBe(true);
      expect(hasValidDoiSuffix(value)).toBe(true);
    });

    it('matches deposited trailing period/comma in both all and typed spellings', () => {
      for (const spelling of ['all', 'typed'] as const) {
        const clause = doiInputClause('10.1371/journal.ppat.1004429', spelling);
        expect(matches(clause, '10.1371/journal.ppat.1004429')).toBe(true);
        expect(matches(clause, '10.1371/journal.ppat.1004429.')).toBe(true);
        expect(matches(clause, '10.1371/journal.ppat.1004429,')).toBe(true);
        expect(matches(clause, '10.1371/journal.ppat.1004429.,')).toBe(true);
        expect(matches(clause, '10.1371/journal.ppat.1004429.v1')).toBe(false);
        expect(matches(clause, '10.1371/journal.ppat.1004429;')).toBe(false);
      }
      // A DOI legitimately ending in `.` still matches itself in both spellings.
      expect(matches(doiInputClause('10.1000/abc.'), '10.1000/abc.')).toBe(true);
      expect(matches(doiInputClause('10.1000/abc.', 'typed'), '10.1000/abc.')).toBe(true);
    });
    it('strips trailing period/comma on combined URL, percent-encoded slash, and uppercase forms', () => {
      const value = ' https://doi.org/10.1126%2FSCIENCE.1225829., ';
      expect(DOI_INPUT_PATTERN.test(value)).toBe(true);
      expect(DOI_VALUE_PATTERN.test(value)).toBe(true);
      expect(stripIdentifierPrefix('doi', value)).toBe('10.1126/SCIENCE.1225829');
      expect(normalizeDoi(value)).toBe('10.1126/science.1225829');
      expect(doiInputClause(value)).toBe(doiInputClause('10.1126/science.1225829'));
      expect(doiInputClause(value, 'typed')).toBe(
        doiInputClause('10.1126/science.1225829', 'typed'),
      );
      expect(doiInputClause('10.1000%2Fa%2Fb%3Cc.,', 'typed')).toBe(
        doiSelfClause('10.1000/a%2Fb%3Cc', 'typed'),
      );
    });
  });

  it('compiles the DOI to one regex: two-case letters, escaped punctuation, optional prefix', () => {
    expect(doiSelfClause('10.1088/1361-648X/aab193')).toBe(
      String.raw`doi-self:/${PREFIX}10\.1088${SLASH}1361\-648[xX]${SLASH}[aA][aA][bB]193[.,]*/`,
    );
  });

  it('compiles each stored spelling of DOI punctuation into one group per character (#121)', () => {
    expect(doiSelfClause('10.1002/(SICI)1097-4644(20000201)76:2<194::AID-JCB4>3.0.CO;2-U')).toBe(
      String.raw`doi-self:/${PREFIX}10\.1002${SLASH}(\(|\%28)[sS][iI][cC][iI](\)|\%29)1097\-4644(\(|\%28)20000201(\)|\%29)76(\:|\%3[aA])2(\<|\%3[cC]|\&(amp\;)*(lt|\#60)\;)194(\:|\%3[aA])(\:|\%3[aA])[aA][iI][dD]\-[jJ][cC][bB]4(\>|\%3[eE]|\&(amp\;)*(gt|\#62)\;)3\.0\.[cC][oO](\;|\%3[bB])2\-[uU][.,]*/`,
    );
    expect(doiSelfClause('10.1000/#&[x]')).toBe(
      String.raw`doi-self:/${PREFIX}10\.1000${SLASH}(\#|\%23)\&(amp\;)*(\[|\%5[bB])[xX](\]|\%5[dD])[.,]*/`,
    );
  });

  it.each(['10.1088/1361-648x/aab193', '10.1088/1361-648X/AAB193'])(
    'compiles %s to the same clause as the registered case',
    (doi) => {
      expect(doiSelfClause(doi)).toBe(doiSelfClause('10.1088/1361-648X/aab193'));
    },
  );

  it.each([
    '10.1088/1361-648X/aab193',
    '10.1088/1361-648x/aab193',
    '10.1088/1361-648X/AAB193',
    'https://doi.org/10.1088/1361-648X/aab193',
    'http://dx.doi.org/10.1088/1361-648x/aab193',
    'HTTPS://DX.DOI.ORG/10.1088/1361-648X/AAB193',
    'doi.org/10.1088/1361-648X/aab193',
    'dx.doi.org/10.1088/1361-648X/aab193',
    'doi:10.1088/1361-648X/aab193',
    'DOI:10.1088/1361-648x/aab193',
  ])('matches the deposit %s', (deposit) => {
    expect(matches(doiSelfClause('10.1088/1361-648x/aab193'), deposit)).toBe(true);
  });

  it.each([
    // A longer DOI that starts with this one: a version, or a work this one is part of.
    '10.1088/1361-648X/aab193.v1',
    '10.1088/1361-648X/aab1934',
    '10.1088/1361-648X/aab19',
    '10.1088/1361-648Y/aab193',
    // Wrappers outside the prefixes the input strips.
    'www.dx.doi.org/10.1088/1361-648X/aab193',
    'ftp://doi.org/10.1088/1361-648X/aab193',
    'doi: 10.1088/1361-648X/aab193',
    '{10.1088/1361-648X/aab193}',
    'https://doi.org/doi:10.1088/1361-648X/aab193',
  ])('does not match %s', (deposit) => {
    expect(matches(doiSelfClause('10.1088/1361-648X/aab193'), deposit)).toBe(false);
  });

  it('reaches a mixed-case-only deposit from the lowercase DOI Crossref returns (#44)', () => {
    const clause = doiSelfClause('10.1371/journal.pmed.0020124');
    expect(matches(clause, '10.1371/journal.PMED.0020124')).toBe(true);
    expect(matches(clause, '10.1371/JOURNAL.PMED.0020124')).toBe(true);
    expect(clause).toBe(doiSelfClause('10.1371/journal.PMED.0020124'));
  });

  it('accepts exactly the prefixes stripIdentifierPrefix strips', () => {
    const bare = '10.5555/12345680';
    for (const prefix of [
      'https://doi.org/',
      'http://doi.org/',
      'https://dx.doi.org/',
      'HTTP://DX.DOI.ORG/',
      'doi.org/',
      'dx.doi.org/',
      'doi:',
      'DoI:',
      'https://',
      'www.doi.org/',
      'dx.',
      'doi',
      'https://doi.org',
      'pmid:',
    ]) {
      expect(matches(doiSelfClause(bare), `${prefix}${bare}`), prefix).toBe(
        stripIdentifierPrefix('doi', `${prefix}${bare}`) === bare,
      );
    }
  });

  /** DOIs the input pattern admits whose characters are syntax somewhere in the query. */
  const HOSTILE = [
    '10.1002/(SICI)1099-0844(199912)17:4<290::AID-CBF849>3.0.CO;2-P',
    '10.1000/x"OR*:*',
    '10.1000/a\\b',
    '10.1000/x\\',
    '10.1000/x\\/',
    '10.1000/x\\\\',
    '10.1000/x/',
    '10.1000/a/b//c',
    '10.1000/#@&~<1-9>{2}|.+?^$[a]',
    '10.1000/*',
    '10.1021/ja010958+',
    '10.1000/café-ŁÓDŹ',
    '10.1000/𝐀𝐁',
    '10.1000/漢字',
    '10.9999999/0123456789',
  ];

  it.each(HOSTILE)('keeps %s one regex term, matching only itself', (doi) => {
    expect(DOI_INPUT_PATTERN.test(doi)).toBe(true);
    const clause = doiSelfClause(doi);
    // A later clause holding an escaped slash is where a mis-closed term would run on to.
    const query = `${clause} AND grant-numbers:"a\\/b" AND (keyword:x/y)`;
    expect(regexTermEnd(query, clause.indexOf('/'))).toBe(clause.length);
    expect(matches(clause, doi)).toBe(true);
    expect(
      matches(
        clause,
        doi.replace(/[a-z]/g, (letter) => letter.toUpperCase()),
      ),
    ).toBe(true);
    expect(matches(clause, `${doi}x`)).toBe(false);
    expect(matches(clause, doi.slice(0, -1))).toBe(false);
  });

  it('writes a backslash as a class, so the term never ends in a backslash', () => {
    expect(doiSelfClause('10.1000/x\\')).toBe(
      String.raw`doi-self:/${PREFIX}10\.1000${SLASH}[xX][\\][.,]*/`,
    );
  });

  it('escapes non-ASCII characters and leaves their case alone', () => {
    expect(doiSelfClause('10.1000/é')).toBe(
      String.raw`doi-self:/${PREFIX}10\.1000${SLASH}\é[.,]*/`,
    );
    expect(matches(doiSelfClause('10.1000/é'), '10.1000/É')).toBe(false);
  });

  describe('escaped punctuation (#121)', () => {
    const SICI = '10.1002/(SICI)1097-4644(20000201)76:2<194::AID-JCB4>3.0.CO;2-U';

    /** The typed clause: every character as itself, letters in both cases. */
    const TYPED_SICI = String.raw`doi-self:/${PREFIX}10\.1002\/\([sS][iI][cC][iI]\)1097\-4644\(20000201\)76\:2\<194\:\:[aA][iI][dD]\-[jJ][cC][bB]4\>3\.0\.[cC][oO]\;2\-[uU][.,]*/`;

    it('writes every character as itself when spelled only as typed', () => {
      expect(doiSelfClause(SICI, 'typed')).toBe(TYPED_SICI);
    });

    // Each spelling ORCID's doi-self index holds a DOI's punctuation in.
    it.each([
      '10.1002/(SICI)1097-4644(20000201)76:2<194::AID-JCB4>3.0.CO;2-U',
      '10.1002/(SICI)1097-4644(20000201)76:2&lt;194::AID-JCB4&gt;3.0.CO;2-U',
      '10.1002/(SICI)1097-4644(20000201)76:2&amp;lt;194::AID-JCB4&amp;gt;3.0.CO;2-U',
      '10.1002/(SICI)1097-4644(20000201)76:2&amp;amp;amp;lt;194::AID-JCB4&amp;amp;gt;3.0.CO;2-U',
      '10.1002/(SICI)1097-4644(20000201)76:2&#60;194::AID-JCB4&#62;3.0.CO;2-U',
      '10.1002/(SICI)1097-4644(20000201)76:2&amp;#60;194::AID-JCB4&amp;#62;3.0.CO;2-U',
      '10.1002/(SICI)1097-4644(20000201)76:2%3C194::AID-JCB4%3E3.0.CO;2-U',
      '10.1002/(sici)1097-4644(20000201)76:2%3c194::aid-jcb4%3e3.0.co;2-u',
      '10.1002/(SICI)1097-4644(20000201)76:2%3C194::AID-JCB4&gt;3.0.CO;2-U',
      '10.1002%2F(SICI)1097-4644(20000201)76:2<194::AID-JCB4>3.0.CO;2-U',
      'https://doi.org/10.1002%2f(SICI)1097-4644(20000201)76:2<194::AID-JCB4>3.0.CO;2-U',
      '10.1002/%28SICI%291097-4644%2820000201%2976%3A2<194%3a%3AAID-JCB4>3.0.CO%3B2-U',
    ])('matches the deposit %s', (deposit) => {
      expect(matches(doiSelfClause(SICI), deposit)).toBe(true);
    });

    it.each([
      [
        '10.1002/(SICI)1097-0142(19960315)77:6<1066::AID-CNCR10>3.0.CO;2-#',
        '10.1002/(sici)1097-0142(19960315)77:6<1066::aid-cncr10>3.0.co;2-%23',
      ],
      [
        '10.1890/0012-9658(2002)083[1234:ABCD]2.0.CO;2',
        '10.1890/0012-9658(2002)083%5B1234:ABCD%5D2.0.CO;2',
      ],
      [
        '10.1890/0012-9658(2002)083[1234:ABCD]2.0.CO;2',
        '10.1890/0012-9658(2002)083%5b1234:ABCD%5d2.0.CO;2',
      ],
      ['10.1207/s15327051hci2001&2_7', '10.1207/s15327051hci2001&amp;2_7'],
      ['10.1207/s15327051hci2001&2_7', '10.1207/s15327051hci2001&amp;amp;2_7'],
      ['10.1177/002248718303400302', '10.1177%2F002248718303400302'],
    ])('the clause for %s matches the deposit %s', (doi, deposit) => {
      expect(matches(doiSelfClause(doi), deposit)).toBe(true);
      expect(matches(doiSelfClause(doi, 'typed'), deposit)).toBe(false);
    });

    it.each([
      ['an escaped percent before 3C', SICI.replaceAll('<', '%253C')],
      ['a reference without its semicolon', SICI.replaceAll('<', '&lt')],
      ['the other bracket as an escape', SICI.replaceAll('<', '%3E')],
      ['the other bracket as a reference', SICI.replaceAll('<', '&gt;')],
      ['an encoded ampersand alone', SICI.replaceAll('<', '&amp;')],
      ['a truncated escape', SICI.replaceAll('/', '%2')],
      ['a bracket for a parenthesis', SICI.replaceAll('(', '%5B')],
      ['an extra trailing escape', `${SICI}%3C`],
    ])('does not match %s', (_label, deposit) => {
      expect(matches(doiSelfClause(SICI), deposit)).toBe(false);
    });

    it.each(['10.1000/a&b', '10.1000/a&&<b', '10.1000/#@&~<1-9>{2}|.+?^$[a]'])(
      'never lets %s match a different DOI through an ampersand chain',
      (doi) => {
        const clause = doiSelfClause(doi);
        expect(matches(clause, doi.replaceAll('&', '&amp;'))).toBe(true);
        expect(matches(clause, doi.replaceAll('&', '&amp;x'))).toBe(false);
        expect(matches(clause, doi.replaceAll('&', ''))).toBe(false);
      },
    );
  });

  describe('build cost', () => {
    it.each([
      ['a long digit run', (n: number) => `10.1/${'1'.repeat(n)}`, 320_000],
      ['a long letter run', (n: number) => `10.1/${'aB'.repeat(n / 2)}`, 320_000],
      ['a punctuation run', (n: number) => `10.1/${'(<"*\\/'.repeat(n / 6)}`, 320_000],
      [
        'characters stored in several spellings',
        (n: number) => `10.1/${'<>&#/;:()[]'.repeat(n / 11)}`,
        320_000,
      ],
      ['repeated prefix openers', (n: number) => `${'doi:'.repeat(n / 4)}10.1/x`, 320_000],
      ['non-ASCII text', (n: number) => `10.1/${'é𝐀漢'.repeat(n / 4)}`, 320_000],
      ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`, 320_000],
      ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4), 320_000],
    ])('grows linearly on %s', { timeout: 0 }, (_label, build, maxSize) => {
      expectLinearCpu(doiSelfClause, build, { maxSize, microsPerChar: 1 });
      // The form a search sends when every spelling would not fit (#121).
      expectLinearCpu((doi) => doiSelfClause(doi, 'typed'), build, {
        maxSize,
        microsPerChar: 1,
      });
    });
  });
});

describe('pmidSelfClause (#156)', () => {
  const EXPECTED_24891478 = String.raw`pmid-self:/ *(([pP][uU][bB][mM][eE][dD] )?[pP][mM][iI][dD]\:? *|[pP][uU][bB][mM][eE][dD]([ \-]?[iI][dD])?\:? *|(https?\:\/\/)?((www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/))?24891478[ .\/]*/`;

  const matches = (clause: string, deposit: string) => {
    const match = /^pmid-self:\/(.*)\/$/s.exec(clause);
    if (!match) throw new Error(`not a pmid-self regex clause: ${clause}`);
    return new RegExp(`^(?:${match[1]})$`).test(deposit);
  };

  it('compiles all spelling to one anchored Lucene regex term and typed to bare phrase', () => {
    expect(pmidSelfClause('24891478')).toBe(EXPECTED_24891478);
    expect(pmidSelfClause('24891478', 'all')).toBe(EXPECTED_24891478);
    expect(pmidSelfClause('24891478', 'typed')).toBe('pmid-self:"24891478"');
  });

  it.each([
    // Bare and space/punctuation padded deposits (including live ORCID record forms).
    ['24891478', '24891478'],
    ['20166465', '20166465 '],
    ['21462807', ' 21462807'],
    ['21462807', '  21462807  '],
    ['22745249', '22745249.'],
    ['22745249', '22745249/'],
    ['22745249', '22745249. '],
    // Label forms in any letter case.
    ['24438108', 'PMID: 24438108'],
    ['24438108', 'PMID:24438108'],
    ['24438108', 'PMID 24438108'],
    ['24438108', 'pmid: 24438108'],
    ['29634509', ' PMID: 29634509'],
    ['21462807', 'PMID: 21462807 '],
    ['23822820', 'PubMed: 23822820'],
    ['23822820', 'PubMed:23822820'],
    ['23822820', 'PubMed 23822820'],
    ['23822820', 'PubMed ID: 23822820'],
    ['23822820', 'PubMed-ID: 23822820'],
    ['23822820', 'PubMedID: 23822820'],
    ['23822820', 'PubMed PMID: 23822820'],
    ['23822820', 'pubmed pmid 23822820.'],
    // PubMed URL forms.
    ['24891478', 'http://www.ncbi.nlm.nih.gov/pubmed/24891478'],
    ['11720655', 'https://www.ncbi.nlm.nih.gov/pubmed/11720655'],
    ['24891478', 'https://ncbi.nlm.nih.gov/pubmed/24891478/'],
    ['24891478', 'https://pubmed.ncbi.nlm.nih.gov/24891478/'],
    ['24891478', 'http://pubmed.ncbi.nlm.nih.gov/24891478'],
    ['24891478', 'pubmed.ncbi.nlm.nih.gov/24891478'],
    ['24891478', ' www.ncbi.nlm.nih.gov/pubmed/24891478 '],
  ])('clause for %s matches deposited value %j', (pmid, deposit) => {
    expect(matches(pmidSelfClause(pmid), deposit)).toBe(true);
  });

  it.each([
    // PMC identifiers must never match bare digits (#156).
    ['3286950', 'PMC3286950'],
    ['3286950', 'PMC 3286950'],
    // Substring / prefix / suffix digit extensions must never match.
    ['2274524', '22745249'],
    ['22745249', '122745249'],
    ['22745249', '227452490'],
    ['22745249', 'PMID: 227452490'],
    ['22745249', '22745249x'],
    // Unrelated prefixes, URLs, and DOIs.
    ['22745249', 'doi:22745249'],
    ['22745249', '10.1000/22745249'],
    ['22745249', 'https://example.com/22745249'],
    ['7646003', '7646003 [PubMed]'],
  ])('clause for %s does not match %j', (pmid, deposit) => {
    expect(matches(pmidSelfClause(pmid), deposit)).toBe(false);
  });

  it('keeps the clause one valid Lucene regex term beside other clauses', () => {
    const clause = pmidSelfClause('24891478');
    const inner = clause.slice('pmid-self:/'.length, -1);
    expect(inner.startsWith('*')).toBe(false);
    for (let i = 0; i < inner.length; i++) {
      expect(inner[i] === '/' && inner[i - 1] !== '\\').toBe(false);
    }
    expect(isExclusionOnlyQuery(`-${clause}`)).toBe(true);
    expect(isExclusionOnlyQuery(`NOT ${clause}`)).toBe(true);
    expect(isExclusionOnlyQuery(clause)).toBe(false);
  });
});

describe('isExclusionOnlyQuery (#61)', () => {
  it.each([
    '-given-names:John',
    'NOT given-names:John',
    '!given-names:John',
    '-given-names:John -family-name:Smith',
    '-given-names:John AND -family-name:Smith',
    '-given-names:John OR NOT keyword:x',
    'NOT (given-names:John OR given-names:Jo*)',
    '-(given-names:John OR given-names:Jo*)',
    '-given-names:"Mary Ann"',
    '-"Mary Ann"',
    '-given-names:(Jennifer John)',
    '-pmid-self:(/a) b/)',
    '-(/a) b/)',
    '-publication-date:[2000 TO 2010]',
    '-keyword:a\\ b',
  ])('treats %j as exclusion-only', (query) => {
    expect(isExclusionOnlyQuery(query)).toBe(true);
  });

  it.each([
    'given-names:John',
    'given-names:Jennifer OR given-names:John',
    '-given-names:John keyword:crispr',
    'keyword:crispr -given-names:John',
    'NOT given-names:John OR keyword:x',
    '(-given-names:John)',
    '+keyword:crispr -given-names:John',
    'given-names:"Mary -Ann"',
    'not given-names:John', // lowercase "not" is a term, not an operator
    'NOT',
    '-',
    'AND OR',
    '',
  ])('treats %j as carrying a positive clause (or no clause)', (query) => {
    expect(isExclusionOnlyQuery(query)).toBe(false);
  });

  describe('scan cost', () => {
    /** Thread CPU time, in microseconds, of `reps` scans over `value`. */
    function cpuMicros(value: string, reps: number): number {
      const start = process.threadCpuUsage();
      for (let i = 0; i < reps; i++) isExclusionOnlyQuery(value);
      const used = process.threadCpuUsage(start);
      return used.user + used.system;
    }

    it.each([
      ['repeated group openers', (n: number) => '('.repeat(n)],
      ['repeated quotes', (n: number) => '"'.repeat(n)],
      ['repeated exclusions', (n: number) => '-a '.repeat(n / 3)],
      ['repeated NOT operators', (n: number) => 'NOT '.repeat(n / 4)],
      ['repeated escapes', (n: number) => `-${'\\"'.repeat(n / 2)}`],
    ])('grows linearly on %s (5k → 80k characters)', (_label, build) => {
      cpuMicros(build(5_000), 20); // warm-up
      const small = cpuMicros(build(5_000), 100);
      const large = cpuMicros(build(80_000), 100);
      // 16x the input: linear stays near 16; quadratic would reach 256.
      expect(large / small).toBeLessThan(64);
    });
  });
});

describe('ROR IDs (#55)', () => {
  /** Registry IDs sampled from the ROR API; every one carries valid check digits. */
  const REGISTRY_IDS = [
    '00cvxb145',
    '01an7q238',
    '02d439m40',
    '05m7zw681',
    '03awtex73',
    '04yyp8h20',
    '022rkxt86',
    '0019g1982',
    '0067y8s97',
    '009tdqt52',
    '04x8q5j40',
    '03wb76824',
  ];

  it.each(REGISTRY_IDS)('verifies the check digits of registry ID %s', (id) => {
    expect(isValidRorId(id)).toBe(true);
    expect(isValidRorId(`https://ror.org/${id}`)).toBe(true);
  });

  it.each(['00cvxb146', '01an7q237', '00cvxb100'])(
    'rejects %s, whose check digits do not match',
    (id) => {
      expect(isValidRorId(id)).toBe(false);
    },
  );

  it.each([
    '00cvxb145',
    'ror.org/00cvxb145',
    'http://ror.org/00cvxb145',
    'https://ror.org/00cvxb145',
    'https://www.ror.org/00cvxb145/',
    'www.ror.org/00cvxb145',
    'https://ror.org/00CVXB145',
    '00CvXb145/',
    ' 00cvxb145 ',
  ])('normalizes %j to the canonical lowercase URL', (value) => {
    expect(isValidRorId(value)).toBe(true);
    expect(normalizeRorId(value)).toBe('https://ror.org/00cvxb145');
  });

  it.each([
    'Stanford University',
    'grid.168010.e',
    'https://ror.org/',
    'ror.org/',
    'HTTPS://ROR.ORG/00cvxb145',
    'https://ror.org/10cvxb145', // the lead character is always 0
    'https://ror.org/00cvxb14', // too short
    'https://ror.org/00cvxb1455', // too long
    'https://ror.org/0icvxb145', // i, l, o, u are not Crockford base32
    'https://ror.org/0lcvxb145',
    'https://ror.org/0ocvxb145',
    'https://ror.org/0ucvxb145',
    'https://ror.org/00cvxb1a5', // check digits are digits
    'https://ror.org/00cvxb145?x=1',
    'https://example.org/00cvxb145',
  ])('rejects %j as not a ROR ID', (value) => {
    expect(ROR_ID_PATTERN.test(value)).toBe(false);
    expect(isValidRorId(value)).toBe(false);
  });

  it('carries no regex flags, so the advertised JSON Schema pattern is the grammar itself', () => {
    expect(ROR_ID_PATTERN.flags).toBe('');
  });

  describe('grammar cost', () => {
    /** Thread CPU time, in microseconds, of `reps` validate-and-normalize passes over `value`. */
    function cpuMicros(value: string, reps: number): number {
      const start = process.threadCpuUsage();
      for (let i = 0; i < reps; i++) {
        isValidRorId(value);
        normalizeRorId(value);
      }
      const used = process.threadCpuUsage(start);
      return used.user + used.system;
    }

    it.each([
      ['repeated scheme openers', (n: number) => 'https://www.'.repeat(n / 12)],
      ['repeated host prefixes', (n: number) => 'ror.org/'.repeat(n / 8)],
      ['overlapping ID openers', (n: number) => '0'.repeat(n)],
      ['padded whitespace', (n: number) => `${' '.repeat(n)}00cvxb145${' '.repeat(n)}`],
    ])('grows linearly on %s (5k → 80k characters)', (_label, build) => {
      cpuMicros(build(5_000), 50); // warm-up
      const small = cpuMicros(build(5_000), 400);
      const large = cpuMicros(build(80_000), 400);
      // 16x the input: linear stays near 16; quadratic would reach 256.
      expect(large / small).toBeLessThan(64);
    });
  });
});

describe('ISSNs (#99)', () => {
  /** Real journal ISSNs covering check digits 0–9 and X. */
  const REGISTRY_ISSNS = [
    '1553-7390', // PLOS Genetics (check digit 0)
    '0317-8471', // ISO 3297 example (check digit 1)
    '1097-4172', // check digit 2
    '2041-1723', // Nature Communications (check digit 3)
    '0027-8424', // PNAS (check digit 4)
    '0036-8075', // Science (check digit 5)
    '0028-0836', // Nature print (check digit 6)
    '1476-4687', // Nature eISSN (check digit 7)
    '2050-084X', // eLife (check digit X)
    '0169-409X', // Advanced Drug Delivery Reviews (check digit X)
  ];

  it.each(REGISTRY_ISSNS)('verifies the ISO 3297 check digit of %s', (issn) => {
    expect(isValidIssn(issn)).toBe(true);
    expect(isValidIssn(issn.replace('-', ''))).toBe(true);
    expect(isValidIssn(`issn:${issn}`)).toBe(true);
    expect(isValidIssn(`ISSN:${issn}`)).toBe(true);
  });

  it.each(['1476-4688', '0028-0835', '2050-0849', '2050-0840', '1553-7391', '0317-847X'])(
    'rejects %s, whose ISO 3297 check digit does not match',
    (issn) => {
      expect(ISSN_PATTERN.test(issn)).toBe(true);
      expect(isValidIssn(issn)).toBe(false);
    },
  );

  it.each([
    ['1476-4687', 'issn:1476-4687'],
    ['14764687', 'issn:1476-4687'],
    ['issn:1476-4687', 'issn:1476-4687'],
    ['ISSN:1476-4687', 'issn:1476-4687'],
    ['Issn:14764687', 'issn:1476-4687'],
    [' 1476-4687 ', 'issn:1476-4687'],
    [' 2050-084x ', 'issn:2050-084X'],
    ['ISSN:2050084x', 'issn:2050-084X'],
  ])('normalizes %j to %s', (value, expected) => {
    expect(isValidIssn(value)).toBe(true);
    expect(normalizeIssn(value)).toBe(expected);
  });

  it.each([
    '',
    'Nature',
    'issn:',
    'ISSN:',
    'issn: 1476-4687',
    '1476-468', // too short
    '1476-46879', // too long
    '1476 4687', // space instead of hyphen
    '1476-46X7', // X outside check position
    '1476-4687x', // trailing char
    'issn:1476-4687 OR *:*',
    'https://portal.issn.org/1476-4687',
  ])('rejects %j as not an ISSN', (value) => {
    expect(ISSN_PATTERN.test(value)).toBe(false);
    expect(isValidIssn(value)).toBe(false);
  });

  it('carries no regex flags so JSON Schema emits the exact grammar', () => {
    expect(ISSN_PATTERN.flags).toBe('');
    expect(ISSN_INPUT_PATTERN.flags).toBe('');
  });

  describe('input pattern cost', () => {
    it.each([
      ['repeated issn: prefixes', (n: number) => 'issn:'.repeat(n / 5), 320_000],
      ['a long digit run', (n: number) => '1'.repeat(n), 320_000],
      ['leading whitespace ending in a mismatch', (n: number) => `${' '.repeat(n)}x`, 320_000],
      [
        'valid ISSN with trailing whitespace and mismatch',
        (n: number) => `1476-4687${' '.repeat(n)}x`,
        320_000,
      ],
      ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`, 320_000],
      ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4), 320_000],
    ])('grows linearly on %s', { timeout: 0 }, (_label, build, maxSize) => {
      expectLinearCpu((value) => ISSN_INPUT_PATTERN.test(value), build, {
        maxSize,
        microsPerChar: 1,
      });
    });
  });
});

describe('name words and initials (#53)', () => {
  it.each([
    ['J. Doudna', ['J', 'Doudna']],
    ['J.A. Doudna', ['J', 'A', 'Doudna']],
    ['  Jennifer   A.  Doudna ', ['Jennifer', 'A', 'Doudna']],
    ['J.', ['J']],
    ['Jean-Luc Picard', ['Jean-Luc', 'Picard']],
    ['.', []],
    ['', []],
  ])('splits %j on whitespace and periods into %j', (name, words) => {
    expect(splitNameWords(name)).toEqual(words);
  });

  it.each([
    ['J.-L. Picard', ['J', 'L', 'Picard']],
    ['C-H Wang', ['C', 'H', 'Wang']],
    ['É.‑L. Durand', ['É', 'L', 'Durand']],
    ['J.-A.-B. Smith', ['J', 'A', 'B', 'Smith']],
    ['Jean-Laurent Picard', ['Jean-Laurent', 'Picard']],
    ['J. Jean-Laurent Picard', ['J', 'Jean-Laurent', 'Picard']],
    ['伸-誠 山中', ['伸-誠', '山中']],
  ])('splits only hyphenated Latin initials in %j', (name, words) => {
    expect(splitNameWords(name)).toEqual(words);
  });

  it.each(['J', 'j', 'É', 'É', 'ø', 'Ł'])('treats %j as an initial', (word) => {
    expect(isInitial(word)).toBe(true);
  });

  it.each(['Jo', 'J*', 'J-', '伸', '김', 'Ж', 'Ω', '1', '́', ''])(
    'does not treat %j as an initial',
    (word) => {
      expect(isInitial(word)).toBe(false);
    },
  );

  describe('split cost', () => {
    /** Thread CPU time, in microseconds, of `reps` split-and-classify passes over `value`. */
    function cpuMicros(value: string, reps: number): number {
      const start = process.threadCpuUsage();
      for (let i = 0; i < reps; i++) splitNameWords(value).filter(isInitial);
      const used = process.threadCpuUsage(start);
      return used.user + used.system;
    }

    it.each([
      ['repeated initials', (n: number) => 'J. '.repeat(n / 3)],
      ['a long period run', (n: number) => `J${'.'.repeat(n)}Doudna`],
      ['a long whitespace run', (n: number) => `J${' \t'.repeat(n / 2)}Doudna`],
      ['one long word of combining marks', (n: number) => `E${'́'.repeat(n)}`],
    ])('grows linearly on %s (5k → 80k characters)', (_label, build) => {
      cpuMicros(build(5_000), 20); // warm-up
      const small = cpuMicros(build(5_000), 100);
      const large = cpuMicros(build(80_000), 100);
      // 16x the input: linear stays near 16; quadratic would reach 256.
      expect(large / small).toBeLessThan(64);
    });
  });
});

describe('isSearchableValue (#110)', () => {
  // Each row is what ORCID did with the value beside family-name:"Steinegger": dropped the
  // clause (17 records, the family name alone) or searched it (0 records).
  it.each([
    ...['...', '-', '*', '#', '½', '²', '①', '→', '_', '✓'],
    ...['—', '’', '€', '+', '·', '…', '「」', '‿', '℃', '№', '☆', '㎏', '㈱'],
    ...['˂', '꞉', '₁', '\u0301', '\u00AD', '\u200D', '\uFE0F', '\u{1F1E6}', '🙐', '🞀'],
    ...['', '   ', ' \t\n'],
  ])('turns down %j, which ORCID drops', (value) => {
    expect(isSearchableValue(value)).toBe(false);
  });

  it.each([
    ...['C++', 'Ⅳ', '©', '🧬', "O'Brien", 'J.', 'J.-L.', 'N/A', 'R01GM*', '200021_149211'],
    ...['中', '김', 'あ', 'ー', 'Ж', 'ไทย', '٣', '１', 'ª', '𝔸', '™', '↔', '❤️', ' ... a ... '],
  ])('accepts %j, which ORCID searches', (value) => {
    expect(isSearchableValue(value)).toBe(true);
  });

  // ORCID indexes these, and records hold some of them, but a current engine's
  // Extended_Pictographic leaves them out or covers only part of the sequence.
  it.each([
    ...['★', '♫', '♔', '☐', '⚐', '✐', '❥', '🀀', '🂡', '🕻', '🟕', '🩀', '🬀', '🯺', '🏽'],
    ...['🇺🇸', '#️⃣', '*️⃣', '#⃣', '׳', '゛', '㋐', '㌀'],
  ])('accepts %j, which the engine emoji table alone would turn down', (value) => {
    expect(isSearchableValue(value)).toBe(true);
  });

  // Text copied out of a PDF often carries radicals for the ideographs they look like. ORCID
  // indexes them as Han, and affiliation-org-name:"⽇" matches a record.
  it.each(['⽇', '⼭⼝', '⾼⽣', '⺀', '⻳'])(
    'accepts %j, a radical ORCID indexes as Han',
    (value) => {
      expect(isSearchableValue(value)).toBe(true);
    },
  );

  it.each([
    ['a long run of dropped characters', (n: number) => '.'.repeat(n)],
    ['unfinished keycaps', (n: number) => '#\uFE0F'.repeat(n / 2)],
    ['single regional indicators', (n: number) => '\u{1F1E6}.'.repeat(n / 3)],
    ['one long line ending in a break', (n: number) => `${'… '.repeat(n / 2)}\n-`],
    ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4)],
  ])('scans %s in linear time', { timeout: 0 }, (_label, build) => {
    expectLinearCpu(isSearchableValue, build, { microsPerChar: 1 });
  });
});

describe('grant-number matching (#114)', () => {
  // Separators split or join a grant number here as ORCID's grant-numbers index does.
  it.each([
    ['1R43DK077393-01', '1r43dk077393', true],
    ['1R43DK077393-01', 'R43DK077393', false],
    ['1R43DK077393-01', '1R43DK077393 01', true],
    ['1R43DK077393-01', '01 1R43DK077393', false],
    ['5F31MH010500-03', '5F31MH010500', true],
    ['5F31MH010500-03', '5F31MH010500-03', true],
    ['5F31MH010500-03', '5F31MH010500-03-01', false],
    ['SFRH/BD/12345/2006', 'bd/12345', true],
    ['SFRH/BD/12345/2006', 'SFRH 12345', false],
    ['200021_149211', '149211', false],
    ['200021_149211', '200021_149211', true],
    ['016.Vidi.189.078', '189.078', true],
    ['016.Vidi.189.078', '189', false],
    ['016.Vidi.189.078', 'Vidi', true],
    ['VI.Veni.192.001', 'Veni', false],
    ['VI.Veni.192.001', 'VI.Veni', true],
    ['12,345;678', '345', false],
    ['12:345', '345', true],
    ['基金12345', '金', true],
    ['基金12345', '12345', true],
    ['科研費カキ20K1', 'カ', false],
    ['科研費カキ20K1', 'カキ', true],
  ])('%j against %j is %s', (grantNumber, value, expected) => {
    expect(grantNumberMatcher(value)(grantNumber)).toBe(expected);
  });

  it.each([
    ['1R43DK077393-01', '1R43*', true],
    ['1R43DK077393-01', '1r43dk*', true],
    ['1R43DK077393-01', 'R43*', false],
    ['1R43DK077393-01', '0*', true],
    ['SFRH/BD/12345/2006', '123*', true],
  ])('%j against the prefix %j is %s', (grantNumber, value, expected) => {
    expect(grantNumberMatcher(value)(grantNumber)).toBe(expected);
  });

  it.each(['R01GM*', '5*', 'a*'])('reads %j as a prefix', (value) => {
    expect(isGrantNumberPrefix(value)).toBe(true);
  });

  it.each(['R01GM', '*', 'R01-GM*', 'R01*GM', 'R01GM**', 'é*', ''])(
    'reads %j as a phrase',
    (value) => {
      expect(isGrantNumberPrefix(value)).toBe(false);
    },
  );

  it('matches nothing when the value has no parts, rather than everything', () => {
    for (const value of ['', '---', '★']) expect(grantNumberMatcher(value)('1R43-01')).toBe(false);
  });

  it('compares the composed form of both sides, as the search clause does (#117)', () => {
    expect(grantNumberMatcher('U\u0308BA-2020')('ÜBA-2020-01')).toBe(true);
    expect(grantNumberMatcher('ÜBA-2020')('U\u0308BA-2020-01')).toBe(true);
    expect(grantNumberMatcher('U\u0308B*')('ÜBA-2020-01')).toBe(false);
  });

  it.each([
    ['one long part', (n: number) => 'a'.repeat(n)],
    ['single-character parts', (n: number) => 'a-'.repeat(n / 2)],
    ['joiners with nothing to join', (n: number) => '.'.repeat(n)],
    ['letters joined by periods', (n: number) => 'a.'.repeat(n / 2)],
    ['Han characters', (n: number) => '基'.repeat(n)],
    ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`],
    ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4)],
  ])('splits %s in linear time', { timeout: 0 }, (_label, build) => {
    expectLinearCpu((value) => grantNumberMatcher('1R43')(value), build, { microsPerChar: 2 });
    expectLinearCpu((value) => grantNumberMatcher(value)('1R43'), build, { microsPerChar: 2 });
  });
});
