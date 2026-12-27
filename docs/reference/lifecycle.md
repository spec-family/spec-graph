# Lifecycle, normalised

Every ecosystem invented its own status vocabulary. `spec-graph` maps all of them
onto four phases, chosen so one question can be answered from the phase alone:
**can this document still absorb new work?**

| Phase | Recognised from | Absorbs work? |
| --- | --- | --- |
| `draft` | `proposed`, `provisional`, `wip`, `in-review`, `experimental`, … | yes |
| `active` | `accepted`, `implementable`, `implemented`, `merged`, `adopted`, … | yes |
| `frozen` | `final`, `ratified`, `locked`, `published`, … | **no** |
| `retired` | `superseded`, `deprecated`, `rejected`, `withdrawn`, … | **no** |

The status is found wherever your team writes it, and however it is dressed
(`**Accepted** (2026-03-01) ✅`). A document may be written in any language; its
status is read in English (`status: superseded`):

- front matter: `status:`, `state:`, `stage:`
- a `## Status` section
- a `| Status | Accepted |` table at the top
- a `Status: Draft` or `**Status**: Draft` line under the title, as spec-guard
  reads one
- a `docs/adr/archive/` directory

`Accepted, later superseded by ADR-0009` is retired: retirement is terminal, so
a retirement word anywhere wins. In a `## Status` section that keeps a
history, a later paragraph or list entry that opens with one wins too:

```md
## Status

Accepted

Superseded by [2. Second](0002-second.md)
```

is retired, and superseded by ADR-0002. `The option deprecated in ADR-0002
stays` under `Accepted` is not: only a paragraph or an entry that opens with
the word retires the document.

A section that holds only a list is a history read to its end: the last entry
that names a status is the status, so `- Proposed`, `- Accepted` is accepted. A
history is read as written oldest first, as adr-tools and MADR append to it,
and a list written newest first reads as its oldest entry.

Front matter is read as YAML reads it, and a value YAML would not read -
`status: Superseded by ADR-9: see notes`, where a plain value cannot hold `: ` -
is left out rather than guessed at. Every run says how many statuses, ids and
relations it left out that way, and `--verbose` says where and why: quote the
value and it is read.

<details>
<summary>Every status word, and where a status is looked for</summary>

A word counts whole and in any case, once emphasis, links, HTML, emoji and dates
are stripped, so `Unapproved` is not `approved`. Struck text is stripped
too, so `~~Proposed~~ Accepted` is accepted, and a word after `not` or
`not yet` is not read, so `Not Accepted` and `Not implemented` are no
status at all. A hyphenated word matches
spaced, or joined by an underscore, as well: `signed-off` reads `Signed off` and
`signed_off`. A status holding words from two rows takes the higher row, except
that `provisionally accepted` is a draft, and so are `to be decided`,
`not decided` and `not yet decided`, and the same of `settled` and `resolved`:
the question is still open.

A template's value is no status. `{proposed | rejected | accepted | … |
superseded by ADR-0123}`, a brace and a bar inside it, closed or not, as
MADR's template writes, offers every status and is none of them, and names
no successor. Nor is the status of a file named a template, the word whole
in its name: `adr-template.md`, `0000-template.md`, `template.md`.

| Phase | Status words |
| --- | --- |
| `retired` | `superseded`, `superceded`, `supersedes-by`, `replaced`, `replaced-by`, `deprecated`, `obsolete`, `obsoleted`, `retired`, `rejected`, `declined`, `withdrawn`, `abandoned`, `cancelled`, `canceled`, `dropped`, `revoked`, `reverted`, `moved`, `historical`, `defunct`, `inactive`, `dead`, `void`, `closed`, `postponed`, `deferred`, `not-planned`, `not_planned`, `wontfix` |
| `record` | `archived`, `archive` |
| `frozen` | `final`, `finalised`, `finalized`, `frozen`, `locked`, `ratified`, `immutable`, `sealed`, `standard`, `published` |
| `active` | `accepted`, `active`, `approved`, `adopted`, `agreed`, `implementable`, `implemented`, `implementing`, `current`, `effective`, `in-effect`, `enforced`, `stable`, `merged`, `released`, `shipped`, `live`, `done`, `complete`, `completed`, `signed-off`, `committed`, `decided`, `settled`, `resolved` |
| `draft` | `draft`, `drafting`, `proposed`, `proposal`, `provisional`, `provisionally-accepted`, `to-be-decided`, `not-decided`, `not-yet-decided`, `to-be-settled`, `not-settled`, `not-yet-settled`, `to-be-resolved`, `not-resolved`, `not-yet-resolved`, `prospective`, `wip`, `work-in-progress`, `in-progress`, `in_progress`, `review`, `in-review`, `under-review`, `reviewing`, `discussion`, `discussing`, `pending`, `idea`, `exploratory`, `candidate`, `open`, `undecided`, `unresolved`, `new`, `unreviewed`, `rfc`, `experimental`, `alpha`, `beta`, `incubating` |

| Where | Read from |
| --- | --- |
| Front matter, the first key present | `status`, `state`, `stage`, `lifecycle`, `phase`, `adr-status` |
| A section, under the heading, with or without a colon | `Status`, `State`, `Stage`, `Lifecycle`, `Current status` |
| A two-column table above the first `##`, in the cell right of the first key in the left column, the header row included; or a table of one row written across, in the cell under the key | `Status`, `State` |
| A label opening a line above the first `##`, or a bullet list item there, the first one, where none of the three above is written | `Status:`, `**Status**:`, `**Status:**`, `* Status: accepted` |
| A directory, for a document that declares no status | `archive`, `archived`, `attic`, `deprecated`, `graveyard`, `historical`, `obsolete`, `rejected`, `retired`, `superseded`, `superceded`, `withdrawn` |

