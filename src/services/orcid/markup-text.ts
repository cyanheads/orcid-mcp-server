/**
 * @fileoverview Plain-text boundary for the free text ORCID relays from depositing systems.
 * Work titles and abstracts arrive with inline HTML/JATS markup (`<i>`, `<sup>`, `<h4>`), and
 * titles, organization names, and biographies with HTML character references, some encoded more
 * than once (`&amp;ndash;`). The normalizers pass titles through `toPlainText` and other
 * text through `decodeEntities`, so no raw tag or reference reaches either client surface.
 * Mirrors the one-small-file-per-shared-concern pattern of `text-folding.ts`.
 * @module services/orcid/markup-text
 */

import { decodeHTMLStrict } from 'entities/decode';

/**
 * One markup tag: `<name …>`, `</name>`, or `<name/>`, where a name starts with a letter and
 * may carry a namespace prefix (`jats:italic`). A `<` not followed by a letter (`a < b`,
 * `p<0.05`) is text. Every quantifier stops at the next `<` or `>`, so a scan costs time
 * linear in the input, including input full of unclosed `<`. The name is captured, so
 * `split` interleaves it between the text segments.
 */
const TAG = /<\/?([A-Za-z][\w:.-]*)(?:\s[^<>]*)?\/?>/;

/**
 * Inline formatting elements, HTML and JATS, matched on the lowercased local name. These
 * mark up part of a word or phrase (`<sup>32</sup>P`, `un<i>bound</i>ed`), so removing one
 * joins its neighbours; every other tag, unknown ones included, separates them.
 */
const INLINE_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'bold',
  'cite',
  'code',
  'em',
  'font',
  'i',
  'italic',
  'mark',
  'monospace',
  's',
  'sc',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'u',
  'underline',
]);

const isInlineTag = (name: string) =>
  INLINE_TAGS.has(name.slice(name.lastIndexOf(':') + 1).toLowerCase());

/**
 * One link of an encoded-ampersand chain: an ampersand reference written without its own `&`
 * (`amp;`, `AMP;`, `#38;`, `#x26;`, leading zeros within the numeric digit limits), so `&`
 * followed by three links is `&` encoded three times. Sticky, matched one link at a time: a
 * quantified group over the alternation backtracks super-linearly on long chains in some
 * engines.
 */
const AMPERSAND_LINK = /amp;|AMP;|#0{0,5}38;|#[xX]0{0,4}26;/y;

/**
 * A character reference after its `&`, closed by `;`: decimal, hexadecimal, or named. A name
 * is a letter followed by letters and digits (`frac12`), at most 32 characters, past the
 * longest HTML name. Sticky, and every quantifier is bounded.
 */
const REFERENCE_BODY = /#(\d{1,7});|#[xX]([0-9A-Fa-f]{1,6});|[A-Za-z][A-Za-z0-9]{0,31};/y;

/** Most whole passes for nesting other than an ampersand chain. */
const DECODE_PASSES = 3;

/** A numeric reference's character, or the reference itself for 0, a surrogate, or > U+10FFFF. */
function decodeCodePoint(reference: string, codePoint: number): string {
  const valid =
    codePoint > 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff);
  return valid ? String.fromCodePoint(codePoint) : reference;
}

function decodeReference(reference: string, dec?: string, hex?: string): string {
  if (dec !== undefined) return decodeCodePoint(reference, Number.parseInt(dec, 10));
  if (hex !== undefined) return decodeCodePoint(reference, Number.parseInt(hex, 16));
  // `entities` looks names up in a trie of the HTML list, so `&constructor;` finds nothing.
  return decodeHTMLStrict(reference);
}

/**
 * One left-to-right pass: each `&` with its ampersand chain collapses to one `&`, then the
 * reference after it decodes; an unknown or invalid reference stays literal. Every `&` costs
 * bounded work past the characters it consumes. Returns `text` itself when nothing decodes.
 */
