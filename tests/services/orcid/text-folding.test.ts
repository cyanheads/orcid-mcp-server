/**
 * @fileoverview Tests for the accent-insensitive text folds behind name and institution
 * matching (#35), including the name fold that reads a dash as a space.
 * @module tests/services/orcid/text-folding.test
 */

import { describe, expect, it } from 'vitest';
import {
  foldForMatching,
  foldLatinLetters,
  foldNameForMatching,
} from '@/services/orcid/text-folding.js';
import { expectLinearCpu } from '../../helpers/cpu-growth.js';

describe('foldForMatching', () => {
  it.each([
    ['José Baselga', 'jose baselga'],
    ['Jose\u0301 Baselga', 'jose baselga'],
    ['Université de Montréal', 'universite de montreal'],
    ['Universität Zürich', 'universitat zurich'],
    ['ÅNGSTRÖM', 'angstrom'],
    ['ﬁnance', 'finance'],
  ])('folds %j to %j', (input, expected) => {
    expect(foldForMatching(input)).toBe(expected);
  });

  it('folds accented and unaccented forms to the same string, in both directions', () => {
    expect(foldForMatching('José Baselga')).toBe(foldForMatching('Jose Baselga'));
    expect(foldForMatching('Jose Baselga')).toBe(foldForMatching('JOSÉ BASELGA'));
  });

  it('drops ASCII punctuation the way the ASCII-only fold did', () => {
    expect(foldForMatching("O'Brien")).toBe('obrien');
    expect(foldForMatching('J. A. Doudna')).toBe('j a doudna');
    expect(foldForMatching('Jean-Luc')).toBe('jeanluc');
  });

  it.each([['山中 伸弥'], ['김철수'], ['Иванов Пётр'], ['Αλέξανδρος'], ['محمد'], ['राम']])(
    'keeps the letters of non-Latin %j instead of folding them away',
    (input) => {
      const folded = foldForMatching(input);
      expect(folded.trim()).not.toBe('');
      expect(folded).toBe(foldForMatching(folded));
    },
  );

  it('folds a string with no letters or digits to nothing but whitespace', () => {
    expect(foldForMatching('— … !?').trim()).toBe('');
  });

  it.each([
    ['İstanbul', 'istanbul'],
    ['ǅemal', 'dzemal'],
  ])('folds the case-mapped or compatibility letter in %j to %j', (input, expected) => {
    expect(foldForMatching(input)).toBe(expected);
  });

  it.each([
    ['Ǿrsted', 'orsted'],
    ['ǼGIR', 'aegir'],
  ])(
    'folds %j, whose letter NFKD splits into a table letter and a mark, to %j (#122)',
    (input, expected) => {
      expect(foldForMatching(input)).toBe(expected);
    },
  );

  // #122: the letters NFKD leaves whole, folded as ORCID's name index folds them.
  it.each([
    ['ø', 'o'],
    ['ł', 'l'],
    ['đ', 'd'],
    ['ð', 'd'],
    ['þ', 'th'],
    ['ß', 'ss'],
    ['æ', 'ae'],
    ['œ', 'oe'],
    ['ı', 'i'],
    ['ə', 'a'],
    ['ħ', 'h'],
    ['ŋ', 'n'],
    ['ŧ', 't'],
    ['ɓ', 'b'],
    ['ɖ', 'd'],
    ['ɗ', 'd'],
    ['ɛ', 'e'],
    ['ƒ', 'f'],
    ['ƙ', 'k'],
    ['ɔ', 'o'],
    ['ƴ', 'y'],
    ['ɲ', 'n'],
    ['ʋ', 'v'],
    ['ẞ', 'ss'],
  ])('folds %j to %j (#122)', (letter, expected) => {
    expect(foldForMatching(letter)).toBe(expected);
    expect(foldForMatching(letter.toUpperCase())).toBe(expected);
  });

  it('folds names written with those letters to their plain spelling (#122)', () => {
    expect(foldForMatching('Søren Brunak')).toBe('soren brunak');
    expect(foldForMatching('Łukasz Nowak')).toBe('lukasz nowak');
    expect(foldForMatching('Məmmədov')).toBe(foldForMatching('Mammadov'));
    expect(foldForMatching('Łódź')).toBe('lodz');
  });

  it('folds ü to u, never ue, so Mueller and Müller stay different (#122)', () => {
    expect(foldForMatching('Müller')).toBe('muller');
    expect(foldForMatching('Müller')).not.toBe(foldForMatching('Mueller'));
  });
});

