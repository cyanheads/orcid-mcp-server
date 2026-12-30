/**
 * @fileoverview Property-based fuzz coverage for every ORCID tool. Generated and
 * adversarial inputs are driven through the real handlers; the upstream is faked — a
 * generated works list and bulk-works payload, and a catch-all empty JSON response for
 * every other route — so a run exercises validation and normalization rather than the
 * network. A thrown McpError is a handled outcome — these assertions cover crashes,
 * client-visible stack or path leaks, and prototype pollution, plus the search input
 * contract, search and works paging, works filters and typeCounts, peer-review ISSN
 * filtering and paging, and work-detail batching.
 * @module tests/fuzz/tools.fuzz.test
 */

import type { FetchMockHarness } from '@cyanheads/mcp-ts-core/testing';
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { fuzzTool } from '@cyanheads/mcp-ts-core/testing/fuzz';
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orcidGetAffiliations } from '@/mcp-server/tools/definitions/get-affiliations.tool.js';
import { orcidGetFunding } from '@/mcp-server/tools/definitions/get-funding.tool.js';
import { orcidGetPeerReviews } from '@/mcp-server/tools/definitions/get-peer-reviews.tool.js';
import { orcidGetProfile } from '@/mcp-server/tools/definitions/get-profile.tool.js';
import { orcidGetResearchResources } from '@/mcp-server/tools/definitions/get-research-resources.tool.js';
import { orcidGetWorkDetail } from '@/mcp-server/tools/definitions/get-work-detail.tool.js';
import { orcidGetWorks } from '@/mcp-server/tools/definitions/get-works.tool.js';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import { orcidSearchResearchers } from '@/mcp-server/tools/definitions/search-researchers.tool.js';
import { everySpelling, spelledOut } from '../helpers/search-query.js';
import { initOrcidServiceForTests } from '../integration/orcid-api-fixtures.js';

/** Fixed seed keeps a failing run reproducible. */
const SEED = 20_260_824;

/** Works list size the faked `/works` route serves for every ORCID iD. */
const GENERATED_WORK_COUNT = 300;

/** Record size varies with the put-code, from a bare record to ~9 KB of abstract. */
const sizeFor = (code: number) => (code * 7_919) % 9_000;

/** Work types the generated works list cycles through, by position. */
const GENERATED_WORK_TYPES = ['journal-article', 'preprint', 'data-set', 'software'] as const;

/**
 * Type of the generated work at position `i`: every 13th is untyped (`undefined`), every 17th
 * (not divisible by 13) carries ORCID's literal `'undefined'` type, and the rest cycle through
 * {@link GENERATED_WORK_TYPES} so untyped and literal `'undefined'` stay distinct (#162).
 */
const generatedWorkType = (
  i: number,
): (typeof GENERATED_WORK_TYPES)[number] | 'undefined' | undefined => {
  if (i % 13 === 0) return undefined;
  if (i % 17 === 0) return 'undefined';
  return GENERATED_WORK_TYPES[i % GENERATED_WORK_TYPES.length]!;
};

/** Publication year of the generated work at position `i`; every fifth work is undated. */
const generatedWorkYear = (i: number) => (i % 5 === 4 ? undefined : 2015 + (i % 11));

/** Month of the generated work at position `i` (when dated); 6 every 3rd, else 0 (year-only). */
const generatedWorkMonth = (i: number) => (i % 3 === 0 ? 6 : 0);

/**
 * Effective `lastModifiedDate` epoch ms of the generated work group at position `i`: omitted
 * (`i % 11 === 0`) or `null` (`i % 11 === 1`) for 2 of every 11 works, else deterministic UTC
 * timestamps spanning 2020–2026 (#161).
 */
const generatedWorkLastModifiedMs = (i: number): number | undefined => {
  if (i % 11 === 0 || i % 11 === 1) return undefined;
  return Date.UTC(
    2020 + (i % 7),
    (i * 3) % 12,
    1 + (i % 28),
    i % 24,
    (i * 7) % 60,
    (i * 13) % 60,
    (i % 4) * 250,
  );
};

/**
 * Independent newest-first ordering of generated work indices `0..GENERATED_WORK_COUNT-1`:
 * `(year, month, 0)` descending, undated last, ties preserving ascending index order (#151).
 */
function compareGeneratedWorkIndices(a: number, b: number): number {
  const ya = generatedWorkYear(a);
  const yb = generatedWorkYear(b);
  if (ya === undefined && yb === undefined) return a - b;
  if (ya === undefined) return 1;
  if (yb === undefined) return -1;
  return yb - ya || generatedWorkMonth(b) - generatedWorkMonth(a) || a - b;
}

const ALL_GENERATED_WORK_INDICES = Array.from({ length: GENERATED_WORK_COUNT }, (_, i) => i);

const GENERATED_WORKS_NEWEST_FIRST_PUT_CODES = ALL_GENERATED_WORK_INDICES.toSorted(
  compareGeneratedWorkIndices,
).map((i) => i + 1);

type ExpectedTypeCount = { workType?: string; count: number };

/**
 * Independent `typeCounts` for a matched subset of generated work indices: descending `count`,
 * ascending ASCII `workType`, untyped (`workType === undefined`) last and distinct from literal
 * `'undefined'` (#162).
 */
function expectedTypeCountsFor(indices: readonly number[]): ExpectedTypeCount[] {
  const counts = new Map<string | undefined, number>();
  for (const i of indices) {
    const type = generatedWorkType(i);
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([typeA, countA], [typeB, countB]) => {
      if (countB !== countA) return countB - countA;
      if (typeA === undefined) return 1;
      if (typeB === undefined) return -1;
      return typeA < typeB ? -1 : typeA > typeB ? 1 : 0;
    })
    .map(([workType, count]) => (workType === undefined ? { count } : { workType, count }));
}

/** Assert every structural and exact `typeCounts` invariant on a works page (#162). */
function assertTypeCountsInvariants(
  actual: readonly ExpectedTypeCount[],
  matchedIndices: readonly number[],
): void {
  expect(actual).toEqual(expectedTypeCountsFor(matchedIndices));
  const sum = actual.reduce((acc, entry) => acc + entry.count, 0);
  expect(sum).toBe(matchedIndices.length);
  const seenKeys = new Set<string | undefined>();
  for (let idx = 0; idx < actual.length; idx++) {
    const entry = actual[idx]!;
    expect(entry.count).toBeGreaterThan(0);
    expect(seenKeys.has(entry.workType)).toBe(false);
    seenKeys.add(entry.workType);
    if (idx > 0) {
      const prev = actual[idx - 1]!;
      if (prev.count === entry.count) {
        // Untyped (`undefined`) sorts strictly after any typed entry, including literal `'undefined'`.
        expect(prev.workType).not.toBeUndefined();
        if (entry.workType !== undefined) {
          expect(prev.workType! < entry.workType).toBe(true);
        }
      } else {
        expect(prev.count).toBeGreaterThan(entry.count);
      }
    }
  }
}

/**
 * A work summary list sized like a prolific live record: titles and journals vary in
 * length with the put-code, some carry the inline markup ORCID relays, types include untyped
 * and literal `'undefined'`, publication dates vary (year, year-month, or none), and
 * `last-modified-date` covers omitted, `null`, single-deposit, and multi-deposit newer-secondary
 * timestamps (#161, #162).
 */
function generatedWorks() {
  return {
    group: Array.from({ length: GENERATED_WORK_COUNT }, (_, i) => {
      const workType = generatedWorkType(i);
      const lastModMs = generatedWorkLastModifiedMs(i);
      const multiDeposit = lastModMs !== undefined && i % 7 === 0;
      const preferredSummary = {
        'put-code': i + 1,
        title: {
          title: { value: `Work ${i} <i>in vivo</i> ${'t'.repeat(sizeFor(i + 1) / 20)}` },
        },
        ...(workType !== undefined && { type: workType }),
        ...(generatedWorkYear(i) !== undefined && {
          'publication-date': {
            year: { value: String(generatedWorkYear(i)) },
            month: i % 3 === 0 ? { value: '06' } : null,
          },
        }),
        ...(i % 11 === 1
          ? { 'last-modified-date': { value: null } }
          : lastModMs !== undefined
            ? {
                'last-modified-date': {
                  value: multiDeposit ? lastModMs - 86_400_000 : lastModMs,
                },
              }
            : {}),
        'journal-title': { value: `Journal ${'j'.repeat(i % 80)}` },
        'external-ids': {
          'external-id': [{ 'external-id-type': 'doi', 'external-id-value': `10.1/${i}` }],
        },
      };
      const summaries = multiDeposit
        ? [
            preferredSummary,
            {
              'put-code': GENERATED_WORK_COUNT + i + 1,
              // Non-preferred deposit carries a different type and the newest timestamp:
              // `typeCounts` must keep the preferred deposit's type while `lastModifiedDate`
              // takes the max across group and all deposits.
              type: 'other',
              'last-modified-date': { value: lastModMs },
            },
          ]
        : [preferredSummary];
      return {
        ...(i % 11 === 1
          ? { 'last-modified-date': null }
          : lastModMs !== undefined
            ? {
                'last-modified-date': {
                  value: multiDeposit ? lastModMs - 43_200_000 : lastModMs,
                },
              }
            : {}),
        'work-summary': summaries,
      };
    }),
  };
}

