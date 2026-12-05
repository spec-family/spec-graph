---
status: accepted
date: 2026-12-05
---

# ADR-0033: An id can be its directory's

## Context

A document's id is the repository's: the first file to take one keeps it,
and a second is left out of the graph with everything in it
([ADR-0004](0004-reference-resolution.md), 2026-11-11). That is right for a
decision record, whose number names one decision wherever it is cited. It is
wrong for a documentation site, where an id names a page within its folder.
Docusaurus reads a page's id as its directory's: `id: provider` in
`docs/auth/provider.md` and in `docs/catalog/provider.md` are two pages, and
so are two files named `intro.md` in two folders, which have no `id` at all.

Run over one such site on 2026-11-14, 336 of 761 files reached the graph. Of
those left out, 26 shared `id: index` and 16 `id: provider`, and the broken
links in them went unreported. The same happens in a two-file probe:

```text
docs/a/prov.md   id: provider
docs/b/prov.md   id: provider, and a link to ./missing.md

! docs/b/prov.md:1:1  duplicate document id "provider", already declared by
  docs/a/prov.md, so this file is left out of the graph: nothing in it is checked
```

[ADR-0030](0030-a-templates-file-name-names-nothing.md) settled the same
collision for a name every feature of a layout repeats, `spec.md`, by reading
the path as the id. A site's ids are written by hand and repeat by
convention, so no table of names can say which are meant to.

## Decision

**`"idScope": "directory"` reads every id that is not a family's number as
the id of its file's directory: the directory, a `/` and the id.**

```json
{ "idScope": "directory" }
```

- **What is scoped**: an id read from front matter (`id`, `slug` and the rest
  of the keys an id is read from) and one read from the file's name.
  `docs/b/prov.md` with `id: provider` is `docs/b/provider`, and
  `docs/b/intro.md` with none is `docs/b/intro`. The directory is the file's,
  from the root of the run; a file at the root keeps the id it had.
- **What is not**: a family's number, `ADR-0007` or `KEP-1234`, which names
  one decision across the repository wherever it is filed, and an id a
  `@spec-node` directive declares, which says outright what the graph calls
  the document. A register's rows are their keys as before.
- **The id it had is kept as an alias.** A citation written `provider`
  resolves where one page declares it, and is `ambiguous-reference` where two
  do, as any alias two documents share is now. A link by path resolves as it
  did, since a file answers to its path in either scope, and a link written
  as the new id, `docs/b/provider`, reaches its page: a target written as a
  path is looked for as an id before its last segment is, which named every
  page that shares it. That lookup holds in either scope: under the default,
  a link whose path, resolved from its document, is an id with a `/` in it,
  `id: guides/setup`, reaches that document before
  the path's last segment is tried as an id (amended 2026-12-06).
- **The default is `"repository"`**, the reading of every earlier version,
  and any other value is a configuration problem. A run without the key reads
  every id as it did; only the lookup above is new to it.

A repository that holds decision records and a site needs no more than the
one key: its records are numbered and stay global, and its pages are named
and become their folders'.

## Rejected alternatives

- **Reading the docs root from `docusaurus.config.js`**, so that ids match the
  site's own (`auth/provider`, not `docs/auth/provider`). The file is code,
  and reading it means running it or guessing at it; the ids differ only by a
  prefix nobody types into a citation, since a site links by path.
- **A list of globs to scope**, `"idScope": { "directory": ["docs/**"] }`.
  Numbered ids already stay global, so the case it serves, records and pages
  in one repository, needs no list. It can be added under the same key if a
  repository shows one.
- **Scoping by default.** Every repository's ids would change at once, and
  with them the documents a baseline names. A flip with no repository asking
  for it is the cost [ADR-0006](0006-false-positives-cost-more.md) weighs
  against.
- **A warning instead of a left-out file**, keeping both files under one id.
  Nodes are keyed by id, and two under one is the collision ADR-0004
  leaves a file out for.

## Consequences

A repository that sets the key sees every page of its site in the graph, and
the findings in pages that were left out. The ids its findings, exports and
baseline name change for those pages: a baseline recorded before the key is
recorded again after it. `analyse` and `analyseSources` take `idScope` as an
option beside the configuration's. Nothing changes for a repository that does
not set it.
