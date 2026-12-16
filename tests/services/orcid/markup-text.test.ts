/**
 * @fileoverview Tests for the plain-text boundary applied to ORCID free text: the character
 * reference decoder (#120) — HTML named references, numeric references, references behind an
 * encoded-ampersand chain of any depth, and other nesting up to three passes — and
 * `toPlainText` (#37), which strips tags generically (inline formatting tags join their
 * neighbours, every other tag keeps a word boundary) and then decodes. Text with no tag or reference passes through unchanged, and cost stays linear on
 * adversarial input.
 * @module tests/services/orcid/markup-text.test
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeEntities, toPlainText } from '@/services/orcid/markup-text.js';
import { expectLinearCpu } from '../../helpers/cpu-growth.js';

describe('decodeEntities (#120)', () => {
  it.each([
    ['Do Epstein&ndash;Barr Virus Mutations', 'Do Epstein–Barr Virus Mutations'],
    ['caf&eacute; &Eacute;cole', 'café École'],
    ['&frac12; &sup2; &blk14; &there4;', '½ ² ░ ∴'],
    ['&AMP; &LT; &amp; &lt; &gt; &quot;q&quot; &apos;a&apos;', '& < & < > "q" \'a\''],
    ['&NotEqualTilde;', '\u2242\u0338'],
    ['a&nbsp;b', 'a\u00A0b'],
    ['&#946;-sheet &#x3B1;-helix &#X3B3; &#x1F600; &#233;', 'β-sheet α-helix γ 😀 é'],
    [
      'Funda&#x00E7;&#x00E3;o de Amparo &#x00E0; Pesquisa do Estado de S&#x00E3;o Paulo',
      'Fundação de Amparo à Pesquisa do Estado de São Paulo',
    ],
  ])('decodes %j to %j', (input, expected) => {
    expect(decodeEntities(input)).toBe(expected);
  });

  it.each([
    ['&amp;ndash;', '–'],
    ['&amp;amp;ndash;', '–'],
    ['&amp;lt;', '<'],
    [
      'periplocin may lead to drug&amp;ndash;herb/drug&amp;ndash;drug interactions',
      'periplocin may lead to drug–herb/drug–drug interactions',
    ],
    [
      'Nanjing University of Information Science &amp;amp; Technology',
      'Nanjing University of Information Science & Technology',
    ],
    ['&#38;lt; &amp;#233; &#x26;amp;', '< é &'],
  ])('decodes a reference encoded two or three times: %j', (input, expected) => {
    expect(decodeEntities(input)).toBe(expected);
  });

  it.each([
    // 0000-0002-8955-2615, put-code 165415231: four levels.
    ['Sites During Water Years 2013&amp;amp;amp;ndash;2018', 'Sites During Water Years 2013–2018'],
    // 0000-0002-3609-5182, put-code 235064053: sixteen levels.
    [
      'Russian and Indian preschool educators&amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;amp;#x2019; beliefs about play activities: a comprehensive study',
      'Russian and Indian preschool educators’ beliefs about play activities: a comprehensive study',
    ],
    ['&amp;amp;amp;amp;lt;', '<'],
    ['&#38;#38;#38;#38;#38;eacute;', 'é'],
    ['&#x26;#x26;#X26;#x26;#x0026;#233;', 'é'],
    ['&amp;#38;#x26;AMP;#0038;#x000026;amp;ndash;', '–'],
  ])(
    'decodes a reference behind an encoded ampersand chain of any depth: %j',
    (input, expected) => {
      expect(decodeEntities(input)).toBe(expected);
    },
  );

  it('collapses a chain with no reference after it to one ampersand', () => {
    expect(decodeEntities('AT&amp;amp;amp;amp;T and R&#38;#38;#x26;D')).toBe('AT&T and R&D');
    expect(decodeEntities('&amp;amp;amp;amp;')).toBe('&');
    // A chain ending in an unclosed link or reference leaves that tail literal.
    expect(decodeEntities('&amp;amp;amp;amp &amp;amp;#38 &amp;amp;amp;ndash x')).toBe(
      '&amp &#38 &ndash x',
    );
    expect(decodeEntities('&amp;amp;amp;notanentity; &amp;amp;#0;')).toBe('&notanentity; &#0;');
  });

  it('decodes other nesting by repeating at most three passes', () => {
    // Each pass decodes one `&#35;` into the `#` the next reference needs; a fourth level stays.
    expect(decodeEntities('&&&#35;35;35;')).toBe('#');
    expect(decodeEntities('&&&&#35;35;35;35;')).toBe('&#35;');
  });

  it('leaves unknown names and invalid numeric references literal, at every level', () => {
    const decoded = decodeEntities(
      '&notanentity; &amp;notanentity; &#0; &#xD800; &#xDFFF; &#x110000; &#55357;&#56832; &amp;#0;',
    );
    expect(decoded).toBe(
      '&notanentity; &notanentity; &#0; &#xD800; &#xDFFF; &#x110000; &#55357;&#56832; &#0;',
    );
    expect(decoded).not.toContain('\uFFFD');
  });

  it('leaves a name in the wrong letter case or with no closing semicolon literal', () => {
    expect(decodeEntities('a&NBSP;b &Amp; &ampx; &ndash x &NBSP Partners')).toBe(
      'a&NBSP;b &Amp; &ampx; &ndash x &NBSP Partners',
    );
  });

  it('leaves references named after Object.prototype properties literal (#62), at every level', () => {
    const names = Object.getOwnPropertyNames(Object.prototype).filter((name) =>
      /^[A-Za-z_]+$/.test(name),
    );
    expect(names).toEqual(expect.arrayContaining(['constructor', '__proto__', 'hasOwnProperty']));
    for (const name of names) {
      expect(decodeEntities(`&${name};`)).toBe(`&${name};`);
      expect(decodeEntities(`&amp;${name};`)).toBe(`&${name};`);
    }
  });

  it('decodes only: tags, tag-shaped text, and whitespace are kept', () => {
    expect(decodeEntities('Foo <Bar> Ltd')).toBe('Foo <Bar> Ltd');
    expect(decodeEntities('Foo &lt;Bar&gt; Ltd')).toBe('Foo <Bar> Ltd');
    expect(decodeEntities('<i>x</i> &amp; <b>y</b>')).toBe('<i>x</i> & <b>y</b>');
    expect(decodeEntities('  a  \n &amp;  ')).toBe('  a  \n &  ');
    expect(decodeEntities('')).toBe('');
  });

  it('is the identity on text with no complete reference', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 200 }), (raw) => {
        // With no `;`, no reference can close, so `&` may appear anywhere.
        const input = raw.replace(/;/g, '');
        expect(decodeEntities(input)).toBe(input);
      }),
      { numRuns: 500, seed: 20_261_216 },
    );
  });
});

describe('toPlainText', () => {
  it.each([
    ['by  <i>in vivo</i>  editor', 'by in vivo editor'],
    ['in  <i>Arabidopsis</i>', 'in Arabidopsis'],
    ['a <sup>32</sup>P-phosphate', 'a 32P-phosphate'],
    [
      'Report on <i>Heritable Human Genome Editing</i>.',
      'Report on Heritable Human Genome Editing.',
    ],
    ['H<sub>2</sub>O and CO<SUB>2</SUB>', 'H2O and CO2'],
    ['<a href="https://x.org">link</a>s', 'links'],
    ['un<jats:italic>bound</jats:italic>ed', 'unbounded'],
    ['<h4>Background</h4>Group I<h4>Results</h4>Heavy', 'Background Group I Results Heavy'],
    ['word<x-unknown>word', 'word word'],
    ['<i>italic</i><br>next', 'italic next'],
    [
      '<jats:p>Namespaced <jats:italic>JATS</jats:italic> markup.</jats:p>',
      'Namespaced JATS markup.',
    ],
    ['<span class="x" data-y=\'1\'>attrs</span>', 'attrs'],
    ['line<br>break<br/>and<br />more', 'line break and more'],
    ['<p>\n  Para one.\n</p>\n<p>Para two.</p>', 'Para one. Para two.'],
    ['<b><i>nested</i></b> tags', 'nested tags'],
  ])('strips %j to %j', (input, expected) => {
    expect(toPlainText(input)).toBe(expected);
  });

  it.each([
    ['p < 0.05 and x<3', 'a lone < before a space or digit is text'],
    ['5′ ends & 3′ ends', 'a bare ampersand is text'],
    ['a<b, c', 'a < with no closing > is text'],
    ['  doubled  spaces  and\nnewlines  ', 'whitespace away from a tag is kept'],
    ['Ünïcödé — 山中伸弥', 'non-ASCII text'],
  ])('passes %j through byte-identical (%s)', (input) => {
    expect(toPlainText(input)).toBe(input);
  });

  it('decodes character references after stripping tags (#120)', () => {
    expect(toPlainText('Protein &amp; RNA')).toBe('Protein & RNA');
    expect(toPlainText('Do Epstein&ndash;Barr <i>Virus</i>')).toBe('Do Epstein–Barr Virus');
    expect(toPlainText('drug&amp;ndash;herb by  <i>in vivo</i>  editor')).toBe(
      'drug–herb by in vivo editor',
    );
    expect(toPlainText('&#946;-sheet &#x3B1;-helix &#X3B3;')).toBe('β-sheet α-helix γ');
    expect(toPlainText('&quot;q&quot; &apos;a&apos; a&nbsp;b')).toBe('"q" \'a\' a b');
  });

  it('leaves unknown or invalid references literal instead of inventing characters', () => {
    expect(toPlainText('&notanentity; &#0; &#xD800; &#x110000;')).toBe(
      '&notanentity; &#0; &#xD800; &#x110000;',
    );
  });

  it('leaves a reference with no closing semicolon literal, as ORCID stores them', () => {
    /**
     * Live forms: `&NBSP Partners in Solutions B.V.` (an organization name) and the query
     * strings Web of Science links carry (`&SrcAuth=WosAPI&KeyUT=…`).
     */
    expect(toPlainText('&NBSP Partners in Solutions B.V.')).toBe(
      '&NBSP Partners in Solutions B.V.',
    );
    expect(toPlainText('x?SrcAuth=WosAPI&KeyUT=WOS:1&DestLinkType=FullRecord')).toBe(
      'x?SrcAuth=WosAPI&KeyUT=WOS:1&DestLinkType=FullRecord',
    );
    expect(toPlainText('AT&amp T, a&nbsp b, &#233 x')).toBe('AT&amp T, a&nbsp b, &#233 x');
  });

  it('matches reference names case-sensitively, as HTML does', () => {
    expect(toPlainText('a&NBSP;b')).toBe('a&NBSP;b');
  });

  it('leaves references named after Object.prototype properties literal (#62)', () => {
    expect(toPlainText('Title &constructor; x')).toBe('Title &constructor; x');
    expect(toPlainText('&toString; &valueOf; &hasOwnProperty;')).toBe(
      '&toString; &valueOf; &hasOwnProperty;',
    );
    expect(toPlainText('&__proto__; &amp;')).toBe('&__proto__; &');
    const names = Object.getOwnPropertyNames(Object.prototype).filter((name) =>
      /^[A-Za-z]+$/.test(name),
    );
    expect(names).toContain('constructor');
    for (const name of names) expect(toPlainText(`&${name};`)).toBe(`&${name};`);
  });

  it('keeps an encoded tag as literal text rather than stripping it', () => {
    expect(toPlainText('&lt;i&gt;literal&lt;/i&gt;')).toBe('<i>literal</i>');
    expect(toPlainText('&lt;i&gt; &lt;/i&gt;')).toBe('<i> </i>');
  });

  it('keeps a tag that only repeated decoding produces as literal text', () => {
    expect(toPlainText('&amp;lt;i&amp;gt;x&amp;lt;/i&amp;gt;')).toBe('<i>x</i>');
    expect(toPlainText('H&amp;amp;lt;sub&amp;amp;gt;2&amp;amp;lt;/sub&amp;amp;gt;O')).toBe(
      'H<sub>2</sub>O',
    );
  });

  it('returns undefined for absent, empty, and markup-only input', () => {
    expect(toPlainText(undefined)).toBeUndefined();
    expect(toPlainText(null)).toBeUndefined();
    expect(toPlainText('')).toBeUndefined();
    expect(toPlainText('<i> </i>')).toBeUndefined();
    expect(toPlainText('<br/>')).toBeUndefined();
  });

  it('leaves no tag behind, joins at inline tags, spaces at the rest, and is idempotent', () => {
    const word = fc.stringMatching(/^[A-Za-z0-9.,;-]{1,12}$/);
    const inline = ['<i>', '</i>', '<sup>', '</sup>', '<span class="x">'];
    const tag = fc.constantFrom(...inline, '<h4>', '</h4>', '<br/>', '<p>');
    const space = fc.constantFrom('', ' ', '  ', '\n');
    fc.assert(
      fc.property(
        fc.array(fc.tuple(word, space, tag, space), { maxLength: 20 }),
        word,
        (runs, tail) => {
          const input = runs.map((parts) => parts.join('')).join('') + tail;
          const output = toPlainText(input);
          // Every tag sits between two words. An inline tag with no whitespace beside it joins
          // them; any other tag, or whitespace on either side, leaves exactly one space.
          const expected = runs
            .map(([w, before, t, after]) => {
              const joined = inline.includes(t) && before === '' && after === '';
              return w + (joined ? '' : ' ');
            })
            .join('');
          expect(output).toBe(expected + tail);
          expect(toPlainText(output)).toBe(output);
        },
      ),
      { numRuns: 500, seed: 20_260_923 },
    );
  });

  it('is the identity on text with no < and no &', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 200 }), (raw) => {
        const input = raw.replace(/[<&]/g, '');
        expect(toPlainText(input)).toBe(input || undefined);
      }),
      { numRuns: 500, seed: 20_260_923 },
    );
  });

  describe('cost stays linear in input length', () => {
    /** Best-of-three wall-clock for cleaning `value`. */
    function timeFor(value: string): number {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 3; i++) {
        const start = performance.now();
        toPlainText(value);
        best = Math.min(best, performance.now() - start);
      }
      return best;
    }

    /** Worst-case shapes for the tag scan, the boundary trims, and the entity pass. */
    const shapes: [string, (size: number) => string][] = [
      ['repeated < with no >', (n) => '<'.repeat(n)],
      ['repeated <a with no >', (n) => '<a'.repeat(n / 2)],
      ['one unclosed tag with a long attribute run', (n) => `<a ${'x'.repeat(n - 3)}`],
      ['unclosed tags with attribute runs', (n) => '<a b '.repeat(n / 5)],
      ['nested tags', (n) => `${'<b>'.repeat(n / 8)}x${'</b>'.repeat(n / 8)}`],
      ['overlapping tags', (n) => '<a<b>>'.repeat(n / 6)],
      ['whitespace runs between tags', (n) => `<i>${' '.repeat(n / 2)}</i>${' '.repeat(n / 2)}x`],
      ['dense entities', (n) => '&amp;&#946;&x;'.repeat(n / 14)],
    ];

    it.each(shapes)('%s: 5k, 20k, and 80k characters', (_, build) => {
      const [t5, , t80] = [5_000, 20_000, 80_000].map((size) => timeFor(build(size)));

      // 16x the input may cost ~16x the time; quadratic growth would be ~256x, so a 64x bound
      // leaves room for load noise while still failing a quadratic scan. The 1 ms floor keeps
      // timer noise on the small case from inflating the ratio.
      expect(t80! / Math.max(t5!, 1)).toBeLessThan(64);
      expect(t80!).toBeLessThan(500);
    });
  });
});

