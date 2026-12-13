/**
 * What spec-graph reads out of a Markdown document.
 *
 * The scan is spec-core's, copied into `src/vendor/spec-core/markdown/`: one
 * pass that is exact about code and comments, as CommonMark is, and simple about
 * the rest (ADR-0001). It started as this file, and the guarantees it was
 * written for came with it: code never counts, items are blocks and not lines,
 * and everything carries absolute offsets.
 *
 * What stays here is what spec-graph decides about the scan, which no other
 * tool has to agree with: which links cite something, which anchors a heading
 * answers to, and which lines are Markdown at all.
 */

import type { FrontMatterBlock, Heading, Link, MarkdownScan, ScannedLine } from './vendor/spec-core/markdown/index.js';

import { githubSlug, slugify } from './vendor/spec-core/markdown/index.js';
import { maskRanges, type Range } from './vendor/spec-core/text/index.js';

import { htmlBlocksOf, isLetter, readTag } from './html-blocks.js';

export { bindToItems, findClaims, findCommitReferences, scanMarkdown, slugify } from './vendor/spec-core/markdown/index.js';
export type {
  Heading,
  HtmlComment,
  Link,
  LinkForm,
  ListItem,
  ScannedLine,
  Table,
  TableCell,
  TableRow,
} from './vendor/spec-core/markdown/index.js';
export type { Range } from './vendor/spec-core/text/index.js';

/** A scanned document, under the name the API has always given it. */
export type ScannedDocument = MarkdownScan;

/** The front-matter block at the top of a document, under the name the API has always given it. */
export type FrontMatter = FrontMatterBlock;

/**
 * Whether a line's content is Markdown.
 *
 * Code, the four raw-text HTML elements and front matter are not, for the same
 * reason: a heading, a status or an item written in one is an example or data,
 * and never a statement the document makes.
 */
export function isMarkdownLine(line: ScannedLine): boolean {
  return !line.code && !line.html && !line.frontMatter;
}

/**
 * Whether a line holds a comment and nothing else.
 *
 * For a reader that takes the first line of a section as its value, which is
 * what a status section is. A template's hint written above the value - `<!--
 * proposed | accepted -->` - is not the value, and neither is a directive. A
 * line that goes on past its comment, `<!-- hint --> Accepted`, is still read.
 */
export function isOnlyComment(scanned: ScannedDocument, line: ScannedLine): boolean {
  return line.comment && scanned.masks.structure.slice(line.contentStart, line.end).trim().length === 0;
}

/**
 * The links that cite something.
 *
 * An image shows a file and cites nothing: a diagram of a decision is not a
 * dependency on it, and a missing picture is a broken page, not a broken
 * relation. So images are not references, as they never were. A wiki embed,
 * `![[0007-sharding]]`, is the exception - it transcludes the note it names,
 * which is the strongest citation a wiki can write - and spec-graph has always
 * read it as one.
 */
export function referenceLinks(scanned: ScannedDocument): Link[] {
  return scanned.links.filter((link) => !link.image || link.form === 'wiki');
}

/**
 * The anchors a set of headings answers to.
 *
 * Each heading's slug, and the anchor GitHub gives it, which is the slug with
 * `-1`, `-2` and so on for the second and later headings that slug alike. A
 * link written against the rendered page uses the anchor; one written by hand
 * uses the slug, and for any heading but a repeat the two are one.
 *
 * And the anchor GitHub itself gives the heading, spec-core's `githubAnchor`:
 * it keeps `_`, and slugs the text as rendered, a link's text without its
 * URL. `#snake_case_name` and release-please's `## [1.2.0](url) (date)`,
 * `#120-date`, were broken references against the slug alone. Beside the
 * slug and not in its place, so every link and baseline entry written
 * against the slug still binds; none where the anchor depends on more than
 * the heading's line.
 *
 * And the anchors a document declares for itself, which round 29's
 * evaluation found reported as broken on real repositories: an `{#id}` a
 * heading ends with, as kramdown, Pandoc and Docusaurus read it, with the
 * slug of the heading's text before it; an `id` on any HTML element; and a
 * `name` on an `<a>`, the two ways a README marks a place no heading is.
 * `structure` is the text with code and comments blanked, so `<a id>` in a
 * code sample declares nothing. In lower case, as a link is compared.
 */
export function anchorsOf(headings: readonly Heading[], structure: string): Set<string> {
  const out = new Set<string>();
  for (const heading of headings) {
    out.add(heading.slug);
    out.add(heading.anchor);
    if (heading.githubAnchor !== null) out.add(heading.githubAnchor);
    const declared = HEADING_ID.exec(heading.text);
    if (declared !== null) {
      out.add(declared[1]!.toLowerCase());
      out.add(slugify(heading.text.slice(0, declared.index)));
    }
  }
  for (const id of declaredIds(structure)) {
    const value = id.trim().toLowerCase();
    if (value.length > 0) out.add(value);
  }
  return out;
}

