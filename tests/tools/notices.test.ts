/**
 * @fileoverview The notice parts both search tools give when a request leaves spellings out: only the
 * accents a value does not type (#130), or every spelling but the value as typed (#117, #121, #156),
 * with DOI punctuation and bare-only PMID wording kept separate from text accent/apostrophe variants.
 * @module tests/tools/notices.test
 */

import { describe, expect, it } from 'vitest';
import { accentsLeftOutNotice, typedOnlyNotice } from '@/mcp-server/tools/notices.js';

describe('typedOnlyNotice', () => {
  it.each([
    [[], undefined, undefined, ''],
    [
      ['affiliation'],
      undefined,
      undefined,
      'affiliation matched only as typed, without accent, apostrophe, or other spelling variants, because adding them would make the request longer than ORCID accepts.',
    ],
    [
      ['credit names', 'the affiliation'],
      undefined,
      undefined,
      'credit names and the affiliation matched only as typed, without accent, apostrophe, or other spelling variants, because adding them would make the request longer than ORCID accepts.',
    ],
    [
      [],
      'doi',
      undefined,
      'doi matched only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts.',
    ],
    [
      ['given_name', 'family_name', 'keyword'],
      'doi',
      undefined,
      'given_name, family_name, and keyword matched only as typed, without accent, apostrophe, or other spelling variants, and doi only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), because adding those spellings would make the request longer than ORCID accepts.',
    ],
    [
      [],
      undefined,
      'pmid',
      'pmid matched only as a bare number, without label, URL, or space variants, because adding those variants would make the request longer than ORCID accepts.',
    ],
    [
      [],
      undefined,
      'the PMID',
      'the PMID matched only as a bare number, without label, URL, or space variants, because adding those variants would make the request longer than ORCID accepts.',
    ],
    [
      ['affiliation'],
      undefined,
      'pmid',
      'affiliation matched only as typed, without accent, apostrophe, or other spelling variants, and pmid only as a bare number, without label, URL, or space variants, because adding those variants would make the request longer than ORCID accepts.',
    ],
    [
      [],
      'doi',
      'pmid',
      'doi matched only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), and pmid only as a bare number, without label, URL, or space variants, because adding those spellings and variants would make the request longer than ORCID accepts.',
    ],
    [
      ['credit names', 'other names'],
      'the DOI',
      'the PMID',
      'credit names and other names matched only as typed, without accent, apostrophe, or other spelling variants, the DOI only as typed, without the other spellings of its punctuation (as is, percent-encoded, or as a character reference), and the PMID only as a bare number, without label, URL, or space variants, because adding those spellings and variants would make the request longer than ORCID accepts.',
    ],
  ])('names %j, DOI %j, and PMID %j', (texts, doi, pmid, notice) => {
    expect(typedOnlyNotice(texts, doi, pmid)).toBe(notice);
  });

  it('never describes a bare-only PMID with accent or apostrophe wording', () => {
    for (const label of ['pmid', 'the PMID']) {
      const notice = typedOnlyNotice([], undefined, label);
      expect(notice).not.toMatch(/accent|apostrophe/i);
      expect(notice).toContain('only as a bare number');
    }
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
