/**
 * What CommonMark reads as raw HTML, for `"anchors": "rendered"` (ADR-0034,
 * amended 2026-12-12).
 *
 * spec-core's scan is exact about code and comments, and reads the content of
 * every other HTML block as Markdown on purpose: a decision written inside a
 * collapsed section is still a decision, to every tool and to the default
 * mode. A forge does not render it so. GitHub (cmark-gfm) and Forgejo
 * (goldmark) follow CommonMark's HTML blocks, and a `## x` written under a
 * `<details>` with no blank line between is raw text there, with no anchor.
 *
 * So the rendered mode reads the blocks itself, from the spec's own table of
 * seven start and end conditions rather than from the cases seen, and from
 * the spec's grammar of a tag. Nothing else in spec-graph reads these blocks:
 * sections, items, statuses and references are the same in both modes.
 */

import type { MarkdownScan, ScannedLine } from './vendor/spec-core/markdown/index.js';

/** One of CommonMark's seven kinds of HTML block (0.31.2, section 4.6). */
export type HtmlBlockType = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** An HTML block: its kind and the lines it holds. */
export interface HtmlBlock {
  readonly type: HtmlBlockType;
  /** 1-based first line, the one that opens it. */
  readonly line: number;
  /** 1-based last line. */
  readonly endLine: number;
  /** Offset of the `<` that opens it. */
  readonly start: number;
  /**
   * Offset just past the end marker of a block of types 1 to 5 that has one,
   * `-->` of `<!-- x -->`; `null` for types 6 and 7, which a blank line ends,
   * and for a block its container or the document ended first.
   */
  readonly close: number | null;
}

/**
 * The elements whose start tag opens a block of type 6, any case: CommonMark
 * 0.31.2's list, with `source`, which 0.29 and 0.30 list and cmark-gfm
 * follows. Read as the union of both forges', since the rendered mode binds
 * only what renders on both, and a heading either forge shows as raw text is
 * not that.
 */
const BLOCK_ELEMENTS: ReadonlySet<string> = new Set([
  'address', 'article', 'aside', 'base', 'basefont', 'blockquote', 'body', 'caption', 'center', 'col', 'colgroup', 'dd', 'details',
  'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'frame', 'frameset', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'head', 'header', 'hr', 'html', 'iframe', 'legend', 'li', 'link', 'main', 'menu', 'menuitem', 'nav', 'noframes', 'ol',
  'optgroup', 'option', 'p', 'param', 'search', 'section', 'source', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'title',
  'tr', 'track', 'ul',
]);

/** The four elements of type 1, whose content is raw text. Type 7 is every other tag. */
const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set(['pre', 'script', 'style', 'textarea']);

interface BlockKind {
  readonly type: HtmlBlockType;
  /** Whether a line opens one, read from the line's first non-blank character. */
  readonly opens: (rest: string) => boolean;
  /** The end marker a line must hold to end it, or `null` where a blank line does. */
  readonly end: RegExp | null;
  /** Whether it may begin on the line after a paragraph's line, ending the paragraph. */
  readonly interrupts: boolean;
}

/**
 * CommonMark's table of HTML blocks, in its order: a line opens the first
 * kind whose condition it meets. An end marker on the opening line ends the
 * block there; the line that holds one is the block's last.
 */
const BLOCK_KINDS: readonly BlockKind[] = [
  { type: 1, opens: (rest) => /^<(?:pre|script|style|textarea)(?:[ \t>]|$)/i.test(rest), end: /<\/(?:pre|script|style|textarea)>/i, interrupts: true },
  { type: 2, opens: (rest) => rest.startsWith('<!--'), end: /-->/, interrupts: true },
  { type: 3, opens: (rest) => rest.startsWith('<?'), end: /\?>/, interrupts: true },
  // An ASCII letter in either case: CommonMark 0.31 takes either, cmark-gfm
  // upper case alone, and the union is the one both forges read as raw.
  { type: 4, opens: (rest) => /^<![A-Za-z]/.test(rest), end: />/, interrupts: true },
  { type: 5, opens: (rest) => rest.startsWith('<![CDATA['), end: /\]\]>/, interrupts: true },
  { type: 6, opens: opensBlockElement, end: null, interrupts: true },
  { type: 7, opens: isLoneTag, end: null, interrupts: false },
];

