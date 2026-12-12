import { describe, expect, it } from 'vitest';

import { htmlBlocksOf, readTag } from '../src/html-blocks.js';
import { anchorsOf, renderedAnchorsOf, renderedView, scanMarkdown } from '../src/markdown.js';
import { analyseSources } from '../src/runner.js';

/**
 * `"anchors": "rendered"` reads raw HTML as CommonMark does (ADR-0034,
 * amended 2026-12-12): a heading inside an HTML block, of any of the seven
 * kinds, renders as no heading; a tag renders as an element only where
 * CommonMark reads raw HTML, on an element both forges keep; and an element
 * whose content a parser reads as text takes what follows it off the page.
 * The default mode reads all of it as before.
 */

/** The anchors a document renders, in order. */
function rendered(text: string): string[] {
  return [...renderedAnchorsOf(renderedView(scanMarkdown(text)))];
}

/** The anchors the default mode binds in a document. */
function any(text: string): string[] {
  const scanned = scanMarkdown(text);
  return [...anchorsOf(scanned.headings, scanned.masks.structure)];
}

describe('an HTML block', () => {
  // One row a kind, from CommonMark 0.31.2's table: what opens it, and what
  // ends it, on the line that holds it for kinds 1 to 5 and before a blank
  // line for kinds 6 and 7.
  const KINDS: readonly { readonly type: number; readonly open: string; readonly close: string }[] = [
    { type: 1, open: '<pre>', close: '</pre>' },
    { type: 1, open: '<script type="text/x">', close: '</script>' },
    { type: 1, open: '<STYLE', close: '</style>' },
    { type: 1, open: '<textarea>', close: 'x </textarea> y' },
    { type: 2, open: '<!--', close: '-->' },
    { type: 3, open: '<?php', close: '?>' },
    { type: 4, open: '<!DOCTYPE html', close: '>' },
    { type: 4, open: '<!doctype html', close: '>' },
    { type: 5, open: '<![CDATA[', close: ']]>' },
    { type: 6, open: '<details>', close: '' },
    { type: 6, open: '<div align="center">', close: '' },
    { type: 6, open: '</DIV>', close: '' },
    { type: 6, open: '<table', close: '' },
    { type: 6, open: '<p/>', close: '' },
    { type: 6, open: '<source>', close: '' },
    { type: 6, open: '<search>', close: '' },
    { type: 7, open: '<x-note>', close: '' },
    { type: 7, open: '</span>', close: '' },
    { type: 7, open: '<img src="x.png" alt=\'a > b\'/>  ', close: '' },
  ];

  it.each(KINDS)('of type $type opened by $open holds the heading under it, and ends where CommonMark ends it', ({ type, open, close }) => {
    const text = `${open}\n## x\n${close}\n## y\n`;
    const blocks = htmlBlocksOf(scanMarkdown(text));
    expect(blocks.map((block) => ({ type: block.type, line: block.line, endLine: block.endLine, start: block.start }))).toEqual([
      { type, line: 1, endLine: type <= 5 ? 3 : 2, start: 0 },
    ]);
    expect(rendered(text)).toEqual(['y']);
    // The scan reads kinds 1 and 2 as raw itself, in both modes.
    expect(any(text)).toEqual(type <= 2 ? ['y'] : ['x', 'y']);
  });

  it('says where the end marker of a block of types 1 to 5 ends, and none for the others', () => {
    const closes = (text: string) => htmlBlocksOf(scanMarkdown(text)).map((block) => block.close);
    expect(closes('<!-- a -->x\n\n<?php\n?>\n\n<div>\n\n<?x\n')).toEqual([10, 21, null, null]);
    expect(closes('> <?x\n## y\n')).toEqual([null]);
  });

  it('of types 1 to 5 runs across blank lines to its end marker, and to the end of the document without one', () => {
    expect(rendered('<?php\n\n## x\n\n?> <span id="after"></span>\n## y\n')).toEqual(['y', 'after']);
    expect(rendered('<![CDATA[\n## x\n\n## y\n')).toEqual([]);
    expect(rendered('<!-- c -->\n## y\n')).toEqual(['y']);
    expect(rendered('<?php echo 1; ?>\n## y\n')).toEqual(['y']);
    expect(rendered('<!--\n## x\n-->## z\n\n## y\n')).toEqual(['y']);
  });

  it('of type 6 ends a paragraph; one of type 7 does not', () => {
    expect(rendered('text\n<div>\n## x\n')).toEqual([]);
    expect(rendered('text\n<x-note>\n## x\n')).toEqual(['x']);
    expect(rendered('# T\n<x-note>\n## x\n')).toEqual(['t']);
    expect(rendered('text\n> <x-note>\n> ## x\n')).toEqual([]);
    expect(rendered('text\n- <x-note>\n  ## x\n')).toEqual([]);
  });

  it('ends with its container: an item at a line left of its text, a quote at a line without its marker', () => {
    expect(rendered('- a\n\n  <div>\n## x\n')).toEqual(['x']);
    expect(rendered('- <div>\n  ## x\n')).toEqual([]);
    expect(rendered('- <div>\n## x\n')).toEqual(['x']);
    expect(rendered('1. <details>\n   ## x\n- b\n')).toEqual([]);
    expect(rendered('> <div>\n## x\n')).toEqual(['x']);
    expect(rendered('> <div>\n> ## x\n')).toEqual([]);
    expect(rendered('- a\n  - <div>\n    ## x\n  ## y\n')).toEqual(['y']);
  });

  it('is not opened by a tag with text after it, a broken tag, code, a line carried from above, or a checkbox', () => {
    expect(rendered('<a href="u">link</a>\n## x\n')).toEqual(['x']);
    expect(rendered('<x-note> text\n## x\n')).toEqual(['x']);
    expect(rendered('<span id="u" "junk">\n## x\n')).toEqual(['x']);
    expect(rendered('<preformatted text\n## x\n')).toEqual(['x']);
    expect(rendered('<divx class>\n## x\n')).toEqual([]);
    expect(rendered('para\n\n    <div>\n## x\n')).toEqual(['x']);
    expect(rendered('```\n<div>\n```\n## x\n')).toEqual(['x']);
    expect(rendered('x `a\n<div>` b\n## y\n')).toEqual(['y']);
    expect(rendered('x <!-- a\n<div> -->\n## y\n')).toEqual(['y']);
    expect(rendered('- [ ] <div>\n  ## x\n')).toEqual(['x']);
    expect(rendered('-     <div>\n## x\n')).toEqual(['x']);
  });

  it('holds a setext heading too, and the headings that render are counted again', () => {
    expect(rendered('<div>\nTitle\n---\n')).toEqual([]);
    expect(any('<div>\nTitle\n---\n')).toEqual(['title']);
    expect(rendered('<details>\n## x\n</details>\n\n## x\n')).toEqual(['x']);
    expect(any('<details>\n## x\n</details>\n\n## x\n')).toEqual(['x', 'x-1']);
    expect(rendered('<details>\n## A_b\n</details>\n\n## A_b\n\n## A_b\n')).toEqual(['a_b', 'a_b-1']);
  });
});

