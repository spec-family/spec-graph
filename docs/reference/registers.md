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
  graph leaves out. A release run counts that row as a line it read no row
  on, whatever the rule's severity, so lowering the rule does not pass the
  release over it (see [Release targets](#release-targets)). A register
  file whose own id another document has keeps its rows, and is
  `duplicate-id`, a warning, which no release waits on.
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
  A row lists eight of them, and one more finding counts the rest.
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
- A release run answers from an account of its registers, not from which
  rules fired ([ADR-0035](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0035-a-release-is-an-account-of-its-registers.md)).
  It fails where any of its lists holds anything:
  - **unread**, `unread-register`: a register `registers.files` names that
    the run did not read, at the register, saying why - left out by the
    patterns, an ignore or typed paths, under a directory the walk skips by
    default such as `build/`, over the size a file is read up to, a read
    or a directory listing that failed, `@spec-ignore` on it, or no table
    in it with a register's header - and each pattern in it that matches no
    register, at the configuration file;
  - **uncounted**, `uncounted-register-row`: a table line in a register
    the run read that is neither the header or delimiter row of a register
    table nor a row the graph counts - a key cell that is only an anchor or
    a placeholder such as `TBD`, `?` or `-`, a key another row or a log
    already holds, a table after a `<!--` that never closes, a table under
    a header that is not a register's, a pipe table in a fence, or a
    heading or a fence opener right under a table, which GitHub ends the
    table at: its hint asks for a blank line above it. A line that looks
    blank and holds a character that shows as nothing is one too, and the
    finding names the character, such as `U+00A0`. So is a line that holds
    nothing but `>`, the empty line of a block quote;
  - **malformed**, `malformed-release-target`, and **blocking**,
    `unmet-release-target`, as above;
  - **unformed**, `malformed-register-line`, only where `"form": "strict"`
    holds the registers to the form below: the first line of each register
    the run read that GitHub may render otherwise than spec-graph reads it.
- What is there is what `registers.files` matches with no ignore, no size
  limit and no directory skipped but `.git`, `.hg` and `.svn`, and each
  register the run read. A link is not followed, so a register reached only
  through one is not there: a pattern that names it alone matches no
  register, and a glob that matches another register as well, such as
  `docs/**/review.md`, passes over it. A pattern led by `**` reaches into
  `node_modules/`, `vendor/`, `build/`, `dist/` and every other directory
  the walk skips by default: keep a dependency's files or a built copy out
  with `!**/<directory>/**` in `registers.files`, such as
  `!**/node_modules/**` or `!**/dist/**`, which the finding's hint names.
  To have the run read such a register, give back every directory on its
  path that the walk skips, as the hint does:
  `--ignore "!build" --ignore "!dist"` for `build/dist/review.md`.
- A table line is read as a plain reader reads one, knowing nothing of
  comments or fences: a row of `|`, `-`, `:` and spaces under a line that
  is not blank opens a table, and every line after it to a blank line is a
  row of it. A pipe table in a fence or a comment in a register is counted
  as rows nobody closed: move it out of the register. A heading or a fence
  opener right under a table ends the table on GitHub but not here: put a
  blank line above it. A register table with no rows passes.
- Each list's rule is an error in a release run whatever `strict` and
  `severities` say, no baseline holds it and no log is exempt from it. A
  configuration, a baseline and a log can change what is reported, and
  none of them the exit: the release fails while a list holds anything.
  Only a `--rule` typed for that run waives a list, set to `off`, `warn`
  or `info`; `error` waives nothing. The baseline entry a finding matches
  is still spent, so `--ratchet` does not call it stale.
- An ordinary `check` reports `unread`, `uncounted` and `unformed` as
  warnings, so a lost row shows before the release, and does not fail on
  them. It measures `unread` against the configuration's own `patterns`
  and `ignore` and the directories the walk skips by default, such as
  `node_modules/`, `vendor/`, `build/` and `dist/`, not the paths typed for
  the run: `check docs/one.md` says nothing of the other registers.
- `--release` is refused, exit 2, for a version that is not three numbers,
  a prerelease, a run whose configuration names no register or a
  `registers.files` of negations alone, and beside `--record-baseline`.
- In JSON, an open row carries its `target`, each register its `targets`,
  its `rows` and, where `untargeted` is set, the keys of its untargeted
  rows, a `--release` run its `release`, and every run that configures
  registers an `account`:

  ```json
  "account": {
    "unread": [{ "reason": "left-out", "path": "docs/build/review.md", "directories": ["build"] }],
    "uncounted": [{ "file": "docs/review.md", "line": 14, "role": "body", "cause": "placeholder" }],
    "malformed": [{ "file": "docs/review.md", "line": 9, "key": "R-3" }],
    "blocking": [{ "file": "docs/review.md", "line": 7, "key": "R-1", "target": "0.6.0" }],
    "waived": ["uncounted-register-row"],
    "passed": false
  }
  ```

  An `uncounted` line's `cause` words its finding. Where it is
  `looks-blank`, a `character` such as `"U+00A0"` names the first
  character on the line that shows as nothing; a line that holds nothing
  but `>` has the cause and no `character`.

  `waived` lists each rule a typed `--rule` waived, whether or not its
  list held anything, and `passed` is true where every list is empty or
  waived; in an ordinary `check` nothing is waived, and `passed` decides
  nothing. A `blocking` row's `target` is `null` where `untargeted`
  made the release wait on it. In a release run `ok` is `false` where the
  account did not pass, and the text report adds a line such as
  `release 0.6.0: every register read, 1 row uncounted, no open row reaches it`.
  Where `"form": "strict"` holds the registers, the account also has
  `unformed`, each line of it `{ "file", "line", "reason", "detail" }`,
  each register in `registers` carries `"form": "strict"`, and the text
  line adds `1 register outside the form`. Without it, none of the three
  is there.
  See
  [ADR-0032](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0032-a-row-can-name-the-release-it-blocks.md).

Both forms need **two** signals, and that is deliberate: `## Q3 2026 Roadmap`
parses as family `Q`, number 3, and `## v1.2.0` in a changelog parses as family
`v`, number 1. Neither declares a status, so neither is a specification. A table
of identifiers and prose is a citation list, not a register. See
[ADR-0009](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0009-a-specification-is-a-region.md).

### Strict form

`"form": "strict"` in `registers` holds each register to a form GitHub
renders as spec-graph reads it
([ADR-0036](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0036-a-register-can-be-held-to-a-form-github-renders-as-it-is-read.md)).
The default, `"any"`, reads every register as above. Strict changes no
reading: it adds `malformed-register-line`, the account's `unformed`
list, at the first line of each register outside the form, and the next
once that line is fixed.

```json
{ "registers": { "files": ["docs/review.md"], "statuses": { "open": {}, "done": { "closes": true } }, "form": "strict" } }
```

A strict register is made of these lines, each starting at column 0 and
ending in no space, and nothing else:

- blank lines;
- front matter on line 1, of the keys `id`, `title`, `status` and `date`
  with plain values, but not `id` and `status` together, which GitHub
  shows as a register table;
- ATX headings, `- `, `* ` and `1. ` list items, and prose lines that
  start with a letter, a digit, `(`, `[`, a quote, a backslash, a code
  span or emphasis;
- fences of three backticks or tildes, with no info word or one of
  `text`, `md`, `json`, `ts`, `js`, `sh` and `yaml`, the one place a
  target can be quoted in full;
- a `<!-- @spec-edge ... -->` directive alone between blank lines;
- register tables, under a blank line, a heading or the file's first line,
  with one key column and one status column, and a blank line after them.

A row's key is `K`, `` `K` `` or `` <a id="K"></a> `K` ``, of letters,
digits, `.`, `/` and `-`, written as spec-graph reports it: `K-2`, not
`K2`. An open row's status is the word alone or the word and
`(before vX.Y.Z)`; a closed row's is the word, then `:`, `;`, `,` or a
space and text, with at most that one target. Inline text is plain
letters, digits and punctuation, code spans, `*`, `_`, `~` and
`[label](destination)` links: no HTML but the row anchor, no character
references, no autolink, no `|` outside the cell borders, and no target
outside a status cell but in a code span or a fence. Each finding says
why its line is outside the form and what to write instead. The form's
lists - front-matter keys, fence words, directives - widen only by a
release.

Strict holds the registers the run read. `registers.files` is matched as
for the account: `ignore`, `patterns`, typed paths and the directories
the walk skips by default (`node_modules/`, `vendor/`, `build/`,
`dist/`, `.cache/` and the rest) do not narrow it. A register any of
them leaves out is `unread` in a release run, and in an ordinary `check`
where the configuration's own `patterns` and `ignore` or a default
directory leave it out. Each row the form reads is one the
account's plain reader reads as a row too, so a row the form reads and
spec-graph counts none of is `uncounted`, not `unformed`.
