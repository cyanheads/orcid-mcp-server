/**
 * @fileoverview Shared Solr/Lucene query-value preparation for ORCID search clauses.
 * Both query builders (search-researchers, resolve-researcher) interpolate structured
 * values (names, affiliations, DOIs, PMIDs, ROR IDs, ISSNs, grant numbers) into Solr field
 * clauses. Unescaped reserved characters break phrase scoping or produce a malformed
 * upstream request (ORCID 500), and an identifier in a form ORCID does not index matches
 * nothing: ROR IDs are indexed only as `https://ror.org/<lowercase>`, while DOIs and PMIDs are
 * indexed as each record deposited them — so a DOI is decoded and stripped of trailing `.`/`,`
 * first and its clause matches every letter case, URL/label form, escaped spelling of its
 * punctuation (`%3C`, `&lt;`), and trailing `.`/`,`, and a PMID's clause matches bare digits
 * alongside stored labels, PubMed URLs, spaces, and trailing `.`/`/`.
 * Both builders also read byline initials out of name values ("J. Doudna"), and spell a value
 * out in the forms ORCID's unfolded text fields hold it in (as typed, unaccented, with either
 * apostrophe); `accent-spellings.ts` adds the ones a value does not give. This is the single place
 * that handles the rest, mirroring the one-small-file-per-shared-concern pattern of `orcid-id.ts`.
 * @module services/orcid/solr-query
 */

import { decodeEntities } from '@/services/orcid/markup-text.js';
import { foldLatinLetters } from '@/services/orcid/text-folding.js';

/**
 * Reserved characters in the Lucene classic query parser that ORCID's Solr backend uses.
 * Matches Lucene's own `QueryParser.escape()` set: escaping any of these makes it a
 * literal, and — verified against the live ORCID API — escaping one that is already
 * literal inside a phrase quote is a no-op (identical result count and status).
 */
const SOLR_RESERVED_CHARS = '\\+-!(){}[]^"~*?:|&/';

/** Backslash-escape each {@link SOLR_RESERVED_CHARS} character of `value`. */
function escapeReserved(value: string): string {
  let escaped = '';
  for (const char of value) {
    if (SOLR_RESERVED_CHARS.includes(char)) escaped += '\\';
    escaped += char;
  }
  return escaped;
}

/**
 * NFC-normalize `value` then backslash-escape every Lucene/Solr reserved character in it, so it
 * is treated as a literal inside a field clause. Whitespace is not reserved, so callers also
 * phrase-quote the escaped value to keep it one clause. Applied uniformly to every structured
 * value before interpolation; raw `query` passthrough input is deliberately NOT escaped.
 *
 * @param value - The raw structured value to interpolate into a Solr clause.
 * @returns The value in {@link toNfc} form with each reserved character prefixed by a backslash.
 */
export function escapeSolrValue(value: string): string {
  return escapeReserved(toNfc(value));
}

/** Thirty combining marks with another mark after them. */
const LONG_MARK_RUN = /\p{M}{30}(?=\p{M})/gu;

/**
 * NFC-normalize a caller value, the form ORCID's index holds: a letter typed as a base letter and
 * a combining mark (`a` + U+0303) becomes the one composed letter (`ã`), which ORCID matches where
 * the decomposed form matches nothing, even in `given-and-family-names`. A run of more than 30
 * combining marks is first cut after every 30th by U+034F COMBINING GRAPHEME JOINER, as Unicode's
 * Stream-Safe Text Format does (UAX #15).
 * {@link isSearchableValue} checks this form, the one the clause carries.
 *
 * @param value - A structured value as the caller supplied it.
 */
export function toNfc(value: string): string {
  return value.replace(LONG_MARK_RUN, '$&\u034F').normalize('NFC');
}

