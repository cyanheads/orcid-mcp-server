/**
 * @fileoverview Affiliation selectors preserve upstream summaries and source provenance.
 * @module tests/services/orcid/affiliation-selectors.test
 */
import { describe, expect, it } from 'vitest';
import {
  normalizeAffiliationSection,
  resolveAffiliationTypes,
} from '@/services/orcid/normalizers.js';
import type { RawAffiliationSection } from '@/services/orcid/types.js';

const id = '0000-0002-1825-0097';
const employmentsSection: RawAffiliationSection = {
  'affiliation-group': [
    {
      summaries: [
        {
          'employment-summary': {
            'put-code': 1,
            organization: { name: 'Same University' },
            source: { 'source-name': { value: 'Researcher' }, 'source-orcid': { path: id } },
          },
        },
        {
          'employment-summary': {
            'put-code': 2,
            organization: { name: 'Same University' },
            source: {
              'source-name': { value: 'Member' },
              'source-client-id': { path: 'client' },
            },
          },
        },
      ],
    },
    {
      summaries: [{ 'employment-summary': { 'put-code': 3, 'role-title': 'Later appointment' } }],
    },
  ],
};

describe('affiliation selector normalization', () => {
  it('deduplicates explicit selectors in first occurrence order', () => {
    expect(resolveAffiliationTypes(['education', 'employment', 'education', 'employment'])).toEqual(
      ['education', 'employment'],
    );
  });

  it('all expands once in canonical section order, regardless of explicit selectors', () => {
    const canonical = [
      'employment',
      'education',
      'invited-positions',
      'distinctions',
      'memberships',
      'qualifications',
      'services',
    ];
    expect(resolveAffiliationTypes(['education', 'all', 'employment', 'all'])).toEqual(canonical);
    expect(resolveAffiliationTypes(['all'])).toEqual(canonical);
  });

  it('characterizes distinct identical-looking summaries, nested groups, and provenance', () => {
    const result = normalizeAffiliationSection(employmentsSection, 'employment', id);
    expect(result).toHaveLength(3);
    expect(result.slice(0, 2).map((record) => record.organization?.name)).toEqual([
      'Same University',
      'Same University',
    ]);
    expect(result.map((record) => record.sources)).toEqual([
      [{ name: 'Researcher', selfAsserted: true }],
      [{ name: 'Member', selfAsserted: false }],
      [],
    ]);
    expect(result[2]?.role).toBe('Later appointment');
  });
});
