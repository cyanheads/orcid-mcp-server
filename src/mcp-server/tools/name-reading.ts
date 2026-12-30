/**
 * @fileoverview Reads a person's name as a caller types it: which words are the name, and which are
 * a generational suffix (`Jr.`, `III`), a credential (`PhD`), or a title (`Dr.`) that a record
 * mostly leaves out. A word that people on ORCID carry as a name (`Sir`, `Junior`, `Ma`) is always
 * read as one, or is recognized only in the letter case that tells the two apart (`MD`, `Mba`).
 * @module mcp-server/tools/name-reading
 */

import {
  isInitial,
  isSearchableValue,
  splitNameWords,
  toNfc,
} from '@/services/orcid/solr-query.js';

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
const DOCTOR = /\s*\(?\s*dr\b/iy;

/** One title or doctorate word at the cursor, with an optional internal hyphen and trailing period. */
const TITLE_TOKEN = /(\p{L}+(?:\.?-\p{L}+)?)(\.?)/uy;

/** Sticky whitespace scanner used by {@link scanLeadingTitles} for zero-allocation linear scans. */
const SPACES = /\s*/y;

/** Sticky letter check at an index without slicing. */
const LETTER_AT = /\p{L}/uy;

/** The words of a name; a credential whose last letter stands apart (`Ph. D.`) is one word. */
const WORD = /(?:Ph|Pharm)\.?\s+D\.?(?![^\s,;/()])|[^\s,;/()]+/giu;

/** A credential outside {@link CREDENTIALS}, or a given name's initials: `MS`, `RN`, `JA`. */
const CAPITALS = /^\p{Lu}{2,5}$/u;

/** 2 to 4 uppercase Latin letters in NFC: run-together citation initials (`JA`, `NJ`, `JAD`). */
const RUN_TOGETHER_INITIALS = /^(?:(?=\p{Script=Latin})\p{Lu}){2,4}$/u;

/** True when a word holds at least one lowercase letter (separates mixed-case names from ALL CAPS). */
const HAS_LOWERCASE = /\p{Ll}/u;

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

/** The trimmed comma-separated parts of a name. */
const commaParts = (name: string) => name.split(',').map((part) => part.trim());

/**
 * One comma-separated part of a name: its name words, and the titles and suffixes left out.
 * `lead` is its titles as records write them, without a period at the end: those typed together
 * stay joined by their period (`Prof.Dr`, which ORCID indexes as one word), the others are spaced.
 */
type NamePart = { rest: string; titles: string[]; lead: string; suffixes: string[] };

/** Advance past whitespace starting at `at`. */
function skipSpaces(text: string, at: number): number {
  SPACES.lastIndex = at;
  SPACES.exec(text);
  return SPACES.lastIndex;
}

/** True when `text` has a Unicode letter (`\p{L}`) at `at`. */
function isLetterAt(text: string, at: number): boolean {
  if (at >= text.length) return false;
  LETTER_AT.lastIndex = at;
  return LETTER_AT.test(text);
}

/** True when `word` is a recognized title, `PD` before `Dr.`, or a dotted doctorate after a title. */
function isRecognizedTitle(
  part: string,
  word: string,
  dot: string,
  afterWord: number,
  hasPriorTitle: boolean,
): boolean {
  if (isTitle(word)) return true;
  if (word === 'PD') {
    DOCTOR.lastIndex = afterWord;
    return DOCTOR.test(part);
  }
  return hasPriorTitle && dot === '.' && DOCTORATES.has(word.toLowerCase());
}

/**
 * Scan one parenthesized recognized title group (`(Dr.)`, `(Dr)`, `(Prof. Dr.)`, `(med.)`,
 * `(Dr).`) starting at `openAt` (`(`) in `part`. Returns the cursor past any trailing `.` and
 * whitespace plus the titles found, or `undefined` when the group holds any non-title token, is
 * unclosed, or is followed by a non-boundary character (such as `,`).
 */
function scanParenTitleGroup(
  part: string,
  openAt: number,
  hasPriorTitle: boolean,
): { end: number; titles: string[] } | undefined {
  let pos = skipSpaces(part, openAt + 1);
  const groupTitles: string[] = [];
  while (pos < part.length) {
    TITLE_TOKEN.lastIndex = pos;
    const match = TITLE_TOKEN.exec(part);
    if (!match) return;
    const [full, word = '', dot = ''] = match;
    const afterWord = pos + full.length;
    if (!isRecognizedTitle(part, word, dot, afterWord, hasPriorTitle || groupTitles.length > 0)) {
      return;
    }
    const next = skipSpaces(part, afterWord);
    const closed = part.charAt(next) === ')';
    if (!closed && dot !== '.' && next === afterWord) return;
    groupTitles.push(word);
    if (closed) {
      let end = next + 1;
      if (part.charAt(end) === '.') end++;
      end = skipSpaces(part, end);
      if (end < part.length && part.charAt(end) !== '(' && !isLetterAt(part, end)) return;
      return { end, titles: groupTitles };
    }
    pos = next;
  }
  return;
}

/**
 * Advance past leading recognized titles (including parenthesized academic titles such as
 * `Prof.(Dr.)`, `Prof (Dr)`, `PROF(DR)`, `(Dr.)`, and dotted doctorate qualifiers such as
 * `Dr. med.` / `Dr. (med.)`) in `part`, in linear time. When `allowEmptyRest` is false (default,
 * for {@link dropAffixes}), commits only when a non-title letter follows so title-only inputs
 * (`"Dr."`) stay intact; when true (for {@link stripLeadingTitles}), also strips title-only
 * fields to empty so titles never match initials.
 */
function scanLeadingTitles(
  part: string,
  allowEmptyRest = false,
): { start: number; titles: string[]; lead: string } {
  const titles: string[] = [];
  let lead = '';
  let start = 0;
  let pos = skipSpaces(part, 0);
  while (pos < part.length) {
    if (part.charAt(pos) === '(') {
      const group = scanParenTitleGroup(part, pos, titles.length > 0);
      if (!group) break;
      for (const title of group.titles) {
        lead += `${lead ? ' ' : ''}${title}`;
        titles.push(title);
      }
      start = group.end;
      pos = group.end;
      continue;
    }

    TITLE_TOKEN.lastIndex = pos;
    const match = TITLE_TOKEN.exec(part);
    if (!match) break;
    const [full, title = '', dot = ''] = match;
    const afterWord = pos + full.length;
    if (!isRecognizedTitle(part, title, dot, afterWord, titles.length > 0)) break;

    const next = skipSpaces(part, afterWord);
    const hasSeparator = dot === '.' || next > afterWord;
    if (next === part.length) {
      const joined = start > 0 && part.charAt(start - 1) === '.';
      lead += `${lead && (joined ? '.' : ' ')}${title}`;
      titles.push(title);
      start = next;
      pos = next;
      break;
    }
    if (part.charAt(next) === '(') {
      // PD depends on the following doctorate even when whitespace separates them.
      if (!hasSeparator || title === 'PD') {
        const group = scanParenTitleGroup(part, next, true);
        if (!group) break;
        const joined = start > 0 && part.charAt(start - 1) === '.';
        lead += `${lead && (joined ? '.' : ' ')}${title}`;
        titles.push(title);
        for (const groupTitle of group.titles) {
          lead += ` ${groupTitle}`;
          titles.push(groupTitle);
        }
        start = group.end;
        pos = group.end;
        continue;
      }
      const joined = start > 0 && part.charAt(start - 1) === '.';
      lead += `${lead && (joined ? '.' : ' ')}${title}`;
      titles.push(title);
      start = next;
      pos = next;
      continue;
    }
    if (!hasSeparator || !isLetterAt(part, next)) break;
    // The title before this one ended at a period with no space after it (`Prof.Dr`).
    const joined = start > 0 && part.charAt(start - 1) === '.';
    lead += `${lead && (joined ? '.' : ' ')}${title}`;
    titles.push(title);
    start = next;
    pos = next;
  }

  if (titles.length === 0) return { start: 0, titles: [], lead: '' };
  if (!allowEmptyRest && !isLetterAt(part, start)) return { start: 0, titles: [], lead: '' };
  return { start, titles, lead };
}

/**
 * Strip leading recognized titles (including parenthesized titles such as `Prof.(Dr.)`,
 * `Prof (Dr)`, and `(Dr.)`, and any dotted doctorate qualifier following one, such as `Dr. med.`)
 * from one candidate name field so first-initial prefix matching reads the given name rather than
 * a title (#153). Returns `''` for title-only fields (`"Dr."`, `"Prof. Dr."`, `"Prof.(Dr.)"`,
 * `"(Dr.)"`) so titles never match initials or expose `familyNames`, and leaves trailing
 * suffixes/credentials untouched so given names like `"MD"` are preserved.
 *
 * @param field - A single candidate name field (`givenNames`, `creditName`, or an `otherName`).
 */
export function stripLeadingTitles(field: string): string {
  const { start } = scanLeadingTitles(field, true);
  return field.slice(start).trim();
}

/** One comma-separated part of a name without its leading titles and trailing suffixes. */
function dropAffixes(part: string): NamePart {
  const { start, titles, lead } = scanLeadingTitles(part);
  const words = [...part.slice(start).matchAll(WORD)];
  let kept = words.length;
  while (kept > 0) {
    const [word] = words[kept - 1] as RegExpExecArray;
    if (!isGeneration(word) && !isCredential(word)) break;
    kept--;
  }
  const suffixes = words.slice(kept);
  if (!suffixes[0]) return { rest: part.slice(start).trim(), titles, lead, suffixes: [] };
  let end = start + suffixes[0].index;
  while (end > start && SEPARATOR.test(part.charAt(end - 1))) end--;
  return {
    rest: part.slice(start, end).trim(),
    titles,
    lead,
    suffixes: suffixes.map(([word]) => word),
  };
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
  /**
   * Every word typed, in given-family order. With a comma, a "Family, Given" name is reordered, and
   * one holding a suffix, credential, or title is written as records hold it: the titles, the name
   * words, then the suffixes and credentials (#136).
   */
  typed: string;
  /**
   * The phrases the exact stage searches: `typed`, with a comma-reordered generational suffix also
   * after the given name ("Alfredo Jr. Sanchez" for "Sanchez, Alfredo Jr." or "Sanchez, Alfredo,
   * Jr.", #140), and with a title typed before the family name ("Dr. med. Schwarz, Silke") the
   * reordered input as well, since some records hold the title in the family name.
   */
  phrases: readonly string[];
  /** The name words alone; the same as `typed` when nothing was left out. */
  name: string;
  /** The suffixes and credentials left out, as typed. */
  suffixes: readonly string[];
  /** The titles left out, as typed, without a period at their end. */
  titles: readonly string[];
  /**
   * The full names that match the input exactly: as typed, with its suffixes after the name,
   * without its credentials and titles, and (for a comma-reordered generational suffix, #140) with
   * the generational suffix after the given name. One without its generational suffix is not among
   * them: that can be another person, the father of a `Jr.`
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
    return i === 0 && !dropped.rest ? { rest: part, titles: [], lead: '', suffixes: [] } : dropped;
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
 * True when the part after a name's one comma is a single credential in capitals ("Al Mamun, MD"),
 * which can be the given name (`Md`) or its initials, so that name keeps its "Family, Given" reading
 * (`MD Al Mamun`), the one that finds those records.
 */
function givenAsCapitals([, given, ...more]: readonly NamePart[]): boolean {
  const [credential] = given?.suffixes ?? [];
  return (
    more.length === 0 &&
    given?.rest === '' &&
    given.titles.length === 0 &&
    given.suffixes.length === 1 &&
    credential !== undefined &&
    !isGeneration(credential) &&
    /^\p{Lu}+$/u.test(credential.replaceAll('.', ''))
  );
}

/**
 * Read a name, recognizing suffixes and credentials at the end of it or of its family name, or
 * after a comma, and titles at the start (#131). They are left out only when at least two name words
 * remain, an initial included, so a name that merely ends in one ("Karim MD") keeps every word.
 *
 * @param input - A name as the caller typed it.
 */
export function readName(input: string): NameReading {
  const reordered = reorderCommaName(input);
  const unchanged = {
    typed: reordered,
    phrases: [reordered],
    name: reordered,
    suffixes: [],
    titles: [],
    exact: [reordered],
  };

  const typedParts = commaParts(input);
  const parts = readParts(typedParts);
  if (parts.every(({ rest }, i) => rest === typedParts[i])) return unchanged;
  const restParts = parts.flatMap(({ rest }) => rest || []);
  const name = reorderCommaName(restParts.join(', '));
  if (searchableNameWords(name).length < 2) return unchanged;

  const leads = parts.flatMap(({ lead }) => lead || []);
  const suffixes = parts.flatMap((part) => part.suffixes);
  const titles = parts.flatMap((part) => part.titles);
  const generations = suffixes.filter(isGeneration);
  const credentials = suffixes.filter((suffix) => !isGeneration(suffix));
  const capitals = givenAsCapitals(parts);
  // With a comma, the reordered input can put a suffix first or keep a "Family, Given, Jr." order.
  // Name words still split by a comma have no given-family reading, so they stay as typed.
  const typed =
    parts.length === 1 || name.includes(',') || capitals
      ? reordered
      : [...leads, name, ...suffixes].join(' ');
  const [family, given] =
    parts.length > 1 && restParts.length === 2 && generations.length > 0 && !capitals
      ? restParts
      : [];
  // Comma-reordered generational suffixes are also stored in given-names ("Alfredo Jr." / "Sanchez", #140).
  const givenSuffix =
    family && given
      ? [...leads, given, ...generations, family, ...credentials].join(' ')
      : undefined;
  const givenSuffixCore = family && given ? [given, ...generations, family].join(' ') : undefined;
  const phrases = [
    ...new Set([
      typed,
      ...(givenSuffix ? [givenSuffix] : []),
      ...(typed !== reordered && parts[0]?.titles.length ? [reordered] : []),
    ]),
  ];
  const exact = [
    ...new Set([
      typed,
      [name, ...suffixes].join(' '),
      [name, ...generations].join(' '),
      ...(givenSuffix ? [givenSuffix] : []),
      ...(givenSuffixCore ? [givenSuffixCore] : []),
    ]),
  ];
  return { typed, phrases, name, suffixes, titles, exact };
}

/**
 * Format a run-together Latin initials token (2–4 uppercase Latin letters in NFC, e.g. `"NJ"`) as
 * spaced dotted initials (`"N. J."`), or return `undefined` for any other value (#155).
 *
 * @param word - A candidate initials token or `given_name` value.
 */
export function formatSpacedInitials(word: string): string | undefined {
  const trimmed = word.trim();
  // Four NFC uppercase Latin letters decompose to at most 12 code points (base + ≤2 combining marks).
  if (trimmed.length < 2 || trimmed.length > 24) return;
  const nfc = toNfc(trimmed);
  if (nfc.length > 8 || !RUN_TOGETHER_INITIALS.test(nfc)) return;
  return [...nfc].map((letter) => `${letter}.`).join(' ');
}

/**
 * Derive a split-initials {@link NameReading} when `reading.name` has a run-together citation
 * initials word (2–4 uppercase Latin letters in NFC) at exactly one end (`"Doudna JA"` →
 * `"J. A. Doudna"`, `"De Vries JA"` → `"J. A. De Vries"`), at least one other searchable word is
 * a non-initial word holding a lowercase letter (so all-caps names like `"JEAN DOUDNA"` and
 * initials-only forms stay untouched), and the candidate word is not a recognized affix
 * ({@link isGeneration} or {@link isCredential} at either end, or {@link isTitle} at the leading
 * position — protecting `#131` invariants such as `"Karim MD"` and `"Ivan IV"` while keeping
 * `"MR"`/`"MS"` and `readName`-stripped forms like `"Smith Jr., JA"` eligible, #155).
 *
 * Emits split initials first (`I. I. <remaining>`) and preserves `reading.titles` and
 * `reading.suffixes` so relaxed-clause construction and name grading treat every order
 * (`"Doudna JA"`, `"Doudna, JA"`, `"JA Doudna"`) identically.
 *
 * @param reading - The {@link readName} output for the caller's input.
 * @param words - Reuse the resolver's searchable words when it has already split the name.
 * @returns The derived reading with spaced leading initials, or `undefined` when ineligible.
 */
export function splitRunTogetherInitials(
  reading: NameReading,
  words: readonly string[] = searchableNameWords(reading.name),
): (NameReading & { literal: string; initials: string }) | undefined {
  const first = words[0];
  const last = words.at(-1);
  if (words.length < 2 || first === undefined || last === undefined) return;
  const firstSplit = formatSpacedInitials(first);
  const lastSplit = formatSpacedInitials(last);
  const isLeading = firstSplit !== undefined;
  const initials = isLeading ? firstSplit : lastSplit;
  if (initials === undefined || (isLeading && lastSplit !== undefined)) return;

  const candidate = isLeading ? first : last;
  if (isGeneration(candidate) || isCredential(candidate) || (isLeading && isTitle(candidate))) {
    return;
  }

  const remaining = isLeading ? words.slice(1) : words.slice(0, -1);
  if (remaining.some(isInitial)) return;
  if (!remaining.some((word) => !isInitial(word) && HAS_LOWERCASE.test(word))) return;

  const splitName = `${initials} ${remaining.join(' ')}`;
  const generations = reading.suffixes.filter(isGeneration);
  const typed = [...reading.titles, splitName, ...reading.suffixes].join(' ');
  const exact = [
    ...new Set([
      typed,
      [splitName, ...reading.suffixes].join(' '),
      [splitName, ...generations].join(' '),
    ]),
  ];
  return {
    typed,
    phrases: [typed],
    name: splitName,
    literal: candidate,
    initials,
    suffixes: reading.suffixes,
    titles: reading.titles,
    exact,
  };
}

/**
 * The spellings records hold a suffix, credential, or title in, the first one naming the set (#134).
 * ORCID's index holds `PhD`, `Ph.D.`, and `Ph. D.` as three different words, and `Prof` and
 * `Professor` as two, so a record matches only the spelling it holds; a period at the end of a word
 * needs no entry, since `Prof.` and `Prof` index alike. Each one is read by {@link readName} as that
 * affix, so a record matching it is one the candidate sort counts. `Doctor`, `Junior`, and `Senior`
 * are given and family names on ORCID and stay out.
 */
const SPELLINGS: readonly (readonly string[])[] = [
  ['PhD', 'Ph.D.', 'Ph. D.'],
  ['PharmD', 'Pharm.D.', 'Pharm. D.'],
  ['MD', 'M.D.'],
  ['MSc', 'M.Sc.'],
  ['EdD', 'Ed.D.'],
  ['MPhil', 'M.Phil.'],
  ['DSc', 'D.Sc.'],
  ['BSc', 'B.Sc.'],
  ['DPhil', 'D.Phil.'],
  ['DrPH', 'Dr.P.H.'],
  ['PsyD', 'Psy.D.'],
  ['MPH', 'M.P.H.'],
  ['MBA', 'M.B.A.'],
  ['MBBS', 'M.B.B.S.'],
  ['DDS', 'D.D.S.'],
  ['DVM', 'D.V.M.'],
  ['FACP', 'F.A.C.P.'],
  ['FACS', 'F.A.C.S.'],
  ['Prof', 'Professor'],
  ['Assoc', 'Associate'],
  ['Asst', 'Assist', 'Assistant'],
  ['Dr', 'Dra'],
  ['PD', 'Priv-Doz', 'Privatdozent'],
  ['Jr', 'Jnr'],
  ['Sr', 'Snr'],
  ['II', '2nd'],
  ['III', '3rd'],
  ['IV', '4th'],
];

/**
 * Spellings searched only as typed, keyed by {@link indexedAs} so punctuated siblings (`M.D.`,
 * `M.B.A.`, `Ed.D.`) still expand when the capitals form is typed (#139). ORCID's index is
 * case-insensitive, so adding bare `MD`, `MBA`, `EdD`, `II`, or `IV` would rank records holding
 * `Md`, `Mba`, `Edd`, `Ii`, or `Iv`, and `PD` alone ranks initials (`PD Sharma`); {@link readName}
 * reads each only in capitals (or before `Dr.`), so records that truly hold it still count in the
 * sort and grade identically via {@link affixKey}.
 */
const TYPED_ONLY = new Set(['edd', 'ii', 'iv', 'mba', 'md', 'pd']);

/** A suffix, credential, or title without its periods and spaces, in lowercase: `Ph. D.` is `phd`. */
const foldAffix = (word: string) => word.replace(/[.\s]/g, '').toLowerCase();

/** The set in {@link SPELLINGS} each spelling, folded, belongs to. */
const SPELLING_SETS = new Map(
  SPELLINGS.flatMap((set) => set.map((spelling) => [foldAffix(spelling), set] as const)),
);

/**
 * A suffix, credential, or title as any two spellings of it compare: `Ph. D.` and `PhD` are `phd`,
 * `Professor` is `prof`.
 */
function affixKey(word: string): string {
  const folded = foldAffix(word);
  const [first] = SPELLING_SETS.get(folded) ?? [];
  return first ? foldAffix(first) : folded;
}

/** `word` without the periods at its end. */
function withoutEndPeriods(word: string): string {
  let end = word.length;
  while (end > 0 && word.charAt(end - 1) === '.') end--;
  return word.slice(0, end);
}

/**
 * A spelling as ORCID's index holds it, so two that match the same records compare equal: in
 * lowercase, split at spaces and hyphens, each word without the periods at its end (`Ph. D.` and
 * `Ph D` are `ph d`, `Priv.-Doz.` and `Priv-Doz` are `priv doz`).
 */
const indexedAs = (spelling: string) =>
  spelling
    .toLowerCase()
    .split(/[\s-]+/)
    .map(withoutEndPeriods)
    .filter(Boolean)
    .join(' ');

/**
 * The titles typed beside the one at `at`, two or three in a row, written together with a period,
 * as records hold `Dr.med.`, `Prof.Dr.`, and `Dr.rer.nat.`, which ORCID indexes as one word.
 */
function titlesTogether(titles: readonly string[], at: number): string[] {
  const together: string[] = [];
  for (let from = Math.max(0, at - 2); from <= at; from++) {
    for (let to = Math.max(from + 1, at); to <= Math.min(from + 2, titles.length - 1); to++) {
      together.push(titles.slice(from, to + 1).join('.'));
    }
  }
  return together;
}

/**
 * Expand each affix once, preserving the first spelling for each ORCID index term.
 * Repeated titles can have different neighbors, so collect their joined forms at every
 * position but only normalize each distinct spelling once per group.
 */
function spellingGroups(typed: readonly string[], kind: 'title' | 'suffix'): string[][] {
  const groups = new Map<string, Set<string>>();
  for (const [at, affix] of typed.entries()) {
    const key = affixKey(affix);
    let group = groups.get(key);
    if (!group) {
      group = new Set([affix]);
      groups.set(key, group);
      for (const spelling of SPELLING_SETS.get(key) ?? []) {
        if (!TYPED_ONLY.has(indexedAs(spelling))) group.add(spelling);
      }
    } else {
      group.add(affix);
    }
    if (kind === 'title') {
      for (const joined of titlesTogether(typed, at)) group.add(joined);
    }
  }
  return Array.from(groups.values(), (spellings) => {
    const terms = new Map<string, string>();
    for (const spelling of spellings) {
      const indexed = indexedAs(spelling);
      if (!terms.has(indexed)) terms.set(indexed, spelling);
    }
    return [...terms.values()];
  });
}

/**
 * The suffixes and credentials, and the titles, typed in a name, each once, with every spelling a
 * record may hold it in (#134), the typed one first: the others of its set in {@link SPELLINGS}, and
 * for a title typed beside another, the two or three written together (`Dr.med`, `Prof.Dr`).
 */
export function affixSpellings({ suffixes, titles }: NameReading): {
  suffixes: string[][];
  titles: string[][];
} {
  return {
    suffixes: spellingGroups(suffixes, 'suffix'),
    titles: spellingGroups(titles, 'title'),
  };
}

/**
 * A record's name fields read as a typed name is, so a word counts as a suffix, credential, or title
 * only where and as one is written: the `Md` of "Md Karim Rahman" is Mohammed, not a typed `MD`.
 */
const readRecordName = (fields: readonly string[]) =>
  fields.flatMap((field) => readParts(commaParts(field)));

/**
 * How many of the suffixes, credentials, and titles the caller typed a record's name holds, each in
 * any of its spellings (`Prof.` for `Professor`, #134). The name is read field by field and whole,
 * since a title can be all a record's given name holds ("Prof.").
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
 * more about the person than its `Dr.` does. Each counts in any of its spellings (#134), so a
 * generational suffix spelled another way than typed (`3rd` for `III`) reads as typed.
 *
 * @param fields - The record's given and family names, or one other name of its alone.
 */
export function comparableNames(reading: NameReading, fields: readonly string[]): string[] {
  const whole = fields.join(' ');
  const credentials = reading.suffixes.filter((suffix) => !isGeneration(suffix));
  const typed = new Set([...credentials, ...reading.titles].map(affixKey));
  const generations = new Map(
    reading.suffixes.filter(isGeneration).map((suffix) => [affixKey(suffix), suffix]),
  );
  if (typed.size === 0 && generations.size === 0) return [whole];
  const untyped = (words: string[]) => words.filter((word) => !typed.has(affixKey(word)));
  // A generational suffix the record spells another way than typed (`Jnr` for `Jr.`) reads as typed.
  const asTyped = (suffix: string) => {
    const generation = generations.get(affixKey(suffix));
    return generation && foldAffix(generation) !== foldAffix(suffix) ? generation : suffix;
  };
  const stripped = (parts: readonly string[]) =>
    readRecordName(parts)
      .flatMap(({ rest, titles, suffixes }) => [
        ...untyped(titles).filter((title) => !DOCTORATES.has(affixKey(title))),
        rest,
        ...untyped(suffixes).map(asTyped),
      ])
      .filter(Boolean)
      .join(' ');
  return [whole, stripped(fields), stripped([whole])];
}