/**
 * What GitHub and Forgejo render of a document, for `"anchors": "rendered"`
 * (ADR-0034, amended 2026-12-12): each heading they render, at its offset,
 * with the anchor they give it, and each id and `<a>` name on an element
 * they render, at its tag's offset.
 */
export interface RenderedView {
  readonly headings: readonly { readonly start: number; readonly anchor: string }[];
  readonly ids: readonly { readonly start: number; readonly id: string }[];
}

/**
 * Reads a scanned document as the forges render it, in three layers, each
 * from a table of what the spec says rather than of the cases seen.
 *
 * **HTML blocks** (`htmlBlocksOf`): a heading on a line of one is raw text.
 * Of a block's tags, those of types 6 and 7 are passed through as HTML; a
 * type-1 block's content is raw text, a comment's is nothing, and a
 * processing instruction, a declaration or a CDATA section is nothing up to
 * its end marker. Backslashes and backticks are characters inside a block,
 * so no escape or code span applies there.
 *
 * **Inline HTML**, outside every block: a tag CommonMark reads as raw HTML
 * (`readTag`) is an element, and every inline construct that holds a tag
 * without rendering one is blanked first: a code span and a comment (the
 * structure mask), a `<` after an odd run of backslashes, a link's
 * destination and title, a reference definition, and an image, whose
 * description renders as its `alt` text; an autolink holds no space, so no
 * tag with an attribute. A link's text, emphasis, a heading's text, a table
 * cell and a wiki link, which no forge reads as one, render the tags in them.
 *
 * **Sanitizers**: an id counts only on an element both forges keep,
 * `KEPT_ELEMENTS`; and a start tag of an element whose content an HTML parser
 * reads as text, `SWALLOWING_ELEMENTS`, takes everything up to its end tag, or
 * to the end of the document, out of the page: no heading and no id there
 * renders as one.
 *
 * GitHub's `-1`, `-2` are counted over the headings that render, as GitHub
 * counts them; where spec-core cannot tell a heading's GitHub anchor, its
 * counted slug stands in (ADR-0006). Linear in the text.
 */
export function renderedView(scanned: ScannedDocument): RenderedView {
  const { text, lines, masks } = scanned;
  const blocks = htmlBlocksOf(scanned);
  const blockType = new Uint8Array(lines.length + 1);
  // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: a string has no start and no end, and spec-core's mergeRanges drops a range that does not end after its start.
  const hidden: Range[] = [];
  for (const block of blocks) {
    for (let line = block.line; line <= block.endLine; line += 1) blockType[line] = block.type;
    const blockEnd = lines[block.endLine - 1]!.end;
    if (block.type === 1) hidden.push({ start: lines[block.line - 1]!.start, end: blockEnd });
    // mutation-equivalent next-line ConditionalExpression `block.type >= 3` -> `true`: a block of type 2 is a comment from its start to its close, or to the end of the document, which both masks blank already.
    else if (block.type >= 3 && block.type <= 5) hidden.push({ start: block.start, end: block.close ?? blockEnd });
  }
  const inBlock = (offset: number): boolean => blockType[scanned.index.positionAt(offset).line]! !== 0;

  // Outside a block a tag is read from the structure mask; inside one, from
  // the prose mask, where only comments are blank.
  let source = '';
  for (const line of lines) {
    const mask = blockType[line.line] === 0 ? masks.structure : masks.prose;
    source += mask.slice(line.start, line.end) + text.slice(line.end, lines[line.line]?.start ?? text.length);
  }
  let backslashes = 0;
  // mutation-equivalent next-line EqualityOperator `at < text.length` -> `at <= text.length`: past the end the code is NaN, which is neither `<` nor a backslash.
  for (let at = 0; at < text.length; at += 1) {
    const ch = text.charCodeAt(at);
    if (ch === 0x3c && backslashes % 2 === 1 && !inBlock(at)) hidden.push({ start: at, end: at + 1 });
    backslashes = ch === 0x5c ? backslashes + 1 : 0;
  }
  for (const link of scanned.links) {
    if (inBlock(link.start)) continue;
    // A definition renders nothing, its title included, which the scan's
    // extent stops short of: to the end of its line.
    if (link.form === 'definition') hidden.push({ start: link.start, end: lines[scanned.index.positionAt(link.end).line - 1]!.end });
    // An autolink holds no space, so no tag with an attribute opens in one.
    else if (link.image && link.form !== 'wiki') hidden.push({ start: link.start, end: link.end });
    else if (link.form === 'inline') hidden.push({ start: link.targetStart, end: link.end });
  }
  const visible = maskRanges(source, hidden);

  const ids: { start: number; id: string }[] = [];
  const swallowed: Range[] = [];
  // Where an end marker is known to be missing, at or after any later search.
  const missing = new Set<string>();
  let at = visible.indexOf('<');
  while (at !== -1) {
    let resume = at + 1;
    const marker = otherRawHtml(visible, at);
    if (marker !== null) {
      // A processing instruction, a declaration or a CDATA section is raw
      // HTML with no element in it, to its end marker; without one it is text.
      if (!missing.has(marker)) {
        const end = visible.indexOf(marker, at + 2);
        if (end === -1) missing.add(marker);
        else resume = end + marker.length;
      }
    } else {
      const tag = readTag(visible, at);
      if (tag !== null && !tag.closing) {
        const element = tag.name.toLowerCase();
        resume = tag.end;
        if (SWALLOWING_ELEMENTS.has(element)) {
          // The tokenizer's appropriate end tag: the name, then whitespace, `/` or
          // `>`. Attributes may follow, and the region ends where the tag starts.
          const close = new RegExp(`</${element}(?=[\\t\\n\\f\\r />])`, 'gi');
          close.lastIndex = tag.end;
          // `plaintext` has no end: nothing after its start tag is markup.
          resume = element === 'plaintext' ? visible.length : (close.exec(visible)?.index ?? visible.length);
          swallowed.push({ start: at, end: resume });
        } else if (KEPT_ELEMENTS.has(element)) {
          for (const attribute of tag.attributes) {
            const attributeName = attribute.name.toLowerCase();
            if (attribute.value !== null && (attributeName === 'id' || (attributeName === 'name' && element === 'a'))) ids.push({ start: at, id: attribute.value });
          }
        }
      }
    }
    at = visible.indexOf('<', resume);
  }

  const headings: { start: number; anchor: string }[] = [];
  const occurrences = new Map<string, number>();
  const githubOccurrences = new Map<string, number>();
  let s = 0;
  for (const heading of scanned.headings) {
    let raw = false;
    for (let line = heading.line; line <= heading.endLine; line += 1) raw ||= blockType[line] !== 0;
    while (s < swallowed.length && swallowed[s]!.end < heading.start) s += 1;
    if (raw || (s < swallowed.length && swallowed[s]!.start <= heading.start)) continue;
    const slugAnchor = countedAnchor(occurrences, heading.slug);
    const github = githubSlug(heading.text);
    headings.push({ start: heading.start, anchor: github === null ? slugAnchor : countedAnchor(githubOccurrences, github) });
  }
  return { headings, ids };
}

