# Contributing

Thanks for looking. This file is short because the code is meant to explain
itself; what follows is the map that is hard to recover by reading.

A vulnerability is reported privately, never in an issue or a pull request:
see [SECURITY.md](SECURITY.md).

## Getting started

```bash
npm ci
npm test          # vitest, the whole suite, in seconds
npm run lint      # tsc --noEmit, strict
npm run build     # emits dist/
npm run selfcheck # spec-graph checks its own ADRs
```

Node 22+. There are no runtime dependencies and there is no build step for the
tests — Vitest reads `src/` directly.

npm 10, 11 and 12 install the same tree from the lockfile and run the same
suite. `npm ci` leaves the lockfile as it is under each of them; npm 10's
`npm install` writes it back without the `libc` fields npm 11 and 12 keep, so
a change to the lockfile is made with npm 11 or later.

## The pipeline

Every module below is a pure function of its input except `runner.ts`, `glob.ts`,
`config.ts` and `cli.ts`, which are the only ones that touch the filesystem —
and a test in `tests/docs.test.ts` holds that list to exactly four. That is deliberate: it is why the
test suite can build pathological corpora in memory, and why a monorepo tool can
feed spec-graph documents that never existed on disk.

```text
files ─▶ markdown.ts ─▶ extract.ts ─▶ resolve.ts ─▶ graph.ts ─▶ rules.ts ─▶ report.ts
         scan            per document   whole corpus  index      diagnose    render
```

| Module | Responsibility |
| --- | --- |
| `source.ts` | Offset ↔ line/column, on spec-core's line table. Everything user-visible carries a `SourceRef`. |
| `markdown.ts` | What spec-graph reads out of spec-core's scan: which links are references, which anchors a heading answers to, which lines are Markdown. |
| `html-blocks.ts` | CommonMark's HTML blocks and its grammar of a tag, which the rendered anchor mode reads raw HTML by (ADR-0034). |
| `yaml.ts` | Front matter as spec-graph reads it from spec-core's reader: keys in lower case, a value a string or a list, and why a value was not read. |
| `directives.ts` | `<!-- @spec-* -->` annotations, the override escape hatch. |
| `commands.ts` | The commands an orientation document names, and the names a `package.json`, Makefile or justfile declares. |
| `lifecycle.ts` | Status vocabulary → four-phase lattice. |
| `identity.ts` | Document ids and the aliases that resolve to them. |
| `state.ts` | Item state, resolved from competing signals. |
| `extract.ts` | Document → nodes, items and unresolved references. |
| `resolve.ts` | References → edges, or reportable foreign-key failures. |
| `graph.ts` | Indexed, immutable graph. Adjacency, reachability, Tarjan. |
| `select.ts` | The selector language: parser and execution engine. |
| `rules.ts` | The diagnostics. Two of them are selector queries. |
| `project-rules.ts` | Selectors a repository declared, compiled and checked. |
| `report.ts` | Terminal, JSON, SARIF, GitLab Code Quality, Markdown, Graphviz and Mermaid output. |
| `diff.ts` | Two JSON exports compared, naming only the changes it can tell apart. |
| `glob.ts` / `paths.ts` | Pattern lists, the walk and reference-target matching; POSIX path arithmetic. |
| `runner.ts` / `cli.ts` | Orchestration and the command line. |
| `vendor/spec-core/` | spec-core's modules, copied byte for byte: the Markdown scanner and front-matter reader, the line table, the glob dialect, the matcher behind `~=`, and the reading of a record's name. Never edited here: see below. |

## Where changes usually go

**Supporting a new status word, relation phrase or marker** is a table entry, not
a code change. That is the whole point of the design:

- a status word → `VOCABULARY` in `lifecycle.ts`, in English (ADR-0002)
- a heading or a table key a status is read under → `STATUS_HEADINGS` in
  `lifecycle.ts`, `STATUS_TABLE_KEYS` in `extract.ts`
- a relation phrase (`"deferred to"`) → `VERB_RULES` in `extract.ts`
- a front-matter relation key → `RELATION_KEYS` in `extract.ts`
- a resolution marker (`"**Moot**"`) → `MARKERS` in `state.ts`
- a heading that holds obligations → `OBLIGATION_SECTIONS` in `extract.ts`
- a specification family directory → `FAMILY_DIRECTORIES` in spec-core's
  `records`, changed there and copied again (see below)
