---
status: accepted
date: 2026-12-20
---

# ADR-0035: A release is an account of its registers

## Context

`check --release` answered from which rules fired.
[ADR-0032](0032-a-row-can-name-the-release-it-blocks.md), amended
2026-12-19, took the configuration's hold over those findings away:
`severities`, `strict`, a baseline and a log can no longer lower one that
decides a release. Review of that found the same class one level further
out. A row lost in a way no rule reports gives no finding, and a gate that
reads findings passes it:

- a register the configuration keeps from being read: an `ignore` over it,
  `patterns` or typed paths that leave it out, a default directory such as
  `build/` above it, a `registers.files` pattern with a typo in it;
- a row that leaves its table with no finding: a key cell that is only an
  anchor, or a placeholder such as `?`, `TBD` or `-`; `@spec-ignore` in the
  register; a table after a `<!--` that never closes;
- a row given a key that a row above it, or a log, already holds, with
  `duplicate-key` lowered by the release step;
- a row under a delimiter row with a tab or a no-break space among its
  dashes, or a lone carriage return between its pipes, where no table is
  read.

The 2026-12-19 amendment closed the first of these one at a time, and
named the second "not covered yet". A list of the ways a row can be lost is
a denylist, and the next way is the one it misses. The opposite error was
there too: `duplicate-key` was forced in a release run, and it also named a
register file whose own id another document holds, which hides no row, so
the gate failed where nothing was wrong.

## Decision

**A release run answers from an account of its registers, not from which
rules fired.** The account has two sides. What is there: every file
`registers.files` matches, and every line in those files that could be a
table line. What was counted: the files the run made a document of, and the
rows the graph holds. The release passes only when the two agree and no
counted row blocks it.

The configuration enters the account in three places: which files are
registers (`registers.files`), which words close a row (`statuses.*.closes`,
[ADR-0027](0027-a-register-row-is-held-to-its-status.md)), and what an
untargeted open row blocks (`untargeted`). `needs` and `resolution` decide
`incomplete-register-row`, a warning outside the gate, and nothing else in
the configuration moves either side: not `ignore`, `patterns`, `severities`,
`strict`, a baseline, an exemption or a log.

### Four legs

`releaseAccount()` in `src/release-account.ts` is a pure function of what
the runner already holds, and returns four lists:

- **`unread`**, a register there that the run did not read, or a positive
  pattern of `registers.files` that matches no file: `unread-register`.
- **`uncounted`**, a table line of a read register that nothing explains:
  `uncounted-register-row`.
- **`malformed`**, a counted row whose target does not read:
  `malformed-release-target`.
- **`blocking`**, a counted row that is open and that the release reaches:
  `unmet-release-target`.

The last two are computed from the counted rows and the statuses, with the
functions those rules use, and are not read back from the findings.

*Amended 2026-12-22.* A register held to the strict form has a fifth list,
**`unformed`**, its first line outside the form:
`malformed-register-line`
([ADR-0036](0036-a-register-can-be-held-to-a-form-github-renders-as-it-is-read.md)).
It holds to everything this record says of the four.

### What is there, and what was read

What is there is a second walk of `registers.files` with no ignore, no
typed paths, no size limit and no directory skipped but `.git`, `.hg` and
`.svn`, joined with each register the run read. A link is not followed, as
the run's own walk follows none: GitHub shows a link as its target's path,
not its target's text, so a register kept behind one is not a register a
reader sees. A pattern that names it alone matches no file, and a glob that
matches another register as well passes over it.

A register is **read** when the run made a document of it and the extractor
found a register table in it. Each one there and not read is an `unread`
entry, and the reason only annotates it: `left-out` by the patterns, an
ignore or typed paths, naming every directory on its path that the walk
skips by default and the run has not given back, outermost first, where
giving them back is what has the run read it, since giving back one of two
leaves the walk to skip the other; `size`;
`unreadable`, a file whose read failed or a directory under a pattern that
the walk could not list; `no-document`, the catch-all for a file the run
read and made no document of, `@spec-ignore` today and any directive that
drops a file later; and `no-table`, a document with no table the schema
reader takes as a register's, which is what a mistyped header leaves.

**A register table with no body rows passes.** Nothing in it is open. A
rule that every register hold at least one row would force a placeholder
row into a new register, and the account refuses placeholder rows. The
table is what makes a file a register, so `no-table` is where a file with
no register in it fails.

