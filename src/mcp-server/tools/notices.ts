/**
 * @fileoverview Helpers the record and search tools share to compose the single `notice`
 * enrichment a call carries.
 * @module mcp-server/tools/notices
 */

/** The non-empty parts joined into one notice, in the order given; an empty string when none. */
export function joinNotices(...parts: (string | false | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

/** Joins items as an English "and" list: `a, b, and c`. */
export const andList = new Intl.ListFormat('en', { type: 'conjunction' });

/**
 * Notice part for a search sent with each value only as typed because every spelling would make
 * the request longer than ORCID accepts (#117): `texts` name the values that lost their spelling
 * variants (accents, apostrophes, `&apos;`, hyphen-joined names, and character references), `doi`
 * the DOI that lost the other spellings of its punctuation (#121), and `pmid` the PMID that
 * fell back to bare digits without label, URL, or space variants (#156). Starts with the first
 * name as given; `''` when nothing was narrowed.
 */
export function typedOnlyNotice(texts: readonly string[], doi?: string, pmid?: string): string {
  const doiPart =
    'only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference)';
  const pmidPart = 'only as a bare number, without label, URL, or space variants';
  const parts: string[] = [];
  if (texts.length > 0) {
    parts.push(
      `${andList.format(texts)} matched only as typed, without accent, apostrophe, or other spelling variants`,
    );
  }
  if (doi) parts.push(`${doi}${parts.length === 0 ? ' matched' : ''} ${doiPart}`);
  if (pmid) parts.push(`${pmid}${parts.length === 0 ? ' matched' : ''} ${pmidPart}`);
  if (parts.length === 0) return '';
  const joined =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
  const reason =
    doi && pmid
      ? 'those spellings and variants'
      : doi
        ? 'those spellings'
        : pmid
          ? 'those variants'
          : 'them';
  return `${joined}, because adding ${reason} would make the request longer than ORCID accepts.`;
}

/**
 * Notice part for a search that left out only the spellings a value does not type, accented (#130)
 * or, for an affiliation or keyword, with character references (#127, #145), because they would
 * make the request longer than ORCID accepts. `names` are the values that lost them. Starts with
 * the first name as given; `''` when there are none.
 */
export function accentsLeftOutNotice(names: readonly string[]): string {
  return names.length === 0
    ? ''
    : `${andList.format(names)} matched as typed, without accents, and with either apostrophe, but in no other spelling, because adding the rest would make the request longer than ORCID accepts: shorten the longest value so every spelling fits, or type any missing accents.`;
}

/**
 * Notice naming a page-size input a call reduced to its cap, e.g. `Requested limit 5000;
 * effective cap 1000 works.`; an empty string when `requested` is within `cap`.
 */
export function clampNotice(param: string, requested: number, cap: number, unit: string): string {
  return requested > cap ? `Requested ${param} ${requested}; effective cap ${cap} ${unit}.` : '';
}