- a front-matter key a register's regions must *not* inherit → `UNINHERITED` in
  `extract.ts` ([ADR-0009](docs/adr/0009-a-specification-is-a-region.md))

Most of those tables are listed word for word in the reference, under
`docs/reference/`, and the tests read the words from there: a word added to a
table goes on its page as well, or the suite fails.

If a change needs to touch a rule, ask whether it belongs in a table instead.

**A new diagnostic** goes in `rules.ts`. Write it as a selector query if it is
one; several are, and they are the proof the query language is worth exposing.
If it is not expressible as a path query — dangling references never became
edges, and a cycle is not a fixed-length path — implement it directly and say so.

Before writing one, ask whether it belongs to *this* repository rather than to
every repository. A convention one team holds is a `rules` entry in their own
`.spec-graph.json` — a selector, a message and a severity, with no code involved
([ADR-0016](docs/adr/0016-a-query-needs-a-sentence.md)). A built-in has to earn
its place by being true of corpora nobody here has seen.

## The bar for a change

The engineering constraint that shapes this codebase is not correctness in the
abstract; it is **false positives cost more than misses**. A tool that cries wolf
gets switched off in an afternoon and then catches nothing at all. So:

- An inference that cannot be justified is not made. An unrecognised status is
  `unknown`, not a guess.
- A finding must name the place a human can go and fix it. For a supersession the
  superseded document never acknowledged, that is the superseded document — not
  the one that made the claim.
- Two findings for one defect is a bug. See the hand-off between
  `ghost-handover` and `stale-premise` in `rules.ts`.

New behaviour needs a test that would fail without it. New heuristics need a test
for the case that must *not* match — those are the ones that matter.

## Testing

```bash
npm run test:coverage   # thresholds are floors, not targets
npm run test:mutation   # stryker over every mutant, in one process: hours
```

Mutation testing matters here more than coverage does. This codebase is built out
of vocabularies and boundary conditions, and either can be weakened by an
ordinary-looking refactor without a single test going red. If you are adding a
heuristic, check that a mutant of it dies.

The gate is the family's (spec-core's
[rules for the mutation gate](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md);
ADR-0007, amended 2026-12-06). A pull request runs the mutants of the lines it
adds or changes, from its merge base, through the `mutation` job in `ci.yml`,
which `all green` requires. It fails on a mutant no test detects and no comment
explains, and on a Timeout of Stryker's clock; a Timeout of Stryker's hit
counter, a mutant that looped, is caught. So a pull request kills each such
mutant, or explains it beside its line with
`` // mutation-equivalent next-line <Mutator> `<original>` -> `<replacement>`: <reason> ``,
one comment a mutant. Such a mutant still runs, and a test that kills it, or
a Timeout of either kind, fails the run, so the comment cannot outlive the code
it describes. `// Stryker disable next-line <Mutator>: <reason>`, naming one
mutator, is for a mutant that cannot run, and nothing here has one. The job's
summary and its `mutation-report` artifact list every mutant it ran;
`survivors.txt` there is the list to read.

<!-- @spec-path external="baseline.next.json" reason="a file of a full run's mutation-report artifact" -->
Every mutant runs weekly, Monday 04:00 UTC, and before each release, from
`mutation.yml`, set beside `mutation-baseline.json`: the undetected mutants
known, by file, mutator, text and replacement, never by line. One not in it
turns the run red, which blocks no pull request; the report's
`baseline.next.json` is the record that run makes, for a pull request that
kills, explains or records each new one. The release packs nothing until its
own full run passes.

The scripts are spec-core's `mutation` module, copied to
`scripts/vendor/spec-core/` with a record of their own
(`scripts/vendor/spec-core/VENDOR.json`), and spec-core's
workflow is called at the commit they came from: `tests/mutation-gate.test.ts`
holds the two together, and Dependabot leaves that pin to a re-vendor. A
mutant's test files run the quickest first, after the file that failed last
(`vitest.mutation.config.ts`), and the mutation suite's bound on a test, 30
seconds, sits under Stryker's clock, `timeoutMS` 40000 over the covering tests'
own time, so a test left waiting fails, a kill, before the clock calls the
mutant a Timeout (`tests/mutation-order.test.ts` holds the order of the two).

