// @ts-check
/**
 * Mutation testing configuration.
 *
 * Coverage says a line ran. Mutation testing says an assertion actually pins
 * its behaviour down. That distinction matters more here than in most projects,
 * because spec-graph is built out of heuristics - a marker vocabulary, a verb
 * classifier, a resolution policy with deliberate asymmetries - and a heuristic
 * with a test that merely executes it is a heuristic nobody can safely change.
 *
 * The interesting mutants are the boundary ones: flipping `openness !== closed`
 * to `===`, dropping a phrase from the delegation vocabulary, inverting the
 * opportunistic-reference guard. Each of those is a real behaviour change that
 * a passing suite should never tolerate.
 *
 * @type {import('@stryker-mutator/api/core').PartialStrykerOptions}
 */
export default {
  packageManager: 'npm',
  testRunner: 'vitest',

  // `related` is on by default, and limits the initial test run to test files
  // that import a mutated file. The family's workflow hands each run of Stryker
  // a few ranges of a few files (a pull request's changed lines, or one
  // shard's share of every mutant), and then which tests ran would depend on
  // which files a run holds: a test that reaches a file other than through an
  // import would drop out of one run and not out of another. Off, every run
  // starts from every test, and perTest coverage still narrows each mutant to
  // the tests that reach it. vitest.mutation.config.ts says which files the
  // mutation suite leaves out, and why a mutant's quickest test files run
  // first.
  vitest: { configFile: 'vitest.mutation.config.ts', related: false },

  // perTest is what makes this practical: only the handful of tests that
  // actually touched a mutated line get re-run for it.
  coverageAnalysis: 'perTest',

  // index.ts re-exports the rest and declares nothing of its own. A file is
  // left out for that and for nothing else: types.ts was left out here as
  // holding types alone while it declared six values, 65 mutants no sweep
  // made (ADR-0007, 2026-10-14), and tests/mutation-unmeasured.test.ts now
  // fails a file left out that declares one.
  // src/vendor/ is spec-core's code, copied here and checked by hash; its
  // mutants are spec-core's sweep to kill, and counting them here would pad or
  // dilute a score for code this repository does not own (spec-core ADR-0001).
  mutate: ['src/**/*.ts', '!src/index.ts', '!src/vendor/**'],

  // Stryker's sandbox rewrites relative paths in a tsconfig that reaches
  // outside the project. Ours does not, and the rewriter calls
  // ts.parseConfigFileTextToJson, which TypeScript 7's native port no longer
  // exposes. Pointing it at a file that does not exist makes that step a no-op.
  tsconfigFile: 'tsconfig.stryker-noop.json',

  // Stryker prepends "// @ts-nocheck" to every file it copies, because a mutant
  // can easily produce a type error. Its default glob covers tests/ as well,
  // which would rewrite the fixture documents and shift every line number the
  // suite asserts on. Only the mutated sources need it - and a vendored file
  // must not get it, or it no longer has the hash tests/vendor.test.ts checks,
  // and that one test would kill every mutant in the run.
  disableTypeChecks: 'src/{*.ts,!(vendor)/**/*.ts}',

  reporters: ['html', 'clear-text', 'progress'],
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  clearTextReporter: { allowColor: false, maxTestsToLog: 0 },

  // A mutant that hangs is a real detection when Stryker's hit counter ends
  // it, and not when this clock does (spec-core's ADR-0010): a loop that no
  // longer ends, such as a mutated regex gone to catastrophic backtracking,
  // runs until the hit limit, a count that is the same on any runner. Every
  // other Timeout is this clock's, `timeoutFactor` (1.5) times the covering
  // tests' own time plus this, and fails the gate. So it sits above the
  // mutation suite's own bound on a test and a hook, 30 seconds in
  // vitest.mutation.config.ts: a mutant that leaves a test waiting on what
  // never comes fails that test, a kill, before the clock ends the mutant.
  // The whole suite runs in about a second, and the slowest file,
  // tests/cli.test.ts, in under two, so a healthy mutant never comes near it;
  // a hung one costs its worker the 40 seconds. Under the old sweeps it was
  // 15 seconds, under the test bound, and the first run here logged 185
  // timeouts at 60 seconds apiece (ADR-0007). tests/mutation-order.test.ts
  // holds the two bounds in that order.
  timeoutMS: 40000,
  // No concurrency here: the family's workflow runs four mutants at once, one
  // to each of the hosted runner's four cores (`--concurrency 4`), and any
  // other run is left to Stryker, which sizes it to the host.
  // The score is reported and never a gate: a pull request fails on a mutant
  // of a line it changed that is undetected and unexplained, and the weekly
  // run on one new against mutation-baseline.json (spec-core's ADR-0010;
  // ADR-0007, amended 2026-12-06). The family's plan refuses a `break`.
  thresholds: { high: 97, low: 93, break: null },
};
