---
status: accepted
date: 2026-09-07
---

# ADR-0002: A four-phase lifecycle lattice

## Context

Every specification ecosystem invented its own status vocabulary and no two
agree. MADR says `accepted`. Kubernetes KEPs say `provisional`, `implementable`,
`implemented`, `deferred`, `withdrawn`, `replaced`. Rust RFCs say `merged` and
`postponed`. Internal wikis say `Live`, `Signed off`, `DONE`, and
`Accepted (2024-06) — superseded by the platform rewrite`.

A tool that hard-codes one vocabulary is a tool for one ecosystem. A tool that
tries to model all of them accumulates an enum nobody can reason about, and every
rule grows a switch statement over thirty cases.

## Decision

Normalise every status onto four phases, chosen so that the questions spec-graph
asks can be answered from the phase alone:

| Phase     | Binding? | Mutable? | Absorbs new work? |
| --------- | -------- | -------- | ----------------- |
| `draft`   | no       | yes      | yes               |
| `active`  | yes      | yes      | yes               |
| `frozen`  | yes      | no       | no                |
| `retired` | no       | no       | no                |

The last column is the whole point. It is a single predicate - `receptivity` -
and it is what ghost-handover detection runs on. Delegating an open obligation
into a `frozen` or `retired` document is a write to a closed ledger.

A fifth value, `unknown`, exists for documents that never declared a status.
It is deliberately outside the lattice: rules treat it permissively rather than
guessing.

Retirement is terminal, so a retirement word anywhere in a status string wins.
`Accepted, later superseded by ADR-0001` is retired, not active.

## Consequences

Supporting a new ecosystem is a table entry in `src/lifecycle.ts`, never a rule
change. That is what keeps the engine domain-agnostic.

The cost is that nuance is lost: a KEP that is `deferred` and one that is
`withdrawn` both become `retired`. The raw string is preserved on the node and
printed in reports, so a human still sees which one it was.

Status is also inferred from directory layout - a document under `archive/` or
`superseded/` is retired even with no front matter - because moving a file is the
most common way a team retires a decision without editing it.

*Amended 2026-09-26.* The status word `archived` has left the retired row. It
reads as a record ([ADR-0011](0011-a-record-is-not-a-specification.md)), which
is what every spec-* tool means by it: a finished round of work, which it is
normal to depend on. The directories are unchanged.

*Amended 2026-09-27.* A word is read however its parts are joined. `not_planned`
and `in_progress`, the spelling issue trackers export, read as `not planned` and
`in progress`: an underscore between two letters joins two words, and stripped
along with emphasis it had run them into one word that is in no row. An
underscore at either end of a word is still emphasis. And `Superseded – ADR-0009`
names its successor with an en dash as it already did with a hyphen or an em
dash.

*Amended 2026-09-30.* A status is read in Chinese as well, Traditional and
Simplified, and each Chinese word is the English word it translates, in that
word's row: `延後` is `deferred` and retired, `封存` is `archived` and a record,
and `暫定` is `provisionally accepted`, ahead of the active row. That keeps the
spec-* tools in step with no rule of their own for Chinese: each does with a
Chinese word what it already does with the English one. The words are in the
README's table, which the vocabulary test reads.

Chinese puts no space between words, so a word in Han characters cannot be
looked up whole: `已接受，後被ADR-0003取代` split on everything that is not a
letter is `已接受`, `後被adr` and `0003取代`, and read as active. A Han term is
found anywhere in the status instead, as a hyphenated term already was, except
directly after a negation - `不`, `未`, `非`, `沒`, `没`, `無`, `无`, `勿`, and
`不再`; `尚未` ends in `未` - so `未接受`, `尚未核准` and `不再生效` say nothing.
A term that starts with one, `不採納`, is itself.

