# A slug name is no number

**Decided:** 2026-12-13 by Norman Hsu, in his answer to the seven questions of the round-31 design for slug-named records

## Context

dev-method 1.10.0 names a decision record `docs/records/YYYY-MM-DD-<slug>.md`,
writes a rule as a heading that is a slug, `## oauth2-login`, and cites
either as `[[slug]]`. spec-graph read a file's name for a number and nothing
else, and read seven things wrong:

- **D1.** `2026-11-11-x.md` was `ADR-2026` in `docs/decisions/`, and the bare
  2026 elsewhere: every dated record of one year was one document, and the
  graph kept the first.
- **D2.** A dated record titled `# Node 22 is the floor` was `NODE-22`.
- **D3.** `## oauth2-login` under a status line was the region `OAUTH-2`. A
  second rule heading beside it, `## oauth2-logout`, was dropped from the
  graph with a notice, and `--strict` exited 0.
- **D4.** `set-up-ci` and `setup-ci` fold to one key, and the index kept the
  last: an exact citation of the first reached the second.
- **D5.** A file left out for a duplicate id was a notice, and `--strict`
  exited 0.
- **D6.** A declared `id: node-22-floor` lost to the number its name read
  as. `auth-sessions.md` titled `# OAuth2 sessions` was `OAUTH-2`, which made
  `OAUTH` a family, and the prose `OAuth1` a broken reference.
- **D7.** `Superseded by 2026-12-01-cache-and-queue` was split at `-and-`,
  so it gave no edge and no finding.

