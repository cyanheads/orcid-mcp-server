/**
 * @fileoverview Tests for the two-stage ORCID `/csv-search/` parser (#95): strict RFC 4180
 * framing, `\,`/`\\` institution unescaping, character-reference decoding before
 * deduplication (#120), rejection of malformed or HTML inputs, and linear CPU growth across
 * 5k–320k worst-case inputs.
 * @module tests/services/orcid/csv-search.test
 */

import { describe, expect, it } from 'vitest';
import {
  CSV_SEARCH_COLUMNS,
  CsvSearchParseError,
  parseCsvSearch,
  parseInstitutionCell,
} from '@/services/orcid/csv-search.js';
import { expectLinearCpu } from '../../helpers/cpu-growth.js';

const HEADER = CSV_SEARCH_COLUMNS.join(',');

/**
 * Live `/csv-search/` response captured from `pub.orcid.org` for `grant-numbers:R01GM*`,
 * `rows=5`, `start=0` (2026-12-06). Covers empty cells, escaped commas with trailing spaces,
 * within-list duplicates, and organizations appearing in both current and past lists.
 */
const LIVE_GRANT_CSV = [
  'orcid,current-institution-affiliation-name,past-institution-affiliation-name',
  '0000-0002-1665-4768,Feinstein Institute for Medical Research,"Cold Spring Harbor Laboratory,Yale University,Yale University,Marine Biological Laboratory,Dartmouth College,Warren Pharmaceuticals\\, Inc. ,Kenneth S. Warren Institute,University of Pennsylvania,Fox Chase Cancer Center,California Institute of Technology,California Institute of Technology"',
  '0000-0002-9544-0257,,"Stanford University,Colgate University,University of Rochester,University of Minnesota System"',
  '0000-0001-8340-4753,"Sanford Burnham Prebys Medical Discovery Institute,National Institutes of Health","Scripps Research Institute,University of California Irvine,University of California Santa Barbara,Sanford Burnham Prebys Medical Discovery Institute,Sanford Burnham Prebys Medical Discovery Institute,Scripps Research Institute,Scripps Research Institute,Journal of Biological Chemistry"',
  '0000-0002-0936-8421,"Penn State College of Medicine,Penn State College of Medicine,Penn State,Penn State College of Medicine,Brain and Behavior Research Foundation,Bard College,American Heart Association,Yale University School of Medicine,March of Dimes,Cystic Fibrosis Foundation,Leukemia Society of America","Harvard-MIT Division of Health Sciences and Technology,Stony Brook University,New York University,Bard College,Yale University,American Cancer Society"',
  '0000-0001-9287-145X,Stanford University School of Medicine,',
].join('\n');

describe('parseInstitutionCell (#95)', () => {
  it('returns empty array for empty or whitespace-only cells', () => {
    expect(parseInstitutionCell('')).toEqual([]);
    expect(parseInstitutionCell('   ')).toEqual([]);
    expect(parseInstitutionCell(', ,  ,')).toEqual([]);
  });

  it('unescapes \\, inside institution names and trims surrounding whitespace', () => {
    expect(
      parseInstitutionCell(
        'University of California\\, Berkeley, Warren Pharmaceuticals\\, Inc. ,MIT',
      ),
    ).toEqual(['University of California, Berkeley', 'Warren Pharmaceuticals, Inc.', 'MIT']);
  });

  it('unescapes \\\\ so an escaped backslash before a comma still splits items', () => {
    expect(parseInstitutionCell('Lab A\\\\,Lab B')).toEqual(['Lab A\\', 'Lab B']);
    expect(parseInstitutionCell('Lab A\\\\\\, Inc.,Lab B')).toEqual(['Lab A\\, Inc.', 'Lab B']);
  });

  it('keeps backslashes before other characters or at EOF literal', () => {
    expect(parseInstitutionCell('Dept\\nResearch,Org\\')).toEqual(['Dept\\nResearch', 'Org\\']);
  });

  it('deduplicates within one cell while preserving first-seen order', () => {
    expect(
      parseInstitutionCell('Yale University,MIT,Yale University,Stanford,MIT,Harvard'),
    ).toEqual(['Yale University', 'MIT', 'Stanford', 'Harvard']);
  });

  it('decodes character references after splitting and before trimming and deduplicating (#120)', () => {
    expect(
      parseInstitutionCell(
        'Rodriguez Franco &amp; cia S.C.S.,Rodriguez Franco & cia S.C.S.,Universidad Nacional Aut&#x00F3;noma de M&#x00E9;xico,Nanjing University of Information Science &amp;amp; Technology',
      ),
    ).toEqual([
      'Rodriguez Franco & cia S.C.S.',
      'Universidad Nacional Autónoma de México',
      'Nanjing University of Information Science & Technology',
    ]);
    // A decoded comma stays inside its item; a decoded no-break space is trimmed like a space.
    expect(parseInstitutionCell('Foo&#44; Inc.,&nbsp;Bar,Bar')).toEqual(['Foo, Inc.', 'Bar']);
    // Decode only: tag-shaped text survives.
    expect(parseInstitutionCell('Foo &lt;Bar&gt; Ltd,Foo <Bar> Ltd')).toEqual(['Foo <Bar> Ltd']);
  });
});

