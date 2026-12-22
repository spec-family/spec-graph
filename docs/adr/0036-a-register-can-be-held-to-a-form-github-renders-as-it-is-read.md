---
status: accepted
date: 2026-12-22
---

# ADR-0036: A register can be held to a form GitHub renders as it is read

## Context

[ADR-0035](0035-a-release-is-an-account-of-its-registers.md) made a release
an account of its registers: every register read, every table line counted.
It still trusts spec-graph's reading of each counted row, and a row GitHub
renders otherwise than spec-graph reads it passes:

- a status cell holding a code span with a pipe in it, `` done `a|b` ``:
  GitHub ends the cell at the pipe, and the extractor reads the status
  whole;
- a target an extended autolink swallows, `` http://www.example.org/`(before v3.1.0)` ``,
  which GitHub shows as a link and not as quoted code;
- a target split by emphasis, `(be*fore* v3.1.0)`, which reads as no
  target here and as one on the page;
- a line indented under a row, a `1)` list, a link reference definition, an
  HTML comment around a row, a fence closed early by a line GitHub reads as
  its closer.

Each of these has needed its own case, and the next construct nobody listed
is read silently: a denylist, which stays open. A repository whose release
gate reads its registers kept a reader of its own that held its register
files to a narrower form, and checked spec-graph's reading against it. That
check belongs in the tool that reads the rows.

## Decision

`registers.form` takes `"any"`, the default and the reading before this
record, or `"strict"`. Any other value is a configuration problem, exit 2.
The precedent is `"anchors": "rendered"`
([ADR-0034](0034-an-anchor-can-be-held-to-what-a-forge-renders.md)): an
opt-in narrowing over a default that does not change.

```json
{
  "registers": {
    "files": ["docs/review.md"],
    "statuses": { "open": {}, "decided": {}, "done": { "closes": true } },
    "form": "strict"
  }
}
```

**Strict adds findings and changes no reading.** A row is read as before:
its key, its status word, its target. The form refuses the files whose
reading it cannot vouch for, so it can turn a pass into a failure and never
a failure into a pass. It holds each register the account read; a register
the account reports `unread` is the defect, and the form reads nothing in
it.

### The form is an allowlist

`src/register-form.ts` reads a strict register's raw text, line by line,
and admits a line only as one of eight kinds, each with a fixed grammar.
Anything else is refused, constructs nobody has listed included, so the
class is closed by construction and not case by case.

- **The file.** No byte order mark, no lone carriage return, no control
  character but the tab, no format, default-ignorable, line or paragraph
  separator character, and no U+FFFD, which is what an invalid byte
  decodes to. These hold inside fences too. Lines split at LF, after a CR
  directly before it, never with a multiline regular expression, whose `^`
  and `$` also stop at U+2028 and U+2029, where GitHub does not.
- **Every line outside a fence starts at column 0** and ends in no space.
  That closes indented code, nested containers, lazy continuation and hard
  breaks.
- **The eight kinds:**
  1. a blank line;
  2. front matter on line 1, of the keys `id`, `title`, `status` and
     `date`, each once, with a plain value. GitHub's file view renders
     front matter as a one-row table whose header is its keys, so keys that
     spec-graph's own register recognizer would read as a register header
     are refused: with this list, `id` together with `status`. The rule
     holds for any key a later release adds;
  3. an ATX heading, one to six `#` and a space;
  4. a list item, `- `, `* ` or one to nine digits and `. `, holding a
     letter or a digit, so that `* * *` is never one;
  5. a prose line, whose first character opens no block: a letter, a
     digit that starts no list marker, `(`, `[`, `\`, `"`, `'`, one or two
     backticks, `*` or `_` before a character that is not a space, or a
     non-ASCII punctuation or symbol character. It holds a letter or a
     digit, so a thematic break is never prose;
  6. a fence of exactly three backticks or tildes, with no info word or
     one of `text`, `md`, `json`, `ts`, `js`, `sh` and `yaml`, closed by the
     same marker alone. A line inside that GitHub could read as its closer
     is refused, and so is a fence that never closes. The content is free,
     under the file rules: it is the one place a target can be quoted in
     full;
  7. a register table;
  8. a `<!-- @spec-edge ... -->` directive, the whole line, with a blank
     line or the file's edge on each side and no `(before` in it. The
     other directives each do something a register must not:
     `@spec-ignore` drops the file, `@spec-history` makes it a log,
     `@spec-node` sets its status and `@spec-item` adds items.