describe('reference decoding cost grows linearly (#120)', () => {
  /** `&`, then `link` repeated to `size` characters, then `tail`. */
  const chain = (link: string, tail: string) => (size: number) =>
    `&${link.repeat(size / link.length)}${tail}`;

  /**
   * Worst cases for the encoded-ampersand chain (one per link form and a mix, each ending in a
   * reference, in nothing, and in an unclosed link), the bounded repeat, each alternative of
   * the reference pattern left unclosed, and both line-break shapes.
   */
  const shapes: [string, (size: number) => string][] = [
    ['one reference nested the whole length', chain('amp;', 'lt;')],
    ['one &amp; chain ending in nothing', chain('amp;', '')],
    ['one &amp; chain ending in an unclosed link', chain('amp;', 'amp')],
    ['one &#38; chain ending in a reference', chain('#38;', 'ndash;')],
    ['one &#38; chain ending in nothing', chain('#38;', '')],
    ['one &#38; chain ending in an unclosed link', chain('#38;', '#38')],
    ['one &#x26; chain ending in a reference', chain('#x26;', '#x2019;')],
    ['one &#x26; chain ending in nothing', chain('#x26;', '')],
    ['one &#x26; chain ending in an unclosed link', chain('#x26;', '#x26')],
    ['one mixed chain ending in a reference', chain('amp;#38;#x26;AMP;#0038;', 'ndash;')],
    ['one mixed chain ending in nothing', chain('amp;#38;#x26;AMP;#0038;', '')],
    ['one mixed chain ending in an unclosed link', chain('amp;#38;#x26;AMP;#0038;', '#x00')],
    ['many short chains', (n) => '&amp;#38;amp;ndash;x'.repeat(n / 21)],
    ['many references nested three deep', (n) => '&amp;amp;ndash;'.repeat(n / 15)],
    [
      'dense mixed references',
      (n) => '&amp;&#946;&x;&ndash;&#xD800;&notanentity;&NBSP;&#38;lt;'.repeat(n / 55),
    ],
    ['repeated & with no name', (n) => '&'.repeat(n)],
    ['one unclosed name run', (n) => `&${'a'.repeat(n - 1)}`],
    ['repeated unclosed names', (n) => '&a'.repeat(n / 2)],
    ['one unclosed decimal run', (n) => `&#${'1'.repeat(n - 2)}`],
    ['one unclosed hex run', (n) => `&#x${'f'.repeat(n - 3)}`],
    ['one long line ending in a break', (n) => `${'§1 &amp;amp; x'.repeat(n / 15)}\ny`],
    ['breaks throughout', (n) => '  &amp;amp;\r\n'.repeat(n / 13)],
  ];

  it.each(shapes)('%s', { timeout: 0 }, (_, build) => {
    expectLinearCpu(decodeEntities, build, { microsPerChar: 1 });
    expectLinearCpu(toPlainText, build, { microsPerChar: 1 });
  });
});