/** `<div`, `</div`, any of `BLOCK_ELEMENTS`, followed by a space, a tab, the line's end, `>` or `/>`. */
function opensBlockElement(rest: string): boolean {
  const match = /^<\/?([A-Za-z][A-Za-z0-9]*)(?:[ \t>]|\/>|$)/.exec(rest);
  return match !== null && BLOCK_ELEMENTS.has(match[1]!.toLowerCase());
}

/** One complete open or closing tag, of any element but the four of type 1, and nothing after it but spaces and tabs. */
function isLoneTag(rest: string): boolean {
  const tag = readTag(rest, 0);
  return tag !== null && !RAW_TEXT_ELEMENTS.has(tag.name.toLowerCase()) && /^[ \t]*$/.test(rest.slice(tag.end));
}

/** A tag CommonMark reads as raw HTML: its element, whether it closes one, its attributes and where it ends. */
export interface Tag {
  readonly name: string;
  readonly closing: boolean;
  /** Each attribute in the order written, its name as written, its value without quotes or `null` where it has none. */
  readonly attributes: readonly { readonly name: string; readonly value: string | null }[];
  /** Offset just past the `>`. */
  readonly end: number;
}

/**
 * The tag that opens at `at`, by CommonMark's grammar (0.31.2, section 6.6),
 * or `null` where none does: `<span id="x">` is one, `<span id="x>` and
 * `<span "x">` are text.
 *
 * An element's name is a letter, then letters, digits and hyphens. An
 * attribute follows whitespace: a name of letters, digits, `_`, `.`, `:` and
 * `-` that does not start with a digit, `.` or `-`, then optionally `=` and a
 * value, unquoted or in either quotes. Whitespace is spaces, tabs and one
 * line ending at most.
 *
 * Read at every `<` in turn, the text is read a bounded number of times: a
 * name, whitespace and an unquoted value hold no `<`, so no later tag opens
 * inside them; and the search for a closing quote reads a stretch without
 * that quote, inside which no later tag can open a value in the same quote.
 */
export function readTag(text: string, at: number): Tag | null {
  let p = at + 1;
  const closing = text.charAt(p) === '/';
  if (closing) p += 1;
  const nameStart = p;
  if (!isLetter(text.charCodeAt(p))) return null;
  // The loop over the element's name, the one over attributes and the one
  // over an attribute's name also end at the text's end. While the positions
  // are right the grammar has stopped there already: past the end the code is
  // NaN, which no class holds, and at it a tag that has not closed is none.
  // The bound is for a position that is wrong: `charCodeAt(NaN)` reads the
  // first character, so a reader that lost its offset would read it forever.
  // mutation-equivalent next-line ConditionalExpression `p < text.length` -> `true`: past the end the code is NaN, which is no name character.
  // mutation-equivalent next-line EqualityOperator `p < text.length` -> `p <= text.length`: at the end the code is NaN, which is no name character.
  while (p < text.length && isNameChar(text.charCodeAt(p))) p += 1;
  const name = text.slice(nameStart, p);
  const attributes: { name: string; value: string | null }[] = [];
  // mutation-equivalent next-line EqualityOperator `p < text.length` -> `p <= text.length`: at the end the gap is the position itself, so the tag is none either way.
  while (p < text.length) {
    const gap = skipWhitespace(text, p);
    if (text.charAt(gap) === '>') return { name, closing, attributes, end: gap + 1 };
    if (!closing && text.startsWith('/>', gap)) return { name, closing, attributes, end: gap + 2 };
    if (closing || gap === p || !isAttributeStart(text.charCodeAt(gap))) return null;
    let q = gap + 1;
    // mutation-equivalent next-line ConditionalExpression `q < text.length` -> `true`: past the end the code is NaN, which is no attribute character.
    // mutation-equivalent next-line EqualityOperator `q < text.length` -> `q <= text.length`: at the end the code is NaN, which is no attribute character.
    while (q < text.length && isAttributeChar(text.charCodeAt(q))) q += 1;
    const attribute: { name: string; value: string | null } = { name: text.slice(gap, q), value: null };
    attributes.push(attribute);
    const equals = skipWhitespace(text, q);
    if (text.charAt(equals) !== '=') {
      p = q;
      continue;
    }
    const value = skipWhitespace(text, equals + 1);
    const quote = text.charAt(value);
    if (quote === '"' || quote === "'") {
      const close = text.indexOf(quote, value + 1);
      if (close === -1) return null;
      attribute.value = text.slice(value + 1, close);
      p = close + 1;
    } else {
      let v = value;
      while (isUnquotedChar(text.charCodeAt(v))) v += 1;
      if (v === value) return null;
      attribute.value = text.slice(value, v);
      p = v;
    }
  }
  return null;
}