/** Both apostrophes a record writes a name, institution, or keyword with. */
export const APOSTROPHES = /['’]/g;

/** Non-global apostrophe test so callers never depend on `lastIndex`. */
const HAS_APOSTROPHE = /['’]/;

/** Unicode dash punctuation (`\p{Pd}`) inside a personal name that may also be stored joined (#144). */
const UNICODE_DASH = /\p{Pd}/u;

/**
 * Which spellings a clause spells out: every one the value gives ({@link phraseSpellings}), or only
 * the value as typed, the shorter form a search sends when every spelling would make the request
 * longer than ORCID accepts (#117).
 */
export type Spelling = 'all' | 'typed';

/** Lucene boosts applied when a hyphen-joined personal-name spelling is added (#144). */
export type JoinedWeights = { typed?: string; joined?: string };

/** Options for {@link phraseSpellings}. */
export type PhraseSpellingOptions = {
  /**
   * Expand personal-name spellings: `&apos;` for records stored with XML-escaped apostrophes
   * (#145) and the hyphen-joined spelling for non-initial hyphenated words (#144).
   */
  personalName?: boolean;
  /**
   * Boosts for typed-hyphenation vs hyphen-joined phrases so typed records rank ahead of
   * joined-only ones. Applied only when a joined spelling is added.
   */
  joinedWeights?: JoinedWeights;
};

/**
 * Join Unicode dashes (`\p{Pd}`) inside non-initial words of a personal name (`Xiao-Ming` →
 * `XiaoMing`, `Xiao–Ming` → `XiaoMing`, `Al-Mansoor` → `AlMansoor`, `O'Brien-Smith` →
 * `O'BrienSmith`). Standalone dashes (`Doudna - J.`), edge dashes (`-foo`, `foo-`), hyphenated
 * Latin initials (`J.-L.`, `J-L`, `C-H`), and period-terminated segments before a dash (`J.-Luc`)
 * stay unjoined. Emits at most one all-joined spelling, in linear time.
 *
 * @param value - A personal name in {@link toNfc} form.
 * @returns The all-joined spelling, or `undefined` when nothing changed.
 */
export function joinHyphenatedName(value: string): string | undefined {
  if (!UNICODE_DASH.test(value)) return;
  let changed = false;
  const joined = value
    .split(/(\s+)/)
    .map((segment) => {
      if (!UNICODE_DASH.test(segment)) return segment;
      const parts = segment.split(/(\p{Pd}+)/u);
      const lead = parts[0] === '' ? (parts[1] ?? '') : '';
      const trail = parts.at(-1) === '' ? (parts.at(-2) ?? '') : '';
      const start = lead ? 2 : 0;
      const end = trail ? parts.length - 2 : parts.length;
      const words: string[] = [];
      for (let i = start; i < end; i += 2) {
        const word = parts[i];
        if (word) words.push(word);
      }
      if (words.length < 2) return segment;
      if (words.every((w) => isInitial(w.replace(/\.$/, '')))) return segment;
      if (words.slice(0, -1).some((w) => w.endsWith('.'))) return segment;
      if (!words.every(isSearchableValue)) return segment;
      changed = true;
      return `${lead}${words.join('')}${trail}`;
    })
    .join('');
  return changed ? joined : undefined;
}

/** Apostrophe variants of `text`: as typed, straight `'`, curly `’`, and optionally `&apos;`. */
function apostropheForms(text: string, includeEntity: boolean): string[] {
  if (!HAS_APOSTROPHE.test(text)) return [text];
  const forms = [text, text.replace(APOSTROPHES, "'"), text.replace(APOSTROPHES, '’')];
  if (includeEntity) forms.push(text.replace(APOSTROPHES, '&apos;'));
  return [...new Set(forms)];
}

/** All unfolded spellings of `text`: apostrophe variants and their Latin-folded forms. */
function expandUnfolded(text: string, includeEntity: boolean): string[] {
  const forms = apostropheForms(text, includeEntity);
  return [...new Set([...forms, ...forms.map(foldLatinLetters)])];
}

/** Spellings `given-and-family-names` does not fold itself: as typed and `&apos;` (#145). */
function expandFolded(text: string): string[] {
  return HAS_APOSTROPHE.test(text) ? [text, text.replace(APOSTROPHES, '&apos;')] : [text];
}

/** Format typed-tier and optional joined-tier spellings into one Lucene phrase expression. */
function formatTieredPhrases(
  typedForms: readonly string[],
  joinedForms: readonly string[],
  suffix: string,
  joinedWeights?: JoinedWeights,
): string {
  const typedWeight = joinedForms.length > 0 ? (joinedWeights?.typed ?? '') : '';
  const joinedWeight = joinedWeights?.joined ?? '';
  const phrases = [
    ...typedForms.map((form) => `"${escapeReserved(form)}"${suffix}${typedWeight}`),
    ...joinedForms.map((form) => `"${escapeReserved(form)}"${suffix}${joinedWeight}`),
  ];
  return phrases.length > 1 ? `(${phrases.join(' OR ')})` : phrases.join('');
}

/**
 * The quoted phrase for each spelling of `value` the value itself gives, followed by `suffix` (a
 * slop such as `~1`, or a boost such as `^4`), ORed in one parenthesized group when there are several:
 * the expression after a field name (`affiliation-org-name:` + this). ORCID folds accents and
 * curly apostrophes only in `given-and-family-names`; in every other text field a record matches
 * only the spelling it was written in. The spellings are the value as typed, in {@link toNfc}
 * form, with every apostrophe as U+0027 and with every one as U+2019, and each of those through
 * {@link foldLatinLetters}: the value as typed first, then up to five more (a value mixing both
 * apostrophes keeps its own spelling beside the two single-apostrophe ones). With
 * `options.personalName`, apostrophes also include `&apos;` (#145) and non-initial hyphenated
 * words also search the joined spelling (#144), with `options.joinedWeights` keeping typed ahead
 * of joined-only matches. A value with nothing to expand stays one phrase. The accented spellings
 * of an unaccented letter cannot be listed as phrases; `accentClause` matches those.
 *
 * @param value - A structured value as the caller supplied it.
 * @param suffix - Appended to every phrase.
 * @param spelling - `'typed'` returns only the first phrase, the value as typed.
 * @param options - Personal-name expansion and typed-vs-joined boost options.
 */
export function phraseSpellings(
  value: string,
  suffix = '',
  spelling: Spelling = 'all',
  options: PhraseSpellingOptions = {},
): string {
  if (spelling === 'typed') return `"${escapeSolrValue(value)}"${suffix}`;
  const typed = toNfc(value);
  const includeEntity = options.personalName ?? false;
  const typedForms = expandUnfolded(typed, includeEntity);
  const joined = options.personalName ? joinHyphenatedName(typed) : undefined;
  if (!joined) return formatTieredPhrases(typedForms, [], suffix);
  const seen = new Set(typedForms);
  const joinedForms = expandUnfolded(joined, includeEntity).filter((form) => !seen.has(form));
  return formatTieredPhrases(typedForms, joinedForms, suffix, options.joinedWeights);
}

/**
 * The quoted phrases for a personal name in `given-and-family-names`, which already folds accents
 * and curly apostrophes upstream: only the spellings it does not fold — `&apos;` (#145) and
 * hyphen-joined words (#144), plus their combination — are added, with `joinedWeights` applied
 * when a joined spelling is added. With `'typed'`, returns only the value as typed.
 *
 * @param value - A personal name as the caller supplied it.
 * @param suffix - Appended to every phrase (e.g. `~2`).
 * @param spelling - `'typed'` returns only the first phrase, the value as typed.
 * @param joinedWeights - Boosts for typed-hyphenation vs joined phrases when joined is added.
 */
export function fullNameSpellings(
  value: string,
  suffix = '',
  spelling: Spelling = 'all',
  joinedWeights?: JoinedWeights,
): string {
  if (spelling === 'typed') return `"${escapeSolrValue(value)}"${suffix}`;
  const typed = toNfc(value);
  const typedForms = expandFolded(typed);
  const joined = joinHyphenatedName(typed);
  if (!joined) return formatTieredPhrases(typedForms, [], suffix);
  const seen = new Set(typedForms);
  const joinedForms = expandFolded(joined).filter((form) => !seen.has(form));
  return formatTieredPhrases(typedForms, joinedForms, suffix, joinedWeights);
}

/**
 * The plain personal-name spellings that `accentClause` does not reach: `&apos;` spellings of
 * `value` (#145) and the unfolded spellings (including `&apos;`) of its hyphen-joined form (#144).
 *
 * @param value - A personal name as the caller supplied it.
 * @param suffix - Appended to every phrase (e.g. `~2`).
 * @returns One parenthesized phrase group (or single phrase), or `undefined` when none apply.
 */
export function personalNameExtras(value: string, suffix = ''): string | undefined {
  const typed = toNfc(value);
  const extras = new Set<string>();
  if (HAS_APOSTROPHE.test(typed)) {
    const entity = typed.replace(APOSTROPHES, '&apos;');
    extras.add(entity);
    extras.add(foldLatinLetters(entity));
  }
  const joined = joinHyphenatedName(typed);
  if (joined) {
    for (const form of expandUnfolded(joined, true)) extras.add(form);
  }
  if (extras.size === 0) return;
  return formatTieredPhrases([...extras], [], suffix);
}

/**
 * A character ORCID's tokenizer indexes: letters, decimal digits, emoji, and a few symbols.
 * ORCID's analyzer is Lucene's `StandardTokenizer`, whose Unicode 12 emoji table is wider than
 * a current engine's `Extended_Pictographic`, which has since shed unassigned and non-emoji
 * code points (`★`, `♫`, chess and card symbols). The explicit ranges add those back, with the
 * marks and squared words it reads as letters (`׳`, `゛`, `㌀`) and the CJK radicals it reads as
 * Han (`⽇`), so the answer follows ORCID whatever Unicode version the runtime carries. A keycap
 * (`#️⃣`) and a flag are indexed as whole sequences, not by their parts.
 */
const SEARCHABLE =
  /[\p{Alphabetic}\p{Nd}\p{Extended_Pictographic}\p{Emoji_Modifier}\u05F3\u066B\u2388\u2605\u2607-\u2612\u2614-\u2685\u2690-\u2705\u2708-\u2712\u2765-\u2767\u2E80-\u2E99\u2E9B-\u2EF3\u2F00-\u2FD5\u309B\u309C\u30A0\u32D0-\u32FE\u3300-\u3357\u{1F000}-\u{1F0FF}\u{1F10D}-\u{1F10F}\u{1F12F}\u{1F16C}-\u{1F16F}\u{1F1AD}-\u{1F1E5}\u{1F260}-\u{1F265}\u{1F300}-\u{1F53D}\u{1F546}-\u{1F64F}\u{1F680}-\u{1F6FF}\u{1F774}-\u{1F77F}\u{1F7D5}-\u{1F7FF}\u{1F8AE}-\u{1F8FF}\u{1F90C}-\u{1F93A}\u{1F93C}-\u{1F945}\u{1F947}-\u{1FFFD}]|\p{Regional_Indicator}{2}|[#*]\uFE0F?\u20E3/u;

/**
 * True when ORCID's index can match something in `value`. ORCID drops a phrase clause that
 * holds no searchable character (`...`, `-`, `½`, `→`) instead of matching nothing, so the
 * search silently widens to the clauses beside it; callers reject such a value first.
 *
 * @param value - A structured value as the caller supplied it; blank is not searchable.
 */
export function isSearchableValue(value: string): boolean {
  return SEARCHABLE.test(value);
}

/**
 * True for the one wildcard form `grant_number` accepts: ASCII letters and digits followed by
 * one star (`R01GM*`), matching the start of any part of a grant number.
 *
 * @param value - The trimmed `grant_number` input.
 */
export function isGrantNumberPrefix(value: string): boolean {
  return /^[A-Za-z0-9]+\*$/.test(value);
}

/**
 * One part of a value as ORCID's tokenizer splits it. An underscore joins anything; a
 * period, colon, or apostrophe joins two letters; a period, comma, semicolon, or apostrophe
 * joins two digits; every other separator splits (`016.Vidi.189.078` → 016, Vidi, 189.078).
 * Each Han or Hiragana character is its own part, and Katakana runs apart from other letters.
 */
const INDEXED_PART =
  /[\p{Script=Han}\p{Script=Hiragana}]|[\p{Script=Katakana}\u30FC]+|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC])[\p{Alphabetic}\p{M}\p{Nd}_]|(?<=[\p{Alphabetic}\p{M}])[.:'’·](?=\p{Alphabetic})|(?<=\p{Nd})[.,;'’](?=\p{Nd}))+/gu;

