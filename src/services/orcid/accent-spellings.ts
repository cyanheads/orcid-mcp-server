/**
 * @fileoverview The spellings a record may hold a value in that the value itself does not give:
 * accents the caller left out, accents stored as separate combining marks, joined letters
 * (`ß`, `ﬁ`), and, for organization names and keywords, character references. ORCID's text fields
 * match only the spelling a record was written in, so these are searched beside the spellings
 * `phraseSpellings` writes out.
 * @module services/orcid/accent-spellings
 */

import {
  APOSTROPHES,
  escapeSolrValue,
  indexedParts,
  personalNameExtras,
  phraseSpellings,
  toNfc,
} from './solr-query.js';
import { foldLatinLetters } from './text-folding.js';

/**
 * Every lowercase Latin letter ORCID's name, organization, and keyword fields hold that
 * {@link foldLatinLetters} folds to ASCII, read from its index. Small capitals, superscripts, and
 * fullwidth letters are left out: the few records that hold them write whole words in them, which
 * no accent explains.
 */
const STORED_LETTERS =
  'ªºßàáâãäåæçèéêëìíîïðñòóôõöøùúûüýþÿāăąćĉċčďđēĕėęěĝğġģĥħĩīĭįıĳĵķĸĺļľłńņňŋōŏőœŕŗřśŝşšţťŧũūŭůűųŵŷźżžƒƙƚơƫưƶǎǐǒǔǖǜǝǧǫǵǿȃȋșțȧȩȯȶɇɐɓɔɖɗəɛɝɡɦɨɱɲɳɽɾʂʇʈʉʋʌʐʝḇḉḋḍḏḓḗḙḣḥḧḫḱḵḷḽḿṁṃṅṇṋṓṕṗṛṡṣṧṩṭṯṱṳṵṷṹṽẏẓẗạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ';

/** Two or three letters a record may join in one character, with every way it writes them so. */
const JOINED_LETTERS: ReadonlyMap<string, string> = new Map([
  ['ffi', 'fﬁ|ﬀi|ﬃ'],
  ['ss', 'ß'],
  ['ae', 'æ'],
  ['oe', 'œ'],
  ['th', 'þ'],
  ['ij', 'ĳ'],
  ['ff', 'ﬀ'],
  ['fi', 'ﬁ'],
  ['fl', 'ﬂ'],
]);

/**
 * Accented Greek letters and the Cyrillic `ё`, by the plain letter writers also use for each, as
 * {@link foldLatinLetters} covers Latin only. `й` and `ї` are letters of their own. A Greek word in
 * capitals, the usual unaccented writing, is indexed with `σ` where the same word ends in `ς`.
 */
const OTHER_SCRIPT_ACCENTS: ReadonlyMap<string, string> = new Map([
  ['е', 'ё'],
  ['α', 'ά'],
  ['ε', 'έ'],
  ['η', 'ή'],
  ['ι', 'ίϊΐ'],
  ['ο', 'ό'],
  ['υ', 'ύϋΰ'],
  ['ω', 'ώ'],
  ['σ', 'ς'],
]);

/** The plain letter for each accented one in {@link OTHER_SCRIPT_ACCENTS}. */
const OTHER_SCRIPT_PLAIN: ReadonlyMap<string, string> = new Map(
  [...OTHER_SCRIPT_ACCENTS].flatMap(([plain, accented]) =>
    [...accented].map((letter) => [letter, plain] as const),
  ),
);

/**
 * The letters after which records store a combining mark: the Latin ones that carry an accent
 * most often, the dotted `i̇` of Turkish above all, and the Cyrillic vowels, for stress marks. The
 * other letters hold one in a handful of records between them.
 */
const MARKED_LETTERS = new Set('aceginosuyzаеиоуыэюяіїє');

/** Any number of combining marks, as a regular expression. */
const MARKS = '[\u0300-\u036F]*';

/** One combining mark of the block records use, at the start of a string. */
const COMBINING_MARK = /^[\u0300-\u036F]/;

/** A letter that can take an accent here: any Latin or Greek one, or a Cyrillic vowel. */
const ACCENTABLE = /[\p{Script=Latin}\p{Script=Greek}аеиоуыэюяіїєйё]/iu;

/** A lowercase ASCII letter. */
const PLAIN_LETTER = /^[a-z]$/;

/**
 * The regular expression for each plain letter: a class of the letter and every stored letter that
 * folds to it, then {@link MARKS} when records put a mark after it. Neighboring letters are
 * written as one range when nothing between them is another letter's lowercase form; the index is
 * lowercase, so an uppercase letter inside a range matches nothing.
 */