/** Past the spaces and tabs at `at`, with one line ending among them at most. */
function skipWhitespace(text: string, at: number): number {
  let p = at;
  while (text.charAt(p) === ' ' || text.charAt(p) === '\t') p += 1;
  if (text.startsWith('\r\n', p)) p += 2;
  else if (text.charAt(p) === '\n' || text.charAt(p) === '\r') p += 1;
  while (text.charAt(p) === ' ' || text.charAt(p) === '\t') p += 1;
  return p;
}

/** An ASCII letter in either case. */
export function isLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isNameChar(code: number): boolean {
  return isLetter(code) || isDigit(code) || code === 0x2d;
}

/** A letter, `_` or `:`. */
function isAttributeStart(code: number): boolean {
  return isLetter(code) || code === 0x5f || code === 0x3a;
}

/** A letter, a digit, `_`, `.`, `:` or `-`. */
function isAttributeChar(code: number): boolean {
  return isAttributeStart(code) || isDigit(code) || code === 0x2e || code === 0x2d;
}

/** Anything but whitespace, quotes, `=`, `<`, `>` and a backtick; past the end, `NaN`, is none. */
function isUnquotedChar(code: number): boolean {
  return code > 0x20 && !UNQUOTED_EXCLUDED.has(code);
}

/** `"`, `'`, `=`, `<`, `>` and a backtick; whitespace is below `!`. */
const UNQUOTED_EXCLUDED: ReadonlySet<number> = new Set([0x22, 0x27, 0x3d, 0x3c, 0x3e, 0x60]);

/**
 * The HTML blocks of a scanned document, in order.
 *
 * A block opens on a line the scan reads as Markdown, after at most three
 * columns of indentation inside its container, the first of `BLOCK_KINDS`
 * the line's text meets; type 7 not on the line after a paragraph's. It ends
 * on the line holding its end marker, before a blank line for types 6 and 7,
 * and before the first line outside its container: one with fewer `>`
 * (CommonMark has no lazy line in an HTML block), or in a list item, a line
 * that is not blank and starts left of the item's text.
 *
 * Its lines are taken whatever the scan read them as, code included: a fence
 * inside a `<div>` is raw HTML. One linear pass over the lines, the items and
 * the comments and code spans that run onto later lines.
 */
export function htmlBlocksOf(scan: MarkdownScan): HtmlBlock[] {
  const { lines, text } = scan;
  const blocks: HtmlBlock[] = [];
  const headingLines = new Set<number>();
  // A setext heading's last line is its underline; an ATX heading has one line.
  for (const heading of scan.headings) headingLines.add(heading.endLine);
  const carried = carriedLines(scan);
  const containers = containerColumns(scan);

  let open: { kind: BlockKind; line: number; start: number; depth: number; column: number } | null = null;
  let paragraph = false;
  let depthAbove = 0;
  const finish = (endLine: number, close: number | null): void => {
    blocks.push({ type: open!.kind.type, line: open!.line, endLine, start: open!.start, close });
    open = null;
  };

  for (const line of lines) {
    const { item, column, rest, restStart } = containers(line);
    if (open !== null) {
      const outside = line.quoteDepth < open.depth || (!line.blank && line.indent < open.column);
      if (outside || (line.blank && open.kind.end === null)) {
        finish(line.line - 1, null);
      } else {
        // The opening line was searched when the block opened, so this is a later one.
        const end = open.kind.end === null ? null : open.kind.end.exec(text.slice(line.start, line.end));
        if (end !== null) finish(line.line, line.start + end.index + end[0].length);
        depthAbove = line.quoteDepth;
        paragraph = false;
        continue;
      }
    }
    const markdown = !line.frontMatter && !line.code && !line.blank && !carried.has(line.line);
    const kind = markdown && (item || line.indent - column <= 3) ? BLOCK_KINDS.find((candidate) => candidate.opens(rest)) : undefined;
    const newContainer = item || line.quoteDepth > depthAbove;
    if (kind !== undefined && (kind.interrupts || !paragraph || newContainer)) {
      open = { kind, line: line.line, start: restStart, depth: line.quoteDepth, column };
      const end = kind.end === null ? null : kind.end.exec(text.slice(restStart, line.end));
      if (end !== null) finish(line.line, restStart + end.index + end[0].length);
      paragraph = false;
    } else {
      paragraph = markdown ? !headingLines.has(line.line) && !THEMATIC_BREAK.test(line.content) : carried.has(line.line) && paragraph;
    }
    depthAbove = line.quoteDepth;
  }
  if (open !== null) finish(lines.length, null);
  return blocks;
}

