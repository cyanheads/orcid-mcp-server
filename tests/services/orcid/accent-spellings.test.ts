/**
 * @fileoverview Tests for the accented, joined-letter, and character-reference spellings the search
 * tools add to a value: which stored words each reaches, and that nothing typed can end a clause.
 * @module tests/services/orcid/accent-spellings.test
 */

import { describe, expect, it } from 'vitest';
import {
  accentClause,
  accentPrefixClause,
  everySpellingClause,
  referencePhrases,
  takesAccents,
} from '@/services/orcid/accent-spellings.js';
import { foldLatinLetters } from '@/services/orcid/text-folding.js';
import { expectLinearCpu } from '../../helpers/cpu-growth.js';
import { reachesWords } from '../../helpers/search-query.js';

const FIELD = 'family-name';

/** True when the accent clause for `value` matches a record holding exactly `words`. */
const reaches = (value: string, ...words: string[]) =>
  reachesWords(accentClause(FIELD, value) ?? '', FIELD, ...words);

/** Letters ORCID's name fields hold, by the plain spelling that must reach each. */
const STORED: Record<string, string> = {
  a: 'áãäâàəåąăạầảấāậặắằẩẫẵẳǎȃªȧɐ',
  ae: 'æ',
  b: 'ḇɓ',
  c: 'çćčċĉḉ',
  d: 'đðďḍɖḋḓɗḏ',
  e: 'éêèëễęėěệếềēểẹẻẽĕɇǝɛȩḗḙɝ',
  f: 'ƒ',
  ff: 'ﬀ',
  ffi: 'ﬃ',
  fi: 'ﬁ',
  fl: 'ﬂ',
  g: 'ğģĝǧġǵɡ',
  h: 'ḥĥħɦḣḧḫ',
  i: 'íıïịìîīĩỉǐįĭɨȋ',
  ij: 'ĳ',
  j: 'ĵʝ',
  k: 'ķƙḱḵ',
  l: 'łľļĺƚḽḷ',
  m: 'ɱḿṁṃ',
  n: 'ñńňņṅŋṇɳṋɲ',
  o: 'óöôøõòơőọốồờỗộổợớởỏōỡŏǒǿȯºɔǫṓ',
  oe: 'œ',
  p: 'ṕṗ',
  q: 'ĸ',
  r: 'řŕŗɽɾṛ',
  s: 'şšśșṣʂṡŝṧṩ',
  ss: 'ß',
  t: 'țťţṭṱŧƫʈȶʇṯẗ',
  th: 'þ',
  u: 'üúưūùũứůựủữűụửûừǔŭųǖǜṳṵṷṹʉ',
  v: 'ʋʌṽ',
  w: 'ŵ',
  y: 'ýỳỹỷÿỵŷẏ',
  z: 'žżźẓƶʐ',
};