describe('an id', () => {
  it('renders on a tag CommonMark reads as raw HTML, of an element both forges keep', () => {
    expect(
      rendered(
        [
          '<span id="p1">a</span> <a name="nm"></a> <i name="no"></i> <span id=unq></span> <b ID=\'sq\'></b> \\\\<span id="even"></span>',
          '',
          '[<span id="lt"></span>t](u) [[<span id="wiki"></span>w]] **<span id="em"></span>**',
          '',
          '| a |',
          '| --- |',
          '| <span id="cell"></span> |',
        ].join('\n'),
      ),
    ).toEqual(['p1', 'nm', 'unq', 'sq', 'even', 'lt', 'wiki', 'em', 'cell']);
  });

  it('does not render where CommonMark reads the tag as text, or on an element a forge drops', () => {
    const text = [
      '\\<span id="esc"> ![<span id="alt">](x.png) [t](u "<span id=\'ttl\'>") <x-note id="cust">c</x-note> <span id="u" "junk">',
      '',
      '`<span id="code">` <!-- <span id="comment"> --> x <?php <a id="pi"></a> ?> <!X <a id="decl"></a>> <![CDATA[ <a id="cd"></a> ]]> <span id="open',
      '',
      '[r]: <u> "<a id=\'def\'>"',
    ].join('\n');
    expect(rendered(text)).toEqual([]);
    expect(any(text)).toEqual(expect.arrayContaining(['esc', 'alt', 'ttl', 'cust', 'u', 'def']));
  });

  it('inside an HTML block is read as the block passes it through', () => {
    expect(
      rendered(
        [
          '<div id="blk">',
          '\\<span id="blkesc"> `<span id="blkcode">`',
          '<!-- <a id="no"></a> -->',
          '</div>',
          '',
          '<?x <a id="pi"></a> ?> <a id="afterpi"></a>',
          '',
          '<!X <a id="decl"></a>> <![CDATA[ <a id="cdata"></a> ]]>',
          '',
          '<!-- c --> <a id="aftercomment"></a>',
          '',
          '<pre id="pre"><a id="inpre"></a></pre>',
        ].join('\n'),
      ),
    ).toEqual(['blk', 'blkesc', 'blkcode', 'afterpi', 'aftercomment']);
  });
});

