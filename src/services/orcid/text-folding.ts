/**
 * @fileoverview Accent-insensitive text folds. `foldForMatching` serves the name and institution
 * matching in `orcid_resolve_researcher`: a record may carry the ASCII rendering of an accented
 * name ("Jose" for "José", "Soren" for "Søren"), so both sides are folded to one comparable form
 * before matching. `foldLatinLetters` gives the unaccented spelling of a search value, for the
 * ORCID fields whose index does not fold. Both fold Latin letters as ORCID's name index does.
 * Mirrors the one-small-file-per-shared-concern pattern of `solr-query.ts`.
 * @module services/orcid/text-folding
 */

/**
 * ORCID's folds for the Latin letters NFKD leaves whole, keyed by the folded form: all 346 such
 * entries of the `mapping-FoldToASCII.txt` its name index applies
 * (https://github.com/ORCID/ORCID-Source/blob/main/solr-config/cores/profile/conf/mapping-FoldToASCII.txt).
 * Every other Latin letter in that table folds the way NFKD with its marks stripped folds it.
 * The table maps case as written there, including its few mixed-case entries (`ǥ` → `G`).
 */
const LATIN_LETTER_FOLDS = {
  A: 'ƏȺᴀ',
  a: 'ɐəɚᶏᶕⱥⱯ',
  AA: 'Ꜳ',
  aa: 'ꜳ',
  AE: 'Æᴁ',
  ae: 'æᴂ',
  AO: 'Ꜵ',
  ao: 'ꜵ',
  AU: 'Ꜷ',
  au: 'ꜷ',
  AV: 'ꜸꜺ',
  av: 'ꜹꜻ',
  AY: 'Ꜽ',
  ay: 'ꜽ',
  B: 'ƁƂɃʙᴃ',
  b: 'ƀƃɓᵬᶀ',
  C: 'ƇȻʗᴄ',
  c: 'ƈȼɕↄꜾꜿ',
  D: 'ÐĐƉƊƋᴅᴆꝹ',
  d: 'ðđƌȡɖɗᵭᶁᶑꝺ',
  db: 'ȸ',
  dz: 'ʣʥ',
  E: 'ƎƐɆᴇⱻ',
  e: 'ǝɇɘɛɜɝɞʚᴈᶒᶓᶔⱸ',
  F: 'ƑꜰꝻꟻ',
  f: 'ƒᵮᶂꝼ',
  G: 'ƓǤǥɢʛꝽꝾ',
  g: 'ɠɡᵷᵹᶃꝿ',
  H: 'ĦʜⱧⱵ',
  h: 'ħɥɦʮʯⱨⱶ',
  HV: 'Ƕ',
  hv: 'ƕ',
  I: 'ƖƗɪᵻꟾ',
  i: 'ıɨᴉᵼᶖ',
  J: 'Ɉᴊ',
  j: 'ȷɉɟʄʝ',
  K: 'ƘᴋⱩꝀꝂꝄ',
  k: 'ƙʞᶄⱪꝁꝃꝅ',
  L: 'ŁȽʟᴌⱠⱢꝆꝈꞀ',
  l: 'łƚȴɫɬɭᶅⱡꝇꝉꞁ',
  LL: 'Ỻ',
  ll: 'ỻ',
  ls: 'ʪ',
  lz: 'ʫ',
  M: 'ƜᴍⱮꟽꟿ',
  m: 'ɯɰɱᵯᶆ',
  N: 'ŊƝȠɴᴎ',
  n: 'ŋƞȵɲɳᵰᶇ',
  O: 'ØƆƟᴏᴐꝊꝌ',
  o: 'øɔɵᴖᴗᶗⱺꝋꝍ',
  OE: 'Œɶ',
  oe: 'œᴔ',
  OO: 'Ꝏ',
  oo: 'ꝏ',
  OU: 'Ȣᴕ',
  ou: 'ȣ',
  P: 'ƤᴘⱣꝐꝒꝔ',
  p: 'ƥᵱᵽᶈꝑꝓꝕꟼ',
  Q: 'ɊꝖꝘ',
  q: 'ĸɋʠꝗꝙ',
  qp: 'ȹ',
  R: 'ɌʀʁᴙᴚⱤꝚꞂ',
  r: 'ɍɼɽɾɿᵲᵳᶉꝛꞃ',
  S: 'ꜱꞅ',
  s: 'ȿʂᵴᶊẜẝꞄ',
  SS: 'ẞ',
  ss: 'ß',
  T: 'ŦƬƮȾᴛꞆ',
  t: 'ŧƫƭȶʇʈᵵⱦ',
  tc: 'ʨ',
  TH: 'ÞꝦ',
  th: 'þᵺꝧ',
  ts: 'ʦ',
  TZ: 'Ꜩ',
  tz: 'ꜩ',
  U: 'Ʉᴜᵾ',
  u: 'ʉᶙ',
  ue: 'ᵫ',
  V: 'ƲɅᴠỼꝞꝨ',
  v: 'ʋʌᶌⱱⱴꝟ',
  VY: 'Ꝡ',
  vy: 'ꝡ',
  W: 'ǷᴡⱲ',
  w: 'ƿʍⱳ',
  x: 'ᶍ',
  Y: 'ƳɎʏỾ',
  y: 'ƴɏʎỿ',
  Z: 'ƵȜȤᴢⱫꝢ',
  z: 'ƶȝȥɀʐʑᵶᶎⱬꝣ',
} as const;