/**
 * Mirror the live bulk endpoint for the requested put-codes: one work per distinct code in
 * ascending order, an invalid-put-code error for codes divisible by 17, then an
 * invalid-put-code error for every repeated occurrence of a code (the live endpoint's answer
 * to a repeat, which the tool must never send).
 */
function generatedBulk(url: string) {
  const codes = (url.split('/works/')[1] ?? '').split(',').map(Number);
  const distinct = [...new Set(codes)].sort((a, b) => a - b);
  const invalid = (code: number) =>
    `400 Bad Request: The put code provided is not valid. Full validation error: '${code}' is not a valid put code`;
  return {
    bulk: [
      ...distinct
        .filter((code) => code % 17 !== 0)
        .map((code) => ({
          work: {
            'put-code': code,
            title: { title: { value: `Work ${code}` } },
            'short-description': `<h4>Abstract</h4>${'a'.repeat(sizeFor(code))}`,
          },
        })),
      ...distinct
        .filter((code) => code % 17 === 0)
        .map((code) => ({ error: { 'developer-message': invalid(code) } })),
      ...codes
        .filter((code, i) => codes.indexOf(code) !== i)
        .map((code) => ({ error: { 'developer-message': invalid(code) } })),
    ],
  };
}

/** Researchers the faked expanded-search route serves, in ORCID's order. */
const GENERATED_RESEARCHER_COUNT = 1_500;

/** Synthesize a distinct, ISO 7064 MOD 11-2 check-digit-valid ORCID iD from a row index. */
function validOrcidId(index: number): string {
  const digits15 = `00000001${String(index).padStart(7, '0')}`;
  let total = 0;
  for (const char of digits15) total = (total + Number(char)) * 2;
  const remainder = (12 - (total % 11)) % 11;
  const check = remainder === 10 ? 'X' : String(remainder);
  const full = `${digits15}${check}`;
  return `${full.slice(0, 4)}-${full.slice(4, 8)}-${full.slice(8, 12)}-${full.slice(12)}`;
}

/** An expanded-search registry whose record size varies with the position, as live data does. */
const generatedResearchers = Array.from({ length: GENERATED_RESEARCHER_COUNT }, (_, i) => ({
  'orcid-id': validOrcidId(i),
  ...(i % 9 !== 0 && { 'given-names': `Given ${'g'.repeat(i % 40)}` }),
  'family-names': 'Smith',
  ...(i % 4 === 0 && { 'credit-name': `G. Smith ${i}` }),
  'other-name': i % 3 === 0 ? [`Alias ${i}`, `Another alias ${i}`] : [],
  email: [],
  'institution-name': Array.from(
    { length: (i * 7) % 9 },
    (_, k) => `Institution ${k} ${'i'.repeat(i % 30)}`,
  ),
}));

/** Page the generated registry the way ORCID does: a slice at `start` of at most `rows`. */
function generatedSearch(url: string) {
  const params = new URL(url).searchParams;
  const start = Number(params.get('start') ?? 0);
  const rows = Number(params.get('rows') ?? 10);
  return {
    'expanded-result': generatedResearchers.slice(start, start + rows),
    'num-found': GENERATED_RESEARCHER_COUNT,
  };
}

/** Matching `/csv-search/` page for the generated registry, valid RFC 4180 CSV. */
function generatedCsvSearch(url: string): string {
  const params = new URL(url).searchParams;
  const start = Number(params.get('start') ?? 0);
  const rows = Number(params.get('rows') ?? 10);
  const lines = ['orcid,current-institution-affiliation-name,past-institution-affiliation-name'];
  for (const r of generatedResearchers.slice(start, start + rows)) {
    const insts = r['institution-name'];
    const current = insts.slice(0, 1).join(',');
    const past = insts.slice(1).join(',');
    lines.push(`${r['orcid-id']},"${current}","${past}"`);
  }
  return lines.join('\n');
}

/** ORCID iD whose bulk-works route serves {@link capPayload}, set per property run. */
const CAP_ORCID = '0000-0001-9161-999X';

/** The raw bulk-works payload the next `CAP_ORCID` request receives. */
let capPayload: unknown = { bulk: [] };

/** ORCID iD whose `/peer-reviews` route serves {@link peerReviewsPayload}, set per property run. */
const PEER_REVIEW_ORCID = validOrcidId(9_999_998);

/** The raw peer-reviews payload the next `PEER_REVIEW_ORCID` request receives. */
let peerReviewsPayload: unknown = { group: [] };

/** Synthesize an ISO 3297 check-digit-valid canonical ISSN (`XXXX-XXXX`, uppercase `X`). */
function canonicalIssn(seed: number): string {
  const first7 = String(seed).padStart(7, '0');
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(first7[i]) * (8 - i);
  const rem = (11 - (sum % 11)) % 11;
  const check = rem === 10 ? 'X' : String(rem);
  return `${first7.slice(0, 4)}-${first7.slice(4)}${check}`;
}

let http: FetchMockHarness;

beforeAll(() => {
  http = createFetchMock([
    {
      match: (request) => request.url.includes('/expanded-search/'),
      respond: (request) => Response.json(generatedSearch(request.url)),
    },
    {
      match: (request) => request.url.includes('/csv-search/'),
      respond: (request) =>
        new Response(generatedCsvSearch(request.url), {
          status: 200,
          headers: { 'Content-Type': 'text/csv;charset=UTF-8' },
        }),
    },
    {
      match: (request) => request.url.includes(`/${CAP_ORCID}/works/`),
      respond: () => Response.json(capPayload),
    },
    {
      match: (request) => request.url.endsWith(`/${PEER_REVIEW_ORCID}/peer-reviews`),
      respond: () => Response.json(peerReviewsPayload),
    },
    {
      match: (request) => request.url.includes('/works/'),
      respond: (request) => Response.json(generatedBulk(request.url)),
    },
    {
      match: (request) => request.url.endsWith('/works'),
      respond: () => Response.json(generatedWorks()),
    },
    {
      match: (request) => request.url.includes('/research-resource/'),
      respond: (request) =>
        Response.json({
          'put-code': Number(request.url.split('/').at(-1)),
          'resource-item': [
            {
              'resource-name': 'Allocation item',
              hosts: { organization: [{}, { name: 'Operator' }] },
            },
          ],
        }),
    },
    {
      match: (request) => request.url.includes('/funding/'),
      respond: (request) => Response.json({ 'put-code': Number(request.url.split('/').at(-1)) }),
    },
    {
      match: (request) => request.url.includes('/peer-review/'),
      respond: (request) => Response.json({ 'put-code': Number(request.url.split('/').at(-1)) }),
    },
    {
      match: (request) => request.url.endsWith('/person'),
      respond: () => Response.json({ name: null }),
    },
    {
      match: (request) =>
        [
          '/employments',
          '/educations',
          '/invited-positions',
          '/distinctions',
          '/memberships',
          '/qualifications',
          '/services',
        ].some((suffix) => request.url.endsWith(suffix)),
      respond: () => Response.json({ 'last-modified-date': null, 'affiliation-group': [] }),
    },
    { match: () => true, respond: () => Response.json({ group: [] }) },
  ]);
  http.install();
  initOrcidServiceForTests();
});

afterAll(() => {
  http.restore();
});

const tools = [
  orcidSearchResearchers,
  orcidResolveResearcher,
  orcidGetProfile,
  orcidGetWorks,
  orcidGetWorkDetail,
  orcidGetAffiliations,
  orcidGetFunding,
  orcidGetPeerReviews,
  orcidGetResearchResources,
];