/**
 * The parts of `value` ORCID's index holds, in order and in the letter case given. `complete` is
 * false when ORCID also indexes something in `value` that is no such part: an emoji, or a keycap or
 * flag sequence.
 *
 * @param value - A value in {@link toNfc} form.
 */
export function indexedParts(value: string): { parts: string[]; complete: boolean } {
  const parts: string[] = [];
  const rest = value.replace(INDEXED_PART, (part) => {
    if (!isSearchableValue(part)) return part;
    parts.push(part);
    return ' ';
  });
  return { parts, complete: !isSearchableValue(rest) };
}

function grantNumberParts(value: string): string[] {
  return indexedParts(value).parts.map((part) => part.toLowerCase());
}

/**
 * Build a test for whether a grant number matches `value` the way the `grant-numbers` search
 * clause does: the parts of `value` appear whole, in order and adjacent, in any letter case, or
 * one part starts with it when it is a {@link isGrantNumberPrefix} form. Both sides are compared
 * in {@link toNfc} form, the form the clause sends.
 *
 * @param value - The trimmed `grant_number` input. One with no parts matches nothing.
 */
export function grantNumberMatcher(value: string): (grantNumber: string) => boolean {
  if (isGrantNumberPrefix(value)) {
    const prefix = value.slice(0, -1).toLowerCase();
    return (grantNumber) =>
      grantNumberParts(toNfc(grantNumber)).some((part) => part.startsWith(prefix));
  }
  const wanted = grantNumberParts(toNfc(value));
  return (grantNumber) => {
    if (wanted.length === 0) return false;
    const parts = grantNumberParts(toNfc(grantNumber));
    return parts.some((_, i) => wanted.every((part, j) => parts[i + j] === part));
  };
}

