/**
 * @fileoverview Reads a person's name as a caller types it: which words are the name, and which are
 * a generational suffix (`Jr.`, `III`), a credential (`PhD`), or a title (`Dr.`) that a record
 * mostly leaves out. A word that people on ORCID carry as a name (`Sir`, `Junior`, `Ma`) is always
 * read as one, or is recognized only in the letter case that tells the two apart (`MD`, `Mba`).
 * @module mcp-server/tools/name-reading
 */

import { isSearchableValue, splitNameWords, toNfc } from '@/services/orcid/solr-query.js';

/** Generational suffixes, in any case. They tell two people apart, unlike a credential. */
const GENERATIONS = new Set(['2nd', '3rd', '4th', 'jnr', 'jr', 'snr', 'sr']);

/** Generational suffixes only in capitals: `Ii` and `Iv` are family names. `V` is an initial. */
const NUMERALS = new Set(['II', 'III', 'IV']);

/** Credentials, in any case, without their periods. */
const CREDENTIALS = new Set([
  'bsc',
  'dds',
  'dphil',
  'drph',
  'dsc',
  'dvm',
  'esq',
  'facp',
  'facs',
  'frcp',
  'frcs',
  'mbbs',
  'mph',
  'mphil',
  'msc',
  'pharmd',
  'phd',
  'psyd',
]);

/** Credentials only as written here: `Md` is Mohammed, and `Mba` and `Edd` are family names. */
const CASED_CREDENTIALS = new Set(['EdD', 'MBA', 'MD']);

/** Titles before a name, in any case, without their periods. `Sir` is a given name. */
const TITLES = new Set([
  'assist',
  'assistant',
  'assoc',
  'associate',
  'asst',
  'dr',
  'dr-ing',
  'dra',
  'mrs',
  'priv-doz',
  'privatdozent',
  'prof',
  'professor',
  'univ-prof',
]);

/** Titles that in capitals are initials (`MS Dhoni`). */
const CASED_TITLES = new Set(['mr', 'ms']);

/**
 * What a doctorate is in, as German names give it after the title: `Dr. med.`, `Dr. rer. nat.`.
 * Each word counts as a title when it follows one and has its period, since `Phil` and `Med` are
 * given names.
 */
const DOCTORATES = new Set([
  'agr',
  'biol',
  'dent',
  'habil',
  'hum',
  'iur',
  'jur',
  'med',
  'medic',
  'nat',
  'oec',
  'phil',
  'pol',
  'rer',
  'sc',
  'soc',
  'techn',
  'theol',
  'univ',
  'vet',
]);

/** The `Dr.` that makes a `PD` before it the title (Privatdozent) and not initials. */
const DOCTOR = /dr\b/iy;

/**
 * A title at the start of a name, with what separates it from the next word: a period
 * (`Dr.Hans`), spaces, or both. A comma does not, since the word before it is the family name.
 */
const LEADING_TITLE = /\s*(\p{L}+(?:\.?-\p{L}+)?)(?:(\.)\s*|\s+)(?=\p{L})/uy;

/** The words of a name; a credential whose last letter stands apart (`Ph. D.`) is one word. */
const WORD = /(?:Ph|Pharm)\.?\s+D\.?(?![^\s,;/()])|[^\s,;/()]+/giu;

/** A credential outside {@link CREDENTIALS}, or a given name's initials: `MS`, `RN`, `JA`. */
const CAPITALS = /^\p{Lu}{2,5}$/u;

