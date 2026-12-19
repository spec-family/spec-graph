# Registers: many specifications in one file

One file per decision is the MADR, KEP and RFC layout, and it is what most
repositories do. Plenty keep a register instead — one document holding dozens of
decisions. **A specification is a region of a file, not a file**, so both work:

```md
## ADR-0007: Shard the write path

**Status:** Superseded by ADR-0012

Shard by tenant id.
```

Each section with an identifier *and* a status - a `**Status:**` line or a
`### Status` section under its heading - becomes a
specification in its own right, with its own lifecycle, its own obligations and
its own relations — resolvable from anywhere in the corpus as `ADR-0007`,
whether it lives in a register or in its own file. Moving it out later breaks
no citation.

A register kept as a table works the same way, with relations typed by the column
header you wrote:

```md
| ID       | Title          | Status     | Depends on | Superseded by |
| :------- | :------------- | :--------- | :--------- | :------------ |
| ADR-0001 | Use one writer | Superseded | -          | ADR-0003      |
| ADR-0002 | Cache eviction | Accepted   | ADR-0001   | -             |
```

A relation cell is a list, split at `,`, `;` and `and`: identifiers, paths
and links, each as deliberate as front matter. A sentence there is prose,
not a list — `Finalization of ADR-032`, `Nothing — implementable now`. The
text between semicolons is a clause, and it is prose when any piece between
its commas is neither an identifier nor a word with a digit, a dot or a slash
in it, as a file's name or a path has. Prose relates the row to the
identifiers written in it, `ADR-032` there, or else to the document the
whole clause names, and is reported only where prose would be.