describe('accentClause (#130)', () => {
  it.each(Object.entries(STORED))('finds %j written as any of %s', (plain, stored) => {
    for (const letter of stored) {
      expect(reaches(`x${plain}x`, `x${letter}x`), letter).toBe(true);
      expect(foldLatinLetters(letter), letter).toBe(plain);
    }
  });

  it('matches no letter that folds to another plain letter', () => {
    const letters = Object.entries(STORED).flatMap(([plain, stored]) =>
      [...stored].map((letter) => [plain, letter] as const),
    );
    for (const typed of 'abcdefghijklmnopqrstuvwxyz') {
      for (const [plain, letter] of letters) {
        if (plain !== typed) expect(reaches(typed, letter), `${typed} ${letter}`).toBe(false);
      }
    }
  });

  it.each([
    ['Muller', 'müller', true],
    ['Muller', 'mu\u0308ller', true],
    ['Muller', 'muller', true],
    ['Muller', 'möller', false],
    ['Muller', 'miller', false],
    ['Muller', 'mullers', false],
    // A typed accent matches itself, in either form, or its plain letter, and no other accent.
    ['Müller', 'müller', true],
    ['Müller', 'mu\u0308ller', true],
    ['Müller', 'muller', true],
    ['Müller', 'múller', false],
    ['Müller', 'mu\u0301ller', false],
    // The other letters of an accented value still match their accents.
    ['Garcéz', 'garcéž', true],
    // Two accents on one letter, composed, half composed, and separate.
    ['Nguyễn', 'nguyễn', true],
    ['Nguyễn', 'nguyê\u0303n', true],
    ['Nguyễn', 'nguye\u0302\u0303n', true],
    ['Nguyễn', 'nguyen', true],
    ['Nguyễn', 'nguyên', false],
    ['Nguyen', 'nguyê\u0303n', true],
    // The dotted i of Turkish, typed plain, composed, or as stored.
    ['Yilmaz', 'yi\u0307lmaz', true],
    ['Yi\u0307lmaz', 'yi\u0307lmaz', true],
    ['Yi\u0307lmaz', 'yilmaz', true],
    ['İnan', 'inan', true],
    ['İnan', 'i\u0307nan', true],
    ['Işık', 'işık', true],
    // Joined letters, both ways.
    ['Strasse', 'straße', true],
    ['Straße', 'strasse', true],
    ['Affiliated', 'af\uFB01liated', true],
    ['Affiliated', 'a\uFB03liated', true],
    ['Thorsson', 'þórßon', true],
    // Stress marks on Cyrillic vowels, and a decomposed й.
    ['Российская', 'росси\u0301йская', true],
    ['Российская', 'россии\u0306ская', true],
    // Russian writers use е for ё; й is a letter of its own, not an accented и.
    ['Королев', 'королёв', true],
    ['Королёв', 'королев', true],
    ['Королёв', 'короле\u0308в', true],
    ['Андреи', 'андрей', false],
    ['Андрей', 'андреи', false],
    // Greek, unaccented as typed in capitals, whose last sigma is indexed as σ.
    ['Παπαδοπουλος', 'παπαδόπουλος', true],
    ['ΠΑΠΑΔΟΠΟΥΛΟΣ', 'παπαδόπουλος', true],
    ['Παπαδόπουλος', 'παπαδοπουλοσ', true],
    ['Μαΐου', 'μαιου', true],
    ['Μαιου', 'μαΐου', true],
    ['Μαΐου', 'μαίου', false],
    // A period, an apostrophe, and a digit inside one word.
    ["O'Brien", 'o’brien', true],
    ['O’Brien', "o'brien", true],
    ['Ph.D', 'ph.d', true],
    ['Ph.D', 'phxd', false],
    ['B12', 'b12', true],
  ])('%j matches a record holding %j: %s', (value, word, expected) => {
    expect(reaches(value, word)).toBe(expected);
  });

  it.each([
    ['Garcia Marquez', ['garcía', 'márquez'], true],
    ['Garcia Marquez', ['márquez', 'garcía'], false],
    ['Smith-Jones', ['smith', 'jones'], true],
    ["St. John's", ['st', 'john’s'], true],
    ['A&M', ['a', 'm'], true],
    ['U.S. Geological', ['u.s', 'geological'], true],
    ['José 東京', ['josé', '東', '京'], true],
    ['Hospital 12 de Octubre', ['hospital', '12', 'de', 'octubre'], true],
  ])('%j matches the words %j in that order: %s', (value, words, expected) => {
    expect(reaches(value, ...words)).toBe(expected);
  });

  it('is one term for one word, and an embedded phrase for several', () => {
    expect(accentClause('keyword', 'wx')).toBe('keyword:/[wŵ]x/');
    expect(accentClause('keyword', 'W x')).toBe(
      '_query_:"{!complexphrase inOrder=true}keyword:\\"/[wŵ]/ /x/\\""',
    );
  });

  it('with a slop of 2, also matches two words in the other order, spending the slop', () => {
    const clause = accentClause('credit-name', 'Wx X', 2);
    expect(clause).toBe(
      '(_query_:"{!complexphrase inOrder=true}credit-name:\\"/[wŵ]x/ /x/\\"~2" OR _query_:"{!complexphrase inOrder=true}credit-name:\\"/x/ /[wŵ]x/\\"")',
    );
    expect(accentClause('credit-name', 'Wx X', 3)).toContain('\\"/x/ /[wŵ]x/\\"~1"');
    // One extra word allows no swap, and three words keep the order typed.
    expect(accentClause('credit-name', 'Wx X', 1)?.match(/_query_/g)).toHaveLength(1);
    expect(accentClause('credit-name', 'Wx X Wx', 2)?.match(/_query_/g)).toHaveLength(1);
  });

  it.each(['山中 伸弥', '12-34', 'ЖЗБ', 'كوكب', '', '...', 'José 🎉', 'José #️⃣', 'José 🇧🇷'])(
    'adds nothing for %j',
    (value) => {
      expect(takesAccents(value)).toBe(false);
      expect(accentClause(FIELD, value)).toBeUndefined();
    },
  );

  it('lets nothing typed end the term, the phrase, or the query', () => {
    const hostile = ['"', '\\', '/', '*', '?', '[', ']', '{', '}', '(', ')', '~', '^', '&&', '||'];
    const values = [
      ...hostile.flatMap((chars) => [`a${chars}b`, `${chars}a b${chars}`, `a b${chars}`]),
      'a" OR *:* OR "b',
      'a/ OR family-name:/.*',
      'a\\" OR *:*',
      'a}b _query_:"{!lucene}*:*"',
      'a<1-9>b@c#d',
      'a:b',
    ];
    for (const value of values) {
      const clause = accentClause(FIELD, value) ?? '';
      // Only the clause's own delimiters are left once the word patterns are taken out.
      const frame = clause.replaceAll(/\/[^/"\\ ]*\//g, '/');
      expect(frame, value).toMatch(
        /^(?:family-name:\/|_query_:"\{!complexphrase inOrder=true\}family-name:\\"\/(?: \/)*\\"")$/,
      );
    }
  });
});

describe('referencePhrases (#127)', () => {
  it.each([
    ['Northwest A & F University', '("Northwest A \\&amp; F University")'],
    ["King's College", '("King\\&#39;s College")'],
    ['King’s College', '("King\\&#39;s College")'],
    ['"Ion" Institute', '("\\&quot;Ion\\&quot; Institute")'],
    [
      'Universidad Nacional Autónoma de México',
      '("Universidad Nacional Aut\\&#x00F3;noma de M\\&#x00E9;xico")',
    ],
    ['Čapek & Straße', '("Čapek \\&amp; Straße" OR "\\&#x010C;apek \\&amp; Stra\\&#x00DF;e")'],
    ['Joa\u0303o', '("Jo\\&#x00E3;o")'],
  ])('encodes %j', (value, expected) => {
    expect(referencePhrases(value)).toBe(expected);
  });

  it.each(['Brown University', 'Universidad Nacional Autonoma', 'A-B (C)', '', '5–6'])(
    'has nothing to encode in %j',
    (value) => {
      expect(referencePhrases(value)).toBeUndefined();
    },
  );
});

describe('accentPrefixClause (#154)', () => {
  const reachesPrefix = (prefix: string, word: string) =>
    reachesWords(accentPrefixClause('given-names', prefix) ?? '', 'given-names', word);

  it.each([
    ['E', 'eric', true],
    ['E', 'éric', true],
    ['E', 'e\u0301ric', true],
    ['E', 'estella', true],
    ['E', 'alain', false],
    ['K', 'kyung', true],
    ['K', 'ķēniņš', true],
    ['K', 'kim', true],
    ['K', 'haram', false],
    ['O', 'ole', true],
    ['O', 'øystein', true],
    ['O', 'ömer', true],
    ['É', 'éric', true],
    ['É', 'e\u0301ric', true],
    ['É', 'eric', true],
    ['É', 'èric', false],
    ['E\u0301', 'éric', true],
    ['E\u0301', 'eric', true],
    ['Ø', 'øystein', true],
    ['Ø', 'ole', true],
    ['Ł', 'łukasz', true],
    ['Ł', 'lukasz', true],
    ['İ', 'i\u0307nan', true],
    ['İ', 'inan', true],
    ['Æ', 'ægir', true],
    ['Æ', 'aegir', true],
    ['ß', 'ßeta', true],
    ['ß', 'sseta', true],
  ])('%j matches %j: %s', (prefix, word, expected) => {
    expect(reachesPrefix(prefix, word)).toBe(expected);
  });

  it.each(['X', 'x', '山', '1', '', '...', 'E F', 'E 🎉'])(
    'returns undefined when %j adds no prefix accent spelling',
    (prefix) => {
      expect(accentPrefixClause('given-names', prefix)).toBeUndefined();
    },
  );

  it('drops redundant trailing combining-mark wildcards before .*', () => {
    const clause = accentPrefixClause('given-names', 'E') ?? '';
    expect(clause.startsWith('given-names:/[e')).toBe(true);
    expect(clause.endsWith('].*/')).toBe(true);
    expect(clause).not.toContain('[\u0300-\u036F]*.*');
  });

  it('never lets hostile characters end the regex term', () => {
    for (const hostile of ['e/ OR *:*', 'e" OR *:*', 'e\\', 'e/']) {
      const clause = accentPrefixClause('given-names', hostile);
      if (clause !== undefined) {
        const frame = clause.replaceAll(/\/[^/"\\ ]*\//g, '/');
        expect(frame, hostile).toBe('given-names:/');
      }
    }
  });
});

describe('everySpellingClause personalName & slop ordering (#144, #145)', () => {
  it('places plain personal-name phrases with slop before _query_ so ORCID keeps ~slop', () => {
    const clause = everySpellingClause('credit-name', 'Xiao-Ming Wang', {
      personalName: true,
      slop: 2,
    });
    expect(clause).toContain('credit-name:"XiaoMing Wang"~2');
    expect(clause.indexOf('credit-name:"XiaoMing Wang"~2')).toBeLessThan(
      clause.indexOf('_query_:'),
    );
  });

  it('adds &amp; character-reference phrase for keywords when references is true', () => {
    const clause = everySpellingClause('keyword', 'R&D Management', { references: true });
    expect(clause).toContain(String.raw`keyword:("R\&amp;D Management")`);
  });
});

describe('cost stays linear in input length', () => {
  const shapes: [string, (n: number) => string][] = [
    ['one word of plain letters', (n) => 'affi'.repeat(n / 4)],
    ['many words', (n) => 'ab '.repeat(n / 3)],
    ['words joined by periods', (n) => 'a.'.repeat(n / 2)],
    ['apostrophes and accents', (n) => "é'’ø".repeat(n / 4)],
    ['decomposed letters', (n) => 'i\u0307'.repeat(n / 2)],
    ['one letter with a long run of marks', (n) => `x${'\u0301\u0323'.repeat(n / 2)}`],
    ['a long run of marks after a joined pair', (n) => `ss${'\u0301\u0323'.repeat(n / 2)}`],
    ['letters of another script', (n) => 'が한ά'.repeat(n / 3)],
    ['a Latin letter after a long run of symbols', (n) => `${'#.'.repeat(n / 2)}a`],
    ['ampersands and quotes', (n) => `${'&"'.repeat(n / 2)}`],
    ['one long line ending in a break', (n) => `${'§1 x'.repeat(n / 4)}\ny`],
    ['breaks throughout', (n) => '  \r\n'.repeat(n / 4)],
  ];

  it.each(shapes)('accentClause grows linearly on %s', { timeout: 0 }, (_, build) => {
    expectLinearCpu((value) => accentClause(FIELD, value, 2), build, { microsPerChar: 4 });
  });

  it.each(shapes)('accentPrefixClause grows linearly on %s', { timeout: 0 }, (_, build) => {
    expectLinearCpu((value) => accentPrefixClause('given-names', value), build, {
      microsPerChar: 4,
    });
  });

  it.each(shapes)('referencePhrases grows linearly on %s', { timeout: 0 }, (_, build) => {
    expectLinearCpu(referencePhrases, build, { microsPerChar: 2 });
  });
});
