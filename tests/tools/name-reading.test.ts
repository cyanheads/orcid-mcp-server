/**
 * @fileoverview readName: which words of a typed name are the name, and which are a generational
 * suffix, a credential, or a title (#131), with the name words that look like one kept.
 * @module tests/tools/name-reading.test
 */

import { describe, expect, it } from 'vitest';
import { comparableNames, readName, typedAffixesHeld } from '@/mcp-server/tools/name-reading.js';
import { expectLinearCpu } from '../helpers/cpu-growth.js';

describe('readName — words left out of a name', () => {
  it.each([
    'Jr',
    'Jr.',
    'JR',
    'jnr',
    'Sr.',
    'Snr',
    'II',
    'III',
    'IV.',
    '2nd',
    '3rd',
    'PhD',
    'Ph.D.',
    'PHD',
    'Ph. D.',
    'Ph D',
    'DPhil',
    'D.Phil.',
    'MD',
    'M.D.',
    'M.D',
    'MPH',
    'M.P.H.',
    'MSc',
    'M.Sc.',
    'BSc',
    'MBA',
    'M.B.A.',
    'DDS',
    'DVM',
    'PharmD',
    'Pharm. D.',
    'Esq.',
    'EdD',
    'Ed.D.',
    'FACS',
    'MBBS',
    'MD-PhD',
  ])('drops %j after a name, with or without a comma', (suffix) => {
    for (const input of [`Ana Ruiz ${suffix}`, `Ana Ruiz, ${suffix}`, `Ruiz, Ana, ${suffix}`]) {
      expect(readName(input)).toMatchObject({ name: 'Ana Ruiz', suffixes: [suffix] });
    }
    expect(readName(`Ruiz ${suffix}, Ana`)).toMatchObject({ name: 'Ana Ruiz', suffixes: [suffix] });
  });

  it.each([
    'Dr',
    'Dr.',
    'DR',
    'Dra.',
    'Dr.-Ing.',
    'Prof.',
    'Professor',
    'Univ.-Prof. Dr.',
    'Assoc. Prof. Dr.',
    'Assistant Professor',
    'Mr.',
    'Mrs',
    'Ms.',
  ])('drops %j before a name, and lists no suffix for it', (title) => {
    for (const input of [`${title} Ana Ruiz`, `Ruiz, ${title} Ana`, `${title} Ruiz, Ana`]) {
      const { name, suffixes, titles } = readName(input);
      expect({ name, suffixes }).toEqual({ name: 'Ana Ruiz', suffixes: [] });
      expect(titles.map((word) => word.replaceAll('.', '')).join(' ')).toBe(
        title.replaceAll('.', ''),
      );
    }
  });

  it.each([
    ['Dr. med. Ana Ruiz', ['Dr', 'med']],
    ['Prof. Dr. med. Ana Ruiz', ['Prof', 'Dr', 'med']],
    ['Dr. rer. nat. Ana Ruiz', ['Dr', 'rer', 'nat']],
    ['Dr.med.Ana Ruiz', ['Dr', 'med']],
    ['Univ.-Prof. Dr. med. habil. Ana Ruiz', ['Univ.-Prof', 'Dr', 'med', 'habil']],
    ['Ruiz, Dr. phil. Ana', ['Dr', 'phil']],
    ['PD Dr. Ana Ruiz', ['PD', 'Dr']],
    ['PD. Dr. med. Ana Ruiz', ['PD', 'Dr', 'med']],
    ['Priv.-Doz. Dr. Ana Ruiz', ['Priv.-Doz', 'Dr']],
  ])('drops what the doctorate in %j is in, and lists it with the titles', (input, titles) => {
    expect(readName(input)).toMatchObject({ name: 'Ana Ruiz', suffixes: [], titles });
  });

  it.each([
    ['Dr. Phil Collins', 'Phil Collins'],
    ['Dr Med Ruiz', 'Med Ruiz'],
    ['Dr. SC Gupta', 'SC Gupta'],
  ])('keeps the given name of %j, which has no period', (input, name) => {
    expect(readName(input).name).toBe(name);
  });

  it.each([
    ['Dr.Ana Ruiz', 'Ana Ruiz', []],
    ['  Prof.  Dr.  Ana Ruiz Jr. , MD ,PhD ', 'Ana Ruiz', ['Jr.', 'MD', 'PhD']],
    ['Ana Ruiz (PhD)', 'Ana Ruiz', ['PhD']],
    ['Ana Ruiz MD/PhD', 'Ana Ruiz', ['MD', 'PhD']],
    ['Ana Ruiz, MS, PhD', 'Ana Ruiz', ['MS', 'PhD']],
    ['Ana Ruiz, MD, MS, RN', 'Ana Ruiz', ['MD', 'MS', 'RN']],
    ['Ruiz, Ana, MS, PhD', 'Ana Ruiz', ['MS', 'PhD']],
    ['Ruiz, Jr., Ana', 'Ana Ruiz', ['Jr.']],
    // Capitals beside a generational suffix alone are the given initials of a bibliography entry.
    ['Van Dyke Jr., WJ', 'WJ Van Dyke', ['Jr.']],
    ['Van Dyke, WJ, Jr', 'WJ Van Dyke', ['Jr']],
    // An initial counts as a name word.
    ['A. Ruiz, PhD', 'A. Ruiz', ['PhD']],
    ['Ruiz A Jr', 'Ruiz A', ['Jr']],
    ['Dr. Md Karim', 'Md Karim', []],
    ['山中 伸弥, PhD', '山中 伸弥', ['PhD']],
    ['Иван Петров Jr.', 'Иван Петров', ['Jr.']],
  ])('reads %j as %j without %j', (input, name, suffixes) => {
    expect(readName(input)).toMatchObject({ name, suffixes });
  });

  it('matches exactly as typed, with the suffixes after the name, and without its credentials', () => {
    expect(readName('Dr. Ruiz, Ana, Jr., PhD')).toEqual({
      typed: 'Dr. Ruiz, Ana, Jr., PhD',
      name: 'Ana Ruiz',
      suffixes: ['Jr.', 'PhD'],
      titles: ['Dr'],
      exact: ['Dr. Ruiz, Ana, Jr., PhD', 'Ana Ruiz Jr. PhD', 'Ana Ruiz Jr.'],
    });
    expect(readName('Ana Ruiz, PhD').exact).toContain('Ana Ruiz');
    expect(readName('Ana Ruiz, Jr.').exact).not.toContain('Ana Ruiz');
  });
});