Findings point at the declaring cell, not at the file. A cell that is empty or
holds only a placeholder — `-`, `—`, `n/a`, `none`, `nil`, `TBD` — says nothing.
A status cell is read as a status line under a heading is, so
`Superseded by ADR-0003` there names the row's successor. A row's phase is
read from the term its status cell opens with and nothing after it, so the
slugs it cites, the commit it names and its note never move it:
`` done: [`x-fail-closed`](rules/x.md#x-fail-closed) `` is active. A row that opens
with no term, `Partially accepted`, has no phase (ADR-0027, amended
2026-12-12).

A row is named by its ID column, and a title is only a title:

- A row whose ID cell names nothing — empty, a placeholder, or a `?` nobody has
  numbered yet — is not a specification.
- An identifier a title opens with belongs to the document the row is *about* —
  an issue reading `| OI-V-05 | ADR-040's enforcement point has no browser test |`
  is filed under `OI-V-05`, and citations of `ADR-040` still reach `ADR-040`.

The same holds for a whole file, whose H1 is a name only when nothing else gave
one: see [References](references.md).

The register itself stays in the graph as the thing that holds them, so
`spec-graph query 'document[id=register] -contains-> document'` lists what is
inside it.

A register can be held to a status vocabulary of its own, and a row cited by
its key as an anchor, `[refund-limit](review.md#refund-limit)`:

```json
{
  "registers": {
    "files": ["docs/review.md"],
    "resolution": "Proposed resolution",
    "statuses": {
      "open": {},
      "proposed": { "needs": ["resolution"] },
      "done": { "closes": true, "needs": ["citation", "commit"] }
    }
  }
}
```

- A row's status is the word its status cell opens with, `done` of
  `done: the refund rules (commit "...")`. A word the configuration does not
  name is `unknown-register-status`.
- `needs` is what a status asks for: `resolution`, text in the column
  `resolution` names; `citation`, a reference in the status cell to what
  changed; `commit`, the commit that changed it, looked for in git
  ([commits](claims-and-evidence.md#commits-looked-for-in-git)). A row that lacks one is
  `incomplete-register-row`.
- A key given to two rows is `duplicate-key`, at the second, which the
  graph leaves out. Under `--release` it is an error whatever `strict` and
  `severities` say: the row is not among the open ones, so no release
  would wait on it. A register file whose own id another document has is
  `duplicate-key` too, and fails a release though its rows are kept;
  `--rule duplicate-key=off` in the release step lowers it, for rows as
  well.
- The rows still open, every status without `closes`, are counted per
  register in the report, listed under `--verbose`, and in JSON as
  `registers`.
- A link to a register with a row's key as the anchor reaches the row, in any
  register, configured or not; a key written in prose is no citation. See
  [ADR-0027](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0027-a-register-row-is-held-to-its-status.md).
- GitHub and Forgejo give a table row no anchor, so a link to one lands at
  the top of the page. A row can carry its key as an explicit anchor, an
  empty element at the start of its key cell:
  `` | <a id="refund-limit"></a>`refund-limit` | ``. The key is the rest of the
  cell, so the row reads the same with the anchor and without it, and a link
  to `review.md#refund-limit` reaches the row rather than the file, on the
  forge and in the graph. An anchor whose id is not the key as written, in
  its case, is the file's, and in a configured register
  `mismatched-row-anchor`, a warning at the key cell.

### Release targets

A row can name the release it must be closed before, in its status cell:

```md
| `refund-limit` | Refunds can exceed the capture. | Refuse them. | decided (before v0.6.0) |
```

- The target is `(before vX.Y.Z)`: a `v` and three numbers as semver writes
  them, in any case, with any spaces inside the parenthesis, anywhere in the
  cell. The status is still the word the cell opens with, `decided`.
- A parenthesis that opens with `before` and is not one, `(before 0.7)`,
  `(before v1.0.0-rc.1)`, or a second target in one cell, is
  `malformed-release-target`, a warning. A malformed target is no target.
  The syntax is fixed; no configuration changes it. Under `--release` it is
  an error whatever `strict` and `severities` say, on any row, open or
  closed: the release it names cannot be read.
- `spec-graph check --release 0.6.0` (or `v0.6.0`) gates a release: every
  open row whose target is that release or an earlier one, by semver, is
  `unmet-release-target`, an error whatever `strict` and `severities` say:
  the configuration cannot switch the gate off. Only a `--rule` typed for
  that run lowers it. An ordinary `check` never reports it, and lists what
  each release still waits on instead:

  ```text
  i docs/review.md  before v0.6.0: 1 open - refund-limit
  ```

- `"untargeted": "major"` in `registers` makes each open row with no target
  block the next major release, `X.0.0` with `X` at least 1. A 0.x release
  is never a major one. An ordinary `check` lists those rows too.
- Under `--release`, each register `registers.files` names that the run
  makes no document of is `unread-register`, an error whatever `strict`
  and `severities` say, at the register: left out by the patterns or an
  ignore, under a directory the walk skips by default such as `build/`,
  over the size a file is read up to, a read that failed, or
  `@spec-ignore` on it. So is each pattern in it that matches no
  register, at the configuration file. What is there is what
  `registers.files` matches with no ignore, no size limit and no directory
  skipped but `.git`, `.hg` and `.svn`, and each register the run read. A
  link is not followed, so a register reached only through one is not
  there: a pattern that names it alone matches no register, and a glob
  that matches another register as well, such as `docs/**/review.md`,
  passes over it. Only a `--rule` typed for that run lowers it, and an
  ordinary `check` never reports it.
- A `--release` run holds no baseline over a finding that decides it,
  `unmet-release-target`, `malformed-release-target`, `duplicate-key` or
  `unread-register`:
  one a plain `check` recorded is still reported there. The entry is
  still spent, so `--ratchet` does not call it stale. Nor does a log,
  declared by `historyPatterns` or `@spec-history`, exempt one there: a
  register declared a log, or a log holding a key a row is given later,
  is held to the release.
- The gate answers from findings, and does not yet see a row that leaves
  a register the run read with no finding (a key cell that is only an
  anchor or a placeholder, an unclosed `<!--`).
- `--release` is refused, exit 2, for a version that is not three numbers,
  a prerelease, a run whose configuration names no register, and beside
  `--record-baseline`.
- In JSON, an open row carries its `target`, each register its `targets`
  and, where `untargeted` is set, the keys of its untargeted rows, and a
  `--release` run its `release`. See
  [ADR-0032](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0032-a-row-can-name-the-release-it-blocks.md).

Both forms need **two** signals, and that is deliberate: `## Q3 2026 Roadmap`
parses as family `Q`, number 3, and `## v1.2.0` in a changelog parses as family
`v`, number 1. Neither declares a status, so neither is a specification. A table
of identifiers and prose is a citation list, not a register. See
[ADR-0009](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0009-a-specification-is-a-region.md).
