/**
 * @fileoverview CPU bounds for caller-sized DOI, PMID, and ISSN input patterns, prefix stripping,
 * DOI normalization, and `doi-self`/`pmid-self` clause builders.
 * @module tests/services/orcid/identifier-cost.test
 */
import { describe, expect, it } from 'vitest';
import {
  DOI_INPUT_PATTERN,
  DOI_VALUE_PATTERN,
  doiInputClause,
  hasValidDoiSuffix,
  ISSN_INPUT_PATTERN,
  normalizeDoi,
  PMID_INPUT_PATTERN,
  pmidSelfClause,
  stripIdentifierPrefix,
} from '@/services/orcid/solr-query.js';
import { expectLinearCpu } from '../../helpers/cpu-growth.js';

const BASE_SIZE = 5_000;

/**
 * Least per-call thread CPU microseconds over three batches of `calls`, asserting the returned
 * value on each batch so unexpected match or parse outcomes fail loudly.
 */
function perCallMicros<T>(
  run: (input: string) => T,
  input: string,
  calls: number,
  check: (result: T) => void,
): number {
  let least = Number.POSITIVE_INFINITY;
  for (let sample = 0; sample < 3; sample++) {
    const before = process.threadCpuUsage();
    let last!: T;
    for (let i = 0; i < calls; i++) last = run(input);
    const used = process.threadCpuUsage(before);
    check(last);
    least = Math.min(least, (used.user + used.system) / calls);
  }
  return least;
}

/**
 * Assert linear CPU growth across `5k` → `maxSize` (default `320k`, a 64× span): warm up ≥20
 * calls before timing, verify the parsed/matched result at every size, and re-measure the `5k`
 * baseline beside each larger size up to `ratioMaxSize`.
 */
function expectBoundedLinearCpu<T>(
  run: (input: string) => T,
  build: (size: number) => string,
  check: (result: T, size: number) => void,
  {
    maxSize = 320_000,
    microsPerChar = 1,
    ratioMaxSize = maxSize,
  }: { maxSize?: number; microsPerChar?: number; ratioMaxSize?: number } = {},
): void {
  const callsFor = (size: number) => Math.max(1, Math.round((16 * BASE_SIZE) / size));
  const base = build(BASE_SIZE);
  for (let i = 0; i < 25; i++) check(run(base), BASE_SIZE);
  for (let size = BASE_SIZE; size <= maxSize; size *= 2) {
    const input = size === BASE_SIZE ? base : build(size);
    const micros = perCallMicros(run, input, callsFor(size), (r) => check(r, size));
    expect(micros, `${size} characters`).toBeLessThan(microsPerChar * size);
    if (size > BASE_SIZE && size <= ratioMaxSize) {
      let leastGrowth = Number.POSITIVE_INFINITY;
      for (let pair = 0; pair < 2; pair++) {
        const baseline = perCallMicros(run, base, callsFor(BASE_SIZE), (r) => check(r, BASE_SIZE));
        const top = perCallMicros(run, input, callsFor(size), (r) => check(r, size));
        leastGrowth = Math.min(leastGrowth, top / Math.max(baseline, 1));
      }
      expect(leastGrowth, `${size}/${BASE_SIZE}`).toBeLessThan(4 * (size / BASE_SIZE));
    }
  }
}