describe('readName — names kept whole', () => {
  it.each([
    // Fewer than two name words would remain.
    ['Karim MD', 'Karim MD'],
    ['Dr. Karim MD', 'Dr. Karim MD'],
    ['Ruiz, PhD', 'PhD Ruiz'],
    ['Dr Ruiz', 'Dr Ruiz'],
    ['PhD', 'PhD'],
    ['Dr.', 'Dr.'],
    ['Ruiz - PhD', 'Ruiz - PhD'],
    // Another case, another place, or a real name.
    ['Abdul Karim Md', 'Abdul Karim Md'],
    ['Abdul Karim Md.', 'Abdul Karim Md.'],
    ['Karim, Md Abdul', 'Md Abdul Karim'],
    ['Ken Toshitaka Ii', 'Ken Toshitaka Ii'],
    ['Petrov Ivan Iv', 'Petrov Ivan Iv'],
    ['Chika Grace Mba', 'Chika Grace Mba'],
    ['Thomas Lee Edd', 'Thomas Lee Edd'],
    ['Ana Souza Junior', 'Ana Souza Junior'],
    ['Wei Xin Ma', 'Wei Xin Ma'],
    ['Thu Phuong Do', 'Thu Phuong Do'],
    ['Sir Theng Yau', 'Sir Theng Yau'],
    ['MR Karim Khan', 'MR Karim Khan'],
    ['Ana Ruiz Prof', 'Ana Ruiz Prof'],
    ['Ana Dr. Ruiz', 'Ana Dr. Ruiz'],
    ['Drew Ana Ruiz', 'Drew Ana Ruiz'],
    ['Phil. Ana Ruiz', 'Phil. Ana Ruiz'],
    ['PD James', 'PD James'],
    ['PD Draper Ruiz', 'PD Draper Ruiz'],
    ['Ana Ruiz J.R.', 'Ana Ruiz J.R.'],
    ['Ana Ruiz S. R.', 'Ana Ruiz S. R.'],
    ['Ph. David Ruiz', 'Ph. David Ruiz'],
    ['Ana Ph. Dupont', 'Ana Ph. Dupont'],
    ['Ma Jr-Wen', 'Ma Jr-Wen'],
    ['MBA, Chika Grace', 'Chika Grace MBA'],
    ['Prof, Ion Vasile', 'Ion Vasile Prof'],
    ['Souza Lima, JA', 'JA Souza Lima'],
    ['Ana Ruiz, MS, RN', 'Ana Ruiz, MS, RN'],
    ['Li, MA', 'MA Li'],
  ])('reads every word of %j', (input, typed) => {
    expect(readName(input)).toEqual({
      typed,
      name: typed,
      suffixes: [],
      titles: [],
      exact: [typed],
    });
  });
});

