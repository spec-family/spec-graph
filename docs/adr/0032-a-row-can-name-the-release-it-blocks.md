---
status: accepted
date: 2026-12-05
---

# ADR-0032: A register row can name the release it blocks

## Context

A register keeps decisions that are settled in words before they are settled
in code: a row can be `decided` for weeks, and that is a normal state, so no
run can fail on it ([ADR-0027](0027-a-register-row-is-held-to-its-status.md)).
Which of those rows must be done before a given release lived in a
maintainer's memory. A project that wanted the release gated on its register
wrote a script of its own, and asked for the same check here, in the same
syntax, so that it can delete the script:

```md
| Key | Problem | Proposed resolution | Status |
| :--- | :--- | :--- | :--- |
| `refund-limit` | Refunds can exceed the capture. | Refuse them. | decided (before v0.6.0) |
| `refund-reason` | No reason is kept. | Keep one. | proposed |
```

Read today, `statusWord` cuts the status cell at whitespace and `(`, so the
first row is `decided`, and the parenthesis is no reference: a run over the
table above is clean. The target is text nothing reads.

## Decision

**A row of a configured register may name, in its status cell, the release it
must be closed before: `(before vX.Y.Z)`. `check --release X.Y.Z` fails on
every open row whose target is that release or an earlier one. The syntax is
fixed.**

<!-- @spec-edge kind="depends-on" to="ADR-0027" reason="a target is held on a row of a configured register, open or closed by its status" -->
<!-- @spec-edge kind="depends-on" to="ADR-0017" reason="the target's syntax is fixed, never a pattern the configuration gives" -->

- **A target is a parenthesis in the status cell that opens with the word
  `before`**, anywhere in the cell, in any case, with any spaces inside the
  parenthesis: `decided (before v0.6.0)`, `done: [refunds](spec/refunds.md)
  (Before  V1.2.0 )`. Its version is `v` and three numbers, each `0` or a
  number with no leading zero, as semver writes them, and nothing after.
  A malformed target is no target. The status is still the word the cell opens with, so every rule of
  ADR-0027 reads the row as it did.
- **`malformed-release-target`**, a warning: a parenthesis that opens with
  `before` and is not a target, `(before 0.7)`, `(before v0.7)`,
  `(before v1.0.0-rc.1)`, `(before the migration)`, or a second target in one
  cell, at the status cell, naming the text. The trigger is the word, not a
  guess at what a version looks like: everything after `(before` is a target
  or a finding, so no spelling reads as no target at all. It starts as a
  warning, as a new rule does.
- **Only the rows of a configured register.** Whether a row is open is the
  configuration's `closes` (ADR-0027), so a target in an unconfigured table,
  or under a heading, is read as before: text nothing reads. A closed row's
  target is kept and ignored; a malformed one is still reported, since the
  row can reopen.
- **`check --release X.Y.Z`** (or `vX.Y.Z`) is a release gate.
  **`unmet-release-target`**, an error, is every open row whose target is at
  or before that version, by semver, numbers compared as numbers:
  `v0.10.0` is after `v0.9.0`. An unknown status is open, as ADR-0027 counts
  it. Outside `--release` the rule never fires, so a decided row is never a
  failure on an ordinary run. `--rule unmet-release-target=warn` lowers it like
  any rule (amended 2026-12-19: a `--rule` typed for the run, and nothing in
  the configuration, below).
