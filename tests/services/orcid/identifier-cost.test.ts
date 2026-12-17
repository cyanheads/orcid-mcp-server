/**
 * @fileoverview CPU bounds for caller-sized DOI, PMID, and ISSN input patterns and DOI normalization.
 * @module tests/services/orcid/identifier-cost.test
 */
import { describe, expect, it } from 'vitest';
import {
  DOI_INPUT_PATTERN,
  DOI_VALUE_PATTERN,
  ISSN_INPUT_PATTERN,
  normalizeDoi,
  PMID_INPUT_PATTERN,
} from '@/services/orcid/solr-query.js';
import { expectLinearCpu } from '../../helpers/cpu-growth.js';

describe('identifier grammar CPU bounds', { timeout: 30_000 }, () => {
  /** Thread CPU microseconds for repeated validation, excluding fixture allocation. */
  function measure(pattern: RegExp, value: string): number {
    pattern.test(value);
    const before = process.threadCpuUsage();
    for (let i = 0; i < 100; i++) pattern.test(value);
    const used = process.threadCpuUsage(before);
    return used.user + used.system;
  }

  it.each([
    ['DOI digit run', DOI_INPUT_PATTERN, (n: number) => `10.${'1'.repeat(n)}x`],
    ['DOI registrant digit run', DOI_INPUT_PATTERN, (n: number) => `10.${'1.'.repeat(n / 2)}x`],
    ['PMID digit run', PMID_INPUT_PATTERN, (n: number) => `${'1'.repeat(n)}x`],
    ['DOI whitespace', DOI_INPUT_PATTERN, (n: number) => `${' '.repeat(n)}x`],
    ['PMID whitespace', PMID_INPUT_PATTERN, (n: number) => `${' '.repeat(n)}x`],
    ['DOI line ending', DOI_INPUT_PATTERN, (n: number) => `10.1/${'x'.repeat(n)}\ny`],
    ['DOI repeated breaks', DOI_INPUT_PATTERN, (n: number) => `10.1/${'x\n'.repeat(n / 2)}y`],
    ['PMID line ending', PMID_INPUT_PATTERN, (n: number) => `${'1'.repeat(n)}\ny`],
    ['PMID repeated breaks', PMID_INPUT_PATTERN, (n: number) => `${'1\n'.repeat(n / 2)}y`],
  ])('%s remains bounded across 5k to 320k', (_label, pattern, build) => {
    const times = new Map<number, number>();
    for (const size of [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000]) {
      const time = measure(pattern, build(size));
      expect(time).toBeLessThan(500_000);
      times.set(size, time);
    }
    // Whole-span digit-run comparisons avoid Bun's whitespace engine tier transition.
    if (_label.includes('digit run')) {
      expect(times.get(320_000)! / Math.max(times.get(5_000)!, 1)).toBeLessThan(256);
    }
  });

  describe('DOI_VALUE_PATTERN and normalizeDoi linear CPU growth (#91)', () => {
    const shapes: [string, (n: number) => string][] = [
      ['digit run ending in mismatch', (n) => `10.${'1'.repeat(n)}x`],
      ['registrant parts ending in mismatch', (n) => `10.${'1.'.repeat(n / 2)}x`],
      ['leading whitespace ending in mismatch', (n) => `${' '.repeat(n)}x`],
      ['prefix with whitespace and mismatch', (n) => `doi:${' '.repeat(n)}x`],
      ['valid DOI with trailing whitespace and mismatch', (n) => `10.1/x${' '.repeat(n)}y`],
      ['repeated DOI URL prefixes', (n) => 'https://doi.org/'.repeat(n / 16)],
      ['one long line ending in a break', (n) => `${'§1 x'.repeat(n / 4)}\ny`],
      ['breaks throughout', (n) => '  \r\n'.repeat(n / 4)],
    ];

    it.each(shapes)('DOI_VALUE_PATTERN grows linearly on %s', { timeout: 0 }, (_label, build) => {
      expectLinearCpu((value) => DOI_VALUE_PATTERN.test(value), build, { microsPerChar: 1 });
    });

    it.each(shapes)('normalizeDoi grows linearly on %s', { timeout: 0 }, (_label, build) => {
      expectLinearCpu(normalizeDoi, build, { microsPerChar: 1 });
    });

    /** Escaped DOI punctuation, which normalizeDoi decodes (#121). */
    const escapeShapes: [string, (n: number) => string][] = [
      ['ampersands with nothing after them', (n) => `10.1/${'&'.repeat(n)}`],
      ['one encoded-ampersand chain with no reference', (n) => `10.1/${'&amp;'.repeat(n / 5)}x`],
      [
        'one encoded-ampersand chain ending in a reference',
        (n) => `10.1/${'&amp;'.repeat(n / 5)}lt;`,
      ],
      ['references throughout', (n) => `10.1/${'&lt;&#62;'.repeat(n / 9)}`],
      ['encoded references throughout', (n) => `10.1/${'&amp;lt;&amp;#60;'.repeat(n / 17)}`],
      ['unclosed numeric references', (n) => `10.1/${'&#6'.repeat(n / 3)}`],
      ['percent signs', (n) => `10.1/${'%'.repeat(n)}`],
      ['truncated escapes', (n) => `10.1/${'%3'.repeat(n / 2)}`],
      ['percent escapes throughout', (n) => `10.1/${'%3C%2f%5B'.repeat(n / 9)}`],
      ['an escaped percent before each escape', (n) => `10.1/${'%253C'.repeat(n / 5)}`],
    ];

    it.each(escapeShapes)('normalizeDoi grows linearly on %s', { timeout: 0 }, (_label, build) => {
      expectLinearCpu(normalizeDoi, build, { microsPerChar: 1 });
    });

    it.each([
      ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`],
      ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4)],
    ])('ISSN_INPUT_PATTERN grows linearly on %s', { timeout: 0 }, (_label, build) => {
      expectLinearCpu((value) => ISSN_INPUT_PATTERN.test(value), build, { microsPerChar: 1 });
    });
  });
});