- **A register table** comes right under a blank line, a heading or the
  file's first line. Its header cells are plain words, and spec-graph's
  header classification finds one key column and one status column in
  them: a second of either is refused, as spec-graph reads the first and
  GitHub shows both. The column spec-graph takes for the title is no
  second key, though `Decision` names both. The delimiter row has the header's cell
  count. Each row has as many cells, each padded by spaces, split at each
  `|` no `\` precedes. `\\|` is refused anywhere in a row, so a cell
  splits where both readers split it, and a `|` in a code span splits the
  row on both: the row then has a cell too many, and is refused. The table
  ends at a blank line; a line that is no row right under one is refused,
  as GitHub reads it as a row.
- **The key cell** is a key of `[A-Za-z0-9][A-Za-z0-9./-]*`, plain or in a
  code span, after an optional row anchor `<a id="K"></a>` of exactly the
  same key, the one piece of HTML a strict register holds.
- **The status cell** opens with a configured status word written as the
  configuration writes it. An open row's cell is the word alone or the word
  and `(before vX.Y.Z)`, in exactly that spelling. A closed row's cell is
  the word, or the word followed by `:`, `;`, `,` or a space and inline
  text, with at most one target, in the same spelling.
- **Inline text**, in headings, items, prose and cells, is plain text,
  escapes of ASCII punctuation other than `@`, code spans that close on
  their line, the marks `*`, `_` and `~`, and links `[label](destination)`
  with no link in the label and a destination of no space, angle bracket,
  parenthesis, backtick, quote or backslash. A plain-text character is a
  letter, a mark, a number, the space, one of ``! " # % ' ( ) + , - . / : ; = > ? ^ { }``,
  or a non-ASCII punctuation or symbol character. `&`, `<`, `$`, `@`, `|`,
  `[`, `]` and a lone backtick are outside it, which closes character
  references, raw HTML, math, email autolinks and mentions without naming
  them. `]:` is refused anywhere, in a code span too, as GitHub reads
  `` [`]: /u` `` as a link reference definition.
- **Autolinks** are refused as an extension, by their triggers: `://` and
  `www.` outside a code span and a link destination. An extended autolink
  runs to the next whitespace and takes a code span's backtick with it, so
  a target its author quoted shows as plain text.
- **A target outside a status cell** is refused outside a code span and a
  fence, and so is a line that would show one once its marks, ticks,
  escapes and destinations are gone and it is normalized (NFKD, marks
  removed, NFKC): a full-width parenthesis, a word split by emphasis.

The front-matter keys, the fence words and the directive names are fixed
lists. Each widens only by a release that writes the addition down.

### The two readers agree

The form reader reads each row's line, key and status word. Before the
first line outside the form, each row the extractor read must be one the
form read at the same line, with a key spec-graph reports exactly as it is
written, and the same status word. `K2`, which spec-graph reports as `K-2`,
is refused with a hint to write `K-2`; the equality decides every
normalization spec-graph makes now or later, with no rule of the grammar
for each. The status word is compared without case, as the extractor
lowers it; the form itself has already held the word to the
configuration's spelling.