describe('the suffixes, credentials, and titles a record shares with a typed name', () => {
  it.each([
    ['Ana Ruiz, PhD', 'Ana M Ruiz PhD', 1],
    ['Ana Ruiz, PhD', 'Ana M Ruiz (Ph.D.)', 1],
    ['Ana Ruiz, PhD', 'Ana M Ruiz, MD', 0],
    ['Prof. Ana Ruiz', 'Prof. A.V.S Ana Ruiz', 1],
    ['Prof. Ana Ruiz', 'Ana Ruiz', 0],
    ['Ana Ruiz', 'Dr Ana Ruiz PhD', 0],
    ['Karim MD', 'Karim MD', 0],
    ['Dr. Ana Ruiz, PhD', 'Dr. Ana M Ruiz, Ph.D.', 2],
    ['Dr. Ana Ruiz, PhD', 'Ana Ruiz PhD, PhD', 1],
    ['Dr. Dr. Ana Ruiz', 'Dr. Ana Ruiz', 1],
    ['Dr. sc. agr. Ana Ruiz', 'Dr. sc. agr. Ana M Ruiz', 3],
    ['Dr. sc. agr. Ana Ruiz', 'Dr. Ana Ruiz', 1],
    // A generational suffix tells two people apart, so a shared credential does not stand in for it.
    ['Ana Ruiz Jr., MD', 'Ana M Ruiz Jr', 1],
    ['Ana Ruiz Jr., MD', 'Ana M Ruiz Jr, MD', 1],
    ['Ana Ruiz Jr., MD', 'Ana Ruiz MD', 0],
    // `Md` is Mohammed, and a credential never comes before a name, whatever its case.
    ['Karim Rahman, MD', 'Md Karim Rahman', 0],
    ['Karim Rahman, MD', 'MD KARIM RAHMAN', 0],
    ['Karim Rahman, MD', 'Karim Md Rahman', 0],
    ['Karim Rahman, MD', 'Karim Rahman, MD', 1],
  ])('%j against a record named %j: %i held', (input, record, expected) => {
    expect(typedAffixesHeld(readName(input), [record])).toBe(expected);
  });

  it.each([
    [['Ana PhD', 'Ruiz'], 1],
    [['Ana', 'Dr. med. Ruiz'], 1],
    [['PhD', 'Ruiz'], 0],
    [['Prof.', 'Ana Ruiz'], 0],
    [['Dr.', 'Ana Ruiz'], 1],
    [['Dr.', 'Ana Ruiz PhD'], 2],
  ])('reads the name fields %j one by one and whole: %i held', (fields, expected) => {
    expect(typedAffixesHeld(readName('Dr. Ana Ruiz, PhD'), fields)).toBe(expected);
  });

  it.each([
    ['Dr. Ana Ruiz, PhD', 'Dr. Ana Ruiz', 'Ana Ruiz'],
    ['Ana Ruiz, PhD, MD', 'Ana Ruiz MD', 'Ana Ruiz'],
    ['Ana Ruiz, Jr., PhD', 'Ana Ruiz Jr, PhD', 'Ana Ruiz Jr'],
    ['Ana Ruiz, PhD', 'Dr. Ana Ruiz', 'Dr Ana Ruiz'],
    ['Dr. Ana Ruiz', 'Dr. rer. nat. Ana Ruiz', 'Ana Ruiz'],
    ['Dr. med. Ana Ruiz', 'Dr. Ana Ruiz', 'Ana Ruiz'],
    ['Ana Ruiz, PhD', 'Dr. med. Ana Ruiz', 'Dr Ana Ruiz'],
    ['Karim Rahman, MD', 'Md Karim Rahman', 'Md Karim Rahman'],
    ['Karim Rahman, MD', 'MD KARIM RAHMAN', 'MD KARIM RAHMAN'],
  ])('%j also compares %j as %j', (input, record, expected) => {
    expect(comparableNames(readName(input), [record])).toEqual([record, expected, expected]);
  });

  it('compares a name whose title fills the given name without it', () => {
    expect(comparableNames(readName('Prof. Ana Ruiz'), ['Prof.', 'Ana Ruiz'])).toContain(
      'Ana Ruiz',
    );
    expect(comparableNames(readName('Ana Ruiz'), ['Prof.', 'Ana Ruiz'])).toEqual([
      'Prof. Ana Ruiz',
    ]);
  });
});

