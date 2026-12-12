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