spec-core 0.2.0 reads a record's name once, in its `records` module, for
every tool of the family
([spec-core's record](https://github.com/spec-family/spec-core/blob/main/docs/records/2026-12-13-one-grammar-for-record-names.md)).

## Options

- Patch each reader where it went wrong: a date check in `leadingToken`, a
  slug check in the region reader, a smarter split. Four readings of a name
  that drift from guard's, harness's and brief's, as they did before.
- Read a file's name through spec-core's `records`, and fix the lookup and
  the tail the names exposed: one reading of a name for the family, and two
  rules for what a name cannot settle alone.

## Decision

Norman accepted the design's answers with 「全部照建議 (Recommended)」, "all
as recommended". spec-graph reads a name through `records`:

- **A dated name is its own id**, with no number and no title read for one.
  A declared `id` still names it. A date the calendar has no day of,
  `2026-02-30-x`, is a parse problem, and the name is still its id (D1, D2).
- **A numbered name is read as before**, with one escape: a whole slug whose
  number is foreign, `docs/records/oauth2-login.md`, is named by its stem
  where its front matter or its directive declares the stem as its `id`,
  and its title is then not read for a number (D6). A number is foreign
  where it is none of the known families', ADR, RFC, KEP, PROPOSAL, DESIGN,
  PRD and SPEC, in any directory: Docusaurus writes
  `id: adr-0001-use-postgres` in `docs/adr/` and in `docs/architecture/`
  alike, and the number stands in both.
- **A slug name is its own id**, and its title is read for a number as
  before. With the stem declared as its `id`, a title's foreign number is
  not read; a known family's still is, so `docs/adr/use-postgres.md` or
  `docs/architecture/use-postgres.md` titled `# ADR-0007: Use Postgres`
  stays `ADR-0007`.
- **The escape is only where it is needed**: where the stem or the title,
  read without the declaration, would fire `slug-read-as-number`. Anywhere
  else an `id` that repeats the file's name is read as before, so
  `sprint-12.md` with `id: sprint-12` stays `SPRINT-12`, and `v1-2.md`
  with `id: v1-2` stays `V1-2`.
- **`slug-read-as-number`**, a warning and an error under `--strict`, names
  a whole-slug file that took a foreign number from its name or its title.
  Its hint offers `id: <stem>` if the name is a slug, which starts no
  family, and the number only if the file is that numbered record, which
  keeps it. The rule and the escape are one call, spec-core's
  `slugReadAsNumber`, which reads a title through `numberOfTitle` as the
  graph does, so they cannot drift apart.
- **The residue.** A slug that opens with a known family's prefix and a
  number, `adr-7-notes`, `rfc-2119-notes`, `kep-1-x`, `proposal-2-x`,
  `design-3-x`, `prd-4-x` or `spec-5-x`, is that family's number, warns
  nothing, and has no escape: an `id` that repeats it changes nothing. A
  numbered record of a family spec-core does not know, `pep-0008.md`,
  `prop-0001-x.md` or `dec-0002-y.md`, still warns, and `id:` with its
  number keeps it.
- **A heading that is a whole slug opens with no number**, as a title or as
  a region: `## oauth2-login` is no region, and `# adr-0007` over
  `sharding.md` names nothing (D3).
- **A citation finds the id it spells first**, then the one id that folds to
  its key, and where two or more fold to it, it is an `ambiguous-reference`
  naming them; aliases come after. Nothing is the last one indexed (D4).
- **`duplicate-id`**, a warning and an error under `--strict`, names each
  file or region left out for an id another has, beside the count the
  report keeps, and each kept id after the first that folds to a key another
  kept id has. A row a configured register leaves out for its key is
  `duplicate-key`'s, which names the register's fix (D5).
- **A status's successor is read links first.** A link is one target, its
  destination where that names a document and its label where it does not.
  The rest is split at `,`, `;`, `、`, `，`, `；` and a standalone `and`, never
  at `-and-`, with `` ` `` and `*` taken off anywhere and `_` only where it
  opens or closes a word. A target that is a record's name is a deliberate
  reference, and one that names nothing is a `broken-reference` (D7).
- **A rule's decision may name a heading**, `docs/rules/x.md#rule-slug`, and
  the docs test holds the heading to be there. The rules keep their ADRs
  until the records move, in round 32.

### Where each remaining numbered reader fails closed

| Reader | Its numbered reading | How it fails closed |
| --- | --- | --- |
| The file's name (`identify`) | `oauth2-login.md` as `OAUTH-2` | `slug-read-as-number` names it, and `id: oauth2-login` takes the number back |
| A title (spec-core's `numberOfTitle`) | `# OAuth2 sessions` over a slug name | a whole-slug title gives no number; any other foreign one is `slug-read-as-number` and the escape |
| A heading's region | `## oauth2-login` as `OAUTH-2` | a whole-slug heading is no region; a region left out is `duplicate-id` |
| Prose (`BARE_REF`) | `OAuth1`, and `the rules are in oauth2-login` read as `OAUTH-2` while a slug name has started the family: an edge to the wrong document | `slug-read-as-number` names the name that started the family, and the escape removes it. This closes only under `--strict` (T3): by default it is a warning beside a wrong edge. The positions property in `tests/record-names.test.ts` lists it as spec-core's vector does, the class `prose-slug-read-as-number` |
| The folded index (`normaliseRef`) | `setup-ci` reached by `set-up-ci` | exact-first lookup, `ambiguous-reference` and `duplicate-id` |

## Consequences

- A minor. Runs that passed, `--strict` runs above all, can fail after
  upgrading: a citation of a region or a title that named a number now
  names none, a dropped file is a finding, and a successor the tail now
  reads can be broken, live or unreciprocated. `CHANGELOG.md` lists each.
- `docs/rules/oauth2-login.md` with `id: oauth2-login` already written
  changes id without an edit, from `OAUTH-2` to `oauth2-login`. A part's
  name declared as itself, `id: sprint-12` in `sprint-12.md`, stays
  `SPRINT-12`: the name takes no foreign number, so there is nothing for
  the escape to take back.
- spec-core has no reader of a bare number, so `BARE_NUMBER` stays in
  `identity.ts` for a declared `7` and a cited `#0007`.
- `tests/record-names.test.ts` runs spec-core's conformance vector through
  `extractDocument` and `headingId`, and fails on a disagreement the vector
  does not list. spec-graph's listed stem exceptions are three of `title`,
  `docs/adr/use-postgres.md` and `docs/architecture/use-postgres.md`, whose
  titles keep `ADR-0007`, and `docs/records/auth-sessions.md`, `OAUTH-2` by
  its title without its `id`; and five of `declared-id`, `sprint-12`,
  `phase-1`, `week-3`, `v1-2` and `phase2-3`, whose declarations keep
  their numbers. It holds `slug-read-as-number` to the vector's `slugNumber`
  column on every row, with and without the stem declared. It runs P3 against
  spec-core's frozen copy of 0.29.0's reading of a name, and the positions
  property with the prose class above.

## Rules changed

None: spec-graph keeps no `docs/rules/`. The decision it amends is
[ADR-0004](../adr/0004-reference-resolution.md), with an amendment dated
2026-12-13 that links here.
