/**
 * @fileoverview Shared Solr/Lucene query-value preparation for ORCID search clauses.
 * Both query builders (search-researchers, resolve-researcher) interpolate structured
 * values (names, affiliations, DOIs, PMIDs, ROR IDs, ISSNs, grant numbers) into Solr field
 * clauses. Unescaped reserved characters break phrase scoping or produce a malformed
 * upstream request (ORCID 500), and an identifier in a form ORCID does not index matches
 * nothing: PMIDs are indexed bare, ROR IDs only as `https://ror.org/<lowercase>`, and a DOI
 * as each record deposited it, so its clause matches every letter case and URL form.
 * Both builders also read byline initials out of name values ("J. Doudna"). This is the
 * single place that handles all three, mirroring the one-small-file-per-shared-concern
 * pattern of `orcid-id.ts`.
 * @module services/orcid/solr-query
 */

/**
 * Reserved characters in the Lucene classic query parser that ORCID's Solr backend uses.
 * Matches Lucene's own `QueryParser.escape()` set: escaping any of these makes it a
 * literal, and — verified against the live ORCID API — escaping one that is already
 * literal inside a phrase quote is a no-op (identical result count and status).
 */
const SOLR_RESERVED_CHARS = '\\+-!(){}[]^"~*?:|&/';

/**
 * Backslash-escape every Lucene/Solr reserved character in `value` so it is treated as a
 * literal inside a field clause. Whitespace is not reserved, so callers also phrase-quote
 * the escaped value to keep it one clause. Applied uniformly to every structured value
 * before interpolation; raw `query` passthrough input is deliberately NOT escaped.
 *
 * @param value - The raw structured value to interpolate into a Solr clause.
 * @returns The value with each reserved character prefixed by a backslash.
 */
export function escapeSolrValue(value: string): string {
  let escaped = '';
  for (const char of value) {
    if (SOLR_RESERVED_CHARS.includes(char)) escaped += '\\';
    escaped += char;
  }
  return escaped;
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
 * One part of a grant number as ORCID's tokenizer splits it. An underscore joins anything; a
 * period, colon, or apostrophe joins two letters; a period, comma, semicolon, or apostrophe
 * joins two digits; every other separator splits (`016.Vidi.189.078` → 016, Vidi, 189.078).
 * Each Han or Hiragana character is its own part, and Katakana runs apart from other letters.
 */
const GRANT_NUMBER_PART =
  /[\p{Script=Han}\p{Script=Hiragana}]|[\p{Script=Katakana}\u30FC]+|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC])[\p{Alphabetic}\p{M}\p{Nd}_]|(?<=[\p{Alphabetic}\p{M}])[.:'’·](?=\p{Alphabetic})|(?<=\p{Nd})[.,;'’](?=\p{Nd}))+/gu;

function grantNumberParts(value: string): string[] {
  return (value.match(GRANT_NUMBER_PART) ?? [])
    .filter(isSearchableValue)
    .map((part) => part.toLowerCase());
}

/**
 * Build a test for whether a grant number matches `value` the way the `grant-numbers` search
 * clause does: the parts of `value` appear whole, in order and adjacent, in any letter case, or
 * one part starts with it when it is a {@link isGrantNumberPrefix} form.
 *
 * @param value - The trimmed `grant_number` input. One with no parts matches nothing.
 */