describe('a sanitizer', () => {
  // html-pipeline v2.14.3's allowlist, which Gitea's at cd92c6a with
  // bluemonday v1.0.27 holds: measured on GitHub on 2026-12-12 for a custom
  // element, read from Forgejo's source for the rest.
  const KEPT = [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'br', 'b', 'i', 'strong', 'em', 'a', 'pre', 'code', 'img', 'tt', 'div', 'ins', 'del',
    'sup', 'sub', 'p', 'ol', 'ul', 'table', 'thead', 'tbody', 'tfoot', 'blockquote', 'dl', 'dt', 'dd', 'kbd', 'q', 'samp', 'var', 'hr',
    'ruby', 'rt', 'rp', 'li', 'tr', 'td', 'th', 's', 'strike', 'summary', 'details', 'caption', 'figure', 'figcaption', 'abbr', 'bdo',
    'cite', 'dfn', 'mark', 'small', 'span', 'time', 'wbr',
  ];

  it.each(KEPT)('keeps an id on <%s>, on both forges', (element) => {
    expect(rendered(`x <${element.toUpperCase()} id="k"></${element}>`)).toEqual(['k']);
  });

  it.each(['center', 'label', 'video', 'picture', 'source', 'x-note', 'script'])(
    'drops an id on <%s>, which GitHub\'s allowlist does not hold: read from html-pipeline v2.14.3, measured on GitHub on 2026-12-12 for x-note and script',
    (element) => {
      expect(rendered(`x <${element} id="k"></${element}> y`)).toEqual([]);
      expect(any(`x <${element} id="k"></${element}> y`)).toEqual(['k']);
    },
  );

  const SPEC = 'the HTML parsing spec reads its content as text';
  const FORGEJO = "read from Forgejo's source (Gitea cd92c6a, bluemonday v1.0.27), not measured: dropped with its content";
  it.each([
    { element: 'textarea', source: SPEC },
    { element: 'title', source: SPEC },
    { element: 'script', source: SPEC },
    { element: 'style', source: SPEC },
    { element: 'xmp', source: SPEC },
    { element: 'iframe', source: SPEC },
    { element: 'noembed', source: SPEC },
    { element: 'noframes', source: SPEC },
    { element: 'noscript', source: SPEC },
    { element: 'frame', source: FORGEJO },
    { element: 'frameset', source: FORGEJO },
    { element: 'nostyle', source: FORGEJO },
    { element: 'object', source: FORGEJO },
  ])('takes the page after <$element> to its end tag, or the end of the document: $source', ({ element }) => {
    expect(rendered(`x <${element}> y\n\n## h <span id="s"></span>\n`)).toEqual([]);
    expect(rendered(`## T\n\nx <${element.toUpperCase()} a=b> y\n\n## h\n\nz </${element.toUpperCase()} \n>\n\n## k\n`)).toEqual(['t', 'k']);
    expect(any(`x <${element}> y\n\n## h\n`)).toEqual(['h']);
  });

  it('takes all the page after <plaintext>, which no end tag ends: the HTML parsing spec', () => {
    expect(rendered('x <plaintext> y </plaintext>\n\n## h\n')).toEqual([]);
  });

  it('takes the page from inside an HTML block, after an end tag before it, and a heading whose own tag opens first', () => {
    expect(rendered('<div>\n<xmp>\n</div>\n\n## h\n')).toEqual([]);
    expect(rendered('x </style> <style> y\n\n## h\n')).toEqual([]);
    expect(rendered('x <style> y\n\n</style> t\n---\n\n## k\n')).toEqual(['k']);
    expect(rendered('x <style> y\n\n## </style> t\n\n## k\n')).toEqual(['k']);
    expect(rendered('## a <style> b\n\n## k\n')).toEqual(['a--b']);
  });

  it('swallows nothing where CommonMark reads the tag as text, or an element it drops alone', () => {
    expect(rendered('x \\<textarea> y\n\n## h\n')).toEqual(['h']);
    expect(rendered('x `<textarea>` y\n\n## h\n')).toEqual(['h']);
    expect(rendered('x </textarea> <template> <select> y\n\n## h\n')).toEqual(['h']);
  });
});

