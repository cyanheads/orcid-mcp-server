/**
 * @fileoverview Shared search and resolver identifier input regressions.
 * @module tests/tools/identifier-validation.tool.test
 */
import { z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import { orcidResolveResearcher } from '@/mcp-server/tools/definitions/resolve-researcher.tool.js';
import { orcidSearchResearchers } from '@/mcp-server/tools/definitions/search-researchers.tool.js';
import { DOI_INPUT_PATTERN, PMID_INPUT_PATTERN } from '@/services/orcid/solr-query.js';

const expandedSearch = vi.fn(async (_request: { q: string }) => ({ numFound: 0, results: [] }));
vi.mock('@/services/orcid/orcid-service.js', () => ({
  getOrcidService: () => ({ expandedSearch }),
}));

describe.each([orcidSearchResearchers, orcidResolveResearcher])(
  '$name identifier validation',
  (definition) => {
    it.each([
      { doi: 'https://doi.org/' },
      { doi: '10.1234/.' },
      { doi: '10.1234%2F.' },
      { doi: '10.1234/&#46;' },
      { doi: '10.1234/&#44;' },
      { doi: '10.1234/&#x2e;' },
      { doi: '10.1234/&#x2c;' },
      { doi: '10.1234/&period;' },
      { doi: '10.1234/&#46;.' },
      { doi: '10.1234/&#32;' },
      { doi: 'doi:10.1234/&#46;' },
      { doi: 'https://doi.org/10.1234/&#44;' },
      { doi: '10.1234%2F&#46;' },
      { pmid: '123 OR y' },
      { pmid: 'PubMed:' },
      { pmid: 'PMC3286950' },
    ])('returns invalid_arguments and field recovery on both surfaces for %j', async (anchors) => {
      expandedSearch.mockClear();
      const identity =
        definition.name === 'orcid_search_researchers'
          ? { family_name: 'Roe' }
          : { name: 'Jane Roe' };
      const result = await runToolContract(definition, { ...identity, ...anchors });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'invalid_arguments',
            recovery: { hint: expect.stringContaining(Object.keys(anchors)[0]!) },
          },
        },
      });
      expect(JSON.stringify(result.content)).toContain(Object.keys(anchors)[0]!);
      expect(expandedSearch).not.toHaveBeenCalled();
    });
    it('advertises the same flagless identifier grammar in JSON Schema', () => {
      const properties = z.toJSONSchema(definition.input).properties!;
      for (const [field, pattern] of [
        ['doi', DOI_INPUT_PATTERN],
        ['pmid', PMID_INPUT_PATTERN],
      ] as const) {
        expect(pattern.flags).toBe('');
        expect(properties[field]).toMatchObject({ pattern: pattern.source });
        const advertised = new RegExp(pattern.source);
        expect(
          advertised.test(
            field === 'doi'
              ? ' HTTPS://DX.DOI.ORG/10.1/Case '
              : ' HTTPS://PUBMED.NCBI.NLM.NIH.GOV/123/?x=y ',
          ),
        ).toBe(true);
        expect(advertised.test(field === 'doi' ? 'doi:' : 'PMID:')).toBe(false);
        expect(
          advertised.test(
            field === 'doi' ? '10.1126/science.1225829., ' : ' PubMed PMID: 23822820. ',
          ),
        ).toBe(true);
        expect(advertised.test(field === 'doi' ? '10.1234/.' : 'PMC3286950')).toBe(false);
      }
    });
    it('searches a DOI with a percent-encoded registrant slash or trailing period/comma as the DOI itself', async () => {
      const identity = definition.name === 'orcid_search_researchers' ? {} : { name: 'Jane Roe' };
      const queryFor = async (doi: string) => {
        expandedSearch.mockClear();
        const result = await runToolContract(definition, { ...identity, doi });
        expect(result.isError).not.toBe(true);
        return expandedSearch.mock.calls.map(([request]) => request.q);
      };
      const plain = await queryFor('10.1177/002248718303400302');
      expect(plain[0]).toContain('002248718303400302');
      expect(await queryFor('10.1177%2F002248718303400302')).toEqual(plain);
      expect(await queryFor('10.1177/002248718303400302.')).toEqual(plain);
      expect(await queryFor('https://doi.org/10.1177%2F002248718303400302., ')).toEqual(plain);
    });
    it('searches labeled and trailing-period PMIDs identically to bare digits (#156)', async () => {
      const identity = definition.name === 'orcid_search_researchers' ? {} : { name: 'Jane Roe' };
      const queryFor = async (pmid: string) => {
        expandedSearch.mockClear();
        const result = await runToolContract(definition, { ...identity, pmid });
        expect(result.isError).not.toBe(true);
        return expandedSearch.mock.calls.map(([request]) => request.q);
      };
      const plain = await queryFor('23822820');
      expect(plain[0]).toContain('pmid-self:/');
      for (const variant of [
        'PubMed: 23822820',
        'PubMed ID: 23822820',
        'PubMed-ID: 23822820',
        'PubMed PMID: 23822820',
        'PMID 23822820',
        '23822820.',
      ]) {
        expect(await queryFor(variant), variant).toEqual(plain);
      }
    });
    it.each([
      { doi: 'https://doi.org/' },
      { doi: '10.123' },
      { doi: '10.1/x OR y' },
      { doi: '10.1234/.' },
      { doi: '10.1234/,' },
      { doi: '10.1234/..' },
      { doi: '10.1234/.,' },
      { doi: 'doi:10.1234/.' },
      { doi: '10.1234%2F.' },
      { doi: '10.1234/&#46;' },
      { doi: '10.1234/&#44;' },
      { doi: '10.1234/&#46;&#44;' },
      { doi: '10.1234/&#32;.' },
      { pmid: 'not-a-pmid' },
      { pmid: 'PMID:' },
      { pmid: 'PMID' },
      { pmid: 'PubMed:' },
      { pmid: 'PubMed ID:' },
      { pmid: 'PMC3286950' },
    ])('rejects malformed nonblank anchor %j beside a name', (anchors) => {
      const identity =
        definition.name === 'orcid_search_researchers'
          ? { family_name: 'Roe' }
          : { name: 'Jane Roe' };
      expect(definition.input.safeParse({ ...identity, ...anchors }).success).toBe(false);
    });
    it('characterizes valid mixed-case identifiers and genuinely blank optional inputs', () => {
      for (const anchors of [
        { doi: ' HTTPS://DX.DOI.ORG/10.1/Case ' },
        { doi: '10.1000/.1' },
        { doi: '10.1126/science.1225829.' },
        { doi: '10.1126/science.1225829., ' },
        { doi: '10.1000/a&lt;b&gt;c' },
        { doi: '10.1000/a&amp;b' },
        { doi: '10.1000/a&#46;1' },
        { doi: '10.1000/&#46;1' },
        { doi: '10.1000/abc&#46;' },
        { doi: '10.1000/abc%2E' },
        { doi: '10.1000/abc%2C' },
        { doi: '10.1000/abc;' },
        { doi: '10.1000/abc)' },
        { doi: '10.1000/abc>' },
        { pmid: 'PMID: 123/?a=b' },
        { pmid: 'PMID: 123 \t?query=x' },
        { pmid: 'PMID: 123 \t/\n' },
        { pmid: 'PubMed: 23822820' },
        { pmid: 'PubMed ID: 23822820' },
        { pmid: 'PubMed-ID: 23822820' },
        { pmid: 'PubMed PMID: 23822820' },
        { pmid: 'PMID 24438108' },
        { pmid: '22745249.' },
        { doi: ' \n ', pmid: '' },
      ]) {
        const identity =
          definition.name === 'orcid_search_researchers'
            ? { family_name: 'Roe' }
            : { name: 'Jane Roe' };
        expect(definition.input.safeParse({ ...identity, ...anchors }).success).toBe(true);
      }
    });
  },
);