describe('ORCID tool fuzz', () => {
  it('caps every accepted resolver read size and rejects values past the hard ceiling before I/O', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 10_001 }), async (rows) => {
        const before = http.calls.length;
        const result = await runToolContract(orcidResolveResearcher, { name: 'Given Smith', rows });
        if (rows > 10_000) {
          expect(result.isError).toBe(true);
          expect(http.calls.length).toBe(before);
        } else {
          expect(result.isError).toBeFalsy();
          const calls = http.calls.slice(before);
          expect(calls.length).toBeGreaterThan(0);
          for (const call of calls)
            expect(new URL(call.request.url).searchParams.get('rows')).toBe(
              String(Math.min(rows, 20)),
            );
          if (rows > 20) {
            expect(result.structuredContent).toMatchObject({
              notice: expect.stringContaining(String(rows)),
            });
            expect(JSON.stringify(result.content)).toContain(String(rows));
          }
        }
      }),
      { seed: SEED, numRuns: 50, examples: [[1], [20], [21], [10_000], [10_001]] },
    );
  });
  for (const definition of tools) {
    it(`keeps ${definition.name} safe across generated and adversarial inputs`, async () => {
      const before = http.calls.length;
      const report = await fuzzTool(definition, {
        numRuns: 200,
        numAdversarial: 30,
        seed: SEED,
      });

      expect(report.crashes).toHaveLength(0);
      expect(report.leaks).toHaveLength(0);
      expect(report.prototypePollution).toBe(false);
      // Generated inputs pass validation often enough to drive the handler upstream.
      expect(http.calls.length).toBeGreaterThan(before);
    });
  }
});

/**
 * The search input contract (#34, #42, #44): a call is accepted exactly when at least one
 * field is non-blank after trimming and DOI/PMID URL-prefix stripping, no supplied anchor
 * is malformed or prefix-only, and an accepted call
 * sends a query with one clause per non-blank field — never `*:*`, never an empty clause.
 * Each generated value records whether it is blank, independently of the code under test.
 */