describe('identifier grammar CPU bounds', () => {
  describe('DOI_INPUT_PATTERN and DOI_VALUE_PATTERN linear CPU growth (#91, #157)', () => {
    const doiShapes: [string, (n: number) => string, boolean, boolean][] = [
      ['digit run ending in mismatch', (n) => `10.${'1'.repeat(n)}x`, false, false],
      ['registrant parts ending in mismatch', (n) => `10.${'1.'.repeat(n / 2)}x`, false, false],
      ['leading whitespace ending in mismatch', (n) => `${' '.repeat(n)}x`, false, false],
      ['prefix with whitespace and mismatch', (n) => `doi:${' '.repeat(n)}x`, false, false],
      [
        'valid DOI with trailing whitespace and mismatch',
        (n) => `10.1/x${' '.repeat(n)}y`,
        false,
        false,
      ],
      ['repeated DOI URL prefixes', (n) => 'https://doi.org/'.repeat(n / 16), false, false],
      ['dot-only DOI suffix', (n) => `10.1/${'.'.repeat(n)}`, false, false],
      ['comma-dot-only DOI suffix', (n) => `10.1/${'.,'.repeat(n / 2)}`, false, false],
      [
        'valid DOI with long trailing period/comma run',
        (n) => `10.1/x${'.,'.repeat(n / 2)}`,
        true,
        true,
      ],
      [
        'leading dots + valid char + trailing dots + newline mismatch',
        (n) => `10.1/${'.'.repeat(n / 2)}x${'.,'.repeat(n / 4)}\ny`,
        false,
        false,
      ],
      ['DOI line ending in break', (n) => `10.1/${'x'.repeat(n)}\ny`, false, false],
      ['DOI repeated breaks', (n) => `10.1/${'x\n'.repeat(n / 2)}y`, false, false],
      ['one long line ending in a break', (n) => `${'§1 x'.repeat(n / 4)}\ny`, false, false],
      ['breaks throughout', (n) => '  \r\n'.repeat(n / 4), true, false],
    ];

    it.each(doiShapes)(
      'DOI_INPUT_PATTERN grows linearly on %s',
      { timeout: 0 },
      (_label, build, expectedInput) => {
        expectBoundedLinearCpu(
          (value) => DOI_INPUT_PATTERN.test(value),
          build,
          (matched) => expect(matched).toBe(expectedInput),
        );
      },
    );

    it.each(doiShapes)(
      'DOI_VALUE_PATTERN grows linearly on %s',
      { timeout: 0 },
      (_label, build, _expectedInput, expectedValue) => {
        expectBoundedLinearCpu(
          (value) => DOI_VALUE_PATTERN.test(value),
          build,
          (matched) => expect(matched).toBe(expectedValue),
        );
      },
    );
  });

  describe('PMID_INPUT_PATTERN linear CPU growth (#156)', () => {
    const pmidShapes: [string, (n: number) => string, boolean][] = [
      ['digit run ending in mismatch', (n) => `${'1'.repeat(n)}x`, false],
      ['leading whitespace ending in mismatch', (n) => `${' '.repeat(n)}x`, false],
      ['PMID + spaces + mismatch', (n) => `PMID${' '.repeat(n)}x`, false],
      ['PubMed + spaces + mismatch', (n) => `PubMed${' '.repeat(n)}x`, false],
      [
        'PubMed + spaces + PMID + spaces + mismatch',
        (n) => `PubMed${' '.repeat(n / 2)}PMID${' '.repeat(n / 2)}x`,
        false,
      ],
      ['repeated PubMed/PMID + spaces', (n) => `${'PubMed PMID '.repeat(n / 12)}x`, false],
      [
        'repeated PubMed URL prefixes',
        (n) => 'https://pubmed.ncbi.nlm.nih.gov/'.repeat(n / 32),
        false,
      ],
      [
        'valid digits with trailing spaces and mismatch',
        (n) => `PMID: ${'1'.repeat(n / 2)}${' '.repeat(n / 2)}x`,
        false,
      ],
      [
        'valid digits with trailing dot, spaces, and mismatch',
        (n) => `${'1'.repeat(n / 2)}.${' '.repeat(n / 2)}x`,
        false,
      ],
      ['valid PubMed PMID with long digit run', (n) => `PubMed PMID: ${'1'.repeat(n)}.`, true],
      ['one long line ending in a break', (n) => `${'1'.repeat(n)}\ny`, false],
      ['repeated digit breaks', (n) => `${'1\n'.repeat(n / 2)}y`, false],
      ['breaks throughout', (n) => '  \r\n'.repeat(n / 4), true],
      ['breaks throughout with mismatch', (n) => `${'  \r\n'.repeat(n / 4)}x`, false],
    ];

    it.each(pmidShapes)(
      'PMID_INPUT_PATTERN grows linearly on %s',
      { timeout: 0 },
      (_label, build, expected) => {
        expectBoundedLinearCpu(
          (value) => PMID_INPUT_PATTERN.test(value),
          build,
          (matched) => expect(matched).toBe(expected),
        );
      },
    );
  });

  describe('stripIdentifierPrefix, normalizeDoi, doiInputClause, and pmidSelfClause linear CPU growth (#91, #121, #156, #157)', () => {
    const doiStripShapes: [string, (n: number) => string, (size: number) => string][] = [
      ['long trailing period/comma run', (n) => `10.1/x${'.,'.repeat(n / 2)}`, () => '10.1/x'],
      ['dot-only DOI suffix', (n) => `10.1/${'.'.repeat(n)}`, () => '10.1/'],
      [
        'valid DOI with trailing whitespace and mismatch',
        (n) => `10.1/x${' '.repeat(n)}y`,
        (n) => `10.1/x${' '.repeat(n)}y`,
      ],
      [
        'repeated DOI URL prefixes',
        (n) => 'https://doi.org/'.repeat(n / 16),
        (n) => 'https://doi.org/'.repeat(n / 16 - 1),
      ],
      [
        'one long line ending in a break',
        (n) => `${'§1 x'.repeat(n / 4)}\ny`,
        (n) => `${'§1 x'.repeat(n / 4)}\ny`,
      ],
      ['breaks throughout', (n) => '  \r\n'.repeat(n / 4), () => ''],
    ];

    it.each(doiStripShapes)(
      "stripIdentifierPrefix('doi', ...) grows linearly on %s",
      { timeout: 0 },
      (_label, build, expected) => {
        expectBoundedLinearCpu(
          (value) => stripIdentifierPrefix('doi', value),
          build,
          (actual, size) => expect(actual).toBe(expected(size)),
        );
      },
    );

    it.each(doiStripShapes)(
      'normalizeDoi grows linearly on %s',
      { timeout: 0 },
      (_label, build, expected) => {
        expectBoundedLinearCpu(normalizeDoi, build, (actual, size) =>
          expect(actual).toBe(expected(size).toLowerCase()),
        );
      },
    );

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

    const doiSuffixCheckShapes: [string, (n: number) => string, boolean][] = [
      ['repeated encoded period references', (n) => `10.1234/${'&#46;'.repeat(n / 5)}`, false],
      [
        'repeated encoded period and comma references',
        (n) => `10.1234/${'&#46;&#44;'.repeat(n / 10)}`,
        false,
      ],
      ['repeated encoded space references', (n) => `10.1234/${'&#32;'.repeat(n / 5)}`, false],
      ['valid char followed by long trailing dots', (n) => `10.1234/a${'.,'.repeat(n / 2)}`, true],
      [
        'one long encoded-period line ending in a break',
        (n) => `10.1234/${'&#46;'.repeat(n / 5)}\ny`,
        true,
      ],
      ['breaks throughout', (n) => '  \r\n'.repeat(n / 4), false],
    ];

    it.each(doiSuffixCheckShapes)(
      'hasValidDoiSuffix grows linearly on %s',
      { timeout: 0 },
      (_label, build, expected) => {
        expectBoundedLinearCpu(hasValidDoiSuffix, build, (actual) => expect(actual).toBe(expected));
      },
    );

    const pmidStripShapes: [string, (n: number) => string, (size: number) => string][] = [
      ['PubMed + spaces + digits', (n) => `PubMed${' '.repeat(n)}23822820.`, () => '23822820'],
      [
        'repeated PubMed/PMID + spaces',
        (n) => `${'PubMed PMID '.repeat(n / 12)}1`,
        (n) => `${'PubMed PMID '.repeat(n / 12 - 1)}1`,
      ],
      [
        'repeated PubMed URL prefixes',
        (n) => 'https://pubmed.ncbi.nlm.nih.gov/'.repeat(n / 32),
        (n) => 'https://pubmed.ncbi.nlm.nih.gov/'.repeat(n / 32 - 1).slice(0, -1),
      ],
      ['long digit run', (n) => `${'1'.repeat(n)}.`, (n) => '1'.repeat(n)],
      [
        'one long line ending in a break',
        (n) => `${'§1 x'.repeat(n / 4)}\ny`,
        (n) => `${'§1 x'.repeat(n / 4)}\ny`,
      ],
      ['breaks throughout', (n) => '  \r\n'.repeat(n / 4), () => ''],
    ];

    it.each(pmidStripShapes)(
      "stripIdentifierPrefix('pmid', ...) grows linearly on %s",
      { timeout: 0 },
      (_label, build, expected) => {
        expectBoundedLinearCpu(
          (value) => stripIdentifierPrefix('pmid', value),
          build,
          (actual, size) => expect(actual).toBe(expected(size)),
        );
      },
    );

    const typedDoiShapes: [
      string,
      (n: number) => string,
      (actual: string, size: number) => void,
    ][] = [
      [
        'long trailing period/comma run',
        (n) => `10.1/x${'.,'.repeat(n / 2)}`,
        (actual) => expect(actual.endsWith('10\\.1\\/[xX][.,]*/')).toBe(true),
      ],
      [
        'encoded registrant slash with trailing period/comma run',
        (n) => `10.1%2Fx${'.,'.repeat(n / 2)}`,
        (actual) => expect(actual.endsWith('10\\.1\\/[xX][.,]*/')).toBe(true),
      ],
      [
        'repeated DOI prefixes',
        (n) => `${'doi:'.repeat(n / 4)}10.1/x`,
        (actual) => expect(actual.startsWith('doi-self:/')).toBe(true),
      ],
      [
        'long digit run',
        (n) => `10.1/${'1'.repeat(n)}`,
        (actual, size) => expect(actual.endsWith(`${'1'.repeat(size)}[.,]*/`)).toBe(true),
      ],
      [
        'one long line ending in a break',
        (n) => `10.1/${'x'.repeat(n)}\ny`,
        (actual) => expect(actual.startsWith('doi-self:/')).toBe(true),
      ],
      [
        'breaks throughout',
        (n) => '  \r\n'.repeat(n / 4),
        (actual) => expect(actual.endsWith('[.,]*/')).toBe(true),
      ],
    ];

    it.each(typedDoiShapes)(
      "doiInputClause(..., 'typed') grows linearly on %s",
      { timeout: 0 },
      (_label, build, check) => {
        expectBoundedLinearCpu((value) => doiInputClause(value, 'typed'), build, check);
      },
    );

    const pmidClauseShapes: [string, (n: number) => string][] = [
      ['long digit run', (n) => '1'.repeat(n)],
      ['one long line ending in a break', (n) => `${'§1 x'.repeat(n / 4)}\ny`],
      ['breaks throughout', (n) => '  \r\n'.repeat(n / 4)],
    ];

    it.each(pmidClauseShapes)(
      'pmidSelfClause grows linearly on %s',
      { timeout: 0 },
      (_label, build) => {
        expectBoundedLinearCpu(
          (value) => pmidSelfClause(value),
          build,
          (actual) =>
            expect(actual.startsWith('pmid-self:/') && actual.endsWith('[ .\\/]*/')).toBe(true),
        );
        expectBoundedLinearCpu(
          (value) => pmidSelfClause(value, 'typed'),
          build,
          (actual) => expect(actual.startsWith('pmid-self:"') && actual.endsWith('"')).toBe(true),
        );
      },
    );

    it.each([
      ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`],
      ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4)],
    ])('ISSN_INPUT_PATTERN grows linearly on %s', { timeout: 0 }, (_label, build) => {
      expectLinearCpu((value) => ISSN_INPUT_PATTERN.test(value), build, { microsPerChar: 1 });
    });
  });
});