/** A thematic break: three or more of one of `*`, `-`, `_`, spaces and tabs between, after up to three spaces. */
const THEMATIC_BREAK = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;

/** The 1-based lines whose first non-blank character is inside a code span or comment opened on a line above. */
function carriedLines(scan: MarkdownScan): Set<number> {
  const out = new Set<number>();
  const ranges = [...scan.codeSpans, ...scan.comments].sort((a, b) => a.start - b.start);
  let r = 0;
  for (const line of scan.lines) {
    const lead = line.contentStart + (line.content.length - line.content.trimStart().length);
    // mutation-equivalent next-line EqualityOperator `ranges[r]!.end <= lead` -> `ranges[r]!.end < lead`: a range that ends at the lead holds no lead, and the next starts at or after it, so not before the line.
    while (r < ranges.length && ranges[r]!.end <= lead) r += 1;
    // Ranges do not overlap: a span and a comment never nest, so the first
    // one not ended at the lead is the only one that can hold it.
    const range = ranges[r];
    if (range !== undefined && range.start < line.start) out.add(line.line);
  }
  return out;
}

/**
 * For each line in order: the column its container's content starts at, 0
 * outside a list; whether it opens a list item; and the text a block would
 * open with, after the item's marker on a marker line, from the offset
 * `restStart`.
 *
 * A list item's content column is its marker's indentation, the marker, and
 * the one to four spaces after it, one where there are none or five or more,
 * as spec-core counts it. A line's container is the innermost item covering
 * it whose column is no further right than the line's indentation. The open
 * items are a stack whose columns rise with their depth, so a binary search
 * finds it.
 */
function containerColumns(scan: MarkdownScan): (line: ScannedLine) => { item: boolean; column: number; rest: string; restStart: number } {
  const { text } = scan;
  const items = scan.listItems;
  // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: a string's column and end line are undefined, which compare false, so it is never popped, never a line's container, and the column below it is 0, as with none.
  const stack: { column: number; endLine: number }[] = [];
  let next = 0;
  return (line) => {
    while (stack.length > 0 && stack[stack.length - 1]!.endLine < line.line) stack.pop();
    let opened: { column: number; at: number } | null = null;
    while (next < items.length && items[next]!.line === line.line) {
      const item = items[next]!;
      next += 1;
      let at = item.markerStart + item.marker.length;
      let spaces = 0;
      while (text.charAt(at + spaces) === ' ') spaces += 1;
      // mutation-equivalent next-line EqualityOperator `spaces >= 1` -> `spaces > 1`: one space takes the fallback, which is also 1.
      const width = spaces >= 1 && spaces <= 4 ? spaces : 1;
      const column = item.indent + item.marker.length + width;
      at += width;
      // An item at an indent left of the top's column is the top's sibling or an
      // outer one's, so the top ended on an earlier line and is popped above.
      stack.push({ column, endLine: item.endLine });
      opened = { column, at };
    }
    if (opened !== null) {
      // A checkbox starts with `[`, so it opens no block.
      return { item: true, column: opened.column, rest: text.slice(opened.at, line.end), restStart: opened.at };
    }
    let low = 0;
    let high = stack.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (stack[middle]!.column <= line.indent) low = middle + 1;
      else high = middle;
    }
    const column = low === 0 ? 0 : stack[low - 1]!.column;
    const lead = line.content.length - line.content.trimStart().length;
    return { item: false, column, rest: line.content.slice(lead), restStart: line.contentStart + lead };
  };
}
