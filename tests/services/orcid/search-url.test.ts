/**
 * @fileoverview Tests for the search URLs the service sends and the request size the search tools
 * fit their queries under (#117).
 * @module tests/services/orcid/search-url.test
 */

import { describe, expect, it } from 'vitest';
import {
  apiBaseUrl,
  MAX_SEARCH_URL_LENGTH,
  searchFits,
  searchUrl,
} from '@/services/orcid/search-url.js';

const BASE = 'https://pub.orcid.org/v3.0';

describe('searchUrl', () => {
  it('sends q, rows, and start to expanded-search', () => {
    expect(
      searchUrl(BASE, 'expanded-search', { q: 'family-name:"Carberry"', rows: 5, start: 10 }),
    ).toBe(
      'https://pub.orcid.org/v3.0/expanded-search/?q=family-name%3A%22Carberry%22&rows=5&start=10',
    );
  });

  it('adds the fl columns for csv-search', () => {
    expect(searchUrl(BASE, 'csv-search', { q: 'keyword:"x"', rows: 20, start: 0 })).toBe(
      'https://pub.orcid.org/v3.0/csv-search/?q=keyword%3A%22x%22&rows=20&start=0&fl=orcid%2Ccurrent-institution-affiliation-name%2Cpast-institution-affiliation-name',
    );
  });

  it('leaves out rows and start when unset, and keeps a start of 0', () => {
    expect(searchUrl(BASE, 'expanded-search', { q: 'x' })).toBe(
      'https://pub.orcid.org/v3.0/expanded-search/?q=x',
    );
    expect(searchUrl(BASE, 'expanded-search', { q: 'x', start: 0 })).toBe(
      'https://pub.orcid.org/v3.0/expanded-search/?q=x&start=0',
    );
  });

  it('counts each character as it is sent: a space as +, each apostrophe percent-encoded', () => {
    expect(searchUrl(BASE, 'expanded-search', { q: "King's King’s" })).toBe(
      'https://pub.orcid.org/v3.0/expanded-search/?q=King%27s+King%E2%80%99s',
    );
  });
});

describe('searchFits', () => {
  it('reads the configured base URL', () => {
    expect(apiBaseUrl()).toBe(BASE);
  });

  it('accepts a URL of 7,600 characters and refuses one more', () => {
    expect(MAX_SEARCH_URL_LENGTH).toBe(7_600);
    const fixed = 'https://pub.orcid.org/v3.0/expanded-search/?q=&rows=5'.length;
    expect(searchFits('expanded-search', { q: 'a'.repeat(7_600 - fixed), rows: 5 })).toBe(true);
    expect(searchFits('expanded-search', { q: 'a'.repeat(7_601 - fixed), rows: 5 })).toBe(false);
  });

  it('sizes csv-search with its fl columns', () => {
    const fixed = 'https://pub.orcid.org/v3.0/expanded-search/?q=&rows=5'.length;
    const q = 'a'.repeat(7_600 - fixed);
    expect(searchFits('csv-search', { q, rows: 5 })).toBe(false);
  });
});