A row the form reads that the extractor does not is a table line no counted
row explains: ADR-0035's `uncounted`, in every mode, and not this record's
again. **Every row the form reads is a body line of the account's naive
reader**, so that holds by construction. A form row sits in a register
table whose header follows a blank line, a heading or the file's start, and
whose delimiter row is a run of `|`, `-`, `:` and spaces; the naive reader
takes that delimiter row under its header line for a table, and every line
after it to the next blank line for its body. The form ends the table at a
blank line and refuses any other line that is no row, so each row it reads
lies between the delimiter and the next blank line, where the naive reader
reads a body line. A fence's content holds no row on either reading that
counts: the form reads none there, and a register table in a fence is the
account's uncounted line. `tests/register-form.test.ts` holds this over the
texts it reads, those refused included, for the rows before the refusal.

### One rule, the account's fifth leg

- `malformed-register-line` is the first line of a strict register outside
  the form, or the first row the two readers read apart, whichever comes
  first: one finding for each register, at its line, saying why and what to
  write instead. The next one shows once that line is fixed.
- It is the account's fifth leg, `unformed`. Under `--release` it is an
  error whatever `strict`, `severities`, a baseline and a log say, and only
  a `--rule` typed for the run lowers it, as for ADR-0035's four. In an
  ordinary `check` it is a warning, and `--strict` makes it an error.
- One defect is one finding: a line where `uncounted-register-row` or
  `malformed-release-target` already speaks gets no form finding beside it.
  The leg still holds the line, so waiving that rule alone does not pass
  the release. Where a typed `--rule` lowers that finding to a warning and
  the form's stays an error, both show, so a failing run always shows an
  error it fails on.
- A key cell that holds no key is the account's uncounted line in every
  mode. The form reads a word such as `TBD` as a key like any other, so
  that line is `uncounted` alone; an empty cell, an anchor alone and a
  placeholder of punctuation, such as `-`, are outside the form's key
  grammar too, and are in both lists.
- JSON carries `unformed` in the account and `"form": "strict"` on each
  register only where the configuration asks for the form, so a consumer's
  contract check can assert that the form was in force. Under `"any"` the
  report is byte for byte what it was. The text report's release line adds
  `1 register outside the form`.

### What a repository may hold to more

The form is the least that renders as it is read, and a repository may hold
its registers to more on its own side:

- a target in a code span of prose or of a cell that is not the status
  cell is admitted, as it renders as quoted code;
- an exact header literal or a row anchor on every row is the repository's
  own rule. The form requires one key column and one status column, and
  admits a row with no anchor.

### Evidence

The claim that each admitted construct renders as spec-graph reads it rests
on recordings, not on argument. `tests/fixtures/register-form/` holds
generic fixtures and, beside each that a recording can show, GitHub's
rendering from `POST /markdown` in `gfm` mode, recorded once and checked in
so the suite stays offline. The test compares each passing fixture's
rendered rows and targets with spec-graph's reading, and shows in each
failing recording the difference its refusal rests on. The Markdown API
renders no front matter, and the file view draws `mermaid` and its kin by
script, so those two refusals rest on their fixed lists and have fixtures
with no recording.

### Rejected

- **Strict by default under `--release`.** Release runs of every repository
  that writes a target loosely would fail, and the loose reading is the
  documented contract of
  [ADR-0032](0032-a-row-can-name-the-release-it-blocks.md).
- **Tightening each reading one by one**, an exact status grammar alone:
  the denylist again.
- **Rendering through a GFM library.** spec-graph has no runtime
  dependency, and no library is GitHub's renderer. A list of constructs
  whose rendering is known needs no renderer.
- **Admitting every directive.** Four of them change what a register is.

## Consequences

A repository that opts in fails its release, and warns in an ordinary
check, at the first line of a register GitHub may render otherwise than
spec-graph reads it, whatever the construct. The cost of a false refusal
is a line rewritten, or a grammar addition asked for: the gate fails
closed. A false pass needs a construct inside the grammar that GitHub
renders otherwise, which is a bug in an enumerated list, not a construct
nobody thought of. Without the key, nothing changes. The cost is one linear
pass over the text of each strict register the run already read.