function decodePass(text: string): string {
  let out = '';
  let copied = 0;
  for (let at = text.indexOf('&'); at !== -1; at = text.indexOf('&', at)) {
    let end = at + 1;
    AMPERSAND_LINK.lastIndex = end;
    while (AMPERSAND_LINK.test(text)) end = AMPERSAND_LINK.lastIndex;
    let replacement = end > at + 1 ? '&' : undefined;
    REFERENCE_BODY.lastIndex = end;
    const body = REFERENCE_BODY.exec(text);
    if (body) {
      const reference = `&${body[0]}`;
      const decoded = decodeReference(reference, body[1], body[2]);
      if (decoded !== reference) {
        replacement = decoded;
        end = REFERENCE_BODY.lastIndex;
      }
    }
    if (replacement === undefined) {
      at += 1;
      continue;
    }
    out += text.slice(copied, at) + replacement;
    copied = end;
    at = end;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/**
 * Decode the HTML character references in `value`, decode only: tags, tag-shaped text, and
 * whitespace are kept as they are.
 *
 * - Named references follow the HTML list, case-sensitively (`&ndash;`, `&eacute;`, `&AMP;`,
 *   `&nbsp;` → U+00A0). An unknown name stays literal, as do `&NBSP;` and the names of
 *   `Object.prototype` properties.
 * - Decimal and hexadecimal references decode to their character; one naming 0, a surrogate,
 *   or a code point past U+10FFFF stays literal rather than becoming U+FFFD.
 * - Only a reference closed by `;` decodes: `&amp` and `&nbsp x` stay literal.
 * - A reference behind an encoded ampersand decodes fully at any depth: a chain of `&amp;`,
 *   `&#38;`, or `&#x26;` in any mix collapses to one `&` before the reference after it decodes
 *   (`&amp;amp;amp;ndash;` → `–`, `&amp;lt;` → `<`). A chain with no reference after it is one
 *   `&` (`AT&amp;amp;T` → `AT&T`); `&amp;notanentity;` → `&notanentity;`.
 * - Any other nesting decodes by repeating while a pass changes something, at most three
 *   passes. Each pass is one left-to-right scan whose output is no longer than its input, so
 *   the cost is linear in the input.
 *
 * Text with no complete reference is returned unchanged.
 */
export function decodeEntities(value: string): string {
  let text = value;
  for (let pass = 0; pass < DECODE_PASSES; pass++) {
    const decoded = decodePass(text);
    if (decoded === text) break;
    text = decoded;
  }
  return text;
}

/**
 * Reduce ORCID free text to plain text. Tags are removed generically and their enclosed
 * text kept. Where tags were removed, the text on either side is joined directly when every
 * removed tag was inline formatting and no whitespace sat beside them (`<sup>32</sup>P` →
 * `32P`); otherwise it is joined by exactly one space, so `<h4>Background</h4>Group` cannot
 * fuse into one word and `by  <i>in vivo</i>  editor` loses its doubled spaces. Nothing is
 * left at the start or end. Character references are then decoded by {@link decodeEntities}.
 * Whitespace away from a removed tag is untouched, so text with no tag and no reference passes
 * through byte-identical. Tags are stripped before references are decoded: an encoded
 * `&lt;i&gt;`, or `&amp;lt;i&amp;gt;`, is literal text and stays text rather than becoming a
 * tag to strip.
 *
 * @param value - Raw upstream text; `null` and `undefined` pass through as absent.
 * @returns The plain text, or `undefined` when nothing but markup and whitespace remains.
 */
export function toPlainText(value: string | null | undefined): string | undefined {
  if (!value) return;
  // Text segments at even indices, the captured tag names between them.
  const parts = value.split(TAG);
  let text = '';
  let spaced = false;
  for (const [i, part] of parts.entries()) {
    if (i % 2 === 1) {
      if (!isInlineTag(part)) spaced = true;
      continue;
    }
    const opened = i > 0 ? part.trimStart() : part;
    const segment = i < parts.length - 1 ? opened.trimEnd() : opened;
    if (opened.length < part.length) spaced = true;
    if (segment) {
      if (spaced && text) text += ' ';
      text += segment;
      spaced = false;
    }
    if (segment.length < opened.length) spaced = true;
  }
  return decodeEntities(text) || undefined;
}