describe('orcid_search_researchers input contract', () => {
  type Gen = { value?: string; blank: boolean; invalid?: boolean };

  const blankText = fc.constantFrom('', ' ', '   ', '\t', ' \n ');
  const maybe = (arb: fc.Arbitrary<Gen>) =>
    fc.option(arb, { nil: undefined }).map((g) => g ?? { blank: true });
  const text = (content: fc.Arbitrary<string>) =>
    maybe(
      fc.oneof(
        blankText.map((value) => ({ value, blank: true })),
        fc
          .tuple(blankText, content, blankText)
          .map(([pad, body, tail]) => ({ value: `${pad}${body}${tail}`, blank: false })),
      ),
    );
  const prefixed = (prefixes: string[], body: fc.Arbitrary<string>) =>
    maybe(
      fc.tuple(fc.constantFrom(...prefixes), fc.oneof(blankText, body)).map(([prefix, rest]) => ({
        value: `${prefix}${rest}`,
        blank: rest.trim() === '',
        invalid: prefix !== '' && rest.trim() === '',
      })),
    );

  const word = fc.stringMatching(/^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ '"()&/-]{0,15}$/);
  /**
   * A ROR ID with valid check digits (`98 − (n × 100 mod 97)` over the six Crockford base32
   * characters), in any accepted form: bare or behind a ror.org prefix, either letter case,
   * with or without a trailing slash.
   */
  const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';
  const rorId = fc
    .tuple(
      fc.integer({ min: 0, max: 32 ** 6 - 1 }),
      fc.constantFrom('', 'ror.org/', 'https://ror.org/', 'http://www.ror.org/'),
      fc.boolean(),
      fc.constantFrom('', '/'),
    )
    .map(([n, prefix, upper, slash]) => {
      let body = '';
      for (let v = n, i = 0; i < 6; i++, v = Math.floor(v / 32)) body = CROCKFORD[v % 32] + body;
      const id = `0${body}${String(98 - ((n * 100) % 97)).padStart(2, '0')}`;
      return `${prefix}${upper ? id.toUpperCase() : id}${slash}`;
    });
  /** An ISO 3297 check-digit-valid ISSN in any accepted caller form. */
  const issn = fc
    .tuple(
      fc.integer({ min: 0, max: 9_999_999 }),
      fc.constantFrom('', 'issn:', 'ISSN:', 'Issn:'),
      fc.boolean(),
      fc.boolean(),
    )
    .map(([n, prefix, hyphen, lowerX]) => {
      const canonical = canonicalIssn(n);
      const cased = lowerX ? canonical.toLowerCase() : canonical;
      const body = hyphen ? cased : cased.replaceAll('-', '');
      return `${prefix}${body}`;
    });
  const DOI_PREFIXES = [
    '',
    'https://doi.org/',
    'http://dx.doi.org/',
    'doi.org/',
    'doi:',
    'DOI: ',
    'HTTPS://DOI.ORG/',
  ] as const;
  const doiField = maybe(
    fc.oneof(
      {
        weight: 1,
        arbitrary: fc.tuple(fc.constantFrom(...DOI_PREFIXES), blankText).map(([prefix, rest]) => ({
          value: `${prefix}${rest}`,
          blank: true,
          invalid: prefix !== '',
        })),
      },
      {
        weight: 1,
        // Dot/comma-only DOI suffixes must be rejected (#157).
        arbitrary: fc
          .tuple(
            fc.constantFrom(...DOI_PREFIXES),
            fc.constantFrom('10.1000/.', '10.1000/..', '10.1000/.,', '10.1000/,,,'),
          )
          .map(([prefix, bad]) => ({
            value: `${prefix}${bad}`,
            blank: false,
            invalid: true,
          })),
      },
      {
        weight: 4,
        // Valid DOI suffix holds >=1 char other than `.`/`,`, with optional trailing `.`/`,` (#157).
        arbitrary: fc
          .tuple(
            fc.constantFrom(...DOI_PREFIXES),
            fc.stringMatching(/^10\.\d{4,5}\/[.,]{0,2}[A-Za-z0-9_;()-][A-Za-z0-9._;()-]{0,13}$/),
            fc.constantFrom('', '.', ',', '.,'),
          )
          .map(([prefix, body, trail]) => ({
            value: `${prefix}${body}${trail}`,
            blank: false,
            invalid: false,
          })),
      },
    ),
  );
  const fields = {
    given_name: text(word),
    family_name: text(word),
    affiliation: text(word),
    keyword: text(word),
    ror_id: text(rorId),
    doi: doiField,
    pmid: prefixed(
      [
        '',
        'https://pubmed.ncbi.nlm.nih.gov/',
        'https://www.ncbi.nlm.nih.gov/pubmed/',
        'https://ncbi.nlm.nih.gov/pubmed/',
        'pubmed.ncbi.nlm.nih.gov/',
        'PMID: ',
        'PMID ',
        'PubMed: ',
        'PubMed ',
        'PubMed ID: ',
        'PubMed-ID: ',
        'PubMed PMID: ',
      ],
      fc.stringMatching(/^[1-9]\d{0,8}(?:\/|\.)?$/),
    ),
    grant_number: text(fc.stringMatching(/^[A-Z0-9][A-Za-z0-9/-]{0,15}$/)),
    external_id: text(fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/)),
    peer_review_issn: text(issn),
    query: text(
      fc.constantFrom(
        'email:*berkeley.edu',
        'given-names:Jo*',
        'keyword:crispr',
        'given-names:Jo* OR keyword:crispr',
        '-keyword:crispr',
      ),
    ),
  };

  /** Affiliation Solr field compiled from `affiliation` for each `affiliation_status` (#158). */
  const AFFILIATION_FIELDS = {
    any: 'affiliation-org-name',
    current: 'current-institution-affiliation-name',
    past: 'past-institution-affiliation-name',
  } as const;
  const ALL_AFFILIATION_FIELDS = Object.values(AFFILIATION_FIELDS);
  const affiliationStatusArb = fc.constantFrom(
    undefined,
    'any' as const,
    'current' as const,
    'past' as const,
  );

  /**
   * Field → the clause its non-blank value compiles to. A given or family name, affiliation, or
   * keyword is a phrase in its own field, or a group of its spellings (#117); a given name of
   * only initials (the generator emits single letters) compiles to `given-names:J*` terms
   * instead (#53), a DOI compiles to a regex term ending in `[.,]*` (#84, #157), and a PMID
   * compiles to an anchored regex term (#156). `affiliation` resolves dynamically from
   * `affiliation_status` (#158). A raw query's `given-names:Jo*` matches none of these forms.
   */
  const STATIC_CLAUSE: Partial<Record<keyof typeof fields, RegExp>> = {
    given_name: /(?:^| )given-names:(?:[("]|\p{L}\p{M}*\*)/u,
    family_name: /(?:^| )family-name:[("]/,
    keyword: /keyword:[("]/,
    ror_id: /ror-org-id:"/,
    doi: /doi-self:\/(?:\\\/|[^/\s])*\[.,\]\*\//,
    pmid: /pmid-self:\/ \*(?:\\\/|[^/])*[0-9]+\[ \.\\\/\]\*\//,
    grant_number: /grant-numbers:"/,
    external_id: /external-id-reference:"/,
    peer_review_issn: /peer-review-group-id:"issn\\:/,
  };

  /** Non-affiliation fields checked in `every`, less the two a generated raw query names itself. */
  const STATIC_EVERY_FIELD = [
    ['family_name', 'family-name'],
    ['ror_id', 'ror-org-id'],
    ['doi', 'doi-self'],
    ['pmid', 'pmid-self'],
    ['grant_number', 'grant-numbers'],
    ['external_id', 'external-id-reference'],
    ['peer_review_issn', 'peer-review-group-id'],
  ] as const satisfies readonly (readonly [keyof typeof fields, string])[];

  it('accepts exactly the calls with a non-blank field and compiles one clause per such field', async () => {
    const outcomes = {
      accepted: 0,
      rejected: 0,
      initials: 0,
      currentAff: 0,
      pastAff: 0,
      statusRejected: 0,
      dotCommaDoiRejected: 0,
    };
    await fc.assert(
      fc.property(
        fc.record({ generated: fc.record(fields), affiliationStatus: affiliationStatusArb }),
        async ({ generated, affiliationStatus }) => {
          const raw: Record<string, unknown> = Object.fromEntries(
            Object.entries(generated).flatMap(([key, g]) =>
              g.value === undefined ? [] : [[key, g.value]],
            ),
          );
          if (affiliationStatus !== undefined) raw.affiliation_status = affiliationStatus;
          const nonBlank = (Object.keys(fields) as (keyof typeof fields)[]).filter(
            (key) => !generated[key].blank,
          );
          const statusNeedsAffiliation =
            (affiliationStatus === 'current' || affiliationStatus === 'past') &&
            generated.affiliation.blank;
          const hasInvalidField = Object.values(generated).some((value) => value.invalid);

          const parsed = orcidSearchResearchers.input.safeParse(raw);
          expect(parsed.success).toBe(
            nonBlank.length > 0 && !statusNeedsAffiliation && !hasInvalidField,
          );
          if (!parsed.success) {
            outcomes.rejected++;
            if (statusNeedsAffiliation) outcomes.statusRejected++;
            if (generated.doi.invalid && !generated.doi.blank) outcomes.dotCommaDoiRejected++;
            return;
          }
          outcomes.accepted++;

          const before = http.calls.length;
          const ctx = createMockContext({ errors: orcidSearchResearchers.errors });
          await orcidSearchResearchers.handler(parsed.data, ctx);
          const sent = new URL(http.calls[before]!.request.url).searchParams.get('q') ?? '';
          const q = spelledOut(sent);
          const every = everySpelling(sent);

          expect(q).not.toBe('');
          expect(q).not.toBe('*:*');
          expect(q.split(' AND ').filter((clause) => clause === '')).toEqual([]);
          for (const [key, clause] of Object.entries(STATIC_CLAUSE)) {
            if (!clause) continue;
            expect(clause.test(q), `${key} in ${q}`).toBe(
              nonBlank.includes(key as keyof typeof fields),
            );
          }

          const activeAffField = AFFILIATION_FIELDS[affiliationStatus ?? 'any'];
          const inactiveAffFields = ALL_AFFILIATION_FIELDS.filter((f) => f !== activeAffField);
          const hasAffiliation = nonBlank.includes('affiliation');
          expect(new RegExp(`${activeAffField}:[("]`).test(q), `${activeAffField} in ${q}`).toBe(
            hasAffiliation,
          );
          for (const inactive of inactiveAffFields) {
            expect(q.includes(`${inactive}:`), `${inactive} in ${q}`).toBe(false);
          }
          if (hasAffiliation && affiliationStatus === 'current') outcomes.currentAff++;
          if (hasAffiliation && affiliationStatus === 'past') outcomes.pastAff++;

          // The half that matches every spelling (#130) constrains exactly the same fields.
          if (every !== undefined) {
            for (const [key, field] of STATIC_EVERY_FIELD) {
              expect(every.includes(`${field}:`), `${field} in ${every}`).toBe(
                nonBlank.includes(key),
              );
            }
            expect(every.includes(`${activeAffField}:`), `${activeAffField} in ${every}`).toBe(
              hasAffiliation,
            );
            for (const inactive of inactiveAffFields) {
              expect(every.includes(`${inactive}:`), `${inactive} in ${every}`).toBe(false);
            }
          }
          if (/given-names:\p{L}\p{M}*\*/u.test(q)) outcomes.initials++;
          // The raw query closes the clause list: verbatim when alone, else one AND-ed group —
          // except an exclusion-only query, which ORCID matches only ungrouped (#61).
          const rawQuery = generated.query.blank ? undefined : generated.query.value?.trim();
          if (rawQuery) {
            if (nonBlank.length === 1) {
              expect(q).toBe(rawQuery);
            } else {
              const clause = rawQuery.startsWith('-') ? rawQuery : `(${rawQuery})`;
              expect(q.endsWith(` AND ${clause}`)).toBe(true);
              // Ahead of every accent clause, which would drop a later phrase's slop (#130).
              if (every !== undefined) expect(every).toContain(`${clause} AND `);
            }
          }
        },
      ),
      { numRuns: 300, seed: SEED },
    );

    // Every branch of the contract was exercised, not vacuously skipped.
    expect(outcomes.accepted).toBeGreaterThan(50);
    expect(outcomes.rejected).toBeGreaterThan(0);
    expect(outcomes.initials).toBeGreaterThan(0);
    expect(outcomes.currentAff).toBeGreaterThan(5);
    expect(outcomes.pastAff).toBeGreaterThan(5);
    expect(outcomes.statusRejected).toBeGreaterThan(5);
    expect(outcomes.dotCommaDoiRejected).toBeGreaterThan(5);
  });
});

/**
 * The search page size (#79): for any page request, a response returns min(rows, 1,000)
 * results — fewer only at the end of the matches — as a contiguous run of ORCID's order
 * starting at `start`, and reports nextStart exactly where the next page begins.
 */
describe('search page size', () => {
  it('orcid_search_researchers: every page is full until the end and continues exactly where it stopped', async () => {
    const before = http.calls.length;
    let clampedPages = 0;

    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10000 }),
        fc.integer({ min: 0, max: GENERATED_RESEARCHER_COUNT + 20 }),
        async (rows, start) => {
          const result = await runToolContract(orcidSearchResearchers, {
            family_name: 'Smith',
            rows,
            start,
          });
          const page = result.structuredContent as {
            results: { orcidId: string }[];
            rows: number;
            nextStart?: number;
            notice?: string;
          };

          const end = Math.min(start + Math.min(rows, 1000), GENERATED_RESEARCHER_COUNT);
          expect(page.rows).toBe(Math.max(end - start, 0));
          expect(page.rows).toBe(page.results.length);
          expect(page.nextStart).toBe(end < GENERATED_RESEARCHER_COUNT ? end : undefined);
          expect(page.results.map((r) => r.orcidId)).toEqual(
            generatedResearchers.slice(start, end).map((r) => r['orcid-id']),
          );
          if (rows > 1000) {
            clampedPages++;
            expect(page.notice).toContain(`Requested rows ${rows}; effective cap 1000 results.`);
          }
        },
      ),
      { numRuns: 150, seed: SEED },
    );

    // The property reached the upstream and exercised the clamp, not only small pages.
    expect(http.calls.length).toBeGreaterThan(before);
    expect(clampedPages).toBeGreaterThan(10);
  });
});

/**
 * Works and work-detail paging (#79, #81): for any page or batch request, the continuation a
 * response reports — nextOffset for works, deferredPutCodes for work detail — accounts for
 * every record exactly once.
 */
describe('works and work-detail paging', () => {
  const ORCID = '0000-0002-1825-0097';
  const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

  /** Independent UTC `modified_since` generator in date, second, fractional, and exact-boundary forms (#161). */
  const modifiedSinceArb = fc.option(
    fc.oneof(
      fc
        .tuple(
          fc.integer({ min: 2019, max: 2027 }),
          fc.integer({ min: 1, max: 12 }),
          fc.integer({ min: 1, max: 28 }),
        )
        .map(([y, m, d]) => ({
          raw: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
          cutoffMs: Date.UTC(y, m - 1, d, 0, 0, 0, 0),
        })),
      fc.constant({ raw: '2024-02-29', cutoffMs: Date.UTC(2024, 1, 29, 0, 0, 0, 0) }),
      fc
        .tuple(
          fc.integer({ min: 2020, max: 2026 }),
          fc.integer({ min: 1, max: 12 }),
          fc.integer({ min: 1, max: 28 }),
          fc.integer({ min: 0, max: 23 }),
          fc.integer({ min: 0, max: 59 }),
          fc.integer({ min: 0, max: 59 }),
          fc.constantFrom('', '.5', '.25', '.750'),
        )
        .map(([y, m, d, h, min, s, frac]) => {
          const ms = frac ? Number(frac.slice(1).padEnd(3, '0')) : 0;
          const pad2 = (n: number) => String(n).padStart(2, '0');
          return {
            raw: `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}T${pad2(h)}:${pad2(min)}:${pad2(s)}${frac}Z`,
            cutoffMs: Date.UTC(y, m - 1, d, h, min, s, ms),
          };
        }),
      // Exact timestamp of an existing generated work to exercise inclusive equality (`>=`).
      fc
        .integer({ min: 0, max: GENERATED_WORK_COUNT - 1 })
        .filter((i) => generatedWorkLastModifiedMs(i) !== undefined)
        .map((i) => {
          const ms = generatedWorkLastModifiedMs(i)!;
          return { raw: new Date(ms).toISOString(), cutoffMs: ms };
        }),
    ),
    { nil: undefined },
  );

  /** Assert exact order-independent missing-date notice clauses for year and `modified_since` (#161). */
  function assertMissingDateNotices(
    notice: string | undefined,
    undated: number,
    missingLastModified: number,
  ): void {
    const text = notice ?? '';
    if (undated > 0) {
      const expected =
        undated === 1
          ? '1 work without a publication date was left out by the year filter.'
          : `${undated} works without a publication date were left out by the year filter.`;
      expect(text).toContain(expected);
    } else {
      expect(text).not.toContain('without a publication date');
    }
    if (missingLastModified > 0) {
      const expected =
        missingLastModified === 1
          ? '1 work without a last-modified date was left out by the modified_since filter.'
          : `${missingLastModified} works without a last-modified date were left out by the modified_since filter.`;
      expect(text).toContain(expected);
    } else {
      expect(text).not.toContain('without a last-modified date');
    }
  }

  it('orcid_get_works: every page is full until the end, keeps typeCounts invariant, and continues exactly where it stopped (#162)', async () => {
    const unfilteredTypeCounts = expectedTypeCountsFor(ALL_GENERATED_WORK_INDICES);

    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10000 }),
        fc.integer({ min: 0, max: GENERATED_WORK_COUNT + 20 }),
        fc.boolean(),
        async (limit, offset, includeIds) => {
          const result = await runToolContract(orcidGetWorks, {
            orcid_id: ORCID,
            limit,
            offset,
            include_external_ids: includeIds,
          });
          const page = result.structuredContent as {
            workCount: number;
            matchedCount: number;
            returnedCount: number;
            nextOffset?: number;
            truncated: boolean;
            typeCounts: ExpectedTypeCount[];
            works: { putCode: number; title?: string }[];
          };

          expect(page.workCount).toBe(GENERATED_WORK_COUNT);
          expect(page.matchedCount).toBe(GENERATED_WORK_COUNT);
          assertTypeCountsInvariants(page.typeCounts, ALL_GENERATED_WORK_INDICES);
          expect(page.typeCounts).toEqual(unfilteredTypeCounts);
          const end = Math.min(offset + Math.min(limit, 1000), GENERATED_WORK_COUNT);
          expect(page.returnedCount).toBe(Math.max(end - offset, 0));
          expect(page.works.map((w) => w.putCode)).toEqual(
            GENERATED_WORKS_NEWEST_FIRST_PUT_CODES.slice(offset, end),
          );
          expect(page.truncated).toBe(end < GENERATED_WORK_COUNT);
          expect(page.nextOffset).toBe(end < GENERATED_WORK_COUNT ? end : undefined);
          for (const work of page.works) expect(work.title).not.toMatch(/<\/?i>/);
        },
      ),
      { numRuns: 150, seed: SEED },
    );
  });

  it('orcid_get_works: any filter composes modified_since, types, and years with order-independent notices and invariant typeCounts (#81, #151, #161, #162)', async () => {
    const typesArb = fc.subarray([
      ...GENERATED_WORK_TYPES,
      'undefined' as const,
      'patent' as const,
    ]);
    const yearArb = fc.option(fc.integer({ min: 2013, max: 2027 }), { nil: undefined });
    let emptyMatches = 0;
    let multiPage = 0;
    let sawModifiedSince = 0;
    let sawBothMissingNotices = 0;

    await fc.assert(
      fc.property(
        typesArb,
        yearArb,
        yearArb,
        modifiedSinceArb,
        fc.integer({ min: 1, max: 120 }),
        async (types, from, to, modifiedSince, limit) => {
          const [yearFrom, yearTo] =
            from !== undefined && to !== undefined && from > to ? [to, from] : [from, to];
          const yearFiltered = yearFrom !== undefined || yearTo !== undefined;
          const matchedIndices: number[] = [];
          let undated = 0;
          let missingLastModified = 0;
          for (let i = 0; i < GENERATED_WORK_COUNT; i++) {
            const type = generatedWorkType(i);
            if (types.length > 0 && (type === undefined || !types.includes(type))) continue;
            const year = generatedWorkYear(i);
            if (
              yearFiltered &&
              year !== undefined &&
              ((yearFrom !== undefined && year < yearFrom) ||
                (yearTo !== undefined && year > yearTo))
            ) {
              continue;
            }
            const lastModMs = generatedWorkLastModifiedMs(i);
            if (
              modifiedSince !== undefined &&
              lastModMs !== undefined &&
              lastModMs < modifiedSince.cutoffMs
            ) {
              continue;
            }
            const missingYear = yearFiltered && year === undefined;
            const missingModified = modifiedSince !== undefined && lastModMs === undefined;
            if (missingYear) undated++;
            if (missingModified) missingLastModified++;
            if (missingYear || missingModified) continue;
            matchedIndices.push(i);
          }
          const expected = matchedIndices.toSorted(compareGeneratedWorkIndices).map((i) => i + 1);

          if (modifiedSince !== undefined) sawModifiedSince++;
          if (undated > 0 && missingLastModified > 0) sawBothMissingNotices++;

          const seen: number[] = [];
          let firstPageTypeCounts: ExpectedTypeCount[] | undefined;
          let offset: number | undefined = 0;
          let pages = 0;
          while (offset !== undefined) {
            const result = await runToolContract(orcidGetWorks, {
              orcid_id: ORCID,
              work_types: types,
              ...(yearFrom !== undefined && { year_from: yearFrom }),
              ...(yearTo !== undefined && { year_to: yearTo }),
              ...(modifiedSince !== undefined && { modified_since: modifiedSince.raw }),
              limit,
              offset,
            });
            expect(result.isError).toBeFalsy();
            const page = result.structuredContent as {
              workCount: number;
              matchedCount: number;
              nextOffset?: number;
              truncated: boolean;
              typeCounts: ExpectedTypeCount[];
              works: { putCode: number }[];
              appliedFilters?: { modifiedSince?: string };
              notice?: string;
            };
            expect(page.workCount).toBe(GENERATED_WORK_COUNT);
            expect(page.matchedCount).toBe(expected.length);
            expect(page.truncated).toBe(page.nextOffset !== undefined);
            expect(page.appliedFilters?.modifiedSince).toBe(modifiedSince?.raw);
            assertTypeCountsInvariants(page.typeCounts, matchedIndices);
            if (firstPageTypeCounts === undefined) firstPageTypeCounts = page.typeCounts;
            else expect(page.typeCounts).toEqual(firstPageTypeCounts);
            assertMissingDateNotices(page.notice, undated, missingLastModified);
            seen.push(...page.works.map((w) => w.putCode));
            offset = page.nextOffset;
            pages++;
          }
          expect(seen).toEqual(expected);
          if (expected.length === 0) emptyMatches++;
          if (pages > 1) multiPage++;
        },
      ),
      { numRuns: 60, seed: SEED },
    );

    // Every filter combination, missing-date interaction, no-match, and multi-page path ran.
    expect(emptyMatches).toBeGreaterThan(0);
    expect(multiPage).toBeGreaterThan(5);
    expect(sawModifiedSince).toBeGreaterThan(10);
    expect(sawBothMissingNotices).toBeGreaterThan(5);
  });

  it('orcid_get_works: dois filter composes with types, years, modified_since, include_external_ids, typeCounts, and paging (#91, #157, #161, #162)', async () => {
    const doiSpecArb = fc.record({
      kind: fc.constantFrom('present', 'missing'),
      index: fc.integer({ min: 0, max: GENERATED_WORK_COUNT - 1 }),
      prefix: fc.constantFrom(
        '',
        'doi:',
        'DOI: ',
        'https://doi.org/',
        'http://dx.doi.org/',
        'HTTPS://DOI.ORG/',
      ),
      upper: fc.boolean(),
      trail: fc.constantFrom('', '.', ',', '.,'),
    });
    const typesArb = fc.subarray([
      ...GENERATED_WORK_TYPES,
      'undefined' as const,
      'patent' as const,
    ]);
    const yearArb = fc.option(fc.integer({ min: 2014, max: 2026 }), { nil: undefined });
    let sawUnmatched = 0;
    let sawFilteredOutButPresent = 0;
    let sawTiedTypeCounts = 0;

    await fc.assert(
      fc.property(
        fc.array(doiSpecArb, { minLength: 0, maxLength: 30 }),
        typesArb,
        yearArb,
        yearArb,
        modifiedSinceArb,
        fc.boolean(),
        fc.integer({ min: 1, max: 12 }),
        async (specs, types, from, to, modifiedSince, includeIds, limit) => {
          const [yearFrom, yearTo] =
            from !== undefined && to !== undefined && from > to ? [to, from] : [from, to];
          const rawDois = specs.map((s) => {
            const bare = s.kind === 'present' ? `10.1/${s.index}` : `10.9999/miss-${s.index}`;
            return `${s.prefix}${s.upper ? bare.toUpperCase() : bare}${s.trail}`;
          });
          const canonicalRequested: string[] = [];
          const seenReq = new Set<string>();
          for (const s of specs) {
            const key = s.kind === 'present' ? `10.1/${s.index}` : `10.9999/miss-${s.index}`;
            if (!seenReq.has(key)) {
              seenReq.add(key);
              canonicalRequested.push(key);
            }
          }
          const presentKeys = new Set(
            Array.from({ length: GENERATED_WORK_COUNT }, (_, i) => `10.1/${i}`),
          );
          const expectedUnmatched = canonicalRequested.filter((k) => !presentKeys.has(k));
          const doiFiltered = canonicalRequested.length > 0;
          const yearFiltered = yearFrom !== undefined || yearTo !== undefined;

          const matchedIndices: number[] = [];
          let presentOnRecord = 0;
          let undated = 0;
          let missingLastModified = 0;
          for (let i = 0; i < GENERATED_WORK_COUNT; i++) {
            const matchesDoi = !doiFiltered || seenReq.has(`10.1/${i}`);
            if (doiFiltered && matchesDoi) presentOnRecord++;
            if (!matchesDoi) continue;
            const type = generatedWorkType(i);
            if (types.length > 0 && (type === undefined || !types.includes(type))) continue;
            const year = generatedWorkYear(i);
            if (
              yearFiltered &&
              year !== undefined &&
              ((yearFrom !== undefined && year < yearFrom) ||
                (yearTo !== undefined && year > yearTo))
            ) {
              continue;
            }
            const lastModMs = generatedWorkLastModifiedMs(i);
            if (
              modifiedSince !== undefined &&
              lastModMs !== undefined &&
              lastModMs < modifiedSince.cutoffMs
            ) {
              continue;
            }
            const missingYear = yearFiltered && year === undefined;
            const missingModified = modifiedSince !== undefined && lastModMs === undefined;
            if (missingYear) undated++;
            if (missingModified) missingLastModified++;
            if (missingYear || missingModified) continue;
            matchedIndices.push(i);
          }
          const expected = matchedIndices.toSorted(compareGeneratedWorkIndices).map((i) => i + 1);

          if (expectedUnmatched.length > 0) sawUnmatched++;
          if (doiFiltered && presentOnRecord > expected.length) sawFilteredOutButPresent++;

          const seen: number[] = [];
          let firstPageTypeCounts: ExpectedTypeCount[] | undefined;
          let offset: number | undefined = 0;
          while (offset !== undefined) {
            const result = await runToolContract(orcidGetWorks, {
              orcid_id: ORCID,
              dois: rawDois,
              work_types: types,
              ...(yearFrom !== undefined && { year_from: yearFrom }),
              ...(yearTo !== undefined && { year_to: yearTo }),
              ...(modifiedSince !== undefined && { modified_since: modifiedSince.raw }),
              include_external_ids: includeIds,
              limit,
              offset,
            });
            expect(result.isError).toBeFalsy();
            const page = result.structuredContent as {
              workCount: number;
              matchedCount: number;
              nextOffset?: number;
              truncated: boolean;
              typeCounts: ExpectedTypeCount[];
              works: Array<{ putCode: number; externalIds?: unknown[]; normalizedDois?: unknown }>;
              appliedFilters?: { dois?: string[]; modifiedSince?: string };
              unmatchedDois?: string[];
              notice?: string;
            };
            expect(page.workCount).toBe(GENERATED_WORK_COUNT);
            expect(page.matchedCount).toBe(expected.length);
            expect(page.truncated).toBe(page.nextOffset !== undefined);
            expect(page.appliedFilters?.dois).toEqual(doiFiltered ? canonicalRequested : undefined);
            expect(page.appliedFilters?.modifiedSince).toBe(modifiedSince?.raw);
            expect(page.unmatchedDois).toEqual(
              expectedUnmatched.length > 0 ? expectedUnmatched : undefined,
            );
            assertTypeCountsInvariants(page.typeCounts, matchedIndices);
            if (firstPageTypeCounts === undefined) {
              firstPageTypeCounts = page.typeCounts;
              if (
                page.typeCounts.some(
                  (entry, idx) => idx > 0 && entry.count === page.typeCounts[idx - 1]!.count,
                )
              ) {
                sawTiedTypeCounts++;
              }
            } else {
              expect(page.typeCounts).toEqual(firstPageTypeCounts);
            }
            assertMissingDateNotices(page.notice, undated, missingLastModified);
            for (const w of page.works) {
              expect('normalizedDois' in w).toBe(false);
              expect('externalIds' in w).toBe(includeIds);
            }
            seen.push(...page.works.map((w) => w.putCode));
            offset = page.nextOffset;
          }
          expect(seen).toEqual(expected);
        },
      ),
      { numRuns: 50, seed: SEED },
    );

    expect(sawUnmatched).toBeGreaterThan(5);
    expect(sawFilteredOutButPresent).toBeGreaterThan(5);
    expect(sawTiedTypeCounts).toBeGreaterThan(0);
  });

  it('orcid_get_work_detail: every batch returns each fetched code and defers only the input-cap remainder', async () => {
    await fc.assert(
      fc.property(
        // Codes drawn from a narrow range, so most batches repeat some put-codes.
        fc.array(fc.integer({ min: 1, max: 400 }), { minLength: 1, maxLength: 1000 }),
        async (putCodes) => {
          const result = await runToolContract(orcidGetWorkDetail, {
            orcid_id: ORCID,
            put_codes: putCodes,
          });
          const batch = result.structuredContent as {
            works: { putCode: number; abstract?: string }[];
            errors: { putCode?: number }[];
            deferredPutCodes?: number[];
            notice?: string;
          };

          const settled = [
            ...batch.works.map((w) => w.putCode),
            ...batch.errors.map((e) => e.putCode),
          ];
          const returned = new Set(settled);
          // A repeated put-code resolves or fails once — never a work and an error both (#49).
          expect(returned.size).toBe(settled.length);
          // The fake answers every fetched code, so the first 100 distinct all return and only
          // the input cap defers, in request order.
          const distinct = [...new Set(putCodes)];
          expect(returned).toEqual(new Set(distinct.slice(0, 100)));
          const deferred = batch.deferredPutCodes ?? [];
          expect(deferred).toEqual(distinct.slice(100));
          expect(batch.notice !== undefined).toBe(deferred.length > 0);
          for (const work of batch.works) expect(work.abstract).not.toContain('<h4>');
        },
      ),
      { numRuns: 150, seed: SEED },
    );
  });

  /**
   * One generated record's upstream contributors, built from its length and the indexes that
   * carry the requested iD: most named, some nameless, some linked to another iD.
   */
  function upstreamContributors(length: number, ownerIndexes: ReadonlySet<number>) {
    return Array.from({ length }, (_, i) => ({
      ...(i % 13 !== 0 && { name: ownerIndexes.has(i) ? 'Doudna JA' : `Contributor ${i}` }),
      ...(ownerIndexes.has(i)
        ? { orcidId: CAP_ORCID }
        : i % 7 === 0 && { orcidId: '0000-0002-1825-0097' }),
      ...(i % 2 === 0 && { role: 'author' }),
      sequence: i === 0 ? 'first' : 'additional',
    }));
  }

  /** A deposited citation of about `bytes` UTF-8 bytes, ASCII or two-byte. */
  const citationArb = fc
    .tuple(
      fc.oneof(fc.integer({ min: 1, max: 70_000 }), fc.integer({ min: 8_180, max: 8_200 })),
      fc.constantFrom('a', 'é', 'aé\n'),
    )
    .map(([bytes, chunk]) =>
      chunk.repeat(Math.max(1, Math.floor(bytes / Buffer.byteLength(chunk)))),
    );

  const recordArb = fc.record({
    contributorCount: fc.oneof(
      fc.constantFrom(0, 100, 101),
      fc.integer({ min: 0, max: 120 }),
      fc.integer({ min: 0, max: 5_000 }),
    ),
    ownerSeeds: fc.uniqueArray(fc.nat(), { maxLength: 4 }),
    citation: fc.option(citationArb, { nil: undefined }),
    abstract: fc.option(
      fc
        .tuple(fc.integer({ min: 1, max: 5_000 }), fc.constantFrom('a', 'é', 'a\n'))
        .map(([length, chunk]) => chunk.repeat(Math.ceil(length / chunk.length)).slice(0, length)),
      { nil: undefined },
    ),
    titleLength: fc.integer({ min: 1, max: 1_000 }),
  });

  it('orcid_get_work_detail: capped records keep the contributor and citation contract and stay bounded (#52)', async () => {
    const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
      result.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    /**
     * Ceiling on a batch of at most four capped records per surface. Uncapped, one generated
     * record (5,000 contributors, a 70 KB citation) alone runs past it.
     */
    const CAPPED_BATCH_MAX = 64_000;
    let cutRecords = 0;
    let omittedCitations = 0;

    await fc.assert(
      fc.property(fc.array(recordArb, { minLength: 1, maxLength: 4 }), async (specs) => {
        const records = specs.map((spec, i) => {
          // Owner indexes land both inside the first 100 and past it.
          const owners = new Set(
            spec.contributorCount === 0
              ? []
              : spec.ownerSeeds.map((seed) => seed % spec.contributorCount),
          );
          return {
            putCode: i + 1,
            spec,
            owners,
            contributors: upstreamContributors(spec.contributorCount, owners),
          };
        });
        capPayload = {
          bulk: records.map(({ putCode, spec, contributors }) => ({
            work: {
              'put-code': putCode,
              title: { title: { value: 't'.repeat(spec.titleLength) } },
              ...(spec.abstract !== undefined && { 'short-description': spec.abstract }),
              ...(spec.citation !== undefined && {
                citation: { 'citation-type': 'bibtex', 'citation-value': spec.citation },
              }),
              contributors: {
                contributor: contributors.map((c) => ({
                  ...(c.name !== undefined && { 'credit-name': { value: c.name } }),
                  ...(c.orcidId !== undefined && { 'contributor-orcid': { path: c.orcidId } }),
                  'contributor-attributes': {
                    ...(c.role !== undefined && { 'contributor-role': c.role }),
                    'contributor-sequence': c.sequence,
                  },
                })),
              },
            },
          })),
        };

        const result = await runToolContract(orcidGetWorkDetail, {
          orcid_id: CAP_ORCID,
          put_codes: records.map((r) => r.putCode),
        });
        expect(result.isError).toBeFalsy();
        // The caps bound a record on its own, so a small batch stays small on both surfaces.
        expect(bytesOf(result.structuredContent)).toBeLessThanOrEqual(CAPPED_BATCH_MAX);
        expect(Buffer.byteLength(textOf(result))).toBeLessThanOrEqual(CAPPED_BATCH_MAX);

        const batch = result.structuredContent as {
          works: {
            putCode: number;
            contributors: unknown[];
            contributorCount?: number;
            contributorsTruncated?: boolean;
            citation?: { value: string };
            citationOmitted?: boolean;
          }[];
        };
        expect(batch.works.map((work) => work.putCode)).toEqual(records.map((r) => r.putCode));
        for (const work of batch.works) {
          const record = records[work.putCode - 1]!;
          const n = record.contributors.length;
          if (n <= 100) {
            expect(work.contributors).toEqual(record.contributors);
            expect(work).not.toHaveProperty('contributorCount');
            expect(work).not.toHaveProperty('contributorsTruncated');
          } else {
            cutRecords++;
            const laterOwners = [...record.owners]
              .filter((i) => i >= 100)
              .sort((a, b) => a - b)
              .map((i) => record.contributors[i]);
            expect(work.contributors).toEqual([
              ...record.contributors.slice(0, 100),
              ...laterOwners,
            ]);
            expect(work.contributorCount).toBe(n);
            expect(work.contributorsTruncated).toBe(true);
          }
          const citation = record.spec.citation;
          const kept = citation !== undefined && Buffer.byteLength(citation) <= 8_192;
          expect(work.citation?.value).toBe(kept ? citation : undefined);
          expect(work.citationOmitted).toBe(citation !== undefined && !kept ? true : undefined);
          if (citation !== undefined && !kept) omittedCitations++;
        }
      }),
      { numRuns: 60, seed: SEED },
    );

    // The property reached both sides of each cap, not only whole records.
    expect(cutRecords).toBeGreaterThan(5);
    expect(omittedCitations).toBeGreaterThan(5);
  });
});