<!-- @spec-path external="scripts/vendor.mjs" -->
`src/vendor/spec-core/` is the family's shared library, copied in by spec-core's
`scripts/vendor.mjs` and held to the SHA-256 of every file by
`tests/vendor.test.ts`. A change to it is made in spec-core and copied again,
never made here. spec-core's `LICENSE` is copied beside it, and `package.json`
ships it with the compiled copies. It is left out of the mutation runs and of
coverage: its mutants are killed by spec-core's own suite (its
[copies-are-measured-here](https://github.com/spec-family/spec-core/blob/main/docs/rules/shared-core.md#copies-are-measured-here)),
and counting them here would move this repository's score with code it does not
own.

Until 2026-12-06 CI ran the whole sweep in four shards of whole files, on
every push to main and incrementally on every pull request, and gated the
merged score with a `break` (ADR-0019). spec-core's workflow now deals the
mutants to as many shards as Stryker's own estimate of their time needs, and
the score is reported, never a gate. A shard's time follows its runner: the
same shard of the old sweep took 12 and 17 minutes on runners whose initial
runs took 15 and 20 seconds.

The old sweep's figures since the passes over the survivors, on the hosted
runner: 97.37% over 12,202 mutants on
ce4a666 (run 43471061378), 97.27% over 11,535 on 842c980 (run 43063987315),
97.25% over 11,408 on eeecb9a (run 42573064794), 97.24% over 11,408 on 2bc14b6
(run 42492974252), 97.06% over 10,757 on cb0f463 (run 42423287185), 97.05%
over 10,712 on a5f9db3 (run 42412517451), 96.95% over 10,462 on b5d0bfb (run
42399032585), as over 10,460 on ec488cb (run 42395078442), 96.59% over 9,149
on ded84ce (run 40317444875), 96.51% over 8,861 once nothing a mutator reads
stood under an `as` (run 38158750946; ADR-0007, 2026-10-12), 96.50% over 8,841
on ec232ac before that, and 96.28% on d5f9abd after two passes over the
survivors of every module killed 1,492 of them and found thirteen defects
(ADR-0007). Its `break` moved from 70 to 90 and then 93 with those passes.
Before them, 73.41% governed, measured once the tests stopped racing each
other on disk. Every earlier hosted figure, 76.83% at 0.5.0 among them,
carried about three points of false kills from those races (ADR-0007), and so
did the local 80.54%. The racing rebuilds of one source spread over 0.44
points; two race-free sweeps read 73.41 and 73.39.

The noise is wider than it looks. `perTest` attribution moves with worker
count, with how many files are mutated, and with the platform, by up to
sixteen points on a single file, and two runs of *identical source* on one
machine moved nine untouched files by more than a point each, in both
directions. An incremental run of the old sweep, against a full rebuild of
the same commit, read 3.18 points high at 0.3.0, 1.29 low at 0.4.0 and 0.40
low at 0.5.0. Its cost varied as much: 110 minutes when a broad change left
nothing to reuse, 64 when half the corpus was reused.

The old sweeps counted every Timeout a detection. The gate counts one only
where Stryker's hit counter ended a mutant that looped, a count that is the
same on any runner, and fails one of the clock, which a slower runner can
give a survivor. 259 mutants were detected by timeout on 58a5389,
and 67 to 70 since the scans stepped past an empty match (ADR-0007,
2026-10-01): 186 of those 259 were an emptied phrase or table that never
ended, and now fail an assertion. Losing every timeout left would take 96.59
to 95.87, where it took 96.32 to 93.23. The 283 of 8f5e6e8 were replayed by
hand (ADR-0007, 2026-09-30): two are killed by an assertion, and 281 never
ended, so no runner, however fast, turns one into a survivor.

One runner took 166 to 171 minutes for the sweep. Running a mutant's quickest
test files first (`vitest.mutation.config.ts`) took a seventh off it, all of
it from the mutants that are not static (ADR-0007, 2026-10-11). The old
sweep's four shards of whole files took 10 to 13 minutes each on a runner
that takes 17 seconds for the initial run, and 9 to 15 as the runners went.

Stryker makes no mutant of anything under a TypeScript `as`, so nothing a test
should hold may stand under one: not the `i - 1` of `lines[i - 1] as string`,
not the entries of a table written `{ ... } as const`. Hoist the value to a
constant and cast the name, write `!` where the cast only drops `undefined`
from an index read, and `satisfies` where a tuple or a table has a type to be
held to. `node scripts/mutation-unmeasured.mjs --sources` counts what is left;
`tests/mutation-unmeasured.test.ts` fails on any, and so does the full run's
`unmeasured` job, which counts in the report the shards merged into (ADR-0007,
2026-10-12).

A file under `src/` is mutated unless it declares no value: `src/index.ts`,
which re-exports the rest, and the copy of spec-core, whose mutants are
spec-core's. A file of types that comes to hold a constant or a function is
mutated from then on, and `tests/mutation-unmeasured.test.ts` fails one that
`mutate` in `stryker.config.mjs` leaves out (ADR-0007, 2026-10-14).

A mutation run counts a failed test, not a test file that failed to load. A table a
mutant breaks while its module loads takes with it every file that imports the
module at its top, and where nothing else fails, Stryker reports the mutant as
an error, and the gate fails on it (spec-core's
[load-failure-gets-a-test](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md#load-failure-gets-a-test)).
`tests/loading.test.ts` imports each module of `src/` inside a test, so that
failure is a test's; a new module goes on its list, which the file holds to the
directory (ADR-0007, 2026-10-12).

**Where an oracle exists, use it.** The matcher behind `~=` replaces a built-in
engine, so its tests - in spec-core now, beside it - do not assert what its
author believed about regular expressions — they run both engines over the same
patterns and subjects and compare. That is
what caught a clause of the language specification being read backwards, and it
is the pattern to copy for anything else that re-implements something standard.
`glob.ts` holds the glob dialect it adopted to the one it replaced the same way:
every difference between the two readings must be one ADR-0022 names.

Where no oracle exists, a corpus written to break new parsing code, run
through the binary, finds what the suite does not. Three bugs in the register
work were found that way and none of them by the suite: a link column read the
label instead of the destination, a path lost its underscores to emphasis
stripping, and one `/g` regex shared between a scan and a helper called from
inside that scan reset its own cursor and exhausted the heap.

## Releasing

Versions are published by CI from a tag, never from a workstation
([ADR-0021](docs/adr/0021-releases-are-published-by-ci.md)).

1. On a branch, set the version and give it notes:
   `npm version <x.y.z> --no-git-tag-version`, then move the changelog's
   `## Unreleased` entries under `## <x.y.z>`. The unit suite fails until
   `CHANGELOG.md` describes the version `package.json` names.
2. Merge to main.
3. Tag the merge commit and push the tag:

   ```bash
   git tag -a v<x.y.z> -m "spec-graph <x.y.z>"
   git push origin v<x.y.z>
   ```

The release workflow waits for main's CI of that commit, the run of the push
that brought it to main, and runs every mutant of it against
`mutation-baseline.json` (`mutation.yml`). Where main's run failed on a runner
or was cancelled, re-run it (Actions, the run, Re-run jobs), then re-run the
release's `ci` job. A tag pushed before main's run of its commit is listed
waits ten minutes for it. Once both have passed it packs, stages the version on npm
with provenance, and creates the GitHub release with
the changelog section as its notes. Then a maintainer releases it with a second
factor: `npm stage list @spec-family/spec-graph`, `npm stage view <id>`,
`npm stage approve <id>`. A prerelease (`0.9.0-rc.1`) goes out under the
`next` dist-tag and never becomes `latest`. To try the workflow without
publishing, run it by hand from main (Actions, Release, Run workflow): it does
everything but the signing, the upload and the GitHub release. That rehearsal
can try another npm than the one the release pins, without moving the pin:
name one exact version in its `npm_version` input, as in
`gh workflow run release.yml --ref main -f npm_version=12.2.0`. A tag stages
with the pin whatever was rehearsed, and ADR-0021 says what a rehearsal does
and does not show.

Nobody runs `npm publish`. npmjs.com accepts a staged version from this
repository's `release.yml`, running in the `npm` environment, and releases it
only on the word of a person holding a second factor.

## Style

Match the surrounding code. Comments explain *why*, never *what* — if a comment
restates the line below it, delete one of them. Prose in comments and messages is
plain: no exclamation marks, no hedging, no apologising for the code.

## Licence

By contributing you agree that your contributions are licensed under the MIT
licence that covers the project.
