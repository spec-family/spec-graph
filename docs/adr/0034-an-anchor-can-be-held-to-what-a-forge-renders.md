---
status: accepted
date: 2026-12-12
---

# ADR-0034: An anchor can be held to what a forge renders

## Context

A link's `#anchor` binds to more under spec-graph than on the page it is
read on. [ADR-0004](0004-reference-resolution.md) and
[ADR-0023](0023-the-scanner-is-the-familys.md) bind it to a heading by
spec-graph's slug, by GitHub's anchor and by a repeat's `-1`; to an `{#id}`
a heading ends with, and the slug of the text before it; to an `id` on any
element and a `name` on an `<a>`, in any case; to an item by its id; to a
loose spelling of any of these; and to a specification declared inside the
file, a register's row among them, by its id
([ADR-0027](0027-a-register-row-is-held-to-its-status.md)). Each was added
because a real repository wrote links that way, and none of them is wrong:
an editor, a documentation site and a reader of the source all follow them.

They are not what GitHub or Forgejo render. Neither gives an item, a table
row or a loose spelling an anchor, GitHub shows `{#id}` as text, and Forgejo
keeps an id's case. A repository whose documents are read on a forge saw
`spec-graph check` pass while about 500 of its links landed at the top of the
page they named: every one bound a register row by its key, which renders as
no anchor anywhere.

## Decision

**`"anchors": "rendered"` binds an anchor only to what GitHub and Forgejo
render as one, exactly and in its case. The default, `"anchors": "any"`, is
unchanged.**

```json
{ "anchors": "rendered" }
```

<!-- @spec-edge kind="depends-on" to="ADR-0004" reason="the default binding the rendered mode narrows" -->
<!-- @spec-edge kind="depends-on" to="ADR-0027" reason="a register row's own anchor binds the row in either mode" -->

- **What binds**: a heading's GitHub anchor, its GitHub slug, with `-1`, `-2`
  for the second and later headings that slug alike, counted as GitHub
  counts them; an `id` on an HTML element and a `name` on an `<a>`, outside
  code and comments, as written; and a register row's own anchor, the
  anchor its key cell opens with where it is the key
  ([ADR-0027](0027-a-register-row-is-held-to-its-status.md), amended
  2026-12-12), which binds the row in either mode. Each is matched exactly:
  `#Place` reaches `<a id="Place">`, and `#place` does not.
- **An explicit id counts as rendered on both forges.** GitHub serves an
  element's `id` or `name` as `user-content-<id>` and its page script maps
  `#<id>` onto it; Forgejo keeps the id as written. So a link is matched
  against the id as written, never against a `user-content-` prefix.
- **What does not bind**: an item's id, spec-graph's own slug where it
  differs from GitHub's (`_`, a tab, a no-break space), a loose spelling, a
  case slip, a specification's or a row's id, and a heading's `{#id}` with
  the slug of the text before it, which Forgejo renders and GitHub shows as
  text. The reference is `broken-reference`.
- **The hint says what the default mode would have bound** and what to write
  instead: link the heading an item is under, give a row its key as an
  anchor, link a row's own anchor in its case, write an anchor as the page
  renders it. A repository moving to the
  mode reads its findings as a list of work, not of mistakes.
- **A heading GitHub's anchor cannot be told for**, where its text holds a
  full reference link or a rare character reference and spec-core's
  `githubAnchor` is `null`, answers to its counted slug. Reporting a link
  GitHub may well render as broken costs more than passing one that is not
  ([ADR-0006](0006-false-positives-cost-more.md)).
- **As in the default mode**: an empty anchor is the top of the document, and
  an anchor written percent-encoded is read decoded where it does not bind as
  written, as a browser reads a fragment.
- **`--anchors any|rendered`** sets the mode for one run of `check`, `query`
  or `graph`, over the configuration's; `diff` reads two exports and no
  configuration, and refuses it. `analyse` and `analyseSources` take
  `anchors` as an option.

*Amended 2026-12-12.* **What renders is read as CommonMark and the
forges' sanitizers read it.** A dev-method review found the mode binding
`#x` to a `## x` that both forges show as raw text: one under a
`<details>` with no blank line before it, after `<?php`, or under a
custom tag alone on its line, and to `\<span id="x">`, escaped, or an
`id` in an image's description. spec-core's scan reads the content of
every HTML block but `<pre>`, `<script>`, `<style>`, `<textarea>` and a
comment as Markdown on purpose, since a decision written inside a
collapsed section is still a decision, and the mode took its headings and
tags from that reading. So the mode reads raw HTML itself, in three layers,
each from a table of what the specifications say rather than of the cases
found (`src/html-blocks.ts`, `renderedView` in `src/markdown.ts`):