describe('foldLatinLetters (#122)', () => {
  it.each([
    ['Łódź', 'Lodz'],
    ['Université de Montréal', 'Universite de Montreal'],
    ['Søren Brunak', 'Soren Brunak'],
    ['ØRSTED', 'ORSTED'],
    ['Straße', 'Strasse'],
    ['STRAẞE', 'STRASSE'],
    ['Ærø', 'AEro'],
    ['Məmmədov', 'Mammadov'],
    ['Joa\u0303o', 'Joao'],
    ['ǿ ǽ Ǿ', 'o ae O'],
    ['Ångström 2.0', 'Angstrom 2.0'],
  ])('folds the Latin letters of %j: %j', (input, expected) => {
    expect(foldLatinLetters(input)).toBe(expected);
  });

  it.each([
    ['King’s College', 'King’s College'],
    ["O'Brien-Walsh, Jr.", "O'Brien-Walsh, Jr."],
    ['Московский', 'Московский'],
    ['Αλέξανδρος', 'Αλέξανδρος'],
    ['山中 伸弥', '山中 伸弥'],
    ['  1st\tlab — №7 ', '  1st\tlab — №7 '],
  ])('keeps %j as typed', (input, expected) => {
    expect(foldLatinLetters(input)).toBe(expected);
  });

  it('agrees with foldForMatching once lowercased and stripped of punctuation', () => {
    for (const name of ['Søren Brunak', 'Łódź', 'Université de Montréal', 'ẞ Ǿ ʋ']) {
      expect(foldForMatching(foldLatinLetters(name))).toBe(foldForMatching(name));
    }
  });
});

describe('the ORCID letter table (#122)', () => {
  /**
   * Every Latin letter of ORCID's mapping-FoldToASCII.txt that NFKD leaves whole: 346 entries,
   * 247 distinct once lowercased. Each folds to ASCII here, while NFKD with marks stripped
   * leaves it unchanged.
   */
  it('folds all 346 letters NFKD leaves whole, and only to ASCII', () => {
    const whole: string[] = [];
    for (let cp = 0x80; cp <= 0xffff; cp++) {
      const char = String.fromCodePoint(cp);
      if (/^(?=\p{L})\p{Script=Latin}$/u.test(char) && char.normalize('NFKD') === char) {
        if (foldLatinLetters(char) !== char) whole.push(char);
      }
    }
    expect(whole).toHaveLength(346);
    expect(new Set(whole.map((char) => char.toLowerCase())).size).toBe(247);
    for (const char of whole) expect(foldLatinLetters(char)).toMatch(/^[A-Za-z]+$/);
  });
});

describe('foldNameForMatching', () => {
  it.each([
    ['Jean-Pierre', 'jean pierre'],
    ['Jean‐Pierre', 'jean pierre'],
    ['Jean–Pierre', 'jean pierre'],
    ['Jean—Pierre', 'jean pierre'],
    ['José-María Baselga', 'jose maria baselga'],
    ["O'Brien-Walsh", 'obrien walsh'],
    ['Qian-Wei Wang', 'qian wei wang'],
  ])('reads every dash in %j as a space: %j', (input, expected) => {
    expect(foldNameForMatching(input)).toBe(expected);
  });

  it('drops the other punctuation the way foldForMatching does', () => {
    expect(foldNameForMatching('J. A. Doudna')).toBe('j a doudna');
    expect(foldNameForMatching('Smith, Jr.')).toBe('smith jr');
    // U+2212 is a math sign, not a dash.
    expect(foldNameForMatching('a−b')).toBe('ab');
  });

  it.each([['José Baselga'], ['山中 伸弥'], ['J. A. Doudna']])(
    'folds the dash-free %j exactly as foldForMatching does',
    (input) => {
      expect(foldNameForMatching(input)).toBe(foldForMatching(input));
    },
  );
});

describe('folding cost stays linear in input length', () => {
  /**
   * Worst-case shapes: a long line ending in a break, breaks throughout, dash runs, dense
   * combining marks, precomposed accents, punctuation runs, CJK.
   */
  const shapes: [string, (size: number) => string][] = [
    ['one long line ending in a break', (n) => `${'§1 x'.repeat(n / 4)}\ny`],
    ['breaks throughout', (n) => '  \r\n'.repeat(n / 4)],
    ['dash runs', (n) => `a${'-‐–—'.repeat(n / 4)}b`],
    ['dense combining marks', (n) => `e${'\u0301\u0308'.repeat(n / 2)}`],
    ['mark run 2', (n) => `e${'\u0301\u0323'.repeat(n / 2)}`],
    ['mark run 3', (n) => `ø${'\u0323\u0301\u0334'.repeat(n / 3)}`],
    ['marks after a non-Latin letter', (n) => `и${'\u0301\u0323'.repeat(n / 2)}`],
    ['precomposed accents', (n) => 'éüñøå'.repeat(n / 5)],
    ['table letters', (n) => 'øłßæəʋ'.repeat(n / 6)],
    ['punctuation runs', (n) => `a${'-.,;!'.repeat(n / 5)}b`],
    ['whitespace runs', (n) => `a${' \t'.repeat(n / 2)}b`],
    ['non-Latin text', (n) => '山中伸弥김철수'.repeat(n / 7)],
  ];

  it.each(shapes)('foldForMatching grows linearly on %s', { timeout: 0 }, (_, build) => {
    expectLinearCpu(foldForMatching, build, { microsPerChar: 1 });
  });

  it.each(shapes)('foldNameForMatching grows linearly on %s', { timeout: 0 }, (_, build) => {
    expectLinearCpu(foldNameForMatching, build, { microsPerChar: 1 });
  });

  it.each(shapes)('foldLatinLetters grows linearly on %s', { timeout: 0 }, (_, build) => {
    expectLinearCpu(foldLatinLetters, build, { microsPerChar: 1 });
  });
});