/**
 * Peer-review ISSN filtering and pagination (#159): across mixed ISSN (including uppercase `X`
 * check digits) and non-ISSN groups (`fundref:`, `orcid-generated:`), `totalCount` stays
 * unfiltered, `matchedCount` equals exact filtered matches, non-ISSN groups drop out whenever
 * `issns` is non-empty, `truncated === (nextOffset !== undefined)`, and paging visits every
 * matching review once in upstream order.
 */
describe('peer-review filtering and paging', () => {
  const RECORD_ISSNS = [
    canonicalIssn(1_476_468), // 1476-4687
    canonicalIssn(28_083), // 0028-0836
    canonicalIssn(1_050_124), // 1050-124X
    canonicalIssn(2_434_561), // 2434-561X
    canonicalIssn(36_807), // 0036-8075
  ] as const;
  const ABSENT_ISSNS = [
    canonicalIssn(1_095_920), // 1095-9203
    canonicalIssn(999_999), // 0999-999X
  ] as const;
  const NON_ISSN_GROUPS = [
    'fundref:100000001',
    'orcid-generated:grp-1',
    'publons:venue-1',
    'ringgold:42',
  ] as const;

  type GroupSpec =
    | { kind: 'issn'; issn: string; lowerWireX: boolean; count: number; viaGroupFallback: boolean }
    | { kind: 'non-issn'; groupId: string; count: number };

  const groupSpecArb: fc.Arbitrary<GroupSpec> = fc.oneof(
    {
      weight: 3,
      arbitrary: fc.record({
        kind: fc.constant('issn' as const),
        issn: fc.constantFrom(...RECORD_ISSNS),
        lowerWireX: fc.boolean(),
        count: fc.integer({ min: 1, max: 3 }),
        viaGroupFallback: fc.boolean(),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('non-issn' as const),
        groupId: fc.constantFrom(...NON_ISSN_GROUPS),
        count: fc.integer({ min: 1, max: 2 }),
      }),
    },
  );

  const callerIssnArb = fc
    .tuple(
      fc.constantFrom(...RECORD_ISSNS, ...ABSENT_ISSNS),
      fc.constantFrom('', 'issn:', 'ISSN:', 'Issn:'),
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom('', ' ', '  '),
    )
    .map(([canonical, prefix, hyphen, lowerX, pad]) => {
      const cased = lowerX ? canonical.toLowerCase() : canonical;
      const body = hyphen ? cased : cased.replaceAll('-', '');
      return { canonical, raw: `${pad}${prefix}${body}${pad}` };
    });

  const issnsInputArb = fc.oneof(
    { weight: 1, arbitrary: fc.constant(undefined) },
    { weight: 1, arbitrary: fc.constant([] as { canonical: string; raw: string }[]) },
    { weight: 6, arbitrary: fc.array(callerIssnArb, { minLength: 1, maxLength: 10 }) },
  );

  it('orcid_get_peer_reviews: issns filters before paging, drops non-ISSN groups, and visits every match once in upstream order (#159)', async () => {
    let sawNonIssnDropped = 0;
    let sawXCheckDigitMatch = 0;
    let sawEmptyOrUnset = 0;
    let sawNoMatch = 0;
    let sawMultiPage = 0;

    await fc.assert(
      fc.property(
        fc.array(groupSpecArb, { minLength: 0, maxLength: 20 }),
        issnsInputArb,
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 0, max: 35 }),
        async (groups, issnSpecs, limit, probeOffset) => {
          let nextPutCode = 1;
          const allReviews: { putCode: number; canonicalIssn?: string }[] = [];
          peerReviewsPayload = {
            group: groups.map((spec) => {
              const summaries = Array.from({ length: spec.count }, () => {
                const putCode = nextPutCode++;
                if (spec.kind === 'issn') {
                  allReviews.push({ putCode, canonicalIssn: spec.issn });
                  const wireIssn = spec.lowerWireX ? spec.issn.toLowerCase() : spec.issn;
                  return {
                    'put-code': putCode,
                    ...(!spec.viaGroupFallback && { 'review-group-id': `issn:${wireIssn}` }),
                    'convening-organization': { name: 'Publisher' },
                  };
                }
                allReviews.push({ putCode });
                return {
                  'put-code': putCode,
                  'review-group-id': spec.groupId,
                  'convening-organization': { name: 'Review Service' },
                };
              });
              const wireGroupIssn =
                spec.kind === 'issn' && spec.viaGroupFallback
                  ? `issn:${spec.lowerWireX ? spec.issn.toLowerCase() : spec.issn}`
                  : undefined;
              return {
                ...(wireGroupIssn !== undefined && {
                  'external-ids': { 'external-id': [{ 'external-id-value': wireGroupIssn }] },
                }),
                'peer-review-group': [{ 'peer-review-summary': summaries }],
              };
            }),
          };

          const rawIssns = issnSpecs?.map((entry) => entry.raw);
          const requestedCanonical: string[] = [];
          const requestedSet = new Set<string>();
          for (const entry of issnSpecs ?? []) {
            if (!requestedSet.has(entry.canonical)) {
              requestedSet.add(entry.canonical);
              requestedCanonical.push(entry.canonical);
            }
          }
          const filtered = requestedSet.size > 0;
          const expectedReviews = filtered
            ? allReviews.filter(
                (review) =>
                  review.canonicalIssn !== undefined && requestedSet.has(review.canonicalIssn),
              )
            : allReviews;
          const expectedPutCodes = expectedReviews.map((review) => review.putCode);

          if (!filtered) sawEmptyOrUnset++;
          if (filtered && allReviews.some((review) => review.canonicalIssn === undefined)) {
            sawNonIssnDropped++;
          }
          if (filtered && expectedReviews.some((review) => review.canonicalIssn?.endsWith('X'))) {
            sawXCheckDigitMatch++;
          }
          if (filtered && allReviews.length > 0 && expectedPutCodes.length === 0) sawNoMatch++;

          const seen: number[] = [];
          let offset: number | undefined = 0;
          let pages = 0;
          while (offset !== undefined) {
            const result = await runToolContract(orcidGetPeerReviews, {
              orcid_id: PEER_REVIEW_ORCID,
              ...(rawIssns !== undefined && { issns: rawIssns }),
              limit,
              offset,
            });
            expect(result.isError).toBeFalsy();
            const page = result.structuredContent as {
              totalCount: number;
              matchedCount: number;
              reviewCount: number;
              offset: number;
              nextOffset?: number;
              truncated: boolean;
              peerReviews: { putCode: number; groupIssn?: string }[];
              notice?: string;
            };
            expect(page.totalCount).toBe(allReviews.length);
            expect(page.matchedCount).toBe(expectedPutCodes.length);
            expect(page.reviewCount).toBe(page.peerReviews.length);
            expect(page.offset).toBe(offset);
            expect(page.truncated).toBe(page.nextOffset !== undefined);
            if (filtered) {
              for (const review of page.peerReviews) {
                expect(review.groupIssn).toBeDefined();
                expect(requestedSet.has(review.groupIssn!.toUpperCase())).toBe(true);
              }
              if (allReviews.length > 0 && expectedPutCodes.length === 0) {
                expect(page.notice).toContain(requestedCanonical.join(', '));
                expect(page.notice).toContain(`(totalCount ${allReviews.length})`);
              }
            }
            seen.push(...page.peerReviews.map((review) => review.putCode));
            offset = page.nextOffset;
            pages++;
          }
          expect(seen).toEqual(expectedPutCodes);
          if (pages > 1) sawMultiPage++;

          // Arbitrary offset (including past-end) matches exact slice of filtered upstream order.
          const probe = await runToolContract(orcidGetPeerReviews, {
            orcid_id: PEER_REVIEW_ORCID,
            ...(rawIssns !== undefined && { issns: rawIssns }),
            include_group_counts: true,
            limit,
            offset: probeOffset,
          });
          expect(probe.isError).toBeFalsy();
          const probePage = probe.structuredContent as {
            totalCount: number;
            matchedCount: number;
            reviewCount: number;
            yearCounts: { count: number; year?: number }[];
            groupCount: number;
            groupCounts: { groupId: string; count: number }[];
            nextOffset?: number;
            truncated: boolean;
            peerReviews: { putCode: number }[];
          };
          const expectedSlice = expectedPutCodes.slice(probeOffset, probeOffset + limit);
          const expectedEnd = probeOffset + expectedSlice.length;
          expect(probePage.totalCount).toBe(allReviews.length);
          expect(probePage.matchedCount).toBe(expectedPutCodes.length);
          // All generated reviews are undated and have an ID, even on an empty page.
          expect(probePage.yearCounts).toEqual(
            expectedPutCodes.length ? [{ count: expectedPutCodes.length }] : [],
          );
          expect(probePage.groupCounts.reduce((sum, group) => sum + group.count, 0)).toBe(
            expectedPutCodes.length,
          );
          expect(new Set(probePage.groupCounts.map((group) => group.groupId)).size).toBe(
            probePage.groupCount,
          );
          expect(probePage.reviewCount).toBe(expectedSlice.length);
          expect(probePage.peerReviews.map((r) => r.putCode)).toEqual(expectedSlice);
          expect(probePage.truncated).toBe(expectedEnd < expectedPutCodes.length);
          expect(probePage.nextOffset).toBe(
            expectedEnd < expectedPutCodes.length ? expectedEnd : undefined,
          );
        },
      ),
      { numRuns: 60, seed: SEED },
    );

    expect(sawNonIssnDropped).toBeGreaterThan(5);
    expect(sawXCheckDigitMatch).toBeGreaterThan(5);
    expect(sawEmptyOrUnset).toBeGreaterThan(5);
    expect(sawNoMatch).toBeGreaterThan(0);
    expect(sawMultiPage).toBeGreaterThan(5);
  });
});
