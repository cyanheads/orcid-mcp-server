/**
 * @fileoverview Tests for the plain-text boundary applied to ORCID free text: the character
 * reference decoder (#120) — HTML named references, numeric references, references behind an
 * encoded-ampersand chain of any depth, and other nesting up to three passes — and
 * `toPlainText`, which strips deposited tags whatever their name (#37), decodes, and strips the
 * tags decoding reveals (#126). Phrase-level tags join their neighbours, every other tag keeps
 * a word boundary, and a `<` or `>` that is no tag stays. Text with no tag or reference passes
 * through unchanged, and cost stays linear on adversarial input.
 * @module tests/services/orcid/markup-text.test
 */

import * as fc from 'fast-check';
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

  it('is the identity on text with no complete reference', async () => {
    await fc.assert(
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

  it.each([
    ['a &lt; b &gt; c', 'a < b > c'],
    ['1 &lt; x &lt; 3', '1 < x < 3'],
    ['Λ &lt; 0, p&lt;0.05, n&gt;0 and n&lt;0', 'Λ < 0, p<0.05, n>0 and n<0'],
    ['groups with a &lt; b and c = 3 &gt; d', 'groups with a < b and c = 3 > d'],
    ['emitters at &lt;z&gt;= 1.43', 'emitters at <z>= 1.43'],
    ['screw &lt;c&gt; and pyramidal &lt;c+a&gt; slip', 'screw <c> and pyramidal <c+a> slip'],
    ['Interaction of basal &lt;a&gt; dislocations', 'Interaction of basal <a> dislocations'],
    ['&lt; a &gt; Prismatic and &lt; a &gt; basal', '< a > Prismatic and < a > basal'],
    ['the &lt;p&gt; of charged hadrons', 'the <p> of charged hadrons'],
    ['reparto de &lt;b&gt; y &lt;v&gt; en', 'reparto de <b> y <v> en'],
    ['&lt;u&gt;/&lt;v&gt; and &lt;i&gt;/&lt;j&gt;', '<u>/<v> and <i>/<j>'],
    ['ZnO&lt;S&gt; films, Si&lt;B,S&gt;, PbTe &lt;Bi&gt;', 'ZnO<S> films, Si<B,S>, PbTe <Bi>'],
    ['GaAs/δ&lt;Mn&gt;GaAs', 'GaAs/δ<Mn>GaAs'],
    ['Span&lt;T&gt; in C#', 'Span<T> in C#'],
    ['Politische Ökologie &lt;München&gt;', 'Politische Ökologie <München>'],
  ])('keeps a decoded < or > that is not a tag: %j', (input, expected) => {
    expect(toPlainText(input)).toBe(expected);
  });

  it('never pairs a decoded < with a > across a deposited tag', () => {
    expect(toPlainText('mean &lt;<i>p</i>&gt; of')).toBe('mean <p> of');
    expect(toPlainText('<mi>p</mi><mo>&lt;</mo><mn>0.05</mn>')).toBe('p < 0.05');
    expect(toPlainText('1 &lt; <i>r</i> &lt; 2')).toBe('1 < r < 2');
    expect(toPlainText('InSe&lt;RbNO<sub>3</sub>&gt; crystals')).toBe('InSe<RbNO3> crystals');
  });

  it('keeps a no-break space reference beside a deposited tag', () => {
    expect(toPlainText('<i>E.</i>&nbsp;coli')).toBe('E.\u00A0coli');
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

  it.each([
    // 0009-0004-7328-8268, put-code 236928091.
    [
      'Phase p, T - diagram of layered CuCr&lt;sub&gt;0.9&lt;/sub&gt;In&lt;sub&gt;0.1&lt;/sub&gt;P&lt;sub&gt;2&lt;/sub&gt;S&lt;sub&gt;6&lt;/sub&gt; crystals',
      'Phase p, T - diagram of layered CuCr0.9In0.1P2S6 crystals',
    ],
    // 0000-0001-5885-0006, put-code 111708245.
    [
      '&lt;title&gt;Cation environment in the CoBr&lt;formula&gt;&lt;inf&gt;&lt;roman&gt;2&lt;/roman&gt;&lt;/inf&gt;&lt;/formula&gt;/PEG systems&lt;/title&gt;',
      'Cation environment in the CoBr2/PEG systems',
    ],
    // 0000-0001-8604-3391, put-code 33948486.
    ['ruthenium( &lt;scp&gt;ii&lt;/scp&gt; ) sensitizers', 'ruthenium( ii ) sensitizers'],
    // 0000-0001-7429-1611, put-code 187971636.
    [
      'Schneider\'s &lt;inline-formula&gt;&lt;tex-math id="M1"&gt;$ p $&lt;/tex-math&gt;&lt;/inline-formula&gt;-adic',
      "Schneider's $ p $-adic",
    ],
    // 0000-0002-2254-5103, put-code 31696922.
    ['ZnO on &lt;equation&gt;R&lt;/equation&gt;-plane sapphire', 'ZnO on R-plane sapphire'],
    // 0000-0002-5633-7396, put-code 76635277: an attribute with an empty value.
    ['striking factors &lt;TITLE lang=""&gt;Imitator', 'striking factors Imitator'],
    // 0000-0002-0475-3320, put-code 121320330: an attribute with no quotes.
    ['Strongly Nano &lt;img src=image/1_01.gif&gt;-connectedness', 'Strongly Nano -connectedness'],
    ['line&lt;br&gt;break&lt;br/&gt;and&lt;br /&gt;more', 'line break and more'],
    ['&lt;p align="center"&gt;&lt;strong&gt;T&lt;/strong&gt;itle&lt;/p&gt;', 'Title'],
    ['&lt;jats:p&gt;un&lt;jats:italic&gt;bound&lt;/jats:italic&gt;ed&lt;/jats:p&gt;', 'unbounded'],
    ['Slag Concrete&lt;O:P&gt;&lt;/O:P&gt;', 'Slag Concrete'],
    ['by  &lt;em&gt;in vivo&lt;/em&gt;  editor', 'by in vivo editor'],
    ['&#60;i&#62;Homo&#x3C;/i&#x3E; sapiens', 'Homo sapiens'],
    ['half &lt;i>encoded&lt;/i>', 'half encoded'],
  ])('strips a known tag a record stores encoded: %j', (input, expected) => {
    expect(toPlainText(input)).toBe(expected);
  });

  it('strips encoded tags whose slash is escaped, and deposited ones', () => {
    // 0000-0003-2741-6172, put-code 161785010.
    expect(
      toPlainText(
        '&lt;xhtml:span xml:lang=\\"en\\"&gt;part of the &lt;a href=\\"https:\\/\\/x.org\\"&gt;Bacterial Mechanisms&lt;\\/a&gt; collection.&lt;br \\/&gt;&lt;br\\/&gt;&lt;\\/xhtml:span&gt;',
      ),
    ).toBe('part of the Bacterial Mechanisms collection.');
    expect(toPlainText('Arctic Shelf CO<sub>2<\\/sub>Sea-Air')).toBe('Arctic Shelf CO2Sea-Air');
  });

  it('strips a tag with a space after < when it has a quoted attribute or is closed', () => {
    // An excerpt of 0000-0002-3967-8746, put-code 40049345.
    expect(
      toPlainText(
        "High-efficiency&lt; equation&gt;&lt; font face='verdana'&gt; Ga&lt;/font&gt;&lt; font face='verdana'&gt; As&lt;/font&gt;&lt;/equation&gt; triple-junction",
      ),
    ).toBe('High-efficiency Ga As triple-junction');
    expect(toPlainText('&lt; font size=2&gt; and &lt; b n=20; CI &gt; 3')).toBe(
      '< font size=2> and < b n=20; CI > 3',
    );
  });

  it('strips any name the text closes, and keeps it where nothing closes it', () => {
    // 0009-0006-4095-8370 and 0000-0001-6423-017X.
    expect(toPlainText('clinical &lt;h&gt;versus&lt;/h&gt; subclinical')).toBe(
      'clinical versus subclinical',
    );
    expect(toPlainText('The letter (sic) &lt; h &gt; and laryngeal')).toBe(
      'The letter (sic) < h > and laryngeal',
    );
    expect(toPlainText('&lt;I&gt;Dendryphantes&lt;/i&gt; Araneae')).toBe('Dendryphantes Araneae');
    expect(toPlainText('a &lt;a&gt; slip, &lt;q&gt;x&lt;/q&gt;')).toBe('a <a> slip, x');
  });

  it.each([
    // 0000-0002-6761-9321, put-code 225140380.
    ['&lt;b&gt;Consumer insight', 'Consumer insight'],
    // 0000-0001-7741-9561, put-code 163885927.
    ['development study&lt;p&gt;Kişisel Siber', 'development study Kişisel Siber'],
    // 0000-0002-7950-5524, put-code 178572480, shortened.
    [
      '&lt;b&gt;Elba: una pionera &lt;/b&gt;&lt;br/&gt;&lt;i&gt; Elba: a pioneer &lt;i&gt;',
      'Elba: una pionera Elba: a pioneer',
    ],
    ['YBaCuO&lt;BOLD&gt;&lt;ITALIC&gt;y film', 'YBaCuOy film'],
  ])('strips an encoded tag that is never closed: %j', (input, expected) => {
    expect(toPlainText(input)).toBe(expected);
  });

  it('keeps an unclosed one-letter or chemical-symbol name that does not open onto a word', () => {
    for (const text of ['<b> y', '<i>/', '<p>, the', '<s>z', '<q>x', '<a>b', '<S>x', '<Br>x']) {
      const encoded = text.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      expect(toPlainText(`of ${encoded}`)).toBe(`of ${text}`);
    }
  });

  it('applies one spacing rule across deposited and encoded tags', () => {
    // 0000-0003-0091-8615, put-code 172390691.
    expect(toPlainText('in SF&lt;u&gt;<sub>6</sub>&lt;/u&gt;/N<sub>2</sub> gas')).toBe(
      'in SF6/N2 gas',
    );
    // 0000-0002-8137-1983.
    expect(toPlainText('Al<sub>&lt;italic&gt;x&lt;/italic&gt;</sub>In')).toBe('AlxIn');
    expect(toPlainText('one<i>&lt;br&gt;two</i>')).toBe('one two');
    expect(toPlainText('one <i>&lt;b&gt; two&lt;/b&gt;</i>')).toBe('one two');
    expect(toPlainText('<a title="p &lt; q">link</a> text')).toBe('link text');
    expect(toPlainText('<a title="&lt;b&gt;">x</a>&lt;b&gt; y')).toBe('x<b> y');
  });

  it('gives encoded MathML the spacing deposited MathML gets', () => {
    const math =
      '<mml:math><mml:msub><mml:mi>WO</mml:mi><mml:mn>3</mml:mn></mml:msub></mml:math> films';
    const encoded = math.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    expect(toPlainText(math)).toBe('WO 3 films');
    expect(toPlainText(encoded)).toBe('WO 3 films');
  });

  it('strips a tag encoded more than once', () => {
    // 0000-0001-5569-9718 stores its titles encoded twice.
    expect(
      toPlainText(
        '&amp;lt;i&amp;gt;c&amp;lt;/i&amp;gt;-C&amp;lt;sub&amp;gt;4&amp;lt;/sub&amp;gt;F',
      ),
    ).toBe('c-C4F');
    expect(toPlainText('H&amp;amp;lt;sub&amp;amp;gt;2&amp;amp;lt;/sub&amp;amp;gt;O')).toBe('H2O');
    expect(toPlainText('a &amp;lt; b &amp;gt; c')).toBe('a < b > c');
  });

  it('joins phrase-level names beyond HTML, deposited or encoded', () => {
    expect(toPlainText('TiO<inf>2</inf> and Ru(<scp>II</scp>)')).toBe('TiO2 and Ru(II)');
    expect(toPlainText('TiO&lt;inf&gt;2&lt;/inf&gt; and Ru(&lt;scp&gt;II&lt;/scp&gt;)')).toBe(
      'TiO2 and Ru(II)',
    );
    expect(toPlainText('the blazar <ASTROBJ>AO 0235+164</ASTROBJ>. The')).toBe(
      'the blazar AO 0235+164. The',
    );
    expect(toPlainText('<jats:named-content>M. tuberculosis</jats:named-content>-induced')).toBe(
      'M. tuberculosis-induced',
    );
  });

  it('returns undefined for absent, empty, and markup-only input', () => {
    expect(toPlainText(undefined)).toBeUndefined();
    expect(toPlainText(null)).toBeUndefined();
    expect(toPlainText('')).toBeUndefined();
    expect(toPlainText('<i> </i>')).toBeUndefined();
    expect(toPlainText('<br/>')).toBeUndefined();
    expect(toPlainText('&lt;i&gt; &lt;/i&gt;')).toBeUndefined();
    expect(toPlainText('&lt;p&gt;&lt;/p&gt;')).toBeUndefined();
    expect(toPlainText('&lt;br&gt;')).toBeUndefined();
    expect(toPlainText('<b>&lt;sup&gt;&lt;/sup&gt;</b>')).toBeUndefined();
  });

  it('leaves no tag behind, joins at inline tags, spaces at the rest, and is idempotent', async () => {
    const word = fc.stringMatching(/^[A-Za-z0-9.,;-]{1,12}$/);
    const inline = ['<i>', '</i>', '<sup>', '</sup>', '<span class="x">'];
    const tag = fc.constantFrom(...inline, '<h4>', '</h4>', '<br/>', '<p>');
    const space = fc.constantFrom('', ' ', '  ', '\n');
    await fc.assert(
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

  it('is the identity on text with no < and no &', async () => {
    await fc.assert(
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

describe('encoded tag stripping cost grows linearly', () => {
  const times = (unit: string, size: number) => unit.repeat(Math.ceil(size / unit.length));

  /** Each shape's input, and the output it must give at every size. */
  const shapes: [string, (size: number) => string, (input: string) => string][] = [
    ['repeated openers', (n) => times('&lt;', n), (s) => s.replaceAll('&lt;', '<')],
    ['repeated openers with a name', (n) => times('&lt;a', n), (s) => s.replaceAll('&lt;', '<')],
    ['repeated openers with a gap', (n) => times('&lt; ', n), (s) => s.replaceAll('&lt;', '<')],
    ['an opener then spaces', (n) => `&lt;${' '.repeat(n)}x`, (s) => s.replaceAll('&lt;', '<')],
    ['an unfinished name', (n) => `&lt;${'a'.repeat(n)}`, (s) => s.replaceAll('&lt;', '<')],
    ['an unfinished closing name', (n) => `&lt;/${'a-'.repeat(n / 2)}`, (s) => `<${s.slice(4)}`],
    ['a closing name then spaces', (n) => `&lt;/a${' '.repeat(n)}x`, (s) => `<${s.slice(4)}`],
    ['a name then spaces', (n) => `&lt;a${' '.repeat(n)}x`, (s) => `<${s.slice(4)}`],
    ['an unfinished attribute run', (n) => `&lt;a ${'x '.repeat(n / 2)}b`, (s) => `<${s.slice(4)}`],
    [
      'unfinished tags with attributes',
      (n) => times('&lt;a b=c ', n),
      (s) => s.replaceAll('&lt;', '<'),
    ],
    [
      'an attribute name with no value',
      (n) => `x&lt;a ${'b'.repeat(n)}&gt;y`,
      (s) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>'),
    ],
    [
      'an attribute name, then spaces',
      (n) => `x&lt;a b${' '.repeat(n)}c&gt;y`,
      (s) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>'),
    ],
    ['an unclosed attribute value', (n) => `x&lt;a b="${'c '.repeat(n / 2)}&gt;y`, () => 'xy'],
    ['nested tags', (n) => `${times('&lt;b&gt;', n / 2)}x${times('&lt;/b&gt;', n / 2)}`, () => 'x'],
    [
      'unclosed names',
      (n) => `${times('&lt;z&gt;', n)}x`,
      (s) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>'),
    ],
    [
      'overlapping openers',
      (n) => `${times('&lt;a&lt;br&gt;', n)}x`,
      (s) => s.replaceAll('&lt;a&lt;br&gt;', '<a '),
    ],
    [
      'spaces inside a tag pair',
      (n) => `x&lt;i&gt;a${' '.repeat(n)}b&lt;/i&gt;y`,
      (s) => s.replaceAll(/&lt;\/?i&gt;/g, ''),
    ],
    ['deposited and encoded tags', (n) => `${times('<i>&lt;b&gt;</i>&lt;/b&gt;', n)}x`, () => 'x'],
    [
      'one long line ending in a break',
      (n) => `${times('1 &lt; x ', n)}\ny`,
      (s) => s.replaceAll('&lt;', '<'),
    ],
    ['breaks throughout', (n) => `x${times('&lt;br&gt;\r\n', n)}y`, () => 'x y'],
  ];

  it.each(shapes)('%s', { timeout: 0 }, (_, build, expected) => {
    for (let size = 5_000; size <= 320_000; size *= 2) {
      const input = build(size);
      expect(toPlainText(input) === expected(input), `${size} characters`).toBe(true);
    }
    expectLinearCpu(toPlainText, build, { microsPerChar: 1 });
  });
});