/** A character that separates a suffix from the words before it. */
const SEPARATOR = /[\s,;/(]/;

/** True when `word`, without its periods, is a title. */
function isTitle(word: string): boolean {
  const title = word.replaceAll('.', '');
  const lower = title.toLowerCase();
  return TITLES.has(lower) || (CASED_TITLES.has(lower) && title !== title.toUpperCase());
}

/**
 * True for a generational suffix. Only a period at its end is dropped, since `J.R.` is two
 * initials.
 */
function isGeneration(word: string): boolean {
  const suffix = word.endsWith('.') ? word.slice(0, -1) : word;
  return NUMERALS.has(suffix) || GENERATIONS.has(suffix.toLowerCase());
}

/** True for a credential, with or without periods, or several joined by a hyphen (`MD-PhD`). */
function isCredential(word: string): boolean {
  return word.split('-').every((part) => {
    const credential = part.replace(/[.\s]/g, '');
    return CASED_CREDENTIALS.has(credential) || CREDENTIALS.has(credential.toLowerCase());
  });
}

/** One comma-separated part of a name: its name words, and the titles and suffixes left out. */
type NamePart = { rest: string; titles: string[]; suffixes: string[] };

/** One comma-separated part of a name without its leading titles and trailing suffixes. */
function dropAffixes(part: string): NamePart {
  const titles: string[] = [];
  let start = 0;
  for (;;) {
    LEADING_TITLE.lastIndex = start;
    const [, title, period] = LEADING_TITLE.exec(part) ?? [];
    if (title === undefined) break;
    DOCTOR.lastIndex = LEADING_TITLE.lastIndex;
    const doctorate = titles.length > 0 && period && DOCTORATES.has(title.toLowerCase());
    if (!isTitle(title) && !(title === 'PD' && DOCTOR.test(part)) && !doctorate) break;
    titles.push(title);
    start = LEADING_TITLE.lastIndex;
  }
  const words = [...part.slice(start).matchAll(WORD)];
  let kept = words.length;
  while (kept > 0) {
    const [word] = words[kept - 1] as RegExpExecArray;
    if (!isGeneration(word) && !isCredential(word)) break;
    kept--;
  }
  const suffixes = words.slice(kept);
  if (!suffixes[0]) return { rest: part.slice(start).trim(), titles, suffixes: [] };
  let end = start + suffixes[0].index;
  while (end > start && SEPARATOR.test(part.charAt(end - 1))) end--;
  return { rest: part.slice(start, end).trim(), titles, suffixes: suffixes.map(([word]) => word) };
}

/**
 * Read a "Family, Given" name — exactly one comma, both sides non-blank — as "Given Family",
 * the order the phrase clause and the name comparison expect (#53). Any other name is trimmed.
 */
function reorderCommaName(name: string): string {
  const parts = name.split(',');
  if (parts.length === 2) {
    const [family, given] = parts.map((part) => part.trim());
    if (family && given) return `${given} ${family}`;
  }
  return name.trim();
}

/**
 * The words of a name ORCID can search. ORCID drops punctuation standing alone, so counting it
 * as a word would read "J. -" as a byline and search a bare `J*` (#110).
 *
 * @param name - A name in given-family order.
 */
export function searchableNameWords(name: string): string[] {
  return splitNameWords(name).filter((word) => isSearchableValue(toNfc(word)));
}

/** A name as typed, and the same name without its suffixes, credentials, and titles. */
export type NameReading = {
  /** Every word typed, a "Family, Given" name in given-family order. */
  typed: string;
  /** The name words alone; the same as `typed` when nothing was left out. */
  name: string;
  /** The suffixes and credentials left out, as typed. */
  suffixes: readonly string[];
  /** The titles left out, as typed, without a period at their end. */
  titles: readonly string[];
  /**
   * The full names that match the input exactly: as typed, with its suffixes after the name, and
   * without its credentials and titles. One without its generational suffix is not among them: that
   * can be another person, the father of a `Jr.`
   */
  exact: readonly string[];
};

/**
 * The comma-separated parts of a name, each split into name words and what was left out. When one
 * holds a credential, a later part of 2 to 5 capitals is a credential as well ("John Smith, MS,
 * PhD"), unless it stands where the given name goes ("Smith, JA, PhD") or the whole name is in
 * capitals. A generational suffix alone does not make it one: capitals beside it are the given
 * initials of a bibliography entry ("Van Dyke Jr., WJ").
 */
function readParts(parts: readonly string[]): NamePart[] {
  const read = parts.map((part, i) => {
    const dropped = dropAffixes(part);
    // The words before the first comma hold the family name, so they are never all left out.
    return i === 0 && !dropped.rest ? { rest: part, titles: [], suffixes: [] } : dropped;
  });
  const family = read[0]?.rest ?? '';
  if (read.every(({ suffixes }) => suffixes.every(isGeneration)) || !/\p{Ll}/u.test(family)) {
    return read;
  }
  let nameParts = searchableNameWords(family).length > 1 ? 1 : 2;
  return read.map((part) => {
    if (!part.rest || nameParts-- > 0 || !CAPITALS.test(part.rest)) return part;
    return { ...part, rest: '', suffixes: [part.rest, ...part.suffixes] };
  });
}

/**
 * Read a name, recognizing suffixes and credentials at the end of it or of its family name, or
 * after a comma, and titles at the start (#131). They are left out only when at least two name words
 * remain, an initial included, so a name that merely ends in one ("Karim MD") keeps every word.
 *
 * @param input - A name as the caller typed it.
 */
export function readName(input: string): NameReading {
  const typed = reorderCommaName(input);
  const unchanged = { typed, name: typed, suffixes: [], titles: [], exact: [typed] };

  const typedParts = input.split(',').map((part) => part.trim());
  const parts = readParts(typedParts);
  if (parts.every(({ rest }, i) => rest === typedParts[i])) return unchanged;
  const name = reorderCommaName(parts.flatMap(({ rest }) => rest || []).join(', '));
  if (searchableNameWords(name).length < 2) return unchanged;

  const suffixes = parts.flatMap((part) => part.suffixes);
  const generations = suffixes.filter(isGeneration);
  return {
    typed,
    name,
    suffixes,
    titles: parts.flatMap((part) => part.titles),
    exact: [typed, [name, ...suffixes].join(' '), [name, ...generations].join(' ')],
  };
}

/** A suffix, credential, or title as two spellings of it compare: `Ph. D.` is `phd`. */
const affixKey = (word: string) => word.replace(/[.\s]/g, '').toLowerCase();

/**
 * A record's name fields read as a typed name is, so a word counts as a suffix, credential, or title
 * only where and as one is written: the `Md` of "Md Karim Rahman" is Mohammed, not a typed `MD`.
 */
const readRecordName = (fields: readonly string[]) =>
  fields.flatMap((field) => readParts(field.split(',').map((part) => part.trim())));

/**
 * How many of the suffixes, credentials, and titles the caller typed a record's name holds. The name
 * is read field by field and whole, since a title can be all a record's given name holds ("Prof.").
 * With a generational suffix typed only that one counts, since it tells two people apart and a
 * shared credential does not.
 *
 * @param fields - The record's given and family names, or its credit name alone.
 */
export function typedAffixesHeld(reading: NameReading, fields: readonly string[]): number {
  const generations = reading.suffixes.filter(isGeneration);
  const affixes = generations.length > 0 ? generations : [...reading.suffixes, ...reading.titles];
  if (affixes.length === 0) return 0;
  const held = new Set(
    readRecordName([...fields, fields.join(' ')]).flatMap(({ titles, suffixes }) =>
      [...titles, ...suffixes].map(affixKey),
    ),
  );
  return new Set(affixes.map(affixKey)).intersection(held).size;
}

/**
 * The forms a record's name is compared in: as the record holds it, and without the credentials and
 * titles the caller typed, read field by field and whole as in {@link typedAffixesHeld}, so a record
 * that holds only some of them compares equal to the name words. Its generational suffix, and any
 * credential or title the caller did not type, stay, except what a doctorate is in, which says no
 * more about the person than its `Dr.` does.
 *
 * @param fields - The record's given and family names, or one other name of its alone.
 */
export function comparableNames(reading: NameReading, fields: readonly string[]): string[] {
  const whole = fields.join(' ');
  const credentials = reading.suffixes.filter((suffix) => !isGeneration(suffix));
  const typed = new Set([...credentials, ...reading.titles].map(affixKey));
  if (typed.size === 0) return [whole];
  const untyped = (words: string[]) => words.filter((word) => !typed.has(affixKey(word)));
  const stripped = (parts: readonly string[]) =>
    readRecordName(parts)
      .flatMap(({ rest, titles, suffixes }) => [
        ...untyped(titles).filter((title) => !DOCTORATES.has(affixKey(title))),
        rest,
        ...untyped(suffixes),
      ])
      .filter(Boolean)
      .join(' ');
  return [whole, stripped(fields), stripped([whole])];
}
