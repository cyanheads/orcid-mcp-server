/**
 * @fileoverview Readers for the queries the search tools send. A query that also searches accented
 * spellings has two halves, `(<spelled-out query>) OR (<every-spelling query>)^<weight>`; these
 * split the halves and test which index words the accent clauses in a query match.
 * @module tests/helpers/search-query
 */

/** Index of the parenthesis closing the one `query` opens with; -1 when it opens with none. */
function closingParenthesis(query: string): number {
  if (!query.startsWith('(')) return -1;
  let depth = 0;
  for (let i = 0; i < query.length; i++) {
    if (query[i] === '\\') i++;
    else if (query[i] === '(') depth++;
    else if (query[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Both halves of a two-half query; a query with one half has no `every`. */
function halves(query: string): { spelledOut: string; every?: string; weight?: string } {
  const end = closingParenthesis(query);
  const second = /^ OR \((.*)\)(\^=?[0-9.]+)$/s.exec(query.slice(end + 1));
  if (end < 0 || !second) return { spelledOut: query };
  const [, every = '', weight = ''] = second;
  return { spelledOut: query.slice(1, end), every, weight };
}

/** The spelled-out half: the value as typed, unaccented, and with either apostrophe. */
export const spelledOut = (query: string): string => halves(query).spelledOut;

/** Grading fixtures return no additional names for a two-word supplement. All other searches need a route. */
export async function emptyTwoWordSupplement({ q }: { q: string }, _ctx: unknown, role?: string) {
  const phrase = spelledOut(q);
  if (
    role === 'supplement' &&
    phrase.startsWith('(given-and-family-names:') &&
    phrase.includes('"~2')
  ) {
    return { numFound: 0, results: [] };
  }
  throw new Error(`unmocked query: ${q}`);
}

/** The half that matches every spelling, or `undefined` when the query has none. */
export const everySpelling = (query: string): string | undefined => halves(query).every;

/** The weight on the every-spelling half (`^=0.1`), or `undefined` when the query has none. */
export const everyWeight = (query: string): string | undefined => halves(query).weight;

/** The accent clauses `query` holds for `field`: each one's word patterns, in order, and slop. */
function accentClauses(query: string, field: string): { words: RegExp[]; slop: number }[] {
  const clauses = new RegExp(
    String.raw`_query_:"\{!complexphrase inOrder=true\}${field}:\\"(.*?)\\"(?:~(\d+))?"|(?<![\w-])${field}:(\/[^/]*\/)`,
    'g',
  );
  return [...query.matchAll(clauses)].map(([, phrase, slop, term]) => ({
    words: (phrase ?? term ?? '')
      .split(' ')
      .map((word) => new RegExp(`^(?:${word.slice(1, -1)})$`, 'u')),
    slop: Number(slop ?? 0),
  }));
}

/**
 * True when an accent clause for `field` in `query` matches a record whose index holds exactly
 * `words` next to each other there, lowercase as ORCID's index holds them.
 */
export function reachesWords(query: string, field: string, ...words: string[]): boolean {
  return accentClauses(query, field).some(
    (clause) =>
      clause.words.length === words.length &&
      clause.words.every((pattern, i) => pattern.test(words[i] ?? '')),
  );
}
