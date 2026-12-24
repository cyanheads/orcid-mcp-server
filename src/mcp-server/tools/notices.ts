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
 * the DOI that lost the other spellings of its punctuation (#121). Starts with the first name as
 * given; `''` when nothing was narrowed.
 */
export function typedOnlyNotice(texts: readonly string[], doi?: string): string {
  const doiPart =
    'only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference)';
  if (texts.length === 0) {
    return doi
      ? `${doi} matched ${doiPart}, because adding those spellings would make the request longer than ORCID accepts.`
      : '';
  }
  const textPart = `${andList.format(texts)} matched only as typed, without accent, apostrophe, or other spelling variants`;
  return doi
    ? `${textPart}, and ${doi} ${doiPart}, because adding those spellings would make the request longer than ORCID accepts.`
    : `${textPart}, because adding them would make the request longer than ORCID accepts.`;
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
