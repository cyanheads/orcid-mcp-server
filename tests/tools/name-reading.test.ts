/**
 * @fileoverview readName: which words of a typed name are the name, and which are a generational
 * suffix, a credential, or a title (#131), with the name words that look like one kept.
 * @module tests/tools/name-reading.test
 */

import { describe, expect, it } from 'vitest';
import {
  affixSpellings,
  comparableNames,
  formatSpacedInitials,
  readName,
  splitRunTogetherInitials,
  stripLeadingTitles,
  typedAffixesHeld,
} from '@/mcp-server/tools/name-reading.js';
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
    ['Prof.(Dr.) Asha Verma', ['Prof', 'Dr']],
    ['Prof (Dr) Avnesh Verma', ['Prof', 'Dr']],
    ['Dr. (med.) Ana Ruiz', ['Dr', 'med']],
  ])('drops what the doctorate in %j is in, and lists it with the titles', (input, titles) => {
    const expectedName = input.includes('Asha')
      ? 'Asha Verma'
      : input.includes('Avnesh')
        ? 'Avnesh Verma'
        : 'Ana Ruiz';
    expect(readName(input)).toMatchObject({ name: expectedName, suffixes: [], titles });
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
      typed: 'Dr Ana Ruiz Jr. PhD',
      phrases: ['Dr Ana Ruiz Jr. PhD', 'Dr Ana Jr. Ruiz PhD', 'Dr. Ruiz, Ana, Jr., PhD'],
      name: 'Ana Ruiz',
      suffixes: ['Jr.', 'PhD'],
      titles: ['Dr'],
      exact: [
        'Dr Ana Ruiz Jr. PhD',
        'Ana Ruiz Jr. PhD',
        'Ana Ruiz Jr.',
        'Dr Ana Jr. Ruiz PhD',
        'Ana Jr. Ruiz',
      ],
    });
    expect(readName('Ana Ruiz, PhD').exact).toContain('Ana Ruiz');
    expect(readName('Ana Ruiz, Jr.').exact).not.toContain('Ana Ruiz');
  });
});

