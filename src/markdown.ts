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

import { slugify } from './vendor/spec-core/markdown/index.js';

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
 * The anchors GitHub and Forgejo render for a set of headings, as written,
 * which `"anchors": "rendered"` binds a link to alone (ADR-0034).
 *
 * Each heading's GitHub anchor, `-1`, `-2` for repeats; where spec-core cannot
 * tell what the heading renders as (`githubAnchor` is `null`: a full
 * reference link, a rare character reference), its counted slug, since a
 * link GitHub may well render reported as broken costs more than one passed
 * (ADR-0006). And every `id` on an HTML element and `name` on an `<a>`
 * outside code and comments, as written: both forges keep an id's case. No
 * `{#id}`, which Forgejo renders and GitHub does not, and no slug of
 * spec-graph's own.
 */
export function renderedAnchorsOf(headings: readonly Heading[], structure: string): Set<string> {
  const out = new Set<string>();
  for (const heading of headings) out.add(heading.githubAnchor ?? heading.anchor);
  for (const id of declaredIds(structure)) out.add(id);
  return out;
}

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