const PLAIN_LETTER_PATTERNS: ReadonlyMap<string, string> = new Map(
  [...'abcdefghijklmnopqrstuvwxyz'].map((letter) => {
    const belongs = (code: number) => {
      const char = String.fromCodePoint(code);
      return char.toLowerCase() !== char || foldLatinLetters(char) === letter;
    };
    const ranges: [number, number][] = [];
    for (const stored of STORED_LETTERS) {
      if (foldLatinLetters(stored) !== letter) continue;
      const code = stored.codePointAt(0) as number;
      const last = ranges.at(-1);
      let next = last ? last[1] + 1 : code;
      while (next < code && belongs(next)) next++;
      if (last && next === code) last[1] = code;
      else ranges.push([code, code]);
    }
    const forms = ranges.map(([from, to]) =>
      String.fromCodePoint(from, ...(to - from > 1 ? [0x2d] : []), ...(to > from ? [to] : [])),
    );
    const pattern = forms.length > 0 ? `[${letter}${forms.join('')}]` : letter;
    return [letter, MARKED_LETTERS.has(letter) ? pattern + MARKS : pattern];
  }),
);

/**
 * The regular expression for a letter typed with an accent: the letter as typed, the same letter
 * with any of its accents as separate marks, and its plain form, but no other accent.
 */
function accentedLetterPattern(letter: string): string {
  const [base = '', ...marks] = letter.normalize('NFD');
  const composedLetter = letter.normalize('NFC');
  const forms = new Set([composedLetter]);
  // A letter has at most two accents; a longer run of marks is matched as typed.
  if (marks.length <= 2 && marks.every((mark) => COMBINING_MARK.test(mark))) {
    for (let composed = marks.length - 1; composed >= 0; composed--) {
      const start = (base + marks.slice(0, composed).join('')).normalize('NFC');
      forms.add(start + marks.slice(composed).join(''));
    }
  }
  forms.add(OTHER_SCRIPT_PLAIN.get(composedLetter) ?? foldLatinLetters(letter).toLowerCase());
  return forms.size > 1 ? `(${[...forms].join('|')})` : letter;
}

/**
 * The regular expression for one indexed part, matching each spelling of it ORCID may hold. A part
 * holds only letters, marks, digits, `_`, and the punctuation that joins them
 * ({@link indexedParts}), so a period is the one character to escape and nothing a caller types
 * can end the expression.
 */
function partPattern(part: string): string {
  // Lowercased one character at a time, as the index is: a final sigma stays `σ`.
  const chars = [...part].flatMap((char) => [...char.toLowerCase()]);
  let pattern = '';
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i] as string;
    let end = i + 1;
    while (COMBINING_MARK.test(chars[end] ?? '')) end++;
    if (end > i + 1) {
      pattern += accentedLetterPattern(chars.slice(i, end).join(''));
      i = end - 1;
    } else if (PLAIN_LETTER.test(char)) {
      const plain = (letter: string) => PLAIN_LETTER_PATTERNS.get(letter) as string;
      const joined = [3, 2]
        .map((length) => chars.slice(i, i + length).join(''))
        .find((run) => JOINED_LETTERS.has(run));
      // A mark after the run belongs to its last letter, which is then typed with an accent.
      if (joined && !COMBINING_MARK.test(chars[i + joined.length] ?? '')) {
        pattern += `(${[...joined].map(plain).join('')}|${JOINED_LETTERS.get(joined)})`;
        i += joined.length - 1;
      } else {
        pattern += plain(char);
      }
    } else if (char === '.') {
      pattern += '[.]';
    } else if (char === "'" || char === '’') {
      pattern += "['’]";
    } else if (OTHER_SCRIPT_ACCENTS.has(char) || MARKED_LETTERS.has(char)) {
      const accents = OTHER_SCRIPT_ACCENTS.get(char);
      pattern += (accents ? `[${char}${accents}]` : char) + (MARKED_LETTERS.has(char) ? MARKS : '');
    } else {
      pattern += accentedLetterPattern(char);
    }
  }
  return pattern;
}

/**
 * True when {@link accentClause} has spellings to add for `value`: it holds a letter that takes an
 * accent and no character, such as an emoji, that only a plain phrase can match.
 *
 * @param value - A structured value as the caller supplied it.
 */
export function takesAccents(value: string): boolean {
  return ACCENTABLE.test(value) && indexedParts(toNfc(value)).complete;
}

/**
 * The clause matching `value` in `field` in every accented spelling a record may hold: an
 * unaccented letter matches the letter with any accent, an accented one itself or its plain form,
 * and either apostrophe both. One word is a regular-expression term (`family-name:/m[uù-ü…]ller/`);
 * several are a phrase of them, adjacent and in order, which only the embedded
 * `_query_:"{!complexphrase …}"` form can express.
 *
 * **Place the clause after every plain phrase with a slop.** ORCID's parser ignores the `~2` of
 * any phrase that follows an embedded `_query_` clause, anywhere in the query.
 *
 * @param field - The ORCID field the value is searched in.
 * @param value - A structured value as the caller supplied it.
 * @param slop - Extra words the phrase may hold. With 2 or more, two words also match in the other
 *   order, as a plain phrase with that slop does; three or more keep the order typed.
 * @returns `undefined` when the value has no spelling to add ({@link takesAccents}).
 */