describe('readName — the phrase typed with a comma (#136)', () => {
  it.each([
    ['John F. Smith, Jr', 'John F. Smith Jr'],
    ['William R. Jacobs, Jr.', 'William R. Jacobs Jr.'],
    ['Jacobs, William R., Jr.', 'William R. Jacobs Jr.'],
    ['Jacobs, William R. Jr.', 'William R. Jacobs Jr.'],
    ['Jacobs, Jr., William R.', 'William R. Jacobs Jr.'],
    ['Jennifer Doudna, PhD', 'Jennifer Doudna PhD'],
    ['Doudna, Jennifer, PhD', 'Jennifer Doudna PhD'],
    ['Dr. Jennifer Doudna, PhD', 'Dr Jennifer Doudna PhD'],
    ['Smith, John, MD, PhD', 'John Smith MD PhD'],
    ['John Smith, MD PhD', 'John Smith MD PhD'],
    ['John Smith, M.D./Ph.D.', 'John Smith M.D. Ph.D.'],
    ['Kumar, Sunil, Ph.D.', 'Sunil Kumar Ph.D.'],
    ['Doudna, Dr. Jennifer', 'Dr Jennifer Doudna'],
    ['Prof. Doudna, Jennifer', 'Prof Jennifer Doudna'],
    ['Al Mamun, PhD', 'Al Mamun PhD'],
    ['Al Mamun, Jr', 'Al Mamun Jr'],
    // Titles written together stay together: ORCID indexes `Prof.Dr` as one word.
    ['Kzar, Prof.Dr Mazin', 'Prof.Dr Mazin Kzar'],
    ['Nawrocki, Dr.med. Werner', 'Dr.med Werner Nawrocki'],
    ['Smith, Dr.Prof. John, Jr.', 'Dr.Prof John Smith Jr.'],
    ['Müller, Prof. Dr.med. Hans', 'Prof Dr.med Hans Müller'],
  ])('puts the titles of %j before its name words and the suffixes after them', (input, typed) => {
    const reading = readName(input);
    expect(reading.typed).toBe(typed);
    expect(reading.exact[0]).toBe(typed);
  });

  it.each([
    // Capitals alone after the comma can be the given name (`Md`) or its initials.
    ['Al Mamun, MD', 'MD Al Mamun'],
    ['John Smith, MD', 'MD John Smith'],
    ['Al Mamun, M.D.', 'M.D. Al Mamun'],
    ['Chika Grace, MBA', 'MBA Chika Grace'],
    // Unchanged from 0.4.6: no comma, a comma with nothing left out, or one name word.
    ['Jacobs Jr., William R.', 'William R. Jacobs Jr.'],
    ['John F. Smith Jr', 'John F. Smith Jr'],
    ['Dr. Jennifer Doudna Ph.D.', 'Dr. Jennifer Doudna Ph.D.'],
    ['Doudna, Jennifer', 'Jennifer Doudna'],
    ['Doudna, Jennifer, Anne', 'Doudna, Jennifer, Anne'],
    ['Ruiz, PhD', 'PhD Ruiz'],
    ['Smith, Jr.', 'Jr. Smith'],
    // Name words still split by a comma have no given-family reading to put the affixes around.
    [
      'Ekaterina Loginova Ph. D., associate Professor of Commerce, service and tourism DEPARTMENT, VO.',
      'Ekaterina Loginova Ph. D., associate Professor of Commerce, service and tourism DEPARTMENT, VO.',
    ],
    [
      'FARAH GONUL AYDIN, DVM, MRCVS, CertAqV., Ph. D',
      'FARAH GONUL AYDIN, DVM, MRCVS, CertAqV., Ph. D',
    ],
    ['Müller, Hans, Dr. rer. nat.', 'Müller, Hans, Dr. rer. nat.'],
  ])('reads %j as 0.4.6 did, as %j', (input, typed) => {
    const reading = readName(input);
    expect(reading.typed).toBe(typed);
    expect(reading.exact[0]).toBe(typed);
  });

  it.each([
    // A title typed before the family name: some records hold it there, as 0.4.6 searched it.
    ['Dr. med. Schwarz, Silke', ['Dr med Silke Schwarz', 'Silke Dr. med. Schwarz']],
    ['Prof. Doudna, Jennifer', ['Prof Jennifer Doudna', 'Jennifer Prof. Doudna']],
    ['Dr. Ruiz, Ana, Jr.', ['Dr Ana Ruiz Jr.', 'Dr Ana Jr. Ruiz', 'Dr. Ruiz, Ana, Jr.']],
    ['Dr. Ruiz, Ana Jr.', ['Dr Ana Ruiz Jr.', 'Dr Ana Jr. Ruiz', 'Ana Jr. Dr. Ruiz']],
    [
      'Dr. med. Ruiz, Ana, Jr.',
      ['Dr med Ana Ruiz Jr.', 'Dr med Ana Jr. Ruiz', 'Dr. med. Ruiz, Ana, Jr.'],
    ],
    // A comma-reordered generational suffix may live in given names (#140).
    ['Sanchez, Alfredo Jr.', ['Alfredo Sanchez Jr.', 'Alfredo Jr. Sanchez']],
    ['Sanchez, Alfredo, Jr.', ['Alfredo Sanchez Jr.', 'Alfredo Jr. Sanchez']],
    ['Flores, Rogelio Jr', ['Rogelio Flores Jr', 'Rogelio Jr Flores']],
    ['Reyes, Roberto Jr.', ['Roberto Reyes Jr.', 'Roberto Jr. Reyes']],
    ['Castillo, Constantino III', ['Constantino Castillo III', 'Constantino III Castillo']],
    ['Sanchez, Alfredo Jr., PhD', ['Alfredo Sanchez Jr. PhD', 'Alfredo Jr. Sanchez PhD']],
    ['Ruiz, Ana, PhD, Jr.', ['Ana Ruiz PhD Jr.', 'Ana Jr. Ruiz PhD']],
    ['Ruiz, Ana Jr., III', ['Ana Ruiz Jr. III', 'Ana Jr. III Ruiz']],
    ['Ruiz, Dr. Ana Jr.', ['Dr Ana Ruiz Jr.', 'Dr Ana Jr. Ruiz']],
    ['Kzar, Prof.Dr Mazin, Jr.', ['Prof.Dr Mazin Kzar Jr.', 'Prof.Dr Mazin Jr. Kzar']],
    // Only one phrase where the title follows the comma, or nothing moved.
    ['Doudna, Dr. Jennifer', ['Dr Jennifer Doudna']],
    ['Doudna, Jennifer, PhD', ['Jennifer Doudna PhD']],
    ['Kumar, Sunil, Ph.D.', ['Sunil Kumar Ph.D.']],
    ['John F. Smith, Jr', ['John F. Smith Jr']],
    ['Alfredo Sanchez Jr.', ['Alfredo Sanchez Jr.']],
    ['Smith, John, Anne, Jr.', ['Smith, John, Anne, Jr.']],
    ['Dr. Jennifer Doudna', ['Dr. Jennifer Doudna']],
    ['Al Mamun, MD', ['MD Al Mamun']],
  ])('searches %j in the exact phrases %j', (input, phrases) => {
    expect(readName(input).phrases).toEqual(phrases);
  });

  it.each([
    ['Sanchez, Alfredo Jr.', ['Alfredo Sanchez Jr.', 'Alfredo Jr. Sanchez']],
    ['Sanchez, Alfredo, Jr.', ['Alfredo Sanchez Jr.', 'Alfredo Jr. Sanchez']],
    [
      'Sanchez, Alfredo Jr., PhD',
      [
        'Alfredo Sanchez Jr. PhD',
        'Alfredo Sanchez Jr.',
        'Alfredo Jr. Sanchez PhD',
        'Alfredo Jr. Sanchez',
      ],
    ],
    [
      'Ruiz, Ana, PhD, Jr.',
      ['Ana Ruiz PhD Jr.', 'Ana Ruiz Jr.', 'Ana Jr. Ruiz PhD', 'Ana Jr. Ruiz'],
    ],
    ['Dr. Ruiz, Ana, Jr.', ['Dr Ana Ruiz Jr.', 'Ana Ruiz Jr.', 'Dr Ana Jr. Ruiz', 'Ana Jr. Ruiz']],
    ['Ruiz, Ana Jr., III', ['Ana Ruiz Jr. III', 'Ana Jr. III Ruiz']],
    ['John F. Smith, Jr', ['John F. Smith Jr']],
    ['Kumar, Sunil, Ph.D.', ['Sunil Kumar Ph.D.', 'Sunil Kumar']],
    ['Al Mamun, MD', ['MD Al Mamun', 'Al Mamun MD', 'Al Mamun']],
  ])('grades %j exact against %j (#140)', (input, exact) => {
    expect(readName(input).exact).toEqual(exact);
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
    ['Prof. Dr.', 'Prof. Dr.'],
    ['Prof.(Dr.)', 'Prof.(Dr.)'],
    ['(Dr.)', '(Dr.)'],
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
      phrases: [typed],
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
    ['Karim Rahman, M.D.', 'Md Karim Rahman', 0],
    ['Karim Rahman, M.D.', 'Karim Rahman MD', 1],
    ['Karim Rahman, MD', 'Karim Rahman M.D.', 1],
    ['Chika Grace, M.B.A.', 'Chika Grace MBA', 1],
    ['Chika Grace, MBA', 'Chika Grace M.B.A.', 1],
    ['Thomas Lee, Ed.D.', 'Thomas Lee EdD', 1],
    ['Thomas Lee, EdD', 'Thomas Lee Ed.D.', 1],
    // Each spelling records hold an affix in counts as that affix (#134).
    ['Ana Ruiz, Ph.D.', 'Ana M Ruiz, PhD', 1],
    ['Ana Ruiz PhD', 'Ana M Ruiz Ph. D.', 1],
    ['Professor Ana Ruiz', 'Prof. Ana M Ruiz', 1],
    ['Prof. Ana Ruiz', 'Professor Ana M Ruiz', 1],
    ['Assoc. Prof. Ana Ruiz', 'Associate Professor Ana M Ruiz', 2],
    ['Assistant Professor Ana Ruiz', 'Asst. Prof. Ana M Ruiz', 2],
    ['Dra. Ana Ruiz', 'Dr. Ana M Ruiz', 1],
    ['Priv.-Doz. Dr. Ana Ruiz', 'PD Dr. Ana M Ruiz', 2],
    ['Prof. Dr. Ana Ruiz', 'Prof.Dr. Ana M Ruiz', 2],
    ['Ana Ruiz Jnr', 'Ana M Ruiz Jr.', 1],
    ['Ana Ruiz Sr.', 'Ana M Ruiz Snr', 1],
    ['Ana Ruiz 2nd', 'Ana M Ruiz II', 1],
    ['Ana Ruiz II', 'Ana M Ruiz 2nd', 1],
    ['Ana Ruiz III', 'Ana M Ruiz 3rd', 1],
    ['Ana Ruiz IV', 'Ana M Ruiz 4th', 1],
    ['Ana Ruiz 4th', 'Ana M Ruiz IV', 1],
    ['Ana Ruiz III', 'Ana M Ruiz Jr', 0],
    // A name word is never one of them.
    ['Dr. Ana Ruiz', 'Doctor Ana M Ruiz', 0],
    ['Ana Ruiz Jr.', 'Ana M Ruiz Junior', 0],
    ['Ana Ruiz Sr.', 'Ana M Ruiz Senior', 0],
  ])('%j against a record named %j: %i held', (input, record, expected) => {
    expect(typedAffixesHeld(readName(input), [record])).toBe(expected);
  });

  it('counts a record holding the title in another spelling, and grades it exact (#134)', () => {
    const reading = readName('Professor Rajesh Kumar');
    expect(typedAffixesHeld(reading, ['Prof. Rajesh', 'Kumar'])).toBe(1);
    expect(comparableNames(reading, ['Prof. Rajesh', 'Kumar'])).toContain('Rajesh Kumar');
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
    ['Professor Ana Ruiz', 'Prof. Ana Ruiz', 'Ana Ruiz'],
    ['Assoc. Prof. Ana Ruiz', 'Associate Professor Ana Ruiz', 'Ana Ruiz'],
    ['Dr. Ana Ruiz, Ph.D.', 'Dra. Ana Ruiz, PhD', 'Ana Ruiz'],
    ['Dr. Ana Ruiz', 'Doctor Ana Ruiz', 'Doctor Ana Ruiz'],
    ['Ana Ruiz Jnr', 'Ana Ruiz Jr.', 'Ana Ruiz Jnr'],
    ['Ana Ruiz III', 'Ana Ruiz 3rd', 'Ana Ruiz III'],
    ['Ana Ruiz 2nd', 'Ana Ruiz II', 'Ana Ruiz 2nd'],
    ['Ana Ruiz II', 'Ana Ruiz 2nd', 'Ana Ruiz II'],
    ['Ana Ruiz 4th', 'Ana Ruiz IV', 'Ana Ruiz 4th'],
    ['Ana Ruiz IV', 'Ana Ruiz 4th', 'Ana Ruiz IV'],
    ['Karim Rahman M.D.', 'Karim Rahman MD', 'Karim Rahman'],
    ['Karim Rahman MD', 'Karim Rahman M.D.', 'Karim Rahman'],
    ['Chika Grace M.B.A.', 'Chika Grace MBA', 'Chika Grace'],
    ['Chika Grace MBA', 'Chika Grace M.B.A.', 'Chika Grace'],
    ['Thomas Lee Ed.D.', 'Thomas Lee EdD', 'Thomas Lee'],
    ['Thomas Lee EdD', 'Thomas Lee Ed.D.', 'Thomas Lee'],
    ['Ana Ruiz Jr.', 'Ana Ruiz Jr', 'Ana Ruiz Jr'],
    ['Ana Ruiz III', 'Ana Ruiz Jr', 'Ana Ruiz Jr'],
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

describe('stripLeadingTitles — field-scoped leading title stripping (#153)', () => {
  it.each([
    ['Dr. S. K.', 'S. K.'],
    ['Dr S K', 'S K'],
    ['Prof. S. K', 'S. K'],
    ['PROF. S. K.', 'S. K.'],
    ['Prof. Dr. S. K.', 'S. K.'],
    ['Prof.Dr. S. K.', 'S. K.'],
    ['Dr. med. S. K.', 'S. K.'],
    ['Dr. med. Dr. med. univ. Lotta', 'Lotta'],
    ['PD Dr. S. K.', 'S. K.'],
    ['PD (Dr.) Iris', 'Iris'],
    ['Dr. (Lee) Smith', '(Lee) Smith'],
    ['PD(Dr. Evil) Smith', 'PD(Dr. Evil) Smith'],
    ['PD (Dr. Evil) Smith', 'PD (Dr. Evil) Smith'],
    ['Prof. PD (Dr. Evil) Smith', 'PD (Dr. Evil) Smith'],
    ['PD (Dr. Smith', 'PD (Dr. Smith'],
    ['Priv.-Doz. Dr. S. K.', 'S. K.'],
    ['Dr.-Ing. S. K.', 'S. K.'],
    ['Dr A K Mishra', 'A K Mishra'],
    ['Dr. Hannah K.', 'Hannah K.'],
    ['Mr. S. K.', 'S. K.'],
    ['Dr. Phil. S. K.', 'S. K.'],
    ['Dr. Phil S. K.', 'Phil S. K.'],
    ['  Dr.  S. K. ', 'S. K.'],
    // Parenthesized recognized titles and doctorates (#153).
    ['Prof.(Dr.) Asha Verma', 'Asha Verma'],
    ['Prof (Dr) Avnesh', 'Avnesh'],
    ['Prof. (Dr.) Ram Swaroop', 'Ram Swaroop'],
    ['Prof. (Dr) Sandeep', 'Sandeep'],
    ['PROF(DR)V.K', 'V.K'],
    ['Prof(Dr.) Jyoti', 'Jyoti'],
    ['Prof(Dr) Ritu', 'Ritu'],
    ['Prof.(Dr) Amita', 'Amita'],
    ['Prof (Dr.)Nirmal', 'Nirmal'],
    ['Prof.(Dr.)Abha', 'Abha'],
    ['Prof.(Dr).Abha', 'Abha'],
    ['(Dr.) Asha', 'Asha'],
    ['(Prof.) Asha', 'Asha'],
    ['(Prof. Dr.) Asha', 'Asha'],
    ['Dr. (med.) Hans', 'Hans'],
    ['Dr.(med.) Hans', 'Hans'],
    ['Dr. (rer. nat.) Hans', 'Hans'],
    ['Prof.(Dr.) Hannah K.', 'Hannah K.'],
    // Title-only fields strip to empty so titles never match initials or expose familyNames (#153).
    ['Dr.', ''],
    ['Dr', ''],
    ['Prof.', ''],
    ['Prof. Dr.', ''],
    ['Prof Dr', ''],
    ['Prof.(Dr.)', ''],
    ['(Dr.)', ''],
    ['Dr. med.', ''],
    // Non-title parenthesized text stays unstripped when attached without a separator.
    ['Dr(Smith)', 'Dr(Smith)'],
    ['(Smith) Asha', '(Smith) Asha'],
    // Trailing credentials/suffixes are left alone so given names like MD stay intact.
    ['MD', 'MD'],
    ['Dr. MD', 'MD'],
    ['Ana Ruiz, PhD', 'Ana Ruiz, PhD'],
    // Real given names and cased initials stay out of TITLES (#131).
    ['Ing. S. K.', 'Ing. S. K.'],
    ['Rev. S. K.', 'Rev. S. K.'],
    ['MR S. K.', 'MR S. K.'],
    ['Sir S. K.', 'Sir S. K.'],
    ['Tripathy, Dr. S. K.', 'Tripathy, Dr. S. K.'],
    ['', ''],
  ])('strips leading titles from %j → %j', (input, expected) => {
    expect(stripLeadingTitles(input)).toBe(expected);
  });

  it.each([
    [
      'repeated leading titles',
      (n: number) => `${'Prof. Dr. med. '.repeat(Math.ceil(n / 15))}S. K.`,
      'S. K.',
    ],
    [
      'repeated parenthesized titles',
      (n: number) => `${'Prof.(Dr.) '.repeat(Math.ceil(n / 11))}Asha`,
      'Asha',
    ],
    [
      'adjacent parenthesized titles',
      (n: number) => `${'(Dr.)'.repeat(Math.ceil(n / 5))}Asha`,
      'Asha',
    ],
    ['nested opening parens', (n: number) => `${'('.repeat(n)}Asha`, undefined],
    [
      'unclosed parenthesized title chain',
      (n: number) => `(${'Dr. '.repeat(Math.ceil(n / 4))}`,
      undefined,
    ],
    [
      'parenthesized titles with CRLF breaks',
      (n: number) => `${'Prof.(Dr.)\r\n'.repeat(Math.ceil(n / 12))}Asha`,
      'Asha',
    ],
  ])('runs in linear CPU time on %s', { timeout: 0 }, (_label, build, expected) => {
    for (const size of [5_000, 40_000, 320_000]) {
      const actual = stripLeadingTitles(build(size));
      if (expected !== undefined) expect(actual).toBe(expected);
      else expect(actual.startsWith('(')).toBe(true);
    }
    expectLinearCpu(stripLeadingTitles, build, { microsPerChar: 1 });
  });
});

describe('the spellings records hold a typed suffix, credential, or title in (#134)', () => {
  it.each([
    ['Rajesh Kumar Ph.D.', [['Ph.D.', 'PhD', 'Ph. D.']], []],
    ['Rajesh Kumar PhD', [['PhD', 'Ph.D.', 'Ph. D.']], []],
    ['Rajesh Kumar Ph D', [['Ph D', 'PhD', 'Ph.D.']], []],
    ['Ana Ruiz, PHD', [['PHD', 'Ph.D.', 'Ph. D.']], []],
    ['Ana Ruiz, Pharm. D.', [['Pharm. D.', 'PharmD', 'Pharm.D.']], []],
    ['Ana Ruiz Jr., M.D.', [['Jr.', 'Jnr'], ['M.D.']], []],
    // Bare capitals that are real names in another case are searched only when typed (#139).
    ['Karim Rahman M.D.', [['M.D.']], []],
    ['Karim Rahman M.D', [['M.D']], []],
    ['Chika Grace M.B.A.', [['M.B.A.']], []],
    ['Thomas Lee Ed.D.', [['Ed.D.']], []],
    ['Ana Ruiz 2nd', [['2nd']], []],
    ['Ana Ruiz 4th', [['4th']], []],
    ['Ana Ruiz, M.D., MD', [['M.D.', 'MD']], []],
    ['Ana Ruiz, MS, DrPH', [['MS'], ['DrPH', 'Dr.P.H.']], []],
    ['Ana Ruiz Esq.', [['Esq.']], []],
    ['Ana Ruiz 3rd', [['3rd', 'III']], []],
    ['Ana Ruiz II', [['II', '2nd']], []],
    ['Ana Ruiz IV', [['IV', '4th']], []],
    ['Ana Ruiz IV.', [['IV.', '4th']], []],
    ['Karim Rahman MD', [['MD', 'M.D.']], []],
    ['Chika Grace MBA', [['MBA', 'M.B.A.']], []],
    ['Thomas Lee EdD', [['EdD', 'Ed.D.']], []],
    ['Professor Rajesh Kumar', [], [['Professor', 'Prof']]],
    ['Assistant Ana Ruiz', [], [['Assistant', 'Asst', 'Assist']]],
    ['Dra. Ana Ruiz', [], [['Dra', 'Dr']]],
    [
      'Priv.-Doz. Dr. Ana Ruiz',
      [],
      [
        // Alone, `PD` is initials to ORCID, so it is searched only where typed.
        ['Priv.-Doz', 'Privatdozent', 'Priv.-Doz.Dr'],
        ['Dr', 'Dra', 'Priv.-Doz.Dr'],
      ],
    ],
    // Typed, it is the title (it stands before `Dr.`), and searched with the others of its set.
    [
      'PD Dr. Ana Ruiz',
      [],
      [
        ['PD', 'Priv-Doz', 'Privatdozent', 'PD.Dr'],
        ['Dr', 'Dra', 'PD.Dr'],
      ],
    ],
    // Titles written together are one word to ORCID: `Dr.med.`, `Prof.Dr.`, `Dr.rer.nat.`.
    [
      'Dr. med. Ana Ruiz',
      [],
      [
        ['Dr', 'Dra', 'Dr.med'],
        ['med', 'Dr.med'],
      ],
    ],
    [
      'Dr.med. Ana Ruiz',
      [],
      [
        ['Dr', 'Dra', 'Dr.med'],
        ['med', 'Dr.med'],
      ],
    ],
    [
      'Prof. Dr. Ana Ruiz, PhD',
      [['PhD', 'Ph.D.', 'Ph. D.']],
      [
        ['Prof', 'Professor', 'Prof.Dr'],
        ['Dr', 'Dra', 'Prof.Dr'],
      ],
    ],
    [
      'Dr. rer. nat. Ana Ruiz',
      [],
      [
        ['Dr', 'Dra', 'Dr.rer', 'Dr.rer.nat'],
        ['rer', 'Dr.rer', 'Dr.rer.nat', 'rer.nat'],
        ['nat', 'Dr.rer.nat', 'rer.nat'],
      ],
    ],
    // Each affix once, however often it is typed.
    ['Dr. Dr. Ana Ruiz', [], [['Dr', 'Dra', 'Dr.Dr']]],
    [
      'Dr. Prof. Dr. med. Ana Ruiz',
      [],
      [
        ['Dr', 'Dra', 'Dr.Prof', 'Dr.Prof.Dr', 'Prof.Dr', 'Prof.Dr.med', 'Dr.med'],
        ['Prof', 'Professor', 'Dr.Prof', 'Dr.Prof.Dr', 'Prof.Dr', 'Prof.Dr.med'],
        ['med', 'Prof.Dr.med', 'Dr.med'],
      ],
    ],
    ['Ana Ruiz, PhD, Ph.D.', [['PhD', 'Ph.D.', 'Ph. D.']], []],
    ['Ana Ruiz', [], []],
    ['Ana Ruiz Junior', [], []],
  ])('spells the affixes of %j', (input, suffixes, titles) => {
    expect(affixSpellings(readName(input))).toEqual({ suffixes, titles });
  });

  it.each([
    'Ana Ruiz PhD',
    'Ana Ruiz, Pharm.D.',
    'Ana Ruiz M.D.',
    'Ana Ruiz, MSc',
    'Ana Ruiz, EdD',
    'Ana Ruiz, MPhil',
    'Ana Ruiz, DSc',
    'Ana Ruiz, BSc',
    'Ana Ruiz, DPhil',
    'Ana Ruiz, PsyD',
    'Ana Ruiz, MPH',
    'Ana Ruiz, MBA',
    'Ana Ruiz, MBBS',
    'Ana Ruiz, DDS',
    'Ana Ruiz, DVM',
    'Ana Ruiz, FACP',
    'Ana Ruiz, FACS',
    'Ana Ruiz Jr.',
    'Ana Ruiz Sr.',
    'Ana Ruiz IV',
    'Prof. Ana Ruiz',
    'Assoc. Ana Ruiz',
    'Asst. Ana Ruiz',
    'Dr. Ana Ruiz',
    'Priv.-Doz. Dr. Ana Ruiz',
    'Prof. Dr. med. Ana Ruiz',
    'Dr. rer. nat. Ana Ruiz',
  ])('counts a record holding any spelling of the affixes of %j as holding them', (input) => {
    const reading = readName(input);
    const { suffixes, titles } = affixSpellings(reading);
    expect(suffixes.length + titles.length).toBeGreaterThan(0);
    for (const group of suffixes) {
      for (const spelling of group) {
        expect(typedAffixesHeld(reading, [`Ana M Ruiz ${spelling}`]), spelling).toBe(1);
      }
    }
    for (const [i, group] of titles.entries()) {
      for (const spelling of group) {
        // The other titles stay, since `PD` is a title only before `Dr.`
        const held = titles.map(([title], j) => `${j === i ? spelling : title}.`);
        const record = [...held, 'Ana M Ruiz'].join(' ');
        expect(typedAffixesHeld(reading, [record]), record).toBe(titles.length);
      }
    }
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

  it.each([
    ['titles throughout', (n: number) => `${fill('Dr. ', n)}Ana Ruiz`, 1],
    ['different titles throughout', (n: number) => `${fill('Prof. Dr. med. ', n)}Ana Ruiz`, 3],
    ['titles on their own lines', (n: number) => `${fill('Dr.\n', n)}Ana Ruiz`, 1],
    ['titles on one line ending in a break', (n: number) => `${fill('Dr. ', n)}\nAna Ruiz`, 1],
    ['suffixes throughout', (n: number) => `Ana Ruiz${fill(' Jr. Ph. D.', n)}`, 2],
    ['periods inside a credential', (n: number) => `Ana Ruiz M${'.'.repeat(n)}D`, 1],
    ['spaces inside a split credential', (n: number) => `Ana Ruiz Ph${' '.repeat(n)}D`, 1],
    ['hyphens inside a title', (n: number) => `${fill('Priv.-Doz. ', n)}Dr. Ana Ruiz`, 2],
  ])('spells %s in linear CPU time', { timeout: 0 }, (_label, build, affixes) => {
    const spell = (input: string) => affixSpellings(readName(input));
    for (const size of [5_000, 40_000, 320_000]) {
      const { suffixes, titles } = spell(build(size));
      expect(suffixes.length + titles.length).toBe(affixes);
    }
    expectLinearCpu(spell, build, { microsPerChar: 1 });
  });
});

describe('formatSpacedInitials & splitRunTogetherInitials (#155)', () => {
  it.each([
    ['JA', 'J. A.'],
    ['NJ', 'N. J.'],
    ['  JAD  ', 'J. A. D.'],
    ['ABCD', 'A. B. C. D.'],
    ['ÉA', 'É. A.'],
    ['E\u0301A', 'É. A.'],
    ['ØÅ', 'Ø. Å.'],
  ])('formats run-together Latin initials %j → %j', (input, expected) => {
    expect(formatSpacedInitials(input)).toBe(expected);
  });

  it.each([
    '',
    ' ',
    'J',
    'JABCD',
    'Ja',
    'ja',
    'J. A.',
    'J.A.',
    'J-A',
    'J2',
    '12',
    'АБ', // Cyrillic
    'ΑΒ', // Greek
    'J\u0301A', // non-composing combining mark
    'ǅA', // Latin titlecase ligature (Lt, not Lu)
  ])('returns undefined from formatSpacedInitials for %j', (input) => {
    expect(formatSpacedInitials(input)).toBeUndefined();
  });

  it.each<[string, string, string[], string[]]>([
    ['Doudna JA', 'J. A. Doudna', [], []],
    ['Doudna, JA', 'J. A. Doudna', [], []],
    ['JA Doudna', 'J. A. Doudna', [], []],
    ['Doudna JAD', 'J. A. D. Doudna', [], []],
    ['Doudna JABC', 'J. A. B. C. Doudna', [], []],
    ['Fauci AS', 'A. S. Fauci', [], []],
    ['Relman DA', 'D. A. Relman', [], []],
    ['Mulder NJ', 'N. J. Mulder', [], []],
    ['Wu ZQ', 'Z. Q. Wu', [], []],
    ['He QY', 'Q. Y. He', [], []],
    ['McDonald AB', 'A. B. McDonald', [], []],
    ["O'Brien JK", "J. K. O'Brien", [], []],
    ['García-López MA', 'M. A. García-López', [], []],
    ['De Vries JA', 'J. A. De Vries', [], []],
    ['van der Waals JD', 'J. D. van der Waals', [], []],
    ['MR Smith', 'M. R. Smith', [], []],
    ['MS Smith', 'M. S. Smith', [], []],
    ['Smith DR', 'D. R. Smith', [], []],
    ['Smith Jr., JA', 'J. A. Smith', ['Jr.'], []],
    ['Van Dyke Jr., WJ', 'W. J. Van Dyke', ['Jr.'], []],
    ['Doudna JA, PhD', 'J. A. Doudna', ['PhD'], []],
    ['Dr. Doudna JA', 'J. A. Doudna', [], ['Dr']],
    ['Smith, JA, PhD', 'J. A. Smith', ['PhD'], []],
    ['Étienne E\u0301A', 'É. A. Étienne', [], []],
  ])(
    'splits %j → %j preserving suffixes %j and titles %j',
    (input, expectedName, suffixes, titles) => {
      const split = splitRunTogetherInitials(readName(input));
      expect(split).toBeDefined();
      expect(split).toMatchObject({ name: expectedName, suffixes, titles });
      // Generational suffixes stay required for exact match; credentials/titles do not.
      if (suffixes.includes('Jr.')) {
        expect(split!.exact).not.toContain(expectedName);
        expect(split!.exact).toContain(`${expectedName} Jr.`);
      } else {
        expect(split!.exact).toContain(expectedName);
      }
    },
  );

  it.each([
    // Affixes & Roman numerals (#131 invariants).
    'Karim MD',
    'Ivan IV',
    'Smith II',
    'Smith III',
    'Smith IV',
    'Smith MD',
    'Smith PHD',
    'Smith MBA',
    'Smith JR',
    'Smith SR',
    'Smith, MD',
    'Smith, III',
    'Smith, IV',
    'Smith, PHD',
    'DR Smith',
    'DRA Smith',
    'PROF Smith',
    'ASST Smith',
    'MRS Smith',
    // All-caps names & both-ends caps & middle caps.
    'JEAN DOUDNA',
    'LI WEI',
    'DOUDNA JA',
    'AB van CD',
    'van AB der',
    // Non-Latin / wrong length / already dotted / initials-only / lone lowercase initial.
    'Doudna АБ',
    'Doudna ΑΒ',
    'Doudna J',
    'Doudna JABCD',
    'Doudna J2',
    'Doudna J.A.',
    'J. A. Doudna',
    // Names already carrying a single-letter initial must never split another uppercase token (#155).
    'J. Smith AB',
    'A. B. Smith CD',
    'J.-L. Smith AB',
    'AB J. Smith',
    'Smith J. AB',
    'Smith, J. AB',
    'Smith, AB J.',
    'J. Smith, AB',
    'J. Smith, Jr., AB',
    'John A. Smith AB',
    'a JA',
    'JA a',
    'Suharto',
    'JA',
    'Al Mamun, MD',
  ])('returns undefined from splitRunTogetherInitials for %j', (input) => {
    expect(splitRunTogetherInitials(readName(input))).toBeUndefined();
  });

  it('runs in linear CPU time on long inputs', { timeout: 0 }, () => {
    const buildLongSurname = (n: number) => `A${'b'.repeat(n)} JA`;
    const buildAllCaps = (n: number) => `${'A'.repeat(n)} JA`;
    const buildManyWords = (n: number) => `${'de '.repeat(Math.ceil(n / 3))}JA`;
    const runSplit = (input: string) => splitRunTogetherInitials(readName(input));

    for (const size of [5_000, 40_000, 320_000]) {
      expect(runSplit(buildLongSurname(size))?.name.startsWith('J. A. Ab')).toBe(true);
      expect(runSplit(buildAllCaps(size))).toBeUndefined();
      expect(runSplit(buildManyWords(size))?.name.startsWith('J. A. de ')).toBe(true);
      expect(formatSpacedInitials('A'.repeat(size))).toBeUndefined();
    }
    expectLinearCpu(runSplit, buildLongSurname, { microsPerChar: 1 });
    expectLinearCpu(runSplit, buildAllCaps, { microsPerChar: 1 });
    expectLinearCpu(runSplit, buildManyWords, { microsPerChar: 1 });
    expectLinearCpu(formatSpacedInitials, (n: number) => 'A'.repeat(n), { microsPerChar: 1 });
  });
});
