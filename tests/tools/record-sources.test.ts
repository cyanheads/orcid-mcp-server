/**
 * @fileoverview Tests for the one-line rendering of a grouped item's deposits, which the works
 * and funding tools share (#111, #112).
 * @module tests/tools/record-sources.test
 */

import { describe, expect, it } from 'vitest';
import { depositsText } from '@/mcp-server/tools/record-sources.js';

describe('depositsText', () => {
  it('writes each put-code with its source', () => {
    expect(
      depositsText([
        { putCode: 1, source: { name: 'Crossref', selfAsserted: false } },
        {
          putCode: 2,
          source: {
            name: 'Scopus - Elsevier',
            assertionOriginName: 'David Ussery',
            selfAsserted: true,
          },
        },
      ]),
    ).toBe('1 from Crossref; 2 from David Ussery via Scopus - Elsevier (self-asserted)');
  });

  it('writes the dates a deposit records as the periods line does, and nothing it lacks', () => {
    expect(
      depositsText([
        { putCode: 1, startDate: '1985-01' },
        { putCode: 2, startDate: '1991-08', endDate: '1994-07' },
        { putCode: 3, endDate: '1998', source: { name: 'NIH', selfAsserted: false } },
        { putCode: 4 },
      ]),
    ).toBe('1 (Start: 1985-01); 2 (1991-08 – 1994-07); 3 (End: 1998) from NIH; 4');
  });

  it('keeps a multi-line source name on the deposit line', () => {
    const text = depositsText([
      { putCode: 1, source: { name: 'Line one\n## Heading', selfAsserted: false } },
      { putCode: 2 },
    ]);
    expect(text).not.toContain('\n');
    expect(text).toContain('; 2');
  });
});