describe('measured on GitHub, 2026-12-12', () => {
  // Rendered through GitHub's Markdown API (`POST /markdown`, mode
  // `markdown`) on 2026-12-12: the ids and heading anchors that came out,
  // without `user-content-`. The mode agrees with each but where `ours`
  // says otherwise, and the reason is beside it: the mode binds what both
  // forges render.
  const MEASURED: readonly { readonly text: string; readonly github: readonly string[]; readonly ours?: readonly string[]; readonly why?: string }[] = [
    { text: '<pre>\n## x\n</pre>\n\n## y', github: ['y'] },
    { text: '<!--\n## x\n-->## z\n\n## y', github: ['y'] },
    { text: '<?php\n## x\n?>\n## y', github: ['y'] },
    { text: '<!X\n## x\n>\n## y', github: ['y'] },
    { text: '<!x\n## x\n>\n## y', github: ['x', 'y'], ours: ['y'], why: 'cmark-gfm opens type 4 on an upper-case letter alone; CommonMark 0.31 and goldmark on either' },
    { text: '<![CDATA[\n## x\n]]>\n## y', github: ['y'] },
    { text: '<details>\n<summary>S</summary>\n## x\n</details>\n\n## y', github: ['y'] },
    { text: '<source>\n## x\n\n## y', github: ['y'] },
    { text: '<search>\n## x\n\n## y', github: ['y'] },
    { text: 'text\n<div>\n## x', github: [] },
    { text: '<x-note>\n## x\n\n## y', github: ['y'] },
    { text: '</span>\n## x', github: [] },
    { text: 'text\n<x-note>\n## x', github: ['x'] },
    { text: '- a\n  <div>\n## x', github: ['x'] },
    { text: '> <div>\n## x', github: ['x'] },
    { text: '<details>\n## x\n</details>\n\n## x', github: ['x'] },
    {
      text: '<span id="p1">a</span>\n\n\\<span id="esc">b\n\n![<span id="alt">](x.png)\n\n[t](u "<span id=\'ttl\'>")\n\n[<span id="lt"></span>t](u)\n\n[[<span id="wiki"></span>w]]\n\n<x-note id="cust">c</x-note> <script id="scr"></script> <a name="nm"></a>',
      github: ['p1', 'lt', 'wiki', 'nm'],
    },
    {
      text: '<div id="blk">\n\\<span id="blkesc">\n`<span id="blkcode">`\n</div>\n\n<?x <a id="pi"></a> ?>\n\n<!-- c --> <a id="aftercomment"></a>',
      github: ['blk', 'blkesc', 'blkcode', 'aftercomment'],
    },
    { text: 'x <textarea> y\n\n## h', github: ['h'], ours: [], why: 'GitHub escapes the tag (GFM tag filter); Forgejo\'s parser reads what follows as text: read from its source, not measured' },
    { text: 'x <title> y\n\n## h', github: ['h'], ours: [], why: 'the same, and bluemonday v1.0.27 drops a title\'s content: read from its source, not measured' },
    { text: 'x <noscript> y\n\n## h', github: ['h'], ours: [], why: 'GitHub drops the tag; the HTML parsing spec reads a noscript\'s content as text, and bluemonday v1.0.27 drops it: read from its source, not measured' },
    { text: 'x <template> y\n\n## h', github: ['h'] },
    { text: 'x <select> y\n\n## h', github: ['h'] },
  ];

  it.each(MEASURED)('renders $text as measured, or differs for a stated reason', ({ text, github, ours, why }) => {
    expect(why === undefined).toBe(ours === undefined);
    expect(rendered(text).sort()).toEqual([...(ours ?? github)].sort());
  });
});