describe('readName — cost on long input', () => {
  /** `unit` as many times as fit in `size` characters, at least once. */
  const fill = (unit: string, size: number) => unit.repeat(Math.ceil(size / unit.length));

  it.each([
    ['titles throughout', (n: number) => `${fill('Dr. ', n)}Ana Ruiz`],
    ['titles with no space', (n: number) => `${fill('Dr.', n)}Ana Ruiz`],
    ['doctorates throughout', (n: number) => `Dr. ${fill('med. ', n)}Ana Ruiz`],
    ['lecturer titles throughout', (n: number) => `${fill('PD Dr. ', n)}Ana Ruiz`],
    ['a suffix after a long gap', (n: number) => `Ana Ruiz${' '.repeat(n)}PhD`, () => 1],
    ['separators before a suffix', (n: number) => `Ana Ruiz${fill('(/;', n)}PhD`, () => 1],
    ['suffixes throughout', (n: number) => `Ana Ruiz${fill(' Jr.', n)}`, (n: number) => n / 4],
    ['suffixes between commas', (n: number) => `Ana Ruiz${fill(',MD', n)}`, (n: number) => n / 3],
    [
      'capitals between commas',
      (n: number) => `Ana Ruiz${fill(',MS,MD', n)}`,
      (n: number) => n / 3,
    ],
    ['split credentials', (n: number) => `Ana Ruiz${fill(' Ph. D.', n)}`, (n: number) => n / 7],
    ['hyphenated credentials', (n: number) => `Ana Ruiz MD${fill('-MD', n)}`, () => 1],
    ['periods after a credential', (n: number) => `Ana Ruiz MD${'.'.repeat(n)}`, () => 1],
  ])('leaves out %s in linear CPU time', { timeout: 0 }, (_label, build, count = () => 0) => {
    for (const size of [5_000, 40_000, 320_000]) {
      const { name, suffixes } = readName(build(size));
      expect(name).toBe('Ana Ruiz');
      expect(Math.abs(suffixes.length - count(size))).toBeLessThanOrEqual(2);
    }
    expectLinearCpu(readName, build, { microsPerChar: 1 });
  });

  it.each([
    ['one long word', (n: number) => 'a'.repeat(n)],
    ['a title, a long gap, and a comma', (n: number) => `Dr.${' '.repeat(n)}, Ana`],
    ['titles joined by hyphens', (n: number) => `Dr${fill('-Dr', n)}`],
    ['half a split credential and a long gap', (n: number) => `Ana Ruiz Ph.${' '.repeat(n)}x`],
    ['half a split credential throughout', (n: number) => `Ana${fill(' Ph.', n)}`],
    ['periods throughout', (n: number) => fill('a.', n)],
    ['suffixes on their own lines', (n: number) => `Jr${fill('\nJr', n)}`],
  ])('keeps %s in linear CPU time', { timeout: 0 }, (_label, build) => {
    for (const size of [5_000, 40_000, 320_000]) {
      expect(readName(build(size)).suffixes).toEqual([]);
    }
    expectLinearCpu(readName, build, { microsPerChar: 1 });
  });
});
