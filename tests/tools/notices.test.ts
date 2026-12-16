/**
 * @fileoverview The notice part both search tools give when a request is sent with each value only
 * as typed (#117, #121): what each narrowed value lost, the DOI's escaped punctuation apart from
 * the accent and apostrophe variants of every other value.
 * @module tests/tools/notices.test
 */

import { describe, expect, it } from 'vitest';
import { typedOnlyNotice } from '@/mcp-server/tools/notices.js';

describe('typedOnlyNotice', () => {
  it.each([
    [[], undefined, ''],
    [
      ['affiliation'],
      undefined,
      'affiliation matched only as typed, without accent or apostrophe variants, because adding them would make the request longer than ORCID accepts.',
    ],
    [
      ['credit names', 'the affiliation'],
      undefined,
      'credit names and the affiliation matched only as typed, without accent or apostrophe variants, because adding them would make the request longer than ORCID accepts.',
    ],
    [
      [],
      'doi',
      'doi matched only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts.',
    ],
    [
      ['given_name', 'family_name', 'keyword'],
      'doi',
      'given_name, family_name, and keyword matched only as typed, without accent or apostrophe variants, and doi only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts.',
    ],
  ])('names %j and DOI %j', (texts, doi, notice) => {
    expect(typedOnlyNotice(texts, doi)).toBe(notice);
  });
});