/** {@link LATIN_LETTER_FOLDS} inverted: each letter to its folded form. */
const LATIN_LETTER_FOLD = new Map(
  Object.entries(LATIN_LETTER_FOLDS).flatMap(([folded, letters]) =>
    [...letters].map((letter) => [letter, folded] as const),
  ),
);

/** Every combining mark. */
const MARKS = /\p{M}/gu;

/** Everything that is not a letter, a digit, or whitespace, in any script. */
const NON_WORD_CHARS = /[^\p{L}\p{N}\s]/gu;

/** Every dash punctuation character: hyphen-minus, hyphen, en dash, em dash, and the rest. */
const DASHES = /\p{Pd}/gu;

/** A Latin-script letter. */
const LATIN_LETTER = /^(?=\p{L})\p{Script=Latin}$/u;

/** One combining mark. */
const MARK = /^\p{M}$/u;

/** Each letter of `value` that {@link LATIN_LETTER_FOLDS} lists replaced by its folded form. */
function applyLetterTable(value: string): string {
  let folded = '';
  for (const char of value) folded += LATIN_LETTER_FOLD.get(char) ?? char;
  return folded;
}

/**
 * Fold `value` for accent-insensitive comparison: lowercase, drop combining marks, NFKD-normalize
 * and drop the marks that separates out, fold the Latin letters NFKD leaves whole as ORCID's
 * table does ({@link LATIN_LETTER_FOLDS}), then keep only lowercase letters, digits, and
 * whitespace. "José" and "Jose" fold identically, as do "Søren" and "Soren", while non-Latin
 * letters (CJK, Hangul, Cyrillic, Greek) survive rather than being deleted. No transliteration
 * between scripts, and `ü` folds to `u`, never `ue`.
 *
 * @param value - A name or institution name.
 * @returns The folded string; whitespace-only when `value` has no letters or digits.
 */
export function foldForMatching(value: string): string {
  return applyLetterTable(
    value.toLowerCase().replace(MARKS, '').normalize('NFKD').replace(MARKS, ''),
  )
    .toLowerCase()
    .replace(NON_WORD_CHARS, '');
}

/**
 * {@link foldForMatching} with every dash read as a space, so a hyphenated name folds to its
 * spaced spelling ("Jean-Pierre" → "jean pierre") where {@link foldForMatching} joins it
 * ("jeanpierre"). A name is written both ways, so name matching compares both folds.
 *
 * @param value - A personal name.
 */
export function foldNameForMatching(value: string): string {
  return foldForMatching(value.replace(DASHES, ' '));
}

/** One Latin letter folded: through the table, else NFKD with its marks dropped, then the table. */
function foldLatinLetter(letter: string): string {
  return (
    LATIN_LETTER_FOLD.get(letter) ?? applyLetterTable(letter.normalize('NFKD').replace(MARKS, ''))
  );
}

/**
 * Fold the Latin letters of `value` as ORCID's name index folds them, keeping everything else as
 * typed: each Latin letter loses its accents and the combining marks after it, and the letters
 * NFKD leaves whole fold through {@link LATIN_LETTER_FOLDS} ("Łódź" → "Lodz", "Straße" →
 * "Strasse"). Letter case, digits, punctuation (apostrophes included), whitespace, and every
 * other script stay as they are, so "King’s" and "Московский" come back unchanged. Gives the
 * unaccented spelling of a value for a search field whose index does not fold.
 *
 * @param value - A name, institution, or keyword as the caller typed it.
 */
export function foldLatinLetters(value: string): string {
  let folded = '';
  let afterLatin = false;
  for (const char of value) {
    if (afterLatin && MARK.test(char)) continue;
    afterLatin = LATIN_LETTER.test(char);
    folded += afterLatin ? foldLatinLetter(char) : char;
  }
  return folded;
}