/**
 * The end marker of the raw HTML other than a tag or a comment that opens at
 * `at`: `?>` of a processing instruction, `]]>` of a CDATA section, `>` of
 * a declaration, `<!` and a letter. `null` where none opens there.
 */
function otherRawHtml(text: string, at: number): string | null {
  if (text.startsWith('<?', at)) return '?>';
  if (text.startsWith('<![CDATA[', at)) return ']]>';
  return text.charAt(at + 1) === '!' && isLetter(text.charCodeAt(at + 2)) ? '>' : null;
}

/**
 * The anchors a rendered document gives the part of it from `start` to
 * `end`, which `"anchors": "rendered"` binds a link to alone (ADR-0034):
 * each heading's GitHub anchor, `-1`, `-2` for repeats, and every id on an
 * element and `name` on an `<a>` the forges render, as written. No
 * `{#id}`, which Forgejo renders and GitHub does not, and no slug of
 * spec-graph's own.
 */
export function renderedAnchorsOf(view: RenderedView, start = 0, end = Number.POSITIVE_INFINITY): Set<string> {
  const out = new Set<string>();
  for (const heading of view.headings) if (heading.start >= start && heading.start < end) out.add(heading.anchor);
  for (const id of view.ids) if (id.start >= start && id.start < end) out.add(id.id);
  return out;
}

/**
 * GitHub's anchor for a slug, as spec-core counts it: the slug the first
 * time, then with `-1`, `-2` and so on, skipping a suffixed form a heading
 * already took.
 */
function countedAnchor(occurrences: Map<string, number>, slug: string): string {
  let anchor = slug;
  while (occurrences.has(anchor)) {
    const count = occurrences.get(slug)! + 1;
    occurrences.set(slug, count);
    anchor = `${slug}-${count}`;
  }
  occurrences.set(anchor, 0);
  return anchor;
}

/**
 * The elements whose ids GitHub and Forgejo both keep: the intersection of
 * GitHub's html-pipeline SanitizationFilter allowlist (v2.14.3, commit
 * 84c75b3) and Forgejo's, Gitea's `generalSafeElements` with bluemonday's
 * `UGCPolicy` (Gitea `modules/markup/sanitizer_default.go` at cd92c6a,
 * bluemonday v1.0.27 at 10b8ac6), which holds every element of the first:
 * so html-pipeline's list. Measured on GitHub on 2026-12-12, a custom
 * element and its id are dropped; Forgejo's side is read from its source,
 * not measured. An id on any other element renders as nothing.
 */