export function accentClause(field: string, value: string, slop = 0): string | undefined {
  if (!takesAccents(value)) return;
  const patterns = indexedParts(toNfc(value)).parts.map(partPattern);
  if (patterns.length === 1) return `${field}:/${patterns[0]}/`;
  const phrase = (words: string[], extra: number) =>
    `_query_:"{!complexphrase inOrder=true}${field}:\\"${words.map((word) => `/${word}/`).join(' ')}\\"${extra > 0 ? `~${extra}` : ''}"`;
  const typedOrder = phrase(patterns, slop);
  // A plain phrase spends two of its slop on swapping two words.
  return slop >= 2 && patterns.length === 2
    ? `(${typedOrder} OR ${phrase(patterns.toReversed(), slop - 2)})`
    : typedOrder;
}

/**
 * The single-term prefix regular expression matching `prefix` at the start of any indexed word in
 * `field`, in every accented spelling a record may hold (#154): an unaccented letter matches the
 * letter with any accent (`given-names:/[eè-ë…].*\/`), and an accented letter matches itself
 * (composed or decomposed) or its plain form (`given-names:/(é|e\u0301|e).*\/`). Returns
 * `undefined` when `prefix` is not one indexed part or adds no accented spelling over a plain
 * wildcard (such as `X`, which has no accented form in {@link STORED_LETTERS}, or a non-Latin
 * character).
 *
 * @param field - The ORCID field the prefix is searched in.
 * @param prefix - A single-word prefix such as a byline initial.
 */
export function accentPrefixClause(field: string, prefix: string): string | undefined {
  if (!takesAccents(prefix)) return;
  const { parts } = indexedParts(toNfc(prefix));
  const [part] = parts;
  if (parts.length !== 1 || part === undefined) return;
  let pattern = partPattern(part);
  // `.*` already matches any trailing combining marks after the prefix.
  if (pattern.endsWith(MARKS)) pattern = pattern.slice(0, -MARKS.length);
  if (pattern === part.toLowerCase()) return;
  return `${field}:/${pattern}.*/`;
}

/**
 * The clause matching `value` in `field` in every spelling a record may hold: the accented ones
 * ({@link accentClause}), or the spellings the value gives when it has no letter to accent, plus
 * plain personal-name spellings `accentClause` does not cover (`&apos;`, hyphen-joined) when
 * `personalName` is true, and character-reference phrases ({@link referencePhrases}) for
 * organization names and keywords when `references` is true.
 *
 * @param field - The ORCID field the value is searched in.
 * @param value - A structured value as the caller supplied it.
 * @param options.references - Whether the field holds HTML character references (`&amp;`, etc.).
 * @param options.personalName - Whether the field is a personal name (`&apos;`, hyphen-joined).
 * @param options.slop - Extra words the phrase may hold, as in {@link accentClause}.
 */
export function everySpellingClause(
  field: string,
  value: string,
  {
    references = false,
    personalName = false,
    slop = 0,
  }: { references?: boolean; personalName?: boolean; slop?: number } = {},
): string {
  const suffix = slop > 0 ? `~${slop}` : '';
  const accented = accentClause(field, value, slop);
  const text = accented ?? `${field}:${phraseSpellings(value, suffix, 'all', { personalName })}`;
  const extras: string[] = [];
  if (accented && personalName) {
    const extra = personalNameExtras(value, suffix);
    if (extra) extras.push(`${field}:${extra}`);
  }
  if (references) {
    const encoded = referencePhrases(value);
    if (encoded) extras.push(`${field}:${encoded}`);
  }
  if (extras.length === 0) return text;
  // Plain phrases with a slop must precede `_query_`, because ORCID drops `~N` after one.
  return slop > 0 ? `(${[...extras, text].join(' OR ')})` : `(${[text, ...extras].join(' OR ')})`;
}

/** A letter outside ASCII. */
const NON_ASCII_LETTER = /(?![A-Za-z])\p{L}/gu;

/**
 * The quoted phrases for an organization name or keyword as a record holds it with character
 * references, ORed in one group: `&`, `'`, and `"` as `&amp;`, `&#39;`, and `&quot;` with the
 * letters as typed, and the same with each letter outside ASCII as four uppercase hex digits
 * (`&#x00F3;`).
 *
 * @param value - An organization name or keyword as the caller supplied it.
 * @returns `undefined` when the value has nothing to encode.
 */
export function referencePhrases(value: string): string | undefined {
  const typed = toNfc(value);
  const escaped = typed
    .replaceAll('&', '&amp;')
    .replace(APOSTROPHES, '&#39;')
    .replaceAll('"', '&quot;');
  const hex = escaped.replace(
    NON_ASCII_LETTER,
    (letter) =>
      `&#x${(letter.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')};`,
  );
  const forms = new Set([escaped, hex]);
  forms.delete(typed);
  if (forms.size === 0) return;
  return `(${[...forms].map((form) => `"${escapeSolrValue(form)}"`).join(' OR ')})`;
}