Two superseded forms are rules rather than words, tried before the table. `被`
followed within thirty characters, in the same sentence, by `取代`, `替代` or
`取而代之` is superseded, and what stands between them names the successor:
`已被 ADR-0003 取代` is retired and says ADR-0003 replaced it, so the other
document's `supersedes:` is answered. `已取代` said alone is superseded;
followed by a name, after spaces or a colon - `已取代 ADR-0002`, `已取代舊方案`
- it usually says what this document replaced, and it is not read at all,
since reading it either way would be a guess (ADR-0006). `取代` with no `被`,
`已接受（取代 ADR-0002）`, retires nothing.

`## 狀態` and `## 状态` head a status section, with an ASCII or a full-width
colon, and `**狀態：**` labels a register section's status. In front matter
`狀態:` and `状态:` are status keys, after `status` and before `state`, from
spec-core 5666c96, which reads a key of any script. Only an ASCII colon ends a
key there, as YAML has it, so `狀態：已接受` in front matter is a line left
unread, counted as a status left out, and not a status.

A status is also read from a key-value table at the top of a document,
`| 狀態 | 已接受 |` or `| Status | Accepted |`: a table of exactly two columns,
above the first heading below the title, whose left cell, emphasis stripped,
is `Status`, `State`, `狀態` or `状态` in any case, the header row included. The
first such row gives the right cell as the status. It ranks with a `## Status`
section, after one, and front matter still wins. A table with more columns,
one under a heading, and one spec-graph reads as a register are never read for
it: a legend or a register describes other things.

*Amended 2026-09-30, after 0.10.0.* The Chinese reading above is taken out
again, and a status is read in English. A document may be written in any
language; its status is written in English - `status: superseded`, or
`Superseded by ADR-0007` under `## Status` - and every spec-* tool reads
that. The maintainer chose one language: a small team keeps one vocabulary
right, and a heuristic in a second language is where false positives come
from (ADR-0006). A term found anywhere in a status, a list of negations and
two passive forms were rules nobody here could check against the documents
they read. So a Chinese status word, `被 ... 取代`, `已取代`, `狀態` or `状态`
as a key, a heading, a label or a table key, and a full-width colon after a
status label or heading, all say nothing: the phase is unknown, as it is for
any status the table does not hold. The table at the top stays, with the
English keys `Status` and `State`: a table of a document's fields is where
many teams put its status, whatever language they write in. A front-matter
key of any script is still read as a key, as YAML reads one, and so is no
parse problem; `狀態` is simply no status key. And a list of successors
punctuated full-width, `Superseded by ADR-0003，ADR-0004`, is split as one
punctuated in ASCII: left whole, it names no document, and each successor
would be reported as one the status never acknowledged.