const KEPT_ELEMENTS: ReadonlySet<string> = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'br', 'b', 'i', 'strong', 'em', 'a', 'pre', 'code', 'img', 'tt', 'div', 'ins', 'del',
  'sup', 'sub', 'p', 'ol', 'ul', 'table', 'thead', 'tbody', 'tfoot', 'blockquote', 'dl', 'dt', 'dd', 'kbd', 'q', 'samp', 'var', 'hr',
  'ruby', 'rt', 'rp', 'li', 'tr', 'td', 'th', 's', 'strike', 'summary', 'details', 'caption', 'figure', 'figcaption', 'abbr', 'bdo',
  'cite', 'dfn', 'mark', 'small', 'span', 'time', 'wbr',
]);

/**
 * The elements whose start tag takes what follows it off the page, up to
 * their end tag or the end of the document: those whose content the HTML
 * parsing spec's tokenizer reads as text, and those a forge's sanitizer
 * drops together with their content. GitHub escapes or drops most of them
 * (GFM's tag filter, measured 2026-12-12) and the heading after one renders
 * there; it does not on Forgejo, read from its source and not measured, and
 * the mode binds what renders on both.
 */
const SWALLOWING_ELEMENTS: ReadonlySet<string> = new Set([
  // RCDATA in the HTML parsing spec; bluemonday v1.0.27 drops a title's content too.
  'textarea',
  'title',
  // Script data in the HTML parsing spec; html-pipeline v2.14.3 removes its content, bluemonday v1.0.27 drops it.
  'script',
  // RAWTEXT in the HTML parsing spec; bluemonday v1.0.27 drops all but xmp's content too.
  'style',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  // RAWTEXT in the HTML parsing spec where scripting is on; bluemonday v1.0.27 drops its content.
  'noscript',
  // PLAINTEXT in the HTML parsing spec: no end tag ends it.
  'plaintext',
  // Dropped with their content by bluemonday v1.0.27 (`addDefaultSkipElementContent`), which Forgejo sanitizes with.
  'frame',
  'frameset',
  'nostyle',
  'object',
]);

/** Every `id` on an element and `name` on an `<a>` that `structure`'s tags carry, as written. */
function declaredIds(structure: string): string[] {
  const out: string[] = [];
  for (const tag of structure.matchAll(HTML_TAG)) out.push(...tagIds(tag[1]!, tag[2]!));
  return out;
}

/** The anchors one opening tag carries, in the order written: an `id`, or a `name` on an `<a>`. */
function tagIds(element: string, attributes: string): string[] {
  const out: string[] = [];
  const name = element.toLowerCase();
  for (const attribute of attributes.matchAll(HTML_ANCHOR_ATTRIBUTE)) {
    if (attribute[1]!.toLowerCase() === 'name' && name !== 'a') continue;
    out.push(attribute[2] ?? attribute[3] ?? attribute[4]!);
  }
  return out;
}

/**
 * The anchor a register's key cell opens with, and where the rest of the cell
 * begins: `<a id="refund-limit"></a>` of `` <a id="refund-limit"></a>`refund-limit` ``.
 *
 * GitHub and Forgejo give a table row no anchor, so a register that wants a
 * link to land on a row writes one into the cell (ADR-0027, amended
 * 2026-12-12). Only one form is read: an element with nothing in it, closed
 * by its own end tag, at the start of the cell, carrying an `id`, or a
 * `name` on an `<a>`, as `anchorsOf` reads them. The id is kept as written,
 * since it is compared with the key as written. `null` for any other cell,
 * whose text is the key as it was.
 */
export function leadingAnchor(cell: string): { readonly id: string; readonly rest: string } | null {
  const element = LEADING_EMPTY_ELEMENT.exec(cell);
  if (element === null) return null;
  const id = tagIds(element[1]!, element[2]!)[0];
  return id === undefined ? null : { id, rest: cell.slice(element[0].length) };
}

/** An empty element at the start of a cell: `<a id="x"></a>`, its end tag named as its start tag is. */
const LEADING_EMPTY_ELEMENT = /^<([A-Za-z][\w-]*)(\s[^<>]*)><\/\1>/i;

/** `## Rationale {#why}`: an id the heading declares for itself, at its end. */
const HEADING_ID = /\s*\{#([^\s{}]+)\}\s*$/;

/** An opening HTML tag: its element and what follows the name. */
const HTML_TAG = /<([A-Za-z][\w-]*)(\s[^<>]*)>/g;

/** An `id` or `name` attribute of a tag, quoted either way or not at all. */
const HTML_ANCHOR_ATTRIBUTE = /\s(id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