export function grantNumberMatcher(value: string): (grantNumber: string) => boolean {
  if (isGrantNumberPrefix(value)) {
    const prefix = value.slice(0, -1).toLowerCase();
    return (grantNumber) => grantNumberParts(grantNumber).some((part) => part.startsWith(prefix));
  }
  const wanted = grantNumberParts(value);
  return (grantNumber) => {
    if (wanted.length === 0) return false;
    const parts = grantNumberParts(grantNumber);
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
  pmid: /^(?:(?:https?:\/\/)?(?:(?:www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/)|pmid:)/i,
} as const;

/** Case-insensitive fixed prefixes expressed without flags for JSON Schema consumers. */
function advertisedPrefix(pattern: RegExp): string {
  return pattern.source
    .slice(1)
    .replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
}

/** Flag-free body of a complete bare or prefixed DOI (shared by required and optional patterns). */
const DOI_VALUE_BODY = `(?:${advertisedPrefix(IDENTIFIER_PREFIXES.doi)}\\s*)?10\\.[0-9]+/\\S+`;

/** Required non-blank DOI input: a complete bare or prefixed DOI, with optional padding. */
export const DOI_VALUE_PATTERN = new RegExp(`^\\s*${DOI_VALUE_BODY}\\s*$`);

/** Optional DOI input: blank or a complete bare/prefixed DOI, preserving body case. */
export const DOI_INPUT_PATTERN = new RegExp(`^(?:\\s*|\\s*${DOI_VALUE_BODY}\\s*)$`);

/** Optional PMID input, including the existing PubMed URL tail normalization. */
export const PMID_INPUT_PATTERN = new RegExp(
  `^(?:\\s*|\\s*(?:${advertisedPrefix(IDENTIFIER_PREFIXES.pmid)}\\s*)?[0-9]+\\s*(?:/(?:[?#][\\s\\S]*|\\s*)|[?#][\\s\\S]*|$))$`,
);

/**
 * Normalize a DOI to its bare lowercase comparison key: trim, strip one leading `doi:` or
 * `http(s)://(dx.|www.)?doi.org/` prefix, trim any intervening space, and lowercase.
 *
 * @param raw - A raw DOI value from caller input or an ORCID work identifier.
 * @returns The bare lowercase DOI, or `''` when nothing remains.
 */
export function normalizeDoi(raw: string): string {
  return stripIdentifierPrefix('doi', raw).toLowerCase();
}

/**
 * Reduce a DOI or PMID to the bare identifier: trim, strip one leading URL, `doi:`, or
 * `PMID:` prefix (matched case-insensitively), and for a PMID drop a URL query string or
 * fragment and one trailing slash. The identifier body keeps its case; {@link doiSelfClause}
 * matches a DOI in every case. Validate nonblank caller inputs against the corresponding input
 * pattern before stripping, so a prefix-only value is rejected.
 *
 * @param kind - Which identifier's prefixes to strip.
 * @param value - The raw `doi` or `pmid` input.
 * @returns The bare identifier, trimmed; `''` when nothing remains.
 */
export function stripIdentifierPrefix(kind: 'doi' | 'pmid', value: string): string {
  const bare = value.trim().replace(IDENTIFIER_PREFIXES[kind], '');
  if (kind === 'doi') return bare.trim();
  // A PMID is digits only, so a `?` or `#` starts a PubMed URL's query string or fragment.
  const tail = bare.search(/[?#]/);
  const path = tail === -1 ? bare : bare.slice(0, tail);
  return (path.endsWith('/') ? path.slice(0, -1) : path).trim();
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
 * The `doi-self` clause for a bare DOI: one Lucene regex term matching the DOI in any ASCII
 * letter case, bare or behind any prefix {@link stripIdentifierPrefix} strips. `doi-self`
 * holds each record's DOI string as deposited, letter case and any `doi.org` or `doi:` wrapper
 * included, while DOI names are case-insensitive in their ASCII letters.
 *
 * Each ASCII letter becomes a two-case class and each digit stays as it is; every other
 * character is a literal. A backslash becomes the class `[\\]`, so the term never ends in a
 * backslash that the query parser would read, with the closing `/`, as an escaped slash; any
 * other character is backslash-escaped, which Lucene's regex syntax reads as that character.
 * Each DOI character is one position holding one character or one disjoint class, so the
 * automaton grows linearly with the DOI.
 *
 * @param doi - A bare DOI, as {@link stripIdentifierPrefix} returns it.
 */
export function doiSelfClause(doi: string): string {
  let body = '';
  for (const char of doi) {
    if (ASCII_LETTER.test(char)) body += `[${char.toLowerCase()}${char.toUpperCase()}]`;
    else if (ASCII_DIGIT.test(char)) body += char;
    else if (char === '\\') body += '[\\\\]';
    else body += `\\${char}`;
  }
  return `doi-self:/${DOI_SELF_PREFIX}${body}/`;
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
  if (!/\p{Pd}/u.test(name)) return name.split(/[\s.]+/).filter(Boolean);

  return name.split(/\s+/).flatMap((word) => {
    const parts = word.split(/\p{Pd}/u);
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
  for (let i = 0; i < query.length; i++) {
    const char = query.charAt(i);
    if (char === '\\') {
      i++;
    } else if (inQuote) {
      if (char === '"') inQuote = false;
    } else if (char === '"') {
      inQuote = true;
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