describe('a tag', () => {
  it('is read by CommonMark\'s grammar', () => {
    const read = (text: string) => readTag(text, 0);
    const full = '<a id="x" name=\'y\' data-z=w hidden>';
    expect(read(full)).toEqual({
      name: 'a',
      closing: false,
      attributes: [
        { name: 'id', value: 'x' },
        { name: 'name', value: 'y' },
        { name: 'data-z', value: 'w' },
        { name: 'hidden', value: null },
      ],
      end: full.length,
    });
    expect(read('<br/>')).toEqual({ name: 'br', closing: false, attributes: [], end: 5 });
    expect(read('</x-note \n>')).toEqual({ name: 'x-note', closing: true, attributes: [], end: 11 });
    expect(read('<span\n id = "a>b"\n>')?.attributes).toEqual([{ name: 'id', value: 'a>b' }]);
    expect(read('<a _b:c.d-e=1>')?.attributes).toEqual([{ name: '_b:c.d-e', value: '1' }]);
    for (const text of ['<', '<1a>', '<a', '<a id="x>', "<a id='x>", '<a id=>', '<a id=a"b>', '<a"x">', '<a-b id="x"x>', '</a id="x">', '<a\n\nid="x">', '<a .b>', '<a/ >', '</a/>', '<a id=`x`>']) {
      expect(read(text), text).toBeNull();
    }
  });
});

describe('the Manager\'s reproduction', () => {
  it('binds none of the three in the rendered mode, and all three by default', () => {
    const target = '# T\n\n<details>\n<summary>Example</summary>\n## x\n</details>\n\n<?php\n## y\n?>\n\nSee.\n\n\\<span id="z">\n';
    const sources = [{ path: 'a.md', text: target }, ...['x', 'y', 'z'].map((anchor) => ({ path: `${anchor}.md`, text: `# C\n\n[l](a.md#${anchor})\n` }))];
    const bound = (mode: 'any' | 'rendered'): string[] =>
      analyseSources(sources, { anchors: mode })
        .corpus.edges.filter((edge) => edge.to === 'a')
        .map((edge) => edge.declaredAt.file)
        .sort();
    expect(bound('rendered')).toEqual([]);
    expect(bound('any')).toEqual(['x.md', 'y.md', 'z.md']);
  });
});

describe('the reading', () => {
  it('is linear in the text', () => {
    // Each shape a few thousand times: a search that went back over the
    // text once a line or a tag would take seconds here, and the pass takes
    // milliseconds. The scan is spec-core's, and is left out of the time.
    const scanned = scanMarkdown(
      [
        ...Array.from({ length: 1000 }, (_, i) => `<div>\n## a${i}\n\n<?x\n## b${i}\n?>\n`),
        ...Array.from({ length: 2000 }, () => '<a x="<a y=\'<b '),
        ...Array.from({ length: 200 }, (_, d) => `${' '.repeat(d * 2)}- <x-note>`),
        '\\'.repeat(5000) + '<span id="s">',
        ...Array.from({ length: 2000 }, () => 'x <textarea> y </textarea> <title>'),
      ].join('\n'),
    );
    const started = performance.now();
    renderedView(scanned);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('looks for an end marker that is missing once', () => {
    // Each of these, searched for again from every opener, reads the rest of
    // the text once an opener: seconds instead of milliseconds.
    for (const opener of ['<?', '<!a', '<![CDATA[']) {
      const scanned = scanMarkdown(`x ${opener} `.repeat(40000));
      const started = performance.now();
      renderedView(scanned);
      expect(performance.now() - started, opener).toBeLessThan(1000);
    }
  });
});
