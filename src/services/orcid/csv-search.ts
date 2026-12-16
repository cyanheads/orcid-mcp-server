/**
 * @fileoverview Strict, linear-time two-stage parser for ORCID's `/csv-search/` response.
 * Stage 1 parses RFC 4180 CSV rows and enforces the exact expected header, column count,
 * and ORCID iD validity. Stage 2 splits each institution cell on unescaped commas
 * (`\,` → `,`, `\\` → `\`), decodes each item's character references, trims items, drops
 * blanks, and deduplicates per list in first-seen order. Both stages scan forward once with
 * zero regexes; decoding adds at most three linear passes over each item.
 * @module services/orcid/csv-search
 */

import { decodeEntities } from './markup-text.js';
import { isValidOrcidId, normalizeOrcidId } from './orcid-id.js';
import type { CsvInstitutionSplit } from './types.js';

/** Exact header columns requested from and required of `/csv-search/`. */
export const CSV_SEARCH_COLUMNS = [
  'orcid',
  'current-institution-affiliation-name',
  'past-institution-affiliation-name',
] as const;

const CHAR_QUOTE = 34; // "
const CHAR_COMMA = 44; // ,
const CHAR_BACKSLASH = 92; // \
const CHAR_CR = 13; // \r
const CHAR_LF = 10; // \n

/** Raised when `/csv-search/` returns a body that violates RFC 4180 or the expected schema. */
export class CsvSearchParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CsvSearchParseError';
  }
}

/**
 * Read one RFC 4180 CSV record starting at `start` and return its fields along with the
 * index of the next record (or `csv.length` at EOF). Single forward pass; never backtracks.
 */
function readCsvRow(csv: string, start: number): { fields: string[]; next: number } {
  const len = csv.length;
  const fields: string[] = [];
  let i = start;

  for (;;) {
    let field: string;
    if (i < len && csv.charCodeAt(i) === CHAR_QUOTE) {
      // Quoted field: `""` is an escaped literal quote; newlines and commas are allowed inside.
      i++;
      const chunks: string[] = [];
      let segStart = i;
      let closed = false;
      while (i < len) {
        if (csv.charCodeAt(i) === CHAR_QUOTE) {
          if (i + 1 < len && csv.charCodeAt(i + 1) === CHAR_QUOTE) {
            chunks.push(csv.slice(segStart, i + 1));
            i += 2;
            segStart = i;
          } else {
            if (i > segStart) chunks.push(csv.slice(segStart, i));
            i++;
            closed = true;
            break;
          }
        } else {
          i++;
        }
      }
      if (!closed) {
        throw new CsvSearchParseError('Unclosed quoted field in ORCID CSV response.');
      }
      if (i < len) {
        const after = csv.charCodeAt(i);
        if (after !== CHAR_COMMA && after !== CHAR_CR && after !== CHAR_LF) {
          throw new CsvSearchParseError(
            'Unexpected character after closing quote in ORCID CSV response.',
          );
        }
      }
      field = chunks.join('');
    } else {
      const fieldStart = i;
      while (i < len) {
        const ch = csv.charCodeAt(i);
        if (ch === CHAR_COMMA || ch === CHAR_CR || ch === CHAR_LF) break;
        if (ch === CHAR_QUOTE) {
          throw new CsvSearchParseError('Unexpected quote in unquoted ORCID CSV field.');
        }
        i++;
      }
      field = csv.slice(fieldStart, i);
    }

    fields.push(field);

    if (i < len && csv.charCodeAt(i) === CHAR_COMMA) {
      i++;
      continue;
    }

    if (i < len) {
      const ch = csv.charCodeAt(i);
      if (ch === CHAR_CR) {
        if (i + 1 < len && csv.charCodeAt(i + 1) === CHAR_LF) {
          i += 2;
        } else {
          throw new CsvSearchParseError('Bare CR outside quoted field in ORCID CSV response.');
        }
      } else if (ch === CHAR_LF) {
        i++;
      }
    }

    return { fields, next: i };
  }
}

/**
 * Split one `/csv-search/` institution cell on unescaped commas (`\,` → `,`, `\\` → `\`),
 * decoding each item's character references, then trimming it, dropping blanks, and
 * deduplicating in first-seen order, so `Foo &amp; Bar` and `Foo & Bar` are one name.
 */
export function parseInstitutionCell(cell: string): string[] {
  if (cell.length === 0) return [];

  const items: string[] = [];
  const seen = new Set<string>();
  const chunks: string[] = [];
  const len = cell.length;
  let segStart = 0;
  let i = 0;

  const flush = (end: number): void => {
    if (end > segStart) chunks.push(cell.slice(segStart, end));
    const value = decodeEntities(chunks.join('')).trim();
    chunks.length = 0;
    if (value.length > 0 && !seen.has(value)) {
      seen.add(value);
      items.push(value);
    }
  };

  while (i < len) {
    const ch = cell.charCodeAt(i);
    if (ch === CHAR_BACKSLASH) {
      const next = i + 1 < len ? cell.charCodeAt(i + 1) : -1;
      if (next === CHAR_COMMA || next === CHAR_BACKSLASH) {
        if (i > segStart) chunks.push(cell.slice(segStart, i));
        chunks.push(next === CHAR_COMMA ? ',' : '\\');
        i += 2;
        segStart = i;
      } else {
        i++;
      }
    } else if (ch === CHAR_COMMA) {
      flush(i);
      i++;
      segStart = i;
    } else {
      i++;
    }
  }
  flush(len);

  return items;
}

/**
 * Parse an ORCID `/csv-search/` body into a `Map` keyed by canonical bare ORCID iD.
 * Rejects empty bodies, wrong headers, ragged rows, malformed RFC 4180 quoting, and
 * rows whose `orcid` column is not a valid ORCID iD.
 *
 * @throws {CsvSearchParseError} When the CSV violates RFC 4180 or the expected columns.
 */
export function parseCsvSearch(csv: string): Map<string, CsvInstitutionSplit> {
  if (csv.length === 0) {
    throw new CsvSearchParseError('Empty ORCID CSV response.');
  }

  const headerRow = readCsvRow(csv, 0);
  if (
    headerRow.fields.length !== CSV_SEARCH_COLUMNS.length ||
    headerRow.fields[0] !== CSV_SEARCH_COLUMNS[0] ||
    headerRow.fields[1] !== CSV_SEARCH_COLUMNS[1] ||
    headerRow.fields[2] !== CSV_SEARCH_COLUMNS[2]
  ) {
    throw new CsvSearchParseError('Unexpected header in ORCID CSV response.');
  }

  const results = new Map<string, CsvInstitutionSplit>();
  let pos = headerRow.next;
  while (pos < csv.length) {
    const row = readCsvRow(csv, pos);
    pos = row.next;
    const [rawOrcid, currentCell, pastCell] = row.fields;
    if (
      row.fields.length !== CSV_SEARCH_COLUMNS.length ||
      rawOrcid === undefined ||
      currentCell === undefined ||
      pastCell === undefined
    ) {
      throw new CsvSearchParseError('Unexpected column count in ORCID CSV row.');
    }
    if (!isValidOrcidId(rawOrcid)) {
      throw new CsvSearchParseError('Invalid ORCID iD in ORCID CSV row.');
    }
    const orcidId = normalizeOrcidId(rawOrcid);
    results.set(orcidId, {
      currentInstitutionNames: parseInstitutionCell(currentCell),
      pastInstitutionNames: parseInstitutionCell(pastCell),
    });
  }

  return results;
}