- **`--release` refuses what it cannot hold**, as a usage error, exit 2: a
  version that is not three numbers, a prerelease or build suffix, no
  `registers` in the configuration (a gate over nothing passes on nothing),
  and `--record-baseline` (a release's blockers are not a debt to record).
- **`"registers": { "untargeted": "major" }`**: an open row with no target
  blocks the next major release, a version `X.0.0` with `X` at least 1. Under
  `--release 1.0.0` each one is `unmet-release-target`; under `--release 0.6.0`
  or `1.1.0` none is. A 0.x release is never a major one, so an untargeted
  row never blocks it, whatever its minor. `"major"` is the only value; any
  other is a problem in the configuration. Without the key an untargeted row
  blocks nothing.
- **An ordinary `check` says what each release still waits on**, one info line
  per register and target, in version order, with the open rows' keys, and
  one for the untargeted rows where `untargeted` is set. It never fails:

  ```text
  i docs/review.md  before v0.6.0: 1 open - refund-limit
  i docs/review.md  untargeted: 1 open, blocking the next major - refund-reason
  ```

- **JSON** adds, under each of `registers`: `target` on an open row that has
  one, as `"0.6.0"`; and `targets`, each version with open rows as
  `{ "version": "0.6.0", "open": ["refund-limit"] }`, in version order,
  present on every configured register, empty where nothing is targeted;
  and `untargeted`, the keys of the open rows with no target, where
  `"untargeted"` is set. A `--release` run carries `release` at the top,
  as given without the `v`. Every field is new; none changes.

*Amended 2026-12-05.* **What a release waits on is decided by the release
run alone.** A review of the gate found two ways a release passed with its
intended version unread: a typo in a target is a warning, which a release
step that fails on errors lets through, and a warning a plain `check`
recorded in a baseline was forgiven in the release run too.

- **Under `check --release`, `malformed-release-target` is an error**,
  whatever `strict` or the configuration's `severities` say, and it blocks
  every release, whatever the row's status: the release a malformed target
  names cannot be read, so no release can be known to come before it. A
  `--rule malformed-release-target=...` typed for that run still sets it, as
  a `--rule` sets any rule. An ordinary `check` keeps it a warning.
- **A release run holds no baseline over `unmet-release-target` or
  `malformed-release-target`.** Both are reported whatever a `--baseline` or
  the configuration's `"baseline"` accepts. The entry a finding matches is
  still spent, so `--ratchet` does not call it stale: the defect is there,
  only not forgiven. Every other rule reads the baseline as before.
- **Position**: a target counts anywhere in the status cell, after a link or
  other text as well as straight after the status word.

*Amended 2026-12-19.* **The configuration cannot lower or drop a finding
that decides a release.** A consumer's review of its own release step found that
`"severities": { "unmet-release-target": "off" }` in `.spec-graph.json`, or
`warn` or `info`, made `check --release` exit 0 over a row the release
waited on: the amendment above forced only `malformed-release-target`, and
the configuration's `severities` are read before the command line. A step
that runs `check --release "$TAG"` on the tagged commit reads that commit's
configuration, so a change to one file turned the gate into a pass. Review
of that fix found a second rule by hand: a row given a key another row has
is left out of the graph, `duplicate-key` is the one word that says so, and
with it lowered the release passed with the row's register at 0 open. A list
of the rules the gate holds would miss the next one, so the rules are read
from a classification of every rule. Review of that found a log does the
same: `historyPatterns` exempted a register it named from all three, and
that the configuration could keep a register from being read at all.

- **Every rule says whether its finding decides a release.** A finding
  decides one where it is the one word that a row of a configured register
  is left out of what `registers[].open` counts, is held to another release
  than its status cell writes, or is a row the release waits on: lowered,
  it lets the release pass over a row nobody closed. `RELEASE_GATE` in
  `src/registers.ts` names every rule, the type checker refuses a rule it
  leaves out, and a test walks every rule id. The rules the gate holds are
  read from it, as of this amendment:
  - `unmet-release-target`, a row the release waits on;
  - `malformed-release-target`, a target that does not read, so its row is
    held to no release or to the first target that reads;
  - `duplicate-key`, the second row given a key, left out of the open rows.
- **Under `check --release`, each of them is an error** whatever `strict`
  or the configuration's `severities` say, and no baseline holds one there,
  as the amendment above held the first two. A `--rule <rule>=...` typed for
  that run still sets it: the command line is the release step's own, and a
  lowered gate there is written where the step is reviewed. An ordinary
  `check` is unchanged.
- **A log is exempt from none of them there.** ADR-0011 exempts a log from
  what it owes, and `historyPatterns` and `@spec-history`, which declare
  one, are the configuration's too. In a release run a finding that decides
  it is reported whatever its subject: a register declared a log, or a log
  that holds a key first, so that the row later given the key is left out.
  Every other finding of a log is exempt there as in any run.
- **`duplicate-key` is forced where it hides no row as well.** It also
  names a register's own file whose id another document holds first, and
  the file keeps its rows. The rule does not tell the two apart, so a
  release run fails there too, closed rather than open; the step that must
  pass such a file says `--rule duplicate-key=off`, which lowers it for
  rows as well. [ADR-0035](0035-a-release-is-an-account-of-its-registers.md)
  reverses this (2026-12-20): a row left out for its key is a table line
  the release counted as no row, so `duplicate-key` leaves the gate, and a
  register's own file whose id collides is `duplicate-id`'s.
- **The rest leave every row counted as its register writes it.** A row
  whose status no word names is open and held to its target
  (`unknown-register-status`); what a closed row lacks
  (`incomplete-register-row`) leaves it closed, as its status word says; a
  row left out for its key is `duplicate-key`'s and never `duplicate-id`'s,
  and a register's own file left out for its id keeps its rows.
- **What `closes` says is not second-guessed.** A configuration whose
  `statuses` make a word such as `open` close a row passes that row in a
  release run, as it does in an ordinary one. Which words close a row is the
  register's vocabulary, which only the configuration states (ADR-0027); a
  gate that refused a closing status by its spelling would be a guess at
  English, and would refuse a project whose closing word happens to read as
  open. A project that must hold its register's vocabulary fixed holds its
  configuration, as it holds any file its release depends on.
- **A register the run makes no document of is a finding (2026-12-19)**,
  `unread-register`: the configuration could keep a register from being
  read, by an `ignore` over it, `patterns` that leave it out,
  `@spec-ignore` on it or a `registers.files` pattern that matches no
  file, and so could the walk, which skips `build/` and `vendor/` by
  default. [ADR-0035](0035-a-release-is-an-account-of-its-registers.md)
  holds it now, as one leg of the account of what a release read.
- **A row the gate never read** (2026-12-20): a key cell that is only an
  anchor or a placeholder, a table after an unclosed `<!--`. ADR-0035
  answers a release from what was read against what was counted, rather
  than from which rules fired, and such a row is a table line counted as
  none, `uncounted-register-row`.

*Amended 2026-12-22.* **A row lists eight malformed targets, and one more
finding counts the rest.** Every malformed target was a finding of its own.
Each repeats the row's key, and quotes its target, which runs to the end of
the cell where nothing closes it, so what the findings said grew with the
square of the row. One row of 100 KB that opened 12,500 targets it never
closed ended every `check` of it with exit 2, `RangeError: Invalid string
length` and no report, on a plain run as on a release run, and one with a
key of 50,000 characters printed 228 MB.

- **The bound is on the findings and not on the quote.** A quote cut short
  leaves the key, which has no length of its own either: the second row
  above has targets of ten characters. Nine findings of a row bound both,
  and a row with up to eight malformed targets reads as it did.
- **The finding that counts the rest is one of them**: the same rule,
  severity, file and line, so whatever sets, lowers or forgives one does
  the same to it. Eight is what a finding's related places stop at too.
- **What counts findings counts nine of such a row**, however many
  malformed targets it holds. A run that failed on `--max-warnings` for
  that count can pass. A baseline recorded with nine forgives any later
  growth of the row, under `--ratchet` too, though not in a release run,
  where no baseline holds a malformed target.
- **The bound hides no release.** The target is the first one that reads,
  looked for to the end of the cell, and a row whose target stands after
  its eighth malformed one still blocks the release, with
  `malformed-release-target` turned off for the run as well.

### Rejected

- **A pattern in the configuration**, so that each project writes its own
  target syntax: a pattern the configuration gives becomes a `RegExp`, which
  ADR-0017 closed for `~=` and globs. One syntax also means a register reads
  the same to every tool and reader.
- **Untargeted rows blocking every release**: `decided` is a normal state, and
  a project that targets no row would have every release blocked.
- **Reading the release from `package.json` or a tag**: the gate's version is
  the one the release is about to get, which only the caller knows. CI passes
  its tag.
- **A list of the rules the configuration cannot lower** (2026-12-19):
  `duplicate-key` was found by hand after `unmet-release-target`, and a
  rule added later would be found the same way or not at all. A
  classification the type checker holds for every rule asks the question
  of each new one.

## Consequences

A repository with no target sees no change; a malformed one is a warning,
and an error only in a release run. A project gates a release with one
step, `spec-graph check --release "$TAG"`, and an ordinary run lists what each release still waits on. The exit codes of
an ordinary `check` do not change.