The table is where many teams put a document's fields, `| Status | Accepted |`:

- It is read where a `## Status` section is, after one: a document with both is
  read from the section, and front matter still wins over either.
- A key is compared whole, in any case, emphasis stripped.
- A table written across, `| Status | Date |` over the one row
  `| Accepted | 2026-03-01 |`, holds the status under the key, whatever its
  number of columns: its header names a status key, its other headers are
  names and no status, and it has one row alone.
- Any other table with more columns, one under a heading below the title,
  and one spec-graph reads as a register are never read for the document's
  status: a legend or a register describes other things.

The label is the line spec-guard reads, so the two tools agree on a document's
status: in a bullet list item as MADR 2 writes one, `* Status: accepted`, but
not in an ordered list, a quote, single emphasis, code or a comment, and not
without the colon. A value that opens with no letter, `Status: 2026-11-01
accepted` or ``Status: `draft` ``, cannot be read, and the phase is unknown.
See [ADR-0002](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0002-lifecycle-lattice.md), amended 2026-11-08.

</details>

## A status nobody maintains

Spec Kit writes `**Status**: Draft` under the title of every specification
its `specify` command makes, and nothing changes the line again, so each
reads as a draft for as long as it exists. A repository whose format writes
a status nobody maintains says so in its configuration, and spec-guard reads
the same key with the same meaning:

```json
{ "ignoreStatus": ["specs/**/spec.md"] }
```

- **A document it names declares no status.** Its directive, front matter,
  status section, table and label are not read for one, nor is a successor
  named there, and it takes its phase from its directory as a document that
  writes none does: unknown, or retired under `archive/`. A record stays a
  record.
- **`true` names every document**, and a list the documents a pattern
  matches: a glob, or a file or a directory and what is beneath it, as the
  patterns to check are read. `false`, or no key, reads every status. An
  empty list is refused, and so are `.`, `./` and a pattern that starts with
  `!`: neither spec-graph nor spec-guard takes one in this key, and each
  refuses it, so every list both accept names the same documents.
- **The rows and sections of a register it names keep their statuses.** Each
  is a specification of its own, whose status is written in its own cell or
  section ([Registers](registers.md)); the key names a file, and leaves
  unread where the file wrote its own.

See [ADR-0002](https://github.com/spec-family/spec-graph/blob/main/docs/adr/0002-lifecycle-lattice.md), amended 2026-11-11, and
spec-core's
[status-not-read-by-path](https://github.com/spec-family/spec-core/blob/main/docs/rules/document-status.md#status-not-read-by-path).

`archived` is none of the four. It is what spec-brief writes on a round of work
it has closed, and every spec-* tool reads it as a **record**:

- depending on it is normal;
- its unticked boxes are not anyone's work;
- its links are still checked;
- new work handed to it is still a ghost handover.

See [Journals, changelogs and minutes](journals.md). Unlike
a journal, it still answers for what it claims: a supersession it declares, a
cycle it closes and a link to itself are reported as they would be anywhere.

To retire a decision, say `superseded` or `deprecated` -
`archived, superseded by ADR-0009` is retired - and a document under an
`archive/` directory that says nothing about itself is still retired.

An unrecognised status becomes `unknown`, and rules treat it permissively. It
never guesses.
