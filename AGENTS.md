# AGENTS.md

Working agreements for this repository. Short on purpose: the ADRs in
`docs/adr/` carry the reasoning, `CONTRIBUTING.md` carries the map, and
spec-core's rules on
[how a tool runs](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-runs.md),
[what it writes](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-output.md),
[documents and their status](https://github.com/spec-family/spec-core/blob/main/docs/rules/document-status.md) and
[names, documents and releases](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-releases.md)
are the contract every spec-* tool keeps.

## Invariants

These are not preferences. Breaking one is a decision that needs an ADR.

- **Zero runtime dependencies.** The Markdown scanner, front-matter reader, glob
  matcher, query parser and the regular-expression matcher behind `~=` are all
  written here, or in spec-core - the library the spec-* tools share, copied
  into `src/vendor/spec-core/` byte for byte and held to its hashes by
  `tests/vendor.test.ts`, never installed. Nothing under `src/vendor/` is edited
  here: change spec-core and copy it again. The Markdown scanner, the
  front-matter reader, the glob matcher and the regular-expression matcher are
  spec-core's. A documentation linter a security team has to audit is one that
  never gets installed.
- **Nothing in the pipeline may take longer than its input.** Every stage has a
  stated cost in the size of what it reads. `~=` and globs used to be the
  exceptions - calls into `RegExp`, which a plausible `~=` pattern makes
  exponential and a glob with a few stars makes take minutes over a long
  reference target - and [ADR-0017](docs/adr/0017-a-predicate-must-finish.md)
  is why neither is. Some expressions can still grow with the square of
  one very long line: ADR-0017, amended 2026-12-23, says on what.
- **Native ESM, TypeScript 7, Node >= 22.** No CommonJS, no transpile step
  beyond `tsc`, no bundler.
- **Strict types.** `strict`, plus `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noUnusedLocals`, `noUnusedParameters`.
- **Vitest 5** for tests, **Stryker** for mutation testing. Vitest is on 5
  since 2026-11-09, once Stryker 10.1's runner read its test names, spec-core
  had taken it by its ADR-0008, and the full sweep of the change read as
  main's. Vitest 5's cache keeps a failure from a narrowed run, so the mutation
  run's order keeps its own record of the file that failed last
  (`vitest.mutation.config.ts`). ADR-0007 (2026-11-09) has both and what the
  sweep measured.
- **LF line endings, no control characters.** Enforced by `tests/docs.test.ts`;
  a stray NUL makes a file read as binary to grep, diff and review tooling, and
  an escape a shell collapsed into its character renders as nothing at all.
- **I/O stays at the edges.** `glob.ts` walks, `runner.ts` reads, `config.ts`
  loads configuration, `cli.ts` looks up its own version, and `git.ts` reads
  the history of a ref, the one process a run starts
  ([ADR-0025](docs/adr/0025-commits-are-read-from-git.md)). Everything between -
  the scanner, extraction, resolution, the graph, the rules, the reporters - is
  a pure function of text. That is why tests can build pathological corpora in
  memory, and why `analyseSources()` exists as a first-class entry point rather
  than a testing seam.

## Verification

All of these pass before anything is called done.

```bash
npm run lint            # tsc --noEmit
npm test                # vitest
npm run build           # tsc -> dist/, which the selfcheck runs
npm run selfcheck       # spec-graph validates its own ADRs
```

`bin/spec-graph.js` is a shim over `dist/cli.js`, so the selfcheck, and any
run of the binary against a fixture, checks the last build: build first, or a
fix reads as if it had failed.

**Mutation testing runs only in GitHub Actions**, through the family's gate
(spec-core's
[rules for the mutation gate](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md);
ADR-0007, amended 2026-12-06). A pull request runs the mutants of the lines it
changes (the `mutation` job in `ci.yml`, which `all green` requires) and fails
on one that no test detects and no comment explains, and on a Timeout of
Stryker's clock.
A stop on time alone is no verdict yet: the shard reruns it alone, with
every limit four times wider (`MUTATION_LIMIT_FACTOR`, which
`vitest.mutation.config.ts` multiplies its bounds by), and the rerun's
result is the mutant's (spec-core's
[stops-on-time-are-rerun](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md#stops-on-time-are-rerun)).
Every mutant runs weekly and before each release
(`mutation.yml`) against `mutation-baseline.json`, and fails on one the record
does not hold. Do not run Stryker locally. For new or changed code, replay its
likely mutants by hand: write the mutation into the source, run the test files
that cover it, watch one fail, restore the source. An equivalent mutant gets
`` // mutation-equivalent next-line <Mutator> `<original>` -> `<replacement>`: <reason> ``
right above its line, one comment a mutant; `CONTRIBUTING.md` (Testing) has
the rest.

The score is reported, never a gate: there is no `break`. The coverage floors
in `vitest.config.ts` are regression guards, set below the last measurement.
They move **up** when the measurement moves further than the noise, and
**never** down to accommodate a regression. If a change lowers one, the fix is
the change, not the floor. Branches sits lowest on purpose; the remainder is
defensive fallbacks and platform paths of which only one can run per machine.

**The time is the work.** A static mutant runs the whole suite, so a slow test
costs its duration once for each of them. There are 1,417, most of them
vocabulary tables built at import. A test that analyses a corpus in a
`describe` body or at module scope turns everything that corpus reaches static
too - analyse inside the test (ADR-0007). Check the headroom before adding one.
A mutant a test catches only by being slow is a reason to strengthen tests,
never to move the floor.

**Read a per-file mutation drop as a question, not an answer.** The old sweeps
counted every Timeout a detection, which is timing-sensitive, and `perTest`
coverage mis-attributes async filesystem tests - `runner.ts` has reported ten
points below its real figure for both reasons. The gate counts a Timeout only
where Stryker's hit counter ended a mutant that looped, and fails one of the
clock. Confirm a drop by mutating the line by hand. See
`docs/adr/0007-mutation-testing.md`.

Run a tool through `npm run <script>` or `npx --no-install <tool>`, as above,
never a bare `npx <name>`: before `npm ci` that fetches whatever the registry
has under the name. `.npmrc` has npm stop there instead, and
`tests/npm.test.ts` holds both. One of the family's own tools takes its
package's full name (spec-core's
[full-package-names](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-releases.md#full-package-names)).

Every job names the image it runs on, never a `-latest` label, which GitHub
moves: the suite's matrix runs Ubuntu 24.04 and 26.04, and coverage, the
mutation runs and the release stay on `ubuntu-24.04`, where their numbers were
measured. `tests/runner-images.test.ts` fails a label that names no image
and a gate that leaves its own. spec-core's
[runner-images-named](https://github.com/spec-family/spec-core/blob/main/docs/rules/tests-and-toolchain.md#runner-images-named)
has the labels, and
[image-moves-on-purpose](https://github.com/spec-family/spec-core/blob/main/docs/rules/tests-and-toolchain.md#image-moves-on-purpose)
the steps that move one in the matrix.

## Design rules

**Read the ADRs before changing behaviour.** They are numbered, short, and
`npm run selfcheck` keeps them honest. The three that govern most decisions:

- [ADR-0006](docs/adr/0006-false-positives-cost-more.md) - **false positives
  cost more than misses.** When the evidence is ambiguous, stay quiet. A tool
  that cries wolf gets switched off in an afternoon and then catches nothing.
- [ADR-0004](docs/adr/0004-reference-resolution.md) - reference resolution is
  deliberately asymmetric.
- [ADR-0005](docs/adr/0005-rules-are-queries.md) - the rules and the query
  language share one engine.

**Prefer a table entry to a code change.** Supporting a new status word,
relation phrase, marker or family directory should be one line in a vocabulary
table. If it needs a rule change, that is a signal the design is wrong. The
tables are listed in `CONTRIBUTING.md`.

**A finding must name the place a human can fix.** For a supersession the
superseded document never acknowledged, that is the superseded document, not the
one that made the claim. Findings carry a hint that is a concrete next action -
where a flag would fix it, the hint names the flag.

**One defect is one finding.** Where two rules match the same edge, one claims
it and the other skips. See the hand-off between `ghost-handover` and
`stale-premise` in `src/rules.ts`.

## Testing

New behaviour needs a test that fails without it. New heuristics need a test for
the case that must **not** match - those are the ones that matter.

Assert decisions, not shapes. Where a mutant would be genuinely equivalent - a
pre-sized array, a worker count that changes throughput and not output - write
no test and leave a comment saying why. Padding the mutation score with
assertions that restate the implementation is worse than a lower number.

Read the survivor list, not just the score. It is the more useful output:
`survivors.txt` in the `mutation-report` artifact of a mutation run.

**Nothing a mutant could change stands under an `as`.** Stryker passes over the
whole of a cast, so no test is held to what is written there. Hoist the value
and cast the name, write `!` for an index read, `satisfies` for a tuple or a
table. `tests/mutation-unmeasured.test.ts` and the full run's `unmeasured`
job fail on a site left under one (`scripts/mutation-unmeasured.mjs`;
ADR-0007, 2026-10-12).

**A file is left out of the mutation runs for declaring no value, and for
nothing else.** `src/types.ts` was left out as holding types alone while it declared
six values, 65 mutants no sweep had made. Only `src/index.ts`, which
re-exports, and the copy of spec-core are left out, and
`tests/mutation-unmeasured.test.ts` fails a file left out that declares a
value (ADR-0007, 2026-10-14).

**A module that does not load fails no test.** A table a mutant breaks while
its module loads takes every test file that imports the module at its top
with it, and a mutation run counts failed tests, not files that did not load:
where no test fails, Stryker reports the mutant as an error, and the gate fails
on it. `tests/loading.test.ts` imports each module inside a test, where the
failure is that test's, and a new module goes on its list (ADR-0007, 2026-10-12;
spec-core's
[load-failure-gets-a-test](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md#load-failure-gets-a-test)).

**A test that writes to disk writes to a path named for its process**, and never
changes a shared fixture. Stryker runs the same test file in several workers at
once, in one sandbox, and a fixed path is one they write and delete under each
other - about 300 mutants in the 2026-09-14 sweep were killed that way, by no
assertion (ADR-0007). `tests/fixtures/.tmp/<name>-${process.pid}` is the
pattern.

Mutation testing measures what the tests assert. It cannot find a case nobody
thought of, so **probe new parsing code against a corpus written to break it**
before trusting the score, and where the thing being written already exists
somewhere else, compare against it rather than against your own beliefs
(`CONTRIBUTING.md`, Testing, has the cases that found what the suite did not).
Write the fixture, run the binary, read the edges.

## Prose

Comments explain *why*, never *what*. If a comment restates the line below it,
delete one of them. No exclamation marks, no hedging, no apologising for the
code. The same goes for diagnostic messages and commit bodies.