describe('parseCsvSearch (#95)', () => {
  it('parses the live-captured R01GM* CSV fixture with unescaping, trimming, and per-list dedup', () => {
    const map = parseCsvSearch(LIVE_GRANT_CSV);

    expect(map).toBeInstanceOf(Map);
    expect(map.size).toBe(5);

    expect(map.get('0000-0002-1665-4768')).toEqual({
      currentInstitutionNames: ['Feinstein Institute for Medical Research'],
      pastInstitutionNames: [
        'Cold Spring Harbor Laboratory',
        'Yale University',
        'Marine Biological Laboratory',
        'Dartmouth College',
        'Warren Pharmaceuticals, Inc.',
        'Kenneth S. Warren Institute',
        'University of Pennsylvania',
        'Fox Chase Cancer Center',
        'California Institute of Technology',
      ],
    });

    expect(map.get('0000-0002-9544-0257')).toEqual({
      currentInstitutionNames: [],
      pastInstitutionNames: [
        'Stanford University',
        'Colgate University',
        'University of Rochester',
        'University of Minnesota System',
      ],
    });

    // An organization may legitimately appear in both current and past lists.
    expect(map.get('0000-0001-8340-4753')).toEqual({
      currentInstitutionNames: [
        'Sanford Burnham Prebys Medical Discovery Institute',
        'National Institutes of Health',
      ],
      pastInstitutionNames: [
        'Scripps Research Institute',
        'University of California Irvine',
        'University of California Santa Barbara',
        'Sanford Burnham Prebys Medical Discovery Institute',
        'Journal of Biological Chemistry',
      ],
    });

    expect(map.get('0000-0001-9287-145X')).toEqual({
      currentInstitutionNames: ['Stanford University School of Medicine'],
      pastInstitutionNames: [],
    });
  });

  it('decodes the live rows that carry character references (#120)', () => {
    // Captured from `pub.orcid.org` `/csv-search/` (2026-12-16).
    const csv = [
      HEADER,
      '0000-0002-1453-7963,,Universidad Nacional Aut&#x00F3;noma de M&#x00E9;xico',
      '0000-0001-9171-2553,,"COLEGIO TABORA IED,HOGARES SI A LA VIDA,Universidad Manuela Beltrán,Universidad Manuela Beltrán,Rodriguez Franco &amp; cia S.C.S.,odriguez Franco &amp; cia S.C.S.,Rodriguez Franco &amp; cia S.C.S.,Universidad Manuela Beltrán,CISCO NETWORKING ACADEMY,CISCO NETWORKING ACADEMY"',
      '0000-0002-6327-8339,Beijing Normal University,Nanjing University of Information Science &amp;amp; Technology',
    ].join('\n');
    const map = parseCsvSearch(csv);
    expect(map.get('0000-0002-1453-7963')).toEqual({
      currentInstitutionNames: [],
      pastInstitutionNames: ['Universidad Nacional Autónoma de México'],
    });
    expect(map.get('0000-0001-9171-2553')?.pastInstitutionNames).toEqual([
      'COLEGIO TABORA IED',
      'HOGARES SI A LA VIDA',
      'Universidad Manuela Beltrán',
      'Rodriguez Franco & cia S.C.S.',
      'odriguez Franco & cia S.C.S.',
      'CISCO NETWORKING ACADEMY',
    ]);
    expect(map.get('0000-0002-6327-8339')).toEqual({
      currentInstitutionNames: ['Beijing Normal University'],
      pastInstitutionNames: ['Nanjing University of Information Science & Technology'],
    });
  });

  it('handles CRLF and LF line endings with or without a trailing newline', () => {
    const crlf = `${HEADER}\r\n0000-0001-9287-145X,Stanford,\r\n`;
    const noTrailing = `${HEADER}\n0000-0001-9287-145X,Stanford,`;
    const expected = { currentInstitutionNames: ['Stanford'], pastInstitutionNames: [] };

    expect(parseCsvSearch(crlf).get('0000-0001-9287-145X')).toEqual(expected);
    expect(parseCsvSearch(noTrailing).get('0000-0001-9287-145X')).toEqual(expected);
  });

  it('returns an empty Map for a header-only CSV response', () => {
    expect(parseCsvSearch(`${HEADER}\n`).size).toBe(0);
    expect(parseCsvSearch(`${HEADER}\r\n`).size).toBe(0);
    expect(parseCsvSearch(HEADER).size).toBe(0);
  });

  it('handles RFC 4180 escaped quotes and embedded newlines inside quoted fields', () => {
    const csv = `${HEADER}\r\n0000-0002-1825-0097,"Institute of ""Bio"" Science,Line 1\nLine 2","Org ""A""\\, Inc."\r\n`;
    expect(parseCsvSearch(csv).get('0000-0002-1825-0097')).toEqual({
      currentInstitutionNames: ['Institute of "Bio" Science', 'Line 1\nLine 2'],
      pastInstitutionNames: ['Org "A", Inc.'],
    });
  });

  it('canonicalizes lowercase check-digit ORCID iDs as Map keys', () => {
    const csv = `${HEADER}\n0000-0001-9287-145x,Stanford,MIT\n`;
    const map = parseCsvSearch(csv);
    expect(map.has('0000-0001-9287-145X')).toBe(true);
    expect(map.get('0000-0001-9287-145X')).toEqual({
      currentInstitutionNames: ['Stanford'],
      pastInstitutionNames: ['MIT'],
    });
  });

  it('uses a Map and handles prototype-property names safely as institution names', () => {
    const csv = `${HEADER}\n0000-0002-1825-0097,"__proto__,constructor,toString","hasOwnProperty"\n`;
    const map = parseCsvSearch(csv);
    expect(map.get('0000-0002-1825-0097')).toEqual({
      currentInstitutionNames: ['__proto__', 'constructor', 'toString'],
      pastInstitutionNames: ['hasOwnProperty'],
    });
  });

  it.each([
    ['empty body', ''],
    ['HTML response', '<!DOCTYPE html><html><body>500 Error</body></html>'],
    ['JSON response', '{"group":[]}'],
    ['wrong header columns', 'orcid,given-names,family-name\n0000-0002-1825-0097,A,B\n'],
    [
      'wrong header column order',
      'orcid,past-institution-affiliation-name,current-institution-affiliation-name\n',
    ],
    ['missing header column', 'orcid,current-institution-affiliation-name\n'],
    ['too few columns in data row', `${HEADER}\n0000-0002-1825-0097,Stanford\n`],
    ['too many columns in data row', `${HEADER}\n0000-0002-1825-0097,Stanford,MIT,Extra\n`],
    ['trailing blank line', `${HEADER}\n0000-0002-1825-0097,Stanford,MIT\n\n`],
    ['unclosed quoted field', `${HEADER}\n0000-0002-1825-0097,"Stanford,MIT\n`],
    [
      'unexpected character after closing quote',
      `${HEADER}\n0000-0002-1825-0097,"Stanford"x,MIT\n`,
    ],
    ['unexpected quote inside unquoted field', `${HEADER}\n0000-0002-1825-0097,Stan"ford,MIT\n`],
    ['bare CR outside quoted field', `${HEADER}\r0000-0002-1825-0097,Stanford,MIT`],
    ['malformed ORCID iD', `${HEADER}\nnot-an-orcid,Stanford,MIT\n`],
    ['bad ISO 7064 check digit', `${HEADER}\n0000-0000-0000-0000,Stanford,MIT\n`],
  ])('rejects %s with CsvSearchParseError', (_label, input) => {
    expect(() => parseCsvSearch(input)).toThrow(CsvSearchParseError);
  });

  describe('scan cost', () => {
    /** Run `parseCsvSearch`, catching expected parse errors so invalid inputs time the full scan. */
    function scan(input: string): number {
      try {
        return parseCsvSearch(input).size;
      } catch (err) {
        if (err instanceof CsvSearchParseError) return -1;
        throw err;
      }
    }

    it.each([
      [
        'long unclosed quoted field',
        (n: number) => `${HEADER}\n0000-0002-1825-0097,"${'a'.repeat(n)}`,
        320_000,
      ],
      [
        'long \\, escape run',
        (n: number) => `${HEADER}\n0000-0002-1825-0097,"${'\\,'.repeat(n / 2)}",\n`,
        320_000,
      ],
      [
        'long \\\\ escape run',
        (n: number) => `${HEADER}\n0000-0002-1825-0097,"${'\\\\'.repeat(n / 2)}",\n`,
        320_000,
      ],
      [
        'long escaped quote run',
        (n: number) => `${HEADER}\n0000-0002-1825-0097,"${'""'.repeat(n / 2)}",\n`,
        320_000,
      ],
      [
        'many valid rows',
        (n: number) => {
          const row = '0000-0002-1825-0097,Stanford,MIT\n';
          return `${HEADER}\n${row.repeat(Math.ceil(n / row.length))}`;
        },
        320_000,
      ],
      [
        'references nested three deep in one cell',
        (n: number) => `${HEADER}\n0000-0002-1825-0097,"${'&amp;amp;ndash;,'.repeat(n / 16)}",\n`,
        320_000,
      ],
      [
        'one reference nested the whole cell',
        (n: number) => `${HEADER}\n0000-0002-1825-0097,"&${'amp;'.repeat(n / 4)}lt;",\n`,
        320_000,
      ],
      ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`, 320_000],
      ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4), 320_000],
    ])('grows linearly on %s', { timeout: 0 }, (_label, build, maxSize) => {
      expectLinearCpu(scan, build, { maxSize, microsPerChar: 1 });
    });
  });
});