### What is uncounted

A naive reader reads each read register's table lines. It reads the text
the run read, split as the extractor splits lines (`\r\n`, `\n` and a lone
`\r`), so the line numbers agree; it never reads the file a second time,
which could find a different file there. It knows nothing of comments,
fences, HTML or directives, and is written character by character:

- A line is blank when it is empty or holds only spaces and tabs, as
  CommonMark and the scanner read one. A line of no-break spaces is not
  blank: it does not end a table, and it can stand above a delimiter row.
- After leading whitespace and `>` markers, a delimiter row holds only `|`,
  `-`, `:` and whitespace, at least one `|` and one `-`, where whitespace is
  every character `String.prototype.trim` removes, as the extractor's table
  reader trims.
- A delimiter row with a line that is not blank above it opens a table: that
  line is its header. Every line after it, until a blank line, is a line of
  its body, and is never another table's header or delimiter, whatever it
  looks like. That is also how GitHub reads a line inside a table.

The reader's body lines are joined with every row line the extractor read,
so that a row the extractor reads past a comment or a fence the reader does
not know cannot fall between the two. A property test pins that the reader
alone already holds every such row line over generated tables, and the union
stays: a gap in the generator then costs a weaker test, not a pass.

**What explains a line** is stated positively, and names no cause:

- a header line H, by a register table the extractor read whose header is
  on H;
- a delimiter line D, by such a table whose header is on D - 1;
- a body line, by a row the graph counts at that file and line.

Every other table line is `uncounted`. A table in a register file that is
not a register table, one with only a header included, is uncounted rather
than explained as "another table", which would let a register with a
mistyped header pass as that. A pipe table in a fence or a comment in a
register is uncounted too, and the remedy is to move it out of the register:
the reader over-includes, which fails closed, and falls only on files a
project has named as registers. So is a block that continues a table with
no blank line: an ATX heading or a fence opener right under a table ends it
on GitHub, and the reader reads on to a blank line. The remedy is one edit,
a blank line above it, and the finding's hint names that edit. The lines
of an unread register are its `unread` entry's and give no `uncounted`
line.

Each uncounted line carries a cause for its message: the reason the
extractor skipped the row (`empty`, `anchor-only`, `placeholder`,
`punctuation`), `left-out` for a key another row or a log holds,
`not-a-register-table`, `heading-or-fence`, `after-unclosed-comment`,
`looks-blank`, or `not-counted`. `heading-or-fence` is an ATX heading or a fence opener right
under a table the extractor read, which ended that table on the line
above: a fence's closing line, or a `#` line in a fenced pipe table, is
under no table on GitHub, and its remedy is to move the fence out.
`looks-blank` is a line that shows nothing and is not blank, since nobody
can see why it is a finding: it holds a character that shows as nothing, a
no-break space or a zero-width one, and the entry's `character` names the
first, or it is the markers of a block quote alone, which end a table on
GitHub and not here. Its hint takes two cases apart: between two rows the
line is deleted, since an empty line there would leave the rows under it
in no table and out of the account. The
account never reads a cause to decide anything, so a way of losing a row
that nobody has listed is still a line with nothing on it. Each line after
an unclosed comment is a finding of its own: each is a row the release did
not count.

### Exit and waivers

- **`RELEASE_GATE` holds `unread-register`, `uncounted-register-row`,
  `malformed-release-target` and `unmet-release-target`.** In a release run
  each is an error whatever `strict` and `severities` say, held by no
  baseline and exempt in no log, as the 2026-12-19 amendment held the
  first rules.
- **The exit of a release run is a union:** 1 when an error finding
  remains, as before, or when a leg is not empty and not waived. The second
  half reads the account, not the findings, so whatever lowers a finding
  cannot pass the release.
- **A leg is waived only by a `--rule` typed for the run** that sets the
  leg's rule below error: `off`, `warn` or `info`. `error` waives nothing,
  and `--rule` refuses a rule id it does not know. The configuration, a
  baseline, an exemption and a log waive nothing. The release step's
  command line is where the waiver is written and reviewed, and the JSON
  lists it.
- **A configuration whose `registers.files` holds no positive pattern is
  refused under `--release`**, exit 2, as one with no `registers`: a gate
  over no register passes every release. A negation that excludes nothing
  is no defect.
- **One defect is one finding.** For display only, a line a finding of its
  own already reports at error, `duplicate-key` at that row, gets no second
  `uncounted-register-row`; where that finding was lowered, the line is
  reported. A release run never exits 1 with nothing said.

