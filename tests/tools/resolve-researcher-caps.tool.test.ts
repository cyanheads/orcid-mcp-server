/**
 * @fileoverview Resolver candidate read bounds and fallback request contracts.
 * @module tests/tools/resolve-researcher-caps.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import { spelledOut } from '../helpers/search-query.js';

const expandedSearch = vi.fn();
vi.mock('@/services/orcid/orcid-service.js', () => ({
  getOrcidService: () => ({ expandedSearch }),
}));

const candidate = {
  orcidId: '0000-0001-9522-8779',
  givenNames: 'Jennifer',
  familyNames: 'Doudna',
  otherNames: [],
  emails: [],
  institutionNames: [],
};

beforeEach(() => {
  expandedSearch.mockReset();
  expandedSearch.mockRejectedValue(new Error('Unrouted search'));
});

describe('resolver candidate bounds', () => {
  it('bounds every fallback, preserving query order and PMID recovery', async () => {
    expandedSearch.mockResolvedValue({ numFound: 0, results: [] });
    for (let i = 0; i < 8; i++) {
      expandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
    }
    expandedSearch.mockResolvedValueOnce({ numFound: 42, results: [candidate] });
    const result = await runToolContract(orcidResolveResearcher, {
      name: 'J. Doudna',
      affiliation: 'Berkeley',
      doi: '10.0000/wrong',
      pmid: '22745249',
      rows: 10000,
    });
    expect(result.isError).not.toBe(true);
    const doiClause = String.raw`doi-self:/(([hH][tT][tT][pP][sS]?\:\/\/)?([dD][xX]\.|[wW][wW][wW]\.)?[dD][oO][iI]\.[oO][rR][gG]\/|[dD][oO][iI]\:)?10\.0000(\/|\%2[fF])[wW][rR][oO][nN][gG][.,]*/`;
    const pmidClause = String.raw`pmid-self:/ *(([pP][uU][bB][mM][eE][dD] )?[pP][mM][iI][dD]\:? *|[pP][uU][bB][mM][eE][dD]([ \-]?[iI][dD])?\:? *|(https?\:\/\/)?((www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/|pubmed\.ncbi\.nlm\.nih\.gov\/))?22745249[ .\/]*/`;
    const anchors = `${doiClause} AND ${pmidClause}`;
    const phrase =
      '(given-and-family-names:"J. Doudna"^4 OR (credit-name:"J. Doudna" -given-and-family-names:"J. Doudna"))';
    const byline = '(given-and-family-names:("Doudna" AND J*) OR credit-name:("Doudna" AND J*))';
    const otherNames = 'other-names:"J. Doudna"';
    const nameUnion = `(${phrase} OR ${byline} OR ${otherNames})`;
    const sent = expandedSearch.mock.calls.map(([request]) => ({
      ...request,
      q: spelledOut(request.q),
    }));
    expect(sent).toEqual([
      { q: `${phrase} AND ${anchors} AND affiliation-org-name:"Berkeley"`, rows: 20 },
      { q: `${byline} AND ${anchors} AND affiliation-org-name:"Berkeley"`, rows: 20 },
      { q: `${phrase} AND ${anchors}`, rows: 20 },
      { q: `${byline} AND ${anchors}`, rows: 20 },
      { q: `${otherNames} AND ${anchors}`, rows: 20 },
      { q: `${nameUnion} AND ${doiClause}`, rows: 20 },
      { q: `${nameUnion} AND ${pmidClause}`, rows: 20 },
      { q: doiClause, rows: 20 },
      { q: pmidClause, rows: 20 },
    ]);
    expect(result.structuredContent).toMatchObject({
      candidates: [{ anchorType: 'pmid', nameMatchType: 'partial' }],
      queryUsed: pmidClause,
      relaxedQuery: pmidClause,
      totalFound: 42,
      primaryTotalFound: 0,
      primaryQuery: `${phrase} AND ${anchors} AND affiliation-org-name:"Berkeley"`,
    });
    expect(JSON.stringify(result.content)).toContain('pmid');
    expect(JSON.stringify(result.content)).toContain('42');
  });

  it.each([
    {},
    { doi: '10.0000/wrong' },
    { pmid: '22745249' },
    { doi: '10.0000/wrong', pmid: '22745249' },
  ])('composes cap disclosure with empty and anchor guidance %j', async (anchor) => {
    expandedSearch.mockResolvedValue({ numFound: 0, results: [] });
    const result = await runToolContract(orcidResolveResearcher, {
      name: 'Jennifer Doudna',
      rows: 21,
      ...anchor,
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ candidates: [], totalFound: 0 });
    const notice = (result.structuredContent as { notice: string }).notice;
    expect(notice).toContain('Requested rows 21');
    expect(notice).toContain('maximum of 20');
    expect(notice).toContain('No ORCID records found');
    expect(notice).toContain('orcid_search_researchers');
    if ('doi' in anchor && 'pmid' in anchor) {
      expect(notice).toContain('Verify the DOI and PMID');
    } else {
      if ('doi' in anchor) expect(notice).toContain('Verify the DOI');
      if ('pmid' in anchor) expect(notice).toContain('Verify the PMID');
    }
    const text = result.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    expect(text).toContain(notice);
    expect(expandedSearch).toHaveBeenCalled();
    expect(expandedSearch.mock.calls.every(([request]) => request.rows === 20)).toBe(true);
  });

  it.each([10001, 0, -1, 1.5])('rejects rows %s before upstream I/O', async (rows) => {
    const result = await runToolContract(orcidResolveResearcher, { name: 'Jennifer Doudna', rows });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.InvalidParams,
        data: { reason: 'invalid_arguments' },
      },
    });
    expect(JSON.stringify(result.content)).toContain('rows');
    expect(expandedSearch).not.toHaveBeenCalled();
  });

  it.each([21, 10000])('caps requested rows %s and discloses both sizes', async (rows) => {
    expandedSearch.mockResolvedValueOnce({
      numFound: 37,
      results: Array.from({ length: 20 }, () => candidate),
    });
    const result = await runToolContract(orcidResolveResearcher, { name: 'Jennifer Doudna', rows });
    expect(result.isError).not.toBe(true);
    expect(expandedSearch.mock.calls[0]![0].rows).toBe(20);
    expect(result.structuredContent).toMatchObject({
      totalFound: 37,
      primaryTotalFound: 37,
      notice: `Requested rows ${rows}; using the maximum of 20 candidates per search stage. The ranking covers 20 of 37 matching records. To list the records not ranked here, call orcid_search_researchers with query set to fullQuery and start: 20; it returns them in ORCID's relevance order, without match signals.`,
    });
    expect((result.structuredContent as { candidates: unknown[] }).candidates).toHaveLength(20);
    expect(JSON.stringify(result.content)).toContain(`Requested rows ${rows}`);
    expect(JSON.stringify(result.content)).toContain('maximum of 20');
    expect(JSON.stringify(result.content)).toContain('0000-0001-9522-8779');
  });

  it.each([undefined, 1, 5, 20])('preserves request size %s and effective totals', async (rows) => {
    expandedSearch.mockResolvedValueOnce({ numFound: 37, results: [candidate] });
    expandedSearch.mockResolvedValueOnce({ numFound: 0, results: [] });
    const result = await runToolContract(orcidResolveResearcher, { name: 'Jennifer Doudna', rows });
    expect(result.isError).not.toBe(true);
    const request = expandedSearch.mock.calls[0]![0];
    expect({ ...request, q: spelledOut(request.q) }).toEqual({
      q: '(given-and-family-names:"Jennifer Doudna"^4 OR (credit-name:"Jennifer Doudna" -given-and-family-names:"Jennifer Doudna"))',
      rows: rows ?? 5,
    });
    expect(result.structuredContent).toMatchObject({ totalFound: 37, primaryTotalFound: 37 });
    // No clamp is disclosed; the one candidate returned ranks 1 of the 37 matches (#85).
    const notice = (result.structuredContent as { notice: string }).notice;
    expect(notice).not.toContain('Requested rows');
    expect(notice).toMatch(/^The ranking covers 1 of 37 matching records\. /);
    expect(JSON.stringify(result.content)).toContain('0000-0001-9522-8779');
  });
});