/**
 * Leading URL or label prefixes a caller may wrap a work identifier in; the URL scheme is
 * optional. Anchored and made of fixed alternatives, so a match attempt costs one pass
 * over the prefix. A bare DOI starts with `10.` and a bare PMID is digits, so no prefix
 * can eat part of a real identifier.
 */
const IDENTIFIER_PREFIXES = {
  doi: /^(?:(?:https?:\/\/)?(?:dx\.|www\.)?doi\.org\/|doi:)/i,
  pmid: /^(?:(?:https?:\/\/)?(?:(?:www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/)\s*|(?:pmid|pubmed(?:-?id|\s+(?:id|pmid))?)(?::\s*|\s+))/i,
} as const;

/** Case-insensitive fixed prefixes expressed without flags for JSON Schema consumers. */
function advertisedPrefix(pattern: RegExp): string {
  return pattern.source
    .slice(1)
    .replace(/\\.|([a-z])/g, (match, letter?: string) =>
      letter ? `[${letter}${letter.toUpperCase()}]` : match,
    );
}

/**
 * Flag-free body of a complete bare or prefixed DOI (shared by required and optional patterns).
 * The registrant starts with a digit and holds digits and the dots that subdivide it
 * (`10.1000.10`), the slash after it may be percent-encoded as a browser's address bar copies it,
 * and the suffix holds at least one non-whitespace character other than `.` and `,` so trailing
 * sentence punctuation strips to a non-empty suffix while leading-dot suffixes (`10.1000/.1`)
 * stay valid (#157).
 */
const DOI_VALUE_BODY = `(?:${advertisedPrefix(IDENTIFIER_PREFIXES.doi)}\\s*)?10\\.[0-9][0-9.]*(?:/|%2[Ff])[.,]*[^\\s.,]\\S*`;

/** The registrant and the percent-encoded slash that ends it, at the start of a bare DOI. */
const ENCODED_REGISTRANT_SEPARATOR = /^(10[.0-9]+)%2[Ff]/;

/** Required non-blank DOI input: a complete bare or prefixed DOI, with optional padding. */
export const DOI_VALUE_PATTERN = new RegExp(`^\\s*${DOI_VALUE_BODY}\\s*$`);

/** Optional DOI input: blank or a complete bare/prefixed DOI, preserving body case. */
export const DOI_INPUT_PATTERN = new RegExp(`^(?:\\s*|\\s*${DOI_VALUE_BODY}\\s*)$`);

/**
 * Optional PMID input: blank, bare digits, or digits behind an accepted PMID/PubMed label or
 * PubMed URL, with an optional trailing `.` or PubMed URL tail (#156).
 */
export const PMID_INPUT_PATTERN = new RegExp(
  `^(?:\\s*|\\s*(?:${advertisedPrefix(IDENTIFIER_PREFIXES.pmid)})?[0-9]+(?:\\.\\s*$|\\s*(?:/(?:[?#][\\s\\S]*|\\s*)|[?#][\\s\\S]*|$)))$`,
);

/**
 * A percent escape of the DOI punctuation depositors and browser address bars encode, in either
 * hex case: `%3C` `<`, `%3E` `>`, `%23` `#`, `%2F` `/`, `%3B` `;`, `%3A` `:`, `%28` `(`, `%29`
 * `)`, `%5B` `[`, `%5D` `]`. Any other escape is left alone, since `%` is itself a DOI character.
 */
const DOI_PERCENT_ESCAPE = /%(2[389Ff]|3[ABCEabce]|5[BDbd])/g;

/**
 * Decode a DOI's escaped punctuation, as a record deposits it or a browser copies it: HTML
 * character references through {@link decodeEntities} (`&lt;`, `&amp;lt;`, `&#60;`), then each
 * {@link DOI_PERCENT_ESCAPE} once, so `%253C` stays as it is. Letter case and any prefix are
 * kept. Cost is linear in the input.
 *
 * @param value - A DOI as deposited or typed, bare or behind a prefix.
 */
export function decodeDoi(value: string): string {
  return decodeEntities(value).replace(DOI_PERCENT_ESCAPE, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

/**
 * Strip trailing `.` and `,` from a bare DOI via a single linear backward scan, never stripping
 * past the registrant `/` (#157).
 */
function stripTrailingDoiPunctuation(bare: string): string {
  const slash = bare.indexOf('/');
  if (slash === -1) return bare;
  let end = bare.length;
  while (end > slash + 1 && (bare[end - 1] === '.' || bare[end - 1] === ',')) end--;
  return end === bare.length ? bare : bare.slice(0, end);
}

/** Non-whitespace character outside `.` and `,` required to keep a decoded DOI suffix non-empty (#157). */
const NON_EMPTY_DOI_SUFFIX_CHAR = /[^\s.,]/;

/**
 * True when a DOI input holds a non-empty suffix with at least one character other than
 * whitespace, `.`, and `,` after decoding character references and percent escapes and stripping
 * any leading prefix and trailing `.`/`,` (#157). Rejects entity-encoded dot, comma, and
 * space-only suffixes (`10.1234/&#46;`, `10.1234/&#44;`, `10.1234/&period;`, `10.1234/&#32;`).
 *
 * @param value - A nonblank DOI input that passed {@link DOI_VALUE_PATTERN} or {@link DOI_INPUT_PATTERN}.
 */
export function hasValidDoiSuffix(value: string): boolean {
  const bare = stripIdentifierPrefix('doi', value);
  const slash = bare.indexOf('/');
  return slash !== -1 && NON_EMPTY_DOI_SUFFIX_CHAR.test(bare.slice(slash + 1));
}

/**
 * Normalize a DOI to its bare lowercase comparison key: decode its escaped punctuation, trim,
 * strip one leading `doi:` or `http(s)://(dx.|www.)?doi.org/` prefix, trim any intervening
 * space, strip trailing `.`/`,` without crossing the registrant `/`, and lowercase.
 *
 * @param raw - A raw DOI value from caller input or an ORCID work identifier.
 * @returns The bare lowercase DOI, or `''` when nothing remains.
 */
export function normalizeDoi(raw: string): string {
  return stripIdentifierPrefix('doi', raw).toLowerCase();
}

/**
 * Reduce a DOI or PMID to the bare identifier: for a DOI, decode its escaped punctuation
 * ({@link decodeDoi}), trim, strip one leading URL or `doi:` prefix (case-insensitively), and
 * strip trailing `.` and `,` without crossing the registrant `/` (#157); for a PMID, trim, strip
 * one leading URL or PMID/PubMed label prefix (case-insensitively), drop a URL query string or
 * fragment and one trailing slash, and drop one trailing `.` (#156). The identifier body keeps its
 * case; {@link doiSelfClause} matches a DOI in every case, escaped spelling, and trailing `.`/`,`,
 * and {@link pmidSelfClause} matches a PMID across bare, label, URL, space, and trailing `.`/`/`
 * deposits. Validate nonblank caller inputs against the corresponding input pattern before
 * stripping, so a prefix-only value or dot/comma-only DOI suffix is rejected.
 *
 * @param kind - Which identifier's prefixes to strip.
 * @param value - The raw `doi` or `pmid` input.
 * @returns The bare identifier, trimmed; `''` when nothing remains.
 */
export function stripIdentifierPrefix(kind: 'doi' | 'pmid', value: string): string {
  if (kind === 'doi') {
    return stripTrailingDoiPunctuation(
      decodeDoi(value).trim().replace(IDENTIFIER_PREFIXES.doi, '').trim(),
    );
  }
  const bare = value.trim().replace(IDENTIFIER_PREFIXES.pmid, '');
  // A PMID is digits only, so a `?` or `#` starts a PubMed URL's query string or fragment.
  const tail = bare.search(/[?#]/);
  const path = tail === -1 ? bare : bare.slice(0, tail);
  const trimmed = path.endsWith('/') ? path.slice(0, -1).trim() : path.trim();
  return trimmed.endsWith('.') ? trimmed.slice(0, -1).trim() : trimmed;
}

/**
 * The prefixes {@link stripIdentifierPrefix} strips from a DOI, as an optional Lucene regex
 * group matching them in any letter case: the JSON Schema form, with plain groups (Lucene has
 * no `(?:`) and its colons escaped.
 */
const DOI_SELF_PREFIX = `${advertisedPrefix(IDENTIFIER_PREFIXES.doi).replaceAll('(?:', '(').replaceAll(':', '\\:')}?`;

const ASCII_LETTER = /[A-Za-z]/;
const ASCII_DIGIT = /[0-9]/;

/**
 * Every spelling `doi-self` holds a DOI character in, for the characters stored in more than
 * one, as a Lucene regex group: the character, its {@link DOI_PERCENT_ESCAPE} in either hex
 * case, and for `<`, `>`, and `&` the character references depositors wrote, behind an
 * encoded-ampersand chain of any depth (`&lt;`, `&amp;lt;`, `&#60;`, `&amp;#60;`). These are the
 * spellings ORCID's index holds; no record stores another spelling of these characters.
 */
const DOI_CHARACTER_SPELLINGS: ReadonlyMap<string, string> = new Map([
  ['<', String.raw`(\<|\%3[cC]|\&(amp\;)*(lt|\#60)\;)`],
  ['>', String.raw`(\>|\%3[eE]|\&(amp\;)*(gt|\#62)\;)`],
  ['&', String.raw`\&(amp\;)*`],
  ['#', String.raw`(\#|\%23)`],
  ['/', String.raw`(\/|\%2[fF])`],
  [';', String.raw`(\;|\%3[bB])`],
  [':', String.raw`(\:|\%3[aA])`],
  ['(', String.raw`(\(|\%28)`],
  [')', String.raw`(\)|\%29)`],
  ['[', String.raw`(\[|\%5[bB])`],
  [']', String.raw`(\]|\%5[dD])`],
]);

/**
 * The `doi-self` clause for a bare DOI: one Lucene regex term matching the DOI in any ASCII
 * letter case, any spelling of its punctuation, bare or behind any prefix
 * {@link stripIdentifierPrefix} strips, and with any deposited trailing `.` or `,` (#157).
 * `doi-self` holds each record's DOI string as deposited: letter case, any `doi.org` or `doi:`
 * wrapper, punctuation percent-encoded or written as a character reference, and trailing sentence
 * punctuation, while DOI names are case-insensitive in their ASCII letters.
 *
 * Each ASCII letter becomes a two-case class and each digit stays as it is. A character stored in
 * several spellings becomes the group of {@link DOI_CHARACTER_SPELLINGS}; every other character
 * is a literal. A backslash becomes the class `[\\]`, so the term never ends in a backslash that
 * the query parser would read, with the closing `/`, as an escaped slash; any other character is
 * backslash-escaped, which Lucene's regex syntax reads as that character, `#` and `&` included.
 * Both spellings end in `[.,]*` so deposited trailing `.`/`,` match and a DOI legitimately ending
 * in `.` still matches itself. Each DOI character adds one fixed-size piece, so the automaton
 * grows linearly with the DOI.
 *
 * @param doi - A bare DOI, as {@link stripIdentifierPrefix} returns it.
 * @param spelling - `'typed'` writes every character as itself, as the shorter clause a search
 *   sends when every spelling would make the request longer than ORCID accepts.
 */
export function doiSelfClause(doi: string, spelling: Spelling = 'all'): string {
  let body = '';
  for (const char of doi) {
    const spellings = spelling === 'all' ? DOI_CHARACTER_SPELLINGS.get(char) : undefined;
    if (spellings) body += spellings;
    else if (ASCII_LETTER.test(char)) body += `[${char.toLowerCase()}${char.toUpperCase()}]`;
    else if (ASCII_DIGIT.test(char)) body += char;
    else if (char === '\\') body += '[\\\\]';
    else body += `\\${char}`;
  }
  return `doi-self:/${DOI_SELF_PREFIX}${body}[.,]*/`;
}

/**
 * The `doi-self` clause for a caller's DOI input. With `'all'`, the DOI's escaped punctuation is
 * decoded and trailing `.`/`,` stripped ({@link stripIdentifierPrefix}) and every stored spelling
 * of it matched; with `'typed'`, the DOI is matched as the caller supplied it, with prefix and
 * trailing `.`/`,` stripped and only the slash after the registrant decoded, so the shorter clause
 * matches what the caller typed (`%3C` stays `%3C`), still reaches records storing that slash as
 * itself, and tolerates trailing `.`/`,` (#157).
 *
 * @param value - A nonblank `doi` input that passed the DOI input pattern.
 * @param spelling - Which spellings the clause matches.
 */
export function doiInputClause(value: string, spelling: Spelling = 'all'): string {
  if (spelling === 'all') return doiSelfClause(stripIdentifierPrefix('doi', value));
  const bare = value.trim().replace(IDENTIFIER_PREFIXES.doi, '').trim();
  return doiSelfClause(
    stripTrailingDoiPunctuation(bare.replace(ENCODED_REGISTRANT_SEPARATOR, '$1/')),
    'typed',
  );
}

/**
 * Stored label, PubMed URL, and leading-space prefixes ORCID's `pmid-self` index holds ahead of
 * a PMID, anchored to the full token behind these prefixes and {@link PMID_SELF_SUFFIX} so
 * `PMC3286950` never matches `3286950` and `22745249` never matches `2274524` (#156).
 */
const PMID_SELF_PREFIX = String.raw` *(([pP][uU][bB][mM][eE][dD] )?[pP][mM][iI][dD]\:? *|[pP][uU][bB][mM][eE][dD]([ \-]?[iI][dD])?\:? *|(https?\:\/\/)?((www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/))?`;

/** Stored trailing spaces, periods, and slashes ORCID's `pmid-self` index holds after a PMID. */
const PMID_SELF_SUFFIX = String.raw`[ .\/]*`;

/**
 * The `pmid-self` clause for a bare numeric PMID: with `'all'`, one Lucene regex term matching
 * the bare number plus stored label (`PMID`, `PubMed`, `PubMed ID`, `PubMed-ID`, `PubMed PMID`),
 * PubMed URL, space-padded, and trailing `.`/`/` forms; with `'typed'`, bare `pmid-self:"<digits>"`
 * when adding spelling/identifier variants would push the request URL past ORCID's limit (#156).
 *
 * @param pmid - A bare numeric PMID, as {@link stripIdentifierPrefix} returns it.
 * @param spelling - `'typed'` returns bare `pmid-self:"<digits>"`.
 */
export function pmidSelfClause(pmid: string, spelling: Spelling = 'all'): string {
  if (spelling === 'typed') return `pmid-self:"${escapeSolrValue(pmid)}"`;
  return `pmid-self:/${PMID_SELF_PREFIX}${escapeReserved(pmid)}${PMID_SELF_SUFFIX}/`;
}

/**
 * The words of a name, split on whitespace and periods so byline initials stand alone
 * ("J.A. Doudna" → J, A, Doudna). A dash also separates a run of Latin initials
 * ("J.-L. Picard" → J, L, Picard). Hyphenated full names stay whole.
 *
 * @param name - A name value as the caller supplied it.
 * @returns The non-empty words, in order.
 */
export function splitNameWords(name: string): string[] {
  if (!UNICODE_DASH.test(name)) return name.split(/[\s.]+/).filter(Boolean);

  return name.split(/\s+/).flatMap((word) => {
    const parts = word.split(UNICODE_DASH);
    if (parts.length > 1) {
      const initials = parts.map((part) => part.replace(/\.$/, ''));
      if (initials.every(isInitial)) return initials;
    }
    return word.split('.').filter(Boolean);
  });
}

/** One Latin-script letter followed only by combining marks. */
const INITIAL = /^\p{Script=Latin}\p{M}*$/u;

/**
 * True when `word` is one Latin-script letter (with any combining marks) — a byline initial.
 * A one-character word in another script is not: a single CJK or Hangul character is a whole
 * given name.
 *
 * @param word - One word from {@link splitNameWords}.
 */
export function isInitial(word: string): boolean {
  return INITIAL.test(word);
}

/** Lucene conjunctions that join clauses without being clauses themselves. */
const CONJUNCTIONS = new Set(['AND', 'OR', '&&', '||']);

/**
 * Split a raw Lucene query on whitespace outside quotes, parentheses, brackets, and braces,
 * honoring backslash escapes. One pass over the input; an unbalanced opener just keeps the
 * rest of the query in one token.
 */
function topLevelTokens(query: string): string[] {
  const tokens: string[] = [];
  let start = 0;
  let depth = 0;
  let inQuote = false;
  let inRegex = false;
  for (let i = 0; i < query.length; i++) {
    const char = query.charAt(i);
    if (char === '\\') {
      i++;
    } else if (inQuote) {
      if (char === '"') inQuote = false;
    } else if (inRegex) {
      if (char === '/') inRegex = false;
    } else if (char === '"') {
      inQuote = true;
    } else if (
      char === '/' &&
      (i === 0 ||
        query.charAt(i - 1) === ':' ||
        query.charAt(i - 1) === '(' ||
        query.charAt(i - 1) === '-' ||
        query.charAt(i - 1) === '!' ||
        query.charAt(i - 1) === '+' ||
        query.charAt(i - 1).trim() === '')
    ) {
      inRegex = true;
    } else if (char === '(' || char === '[' || char === '{') {
      depth++;
    } else if (char === ')' || char === ']' || char === '}') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && char.trim() === '') {
      if (i > start) tokens.push(query.slice(start, i));
      start = i + 1;
    }
  }
  if (query.length > start) tokens.push(query.slice(start));
  return tokens;
}

/**
 * True when every top-level clause of a raw Lucene query is an exclusion — prefixed `-` or
 * `!`, or following a `NOT` operator — and there is at least one. On ORCID's Solr a nested
 * group of only exclusions matches nothing (`a AND (-b)` returns 0 where `a AND -b` returns
 * the expected set), so the caller appending a raw query leaves such a query ungrouped.
 *
 * @param query - The trimmed raw `query` input.
 */
export function isExclusionOnlyQuery(query: string): boolean {
  const tokens = topLevelTokens(query).values();
  let clauses = 0;
  for (const token of tokens) {
    if (CONJUNCTIONS.has(token)) continue;
    if (token === 'NOT' || token === '!') {
      // The operand is consumed with its operator; a trailing NOT excludes nothing.
      if (tokens.next().done) return false;
    } else if (token.length < 2 || (token[0] !== '-' && token[0] !== '!')) {
      return false;
    }
    clauses++;
  }
  return clauses > 0;
}

/**
 * Every caller form of a ROR ID: `0`, six Crockford base32 characters (no `i`, `l`, `o`,
 * `u`), and two check digits, in either letter case, optionally after `ror.org/` (with an
 * optional `http(s)://` scheme and `www.` host) and before a trailing `/`. Scheme and host
 * stay lowercase and the pattern carries no flags, because Zod drops regex flags from the
 * emitted JSON Schema. Check digits are verified separately by {@link isValidRorId}.
 */
export const ROR_ID_PATTERN =
  /^(?:(?:https?:\/\/)?(?:www\.)?ror\.org\/)?0[0-9a-hjkmnp-tv-zA-HJKMNP-TV-Z]{6}[0-9]{2}\/?$/;

/**
 * The `ror_id` input grammar: a {@link ROR_ID_PATTERN} form or nothing, with surrounding
 * whitespace. The input trims before matching, so the server sees the bare form, but the
 * emitted JSON Schema `pattern` is checked against the raw value, and a blank `ror_id` is
 * a valid input that means unset.
 */
export const ROR_ID_INPUT_PATTERN = new RegExp(
  `^\\s*(?:${ROR_ID_PATTERN.source.slice(1, -1)})?\\s*$`,
);

/** The optional URI prefix a caller may wrap a ROR ID in. */
const ROR_URI_PREFIX = /^(?:https?:\/\/)?(?:www\.)?ror\.org\//;

/** The one form ORCID's `ror-org-id` index holds. */
const CANONICAL_ROR_PREFIX = 'https://ror.org/';

/** Crockford base32 digits in value order, lowercase. */
const CROCKFORD_BASE32 = '0123456789abcdefghjkmnpqrstvwxyz';

/**
 * Reduce an accepted ROR ID form to the one ORCID indexes: trim, strip the `ror.org/` URI
 * prefix and a trailing `/`, lowercase (Crockford base32 is case-insensitive and every ROR
 * ID is issued lowercase), and prefix `https://ror.org/`.
 *
 * @param value - A `ror_id` that matches {@link ROR_ID_PATTERN} after trimming.
 * @returns The canonical `https://ror.org/<id>` URL.
 */
export function normalizeRorId(value: string): string {
  const bare = value.trim().replace(ROR_URI_PREFIX, '');
  return `${CANONICAL_ROR_PREFIX}${(bare.endsWith('/') ? bare.slice(0, -1) : bare).toLowerCase()}`;
}

/**
 * True when `value` is a well-shaped ROR ID in any accepted caller form whose two check
 * digits match ROR's algorithm: `98 − (n × 100 mod 97)`, zero-padded, where `n` is the six
 * characters after the leading `0` decoded as Crockford base32.
 *
 * @param value - The raw `ror_id` input.
 */
export function isValidRorId(value: string): boolean {
  if (!ROR_ID_PATTERN.test(value.trim())) return false;
  const id = normalizeRorId(value).slice(CANONICAL_ROR_PREFIX.length);
  let n = 0;
  for (const char of id.slice(1, 7)) n = n * 32 + CROCKFORD_BASE32.indexOf(char);
  return String(98 - ((n * 100) % 97)).padStart(2, '0') === id.slice(7);
}

/**
 * Every caller form of an ISSN: an optional case-insensitive `issn:` prefix followed by
 * `XXXX-XXXX` or `XXXXXXXX`, where the check digit may be `0`–`9`, `X`, or `x`. Carries no
 * regex flags, because Zod drops flags from the emitted JSON Schema. Check digits are
 * verified separately by {@link isValidIssn}.
 */
export const ISSN_PATTERN = /^(?:[iI][sS][sS][nN]:)?(?:[0-9]{4}-[0-9]{3}[0-9Xx]|[0-9]{7}[0-9Xx])$/;

/**
 * The `peer_review_issn` input grammar: blank/whitespace or an {@link ISSN_PATTERN} form
 * with surrounding whitespace. Split into two branches (`\s*` vs `\s*<body>\s*`) so
 * whitespace-only failures never trigger quadratic backtracking across adjacent `\s*` groups.
 */
export const ISSN_INPUT_PATTERN = new RegExp(
  `^(?:\\s*|\\s*${ISSN_PATTERN.source.slice(1, -1)}\\s*)$`,
);

/** The optional `issn:` prefix a caller may wrap an ISSN in. */
const ISSN_PREFIX = /^issn:/i;

/** The canonical prefix ORCID's `peer-review-group-id` index holds for journal ISSNs. */
const CANONICAL_ISSN_PREFIX = 'issn:';

/**
 * Reduce an accepted ISSN form to the canonical form ORCID indexes in `peer-review-group-id`:
 * trim, strip any `issn:` prefix, insert the hyphen, uppercase any trailing `X`, and prefix
 * lowercase `issn:`.
 *
 * @param value - An ISSN that matches {@link ISSN_PATTERN} after trimming.
 * @returns The canonical `issn:XXXX-XXXX` identifier.
 */
export function normalizeIssn(value: string): string {
  const bare = value.trim().replace(ISSN_PREFIX, '').replace('-', '').toUpperCase();
  return `${CANONICAL_ISSN_PREFIX}${bare.slice(0, 4)}-${bare.slice(4)}`;
}

/**
 * True when `value` is a well-shaped ISSN in any accepted caller form whose ISO 3297 check
 * digit matches: weights 8..2 over the first seven digits, remainder `(11 - (sum mod 11)) mod 11`
 * (`10` rendered as `'X'`).
 *
 * @param value - The raw `peer_review_issn` input.
 */
export function isValidIssn(value: string): boolean {
  if (!ISSN_PATTERN.test(value.trim())) return false;
  const digits = normalizeIssn(value).slice(CANONICAL_ISSN_PREFIX.length).replace('-', '');
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    sum += Number(digits[i]) * (8 - i);
  }
  const remainder = (11 - (sum % 11)) % 11;
  const expected = remainder === 10 ? 'X' : String(remainder);
  return digits[7] === expected;
}