*Amended 2026-11-08.* **A `Status:` label under the title is read, where and
as spec-guard reads one.** Spec Kit's header block writes `**Status**: Draft`,
and so do design documents and postmortems; read as no status, a superseded
design document holding open items passed. spec-core's family contract lists
the label among the places a status is read
([its ADR-0005](https://github.com/spec-family/spec-core/blob/ad26cd8d38673a1e048352ea93a474b0866b6d7a/docs/adr/0005-the-family-contract.md),
amended 2026-09-30), and spec-guard has read it since; two tools reading one
document differently is the disagreement that contract exists to prevent.

- **The line**: `Status:`, `**Status**:`, `**Status:**` or `__Status__:`, in
  any case, opening a line indented at most three spaces, with spec-guard's
  expression. Not in a list, a quote, single emphasis, code or a comment, and
  not without the colon.
- **Where**: the preamble, before the first heading of level two or deeper,
  so a `##` in code or a comment does not end it; a line inside a register's
  section is that section's. The first such line decides.
- **The value** is read with code and comments blanked. One that does not open
  with a letter, through emphasis - a date, a quote, a symbol, a code span - is
  a status that cannot be read, and the phase is unknown, as spec-guard leaves
  the document in force. A readable one takes its phase from the vocabulary,
  as every other status here does.
- **Ranked last**, and read only where no directive, front-matter status key,
  status section or status table row was written, readable or not, and under
  no front matter that never closes: spec-guard reads the label in the place
  of none of them.
- **One difference, deliberate.** spec-guard keeps comments in the text it
  reads the label from, so a `Status:` line inside a template's comment of
  several lines withdraws a document there, and `Status: <!-- one of: draft,
  accepted --> Accepted` cannot be read. Here a comment says nothing either
  way, as it says nothing in a status section: the first is no label, the
  second is accepted. Run against spec-guard's reader over 1,428 generated
  lines, the two differ on those and on nothing else.

*Amended 2026-11-11.* **A question decided is active.** A register writes
`decided` when the question in its row is answered, and spec-brief settles
a row a brief awaits on whatever word its `registers.settled` names, with
`decided` the word its own reference shows. Here the word was in no row, so
a row went from `draft` to `unknown` when it was settled, as `spec-graph
diff` printed. `decided`, `settled` and `resolved` are in the active row,
beside `agreed` and `done`; `undecided` and `unresolved` in the draft row,
beside `open`. A status holding words from two rows takes the higher row,
so `to be decided`, `not decided` and `not yet decided`, and the same of
`settled` and `resolved`, are draft words read ahead of the active row, as
`provisionally accepted` is: read the other way, a status saying the
question is open would say it is answered. A status saying so in other
words - `awaiting a decision`, `TBD` - holds no word of the table and is
unknown, as before. The same is true of the active row's
older words, `not accepted` among them: a negation before a word is not
read, and only these phrases, new with the words they guard, are in the
table.

*Amended 2026-11-11.* **A repository can say whose status is not read.**
Spec Kit's specification template writes `**Status**: Draft` under the
title of every specification, and none of its commands writes the line
again, so each reads as a draft for as long as it exists. Reading `Draft`
there as anything else would be a guess at what a team meant, and no
longer reading the label would leave unread every team that keeps one up
to date. The configuration key `ignoreStatus` says it instead: `true` for
every document, or a list of patterns for the documents they match. A
document it names declares no status: its directive, front matter, status
section, table and label are not read, nor a successor written in them, and
its phase comes from its directory as for any document that writes none,
unknown or retired under `archive/`. A record stays a record: that is said
from outside the file, by `historyPatterns` or `@spec-history`, and is not
a status the file writes. The rows and sections of a register the key
names keep their statuses, each written in its own cell or section, and
`registers` holds them to those; the key names a file, and leaves unread
where the file wrote its own.

spec-guard reads the same key with the same meaning, and spec-core's
ADR-0005 records it among the places a status is read, so the two tools
that read a status agree on whose they read. The list is read as
spec-graph reads every list of paths, `checklists` and `historyPatterns`
among them: a glob, or a file or a directory and what is beneath it. A
pattern that starts with `!` is refused, where every other list here reads
it as taking back what an earlier pattern matched, and so are `.` and `./`,
as every list here refuses them. Neither spec-graph nor spec-guard takes a
pattern that starts with `!`, or `.`, in this key: each refuses it, so
every list both accept names the same documents. An empty list is refused,
as spec-guard refuses it: it names no document and reads as applied.
Without the key, or with `false`, every status is read as before, so it
arrives in a minor release, with nothing to change on upgrade.

*Amended 2026-11-12.* **A status is read as a history writes it, a template
offers it and a table written across holds it.** Each was read on round
29's evaluation of real repositories, and each read wrong.

- **A status section is read whole for its retirement.** adr-tools writes
  `Accepted` under `## Status`, and `Superseded by [2. Second](...)` below
  it when a later decision replaces the first; a list writes `- Proposed`,
  `- Accepted`, `- Superseded by ADR-0002`. Read from the first line, each
  was live, and the supersession the line below named was reported as one
  its own section had not acknowledged. Retirement is terminal, so a later
  paragraph or list entry that opens with a retirement word is the status,
  and names the successor. Only one that opens with it: `The option
  deprecated in ADR-0002 stays` mentions a retirement, and so does a line
  of a paragraph that wraps to begin with the word. A first line that
  retires the document is kept over any later one.
- **A status word denied is none.** `Not Accepted` and `Not implemented`
  were active, read from the word they deny. A word after `not`, or after
  `not yet`, is not read; the phrases a row spells with the denial,
  `not-planned` and `not-yet-decided`, still are. The denial is a table,
  `NEGATIONS` in `src/lifecycle.ts`.
- **A template's status is none.** MADR's template writes
  `{proposed | rejected | accepted | deprecated | … | superseded by ADR-0123}`
  and was retired, superseded by an `ADR-0123` nobody wrote. A value that
  opens with a brace and offers a choice with a bar inside it is read as no
  status and names no successor, closed or not, since MADR 4.0's template
  never closes it. A file named a template, the word whole in its name, as
  `adr-template.md` and `0000-template.md` are, declares no status: its
  status is the placeholder.
- **Struck text is what the status was.** `~~Proposed~~ Accepted` is
  accepted, `~~Superseded by ADR-1~~ Accepted` names no successor, and a
  label whose value opens with struck text is read from the word after it.
- **A table written across holds the status in its one row.** `| Status |
  Date |` over `| Accepted | 2026-03-01 |` was read down, and its status
  was the word "Date". A table above the first section whose header names
  a status key, whose other headers are names and no status, and which has
  one row alone, holds the status in that row under the key, whatever its
  number of columns. More rows are a list of other things.

Each reports less or reads a status where an unknown one was, and none
changes what a JSON field or an exit code means. The list form MADR 2
writes, `* Status: accepted` under the title, is not read: spec-guard does
not read it either, and spec-core's ADR-0005 says where a status is read
for both.

*Amended 2026-12-05.* **The label may open a bullet list item.** MADR 2
writes its metadata as a list under the title, `* Status: accepted` and
`* Status: superseded by [ADR-0005](0005-cache.md)`, and the label was read
nowhere in it: such a decision had no status, and the successor it named
was no supersession. The line may now open with `-`, `*` or `+` and a space
or a tab, at most three spaces in, and is otherwise the label above: the
preamble, the first one, ranked last, and the same value. An ordered list,
a marker with no space after it and an item indented into code are not
read. spec-guard reads the same line, with the same expression, from the
same week, and spec-core's family contract lists it
([its ADR-0005](https://github.com/spec-family/spec-core/blob/ad26cd8d38673a1e048352ea93a474b0866b6d7a/docs/adr/0005-the-family-contract.md)).

*Amended 2026-12-05.* **A list history is read to its end.** A section
that holds only a list read its first entry unless a later one retired the
document, so `- Proposed`, `- Accepted` was a draft: the history said the
decision had been accepted, and spec-graph said it was not yet in force.
spec-guard, aligning its reading with this one under spec-core's ADR-0005,
would have withheld every such decision's rules.

- **The last entry that names a status is the status**, where every line
  of the section that opens a paragraph is a list entry. A line that
  continues an entry is part of it, and an entry with no status word, `- see
  the minutes`, is passed over.
- **A retirement anywhere still wins**, as above.
- **Prose beside the list** makes the section a paragraph, read from its
  first line as before.
- **It rests on one assumption: a history is written oldest first**, as
  adr-tools and MADR append to it. A list written newest first, `- 2026-03-01:
  Accepted` over `- 2026-01-15: Proposed`, reads as its oldest entry, a draft.
  Nothing in a dated entry says which way a list runs, and reading the dates
  to find out is a guess at formats nobody declared. The test suite pins
  this, so it is a decision and not an accident.

A section read this way reads a later status than it did, and none of
JSON's fields or exit codes changes meaning.

## Open Questions

- [ ] Should `frozen` and `retired` be distinguishable in the `receptivity`
      predicate rather than collapsing to `sealed`? No caller needs it yet.

## See also

- [ADR-0003](0003-item-state-signals.md) applies the same reasoning to items.
