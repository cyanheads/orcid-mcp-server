/**
 * @fileoverview The notice parts both search tools give when a request leaves spellings out: only the
 * accents a value does not type (#130), or every spelling but the value as typed (#117, #121), the
 * DOI's escaped punctuation apart from the accent and apostrophe variants of every other value.
 * @module tests/tools/notices.test
 */

import { describe, expect, it } from 'vitest';
import { accentsLeftOutNotice, typedOnlyNotice } from '@/mcp-server/tools/notices.js';

describe('typedOnlyNotice', () => {
  it.each([
    [[], undefined, ''],
    [
      ['affiliation'],
      undefined,
      'affiliation matched only as typed, without accent, apostrophe, or other spelling variants, because adding them would make the request longer than ORCID accepts.',
    ],
    [
      ['credit names', 'the affiliation'],
      undefined,
      'credit names and the affiliation matched only as typed, without accent, apostrophe, or other spelling variants, because adding them would make the request longer than ORCID accepts.',
    ],
    [
      [],
      'doi',
      'doi matched only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts.',
    ],
    [
      ['given_name', 'family_name', 'keyword'],
      'doi',
      'given_name, family_name, and keyword matched only as typed, without accent, apostrophe, or other spelling variants, and doi only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts.',
    ],
  ])('names %j and DOI %j', (texts, doi, notice) => {
    expect(typedOnlyNotice(texts, doi)).toBe(notice);
  });
});

describe('accentsLeftOutNotice (#130, #137)', () => {
  it('names each value with dual length/accent recovery guidance, and is empty when there is none', () => {
    expect(accentsLeftOutNotice([])).toBe('');
    expect(accentsLeftOutNotice(['family_name', 'affiliation'])).toBe(
      'family_name and affiliation matched as typed, without accents, and with either apostrophe, but in no other spelling, because adding the rest would make the request longer than ORCID accepts: shorten the longest value so every spelling fits, or type any missing accents.',
    );
  });
});