- **HTML blocks**, all seven of CommonMark's kinds (0.31.2, section 4.6),
  each with its start and end condition and whether it may end a
  paragraph, as the union of cmark-gfm's and goldmark's conditions: `<!`
  and a letter in either case opens a declaration, where cmark-gfm takes
  upper case alone, and `<source>` opens a block of the sixth kind, as it
  does on GitHub. A block ends with its container: a line with fewer `>`,
  or one left of its list item's text. A heading on a line of a block
  renders as none. Of a block's tags, those of the sixth and seventh kinds
  pass through as HTML, with no escape or code span inside them; a
  processing instruction, a declaration and a CDATA section hold none up
  to their end markers, and `<pre>`, `<script>`, `<style>` and
  `<textarea>` blocks none at all, as before.
- **Inline raw HTML.** A tag renders as an element only where CommonMark
  reads raw HTML, by its grammar of a tag: not after an odd run of
  backslashes, nor in a code span, a comment, a processing instruction, a
  declaration, a CDATA section, an autolink, a link's destination or
  title, a reference definition, or an image's description, which renders
  as its `alt` text. A link's text, emphasis, a heading, a table cell and
  a wiki link, which no forge reads as one, render their tags.
- **Sanitizers.** An `id` counts only on an element both forges keep:
  the intersection of GitHub's html-pipeline SanitizationFilter allowlist
  (v2.14.3, commit 84c75b3) and Forgejo's, Gitea's `generalSafeElements`
  with bluemonday's `UGCPolicy` (Gitea's
  `modules/markup/sanitizer_default.go` at commit cd92c6a, bluemonday
  v1.0.27 at 10b8ac6), which is html-pipeline's list: `span`, `div`,
  `a`, `details` and the like. A start tag of an element whose content
  the HTML parsing spec's tokenizer reads as text - `textarea` and
  `title` (RCDATA), `script`, `style`, `xmp`, `iframe`, `noembed`,
  `noframes` and `noscript` (raw text), and `plaintext`, which nothing
  ends - or that bluemonday drops with its content - `frame`, `frameset`,
  `nostyle` and `object` - takes everything up to its end tag, or the end
  of the document, off the page. The end tag is the tokenizer's: `</`, the
  name, then whitespace, `/` or `>`, so `</style x>` ends it too. The tables
  cite each source beside each entry.

  *Measured on GitHub, 2026-12-12:* GitHub drops `<x-note id="x">` and
  `<script id="x">` with their ids, and escapes or drops `<textarea>`,
  `<title>` and `<noscript>` and renders the heading after one. *Read
  from Forgejo's source, not measured* (Codeberg refuses an automated
  read, and Gitea's code at the commits above, which Forgejo forked
  from, stands in for it): Gitea parses the rendered HTML with
  `golang.org/x/net/html` before bluemonday sanitizes it, so the headings
  after an unclosed `<textarea>` most likely render as its text, and
  bluemonday drops what follows a `title`, `object` or `frame` up to its
  end tag. The mode binds what renders on both.

GitHub's `-1`, `-2` are counted over the headings that render: under a
`<details>` holding a `## x`, the `## x` after it is `#x`. Every row of
the block table and the inline cases were rendered through GitHub's own
Markdown API on 2026-12-12 and agree with it, but for the lower-case
declaration, where the union decides, and the swallowing elements,
where Forgejo, read from its source, decides;
`tests/rendered-html-blocks.test.ts` records each. The default mode is
unchanged: an editor or a documentation site renders Markdown inside a
`<details>`, and narrowing what `any` binds is a decision of its own.
Sections, items, statuses and references read the same in both modes.

## Rejected alternatives

- **Making it the default.** A repository whose links are followed in an
  editor or a documentation site would see every item, row and `{#id}` link
  reported at once, with nothing wrong on its pages. A method that adopts the
  mode can name it in its own configuration.
- **Matching in any case.** Forgejo matches an id in its case, so a link
  that differs from it only in case does not land there; matching exactly is
  what both forges render, and a link that works on one forge and not the
  other is the failure the mode exists to report.
- **Reading `user-content-` prefixes.** A link written against the prefixed
  id is one copied from the rendered HTML, which GitHub's script also maps;
  no repository was seen writing one, and it can be added if one is.
- **`#top`.** A browser scrolls to the top for it where no element claims it,
  and neither mode binds it today. Adding it to one mode alone would make the
  two disagree on a link that is not about rendering.

## Consequences

A repository that sets the key, or passes the option, sees every link a
forge reader cannot follow reported, with what to write instead. Its graph
loses the edges those links made, so a query or an export under the mode
holds fewer relations than one without it. Nothing changes for a repository
that does not set it.