### `duplicate-key` leaves the gate

This reverses the 2026-12-19 amendment's forcing of `duplicate-key`. A row
left out for its key is an `uncounted` line whoever holds the key first, a
row above it or a log, so the gate no longer needs the rule. A duplicate id
now says whether what was left out was a register table row. `duplicate-key`
names only those, so "a key already" is true of each finding it makes, and
every other collision in a register file, its own id among them, is
`duplicate-id`'s, a warning outside the gate, which says that only the
rows of its register are checked. The register keeps its rows, every line
is counted, and the release passes.

### Reports

- JSON carries an `account` object on every run that configures registers,
  beside `release`, which stays the string it was: `unread`, `uncounted`,
  `malformed` and `blocking` as above, `waived`, the rules a typed `--rule`
  waived whether or not their leg held anything, so that a contract check
  can refuse any waiver, and `passed`. Each register in `registers` carries
  `rows`, the rows the graph counted in it. In a release run `ok` is false
  where the account did not pass, as where an error finding remains.
- The text report of a release run adds one line, such as
  `release 0.6.0: 1 register unread, 2 rows uncounted, no open row reaches it`,
  with `(waived: ...)` where a leg was waived.

### An ordinary `check`

The account runs in every check that configures registers, and its two
rules are warnings there, so a lost row shows before the release. `unread`
there is measured against the configuration's own scope: the files an
untyped run of the same configuration reads, its `patterns` less its
`ignore`, `!name` giving a skipped directory back included, and the
directories skipped by default. A register that scope leaves out warns. One
inside it that typed paths leave out is neither read nor unread in that
run: `check docs/one.md` says nothing of every other register. The test is
a matcher over the path, with no I/O. Under `--release`, typed narrowing is
an `unread` entry, `left-out`, as before.

### What still passes

- A typo in `registers.files` that matches another file: the account cannot
  know which file was meant.
- The vocabulary: `"open": { "closes": true }` passes, as ADR-0027 holds.
- A closed row that lacks what its status asks for: `incomplete-register-row`
  is a warning outside the gate.
- Edits to the register itself: a row deleted, a status changed to `done`.
  Its history and its review hold those.
- A register behind a link, as above.
- What the naive reader does not see: a raw HTML `<table>`, front matter,
  which GitHub's file view renders as a table, and a row-shaped line after a
  blank line, which GitHub renders as a paragraph. A strict form of the
  register, a design of its own, closes these.
- A status cell that reads differently from what it renders, or a key
  spelled other than it is read: the account checks that a counted row is
  on each body line, not what it says.
- A `--rule` typed in the release step, which the JSON shows.
- A release step that runs a spec-graph older than this decision runs the
  older gate and says nothing. The changelog tells a release workflow to pin
  at least this version.

### Rejected

- **A check for each way a row is lost**: refuse an `ignore` over a
  register, `@spec-ignore` in one, a placeholder key. That is the denylist
  the 2026-12-19 amendment had to leave, one level out.
- **Adding the unread register to a release run's graph.** The release run
  would read a graph the ordinary check does not, the configuration that
  hid the register would pass unremarked, and findings could appear only
  on the release day.
- **A model of GitHub's table rendering in the reader.** That is a
  renderer. A reader that over-includes needs no model and fails closed.
- **Explaining a header or delimiter line by any table.** A dropped row
  with a delimiter row under it reads as the header of a table that is not
  there, and passed.
- **Keeping `duplicate-key` forced and splitting it by the kind of
  duplicate.** That is an exception in the classification. The flag on a
  duplicate splits the rule's own scope instead, and the account makes
  forcing it unnecessary.
- **The legs inside JSON `release`.** `release` is a string a consumer
  already reads; a sibling object adds without breaking it.
- **A file after an unclosed comment as `unread`.** The run made a document
  of it, so it was read; its lost lines are `uncounted`, and the cause
  names the comment.

## Consequences

A release run fails wherever a register goes unread or a table line in one
is counted as no row, whatever the configuration says, and passes a
register file whose own id collides. An ordinary check warns of both before
the release, and its exit is unchanged. A release step that must pass over
a leg writes `--rule <rule>=off` where it is reviewed, and the JSON says so.
The cost is one linear pass over the text of the register files the run
already read, and a second walk of `registers.files`.
