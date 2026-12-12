/**
 * The order a mutation run runs a mutant's test files in
 * (vitest.mutation.config.ts; ADR-0007, 2026-10-11 and 2026-11-09): a file
 * that failed when the worker last ran it first, then the quickest.
 *
 * The order is the mutation suite's and no mutant is under it. This file
 * reaches nothing under src/, so it cannot kill one, and it loads vitest's
 * node side to set the order beside vitest's own: it is left out of the
 * mutation suite, where every static mutant would run it. What a mutation
 * run reports is held here too, as vitest resolves it from the same file, and
 * so is the bound on a test under Stryker's clock.
 *
 * Until 2026-12-06 these tests stood beside those of the script that split
 * and merged the sweep's shards, in tests/mutation-shards.test.ts; the
 * family's gate replaced the script (spec-core's ADR-0010).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BaseSequencer, type TestModule, type TestModuleState, type TestSpecification, type Vitest } from 'vitest/node';

import unitSuite from '../vitest.config.js';
import mutationSuite, { lastRun, QuickestFirst, readRecord, RECORD_FILE, recordFile, writeRecord } from '../vitest.mutation.config.js';

// The Stryker configuration, by a URL: the compiler is handed no JavaScript,
// and would find no types for the file by its name.
const { default: stryker } = (await import(pathToFileURL(path.join(import.meta.dirname, '..', 'stryker.config.mjs')).href)) as { default: { timeoutMS?: number } };

describe("the order a mutant's test files run in", () => {
  // What a worker's cache holds for each file after it last ran it, and the
  // files as vitest finds them, at the size each has on the disk, which
  // vitest 5 reads where a file has no time: the times are CI's for these
  // four, and the sizes the files' own.
  type Timed = Record<string, { duration: number; failed: boolean }>;
  const TIMED: Timed = {
    'tests/cli.test.ts': { duration: 1_605, failed: false },
    'tests/glob.test.ts': { duration: 801, failed: false },
    'tests/extract-vocabulary.test.ts': { duration: 118, failed: false },
    'tests/paths-posix.test.ts': { duration: 7, failed: false },
  };
  const SIZES: Record<string, number> = {
    'tests/cli.test.ts': 86_196,
    'tests/glob.test.ts': 44_984,
    'tests/markdown.test.ts': 43_865,
    'tests/extract-vocabulary.test.ts': 9_697,
    'tests/vendor.test.ts': 3_494,
    'tests/paths-posix.test.ts': 1_610,
  };
  const FOUND = Object.keys(SIZES);

  // Files of those sizes, where both sequencers look for them, under a name
  // of this process's own, in a folder of each test's own: the record is the
  // module's, and a file it has not seen is one no worker has run.
  let work = '';
  beforeEach(() => {
    work = mkdtempSync(path.join(tmpdir(), `spec-graph-sequencer-${process.pid}-`)).split(path.sep).join('/');
    for (const [file, size] of Object.entries(SIZES)) {
      mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
      writeFileSync(path.join(work, file), 'x'.repeat(size));
    }
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  // The order's own record, told of a file's end as vitest tells a reporter.
  const ended = (file: string, state: TestModuleState) => {
    lastRun.onTestModuleEnd({ moduleId: `${work}/${file}`, state: () => state } as unknown as TestModule);
  };
  // A run of every file the worker has timed, in which those named failed and
  // the rest passed.
  const ran = (failed: readonly string[]) => {
    for (const file of Object.keys(TIMED)) ended(file, failed.includes(file) ? 'failed' : 'passed');
  };

  const worker = (timed: Timed, found = FOUND) => {
    const asked: string[] = [];
    const ctx = {
      config: { root: work },
      cache: {
        getTestSpecificationResult: (file: TestSpecification) => {
          const key = file.moduleId.slice(work.length + 1);
          asked.push(key);
          return timed[key];
        },
      },
    } as unknown as Vitest;
    const files = found.map(
      (file) =>
        ({
          moduleId: `${work}/${file}`,
          project: { name: '', config: { isolate: true, sequence: { groupOrder: 0 } } },
        }) as unknown as TestSpecification,
    );
    return { ctx, files, asked };
  };
  const names = (files: TestSpecification[]) => files.map((file) => file.moduleId.slice(`${work}/tests/`.length).replace('.test.ts', ''));
  // The mutation run's order, of the files as found and as found backwards: an order
  // that only kept what it was given would pass one of the two.
  const ours = async (timed: Timed) => {
    const { ctx, files } = worker(timed);
    const order = names(await new QuickestFirst(ctx).sort(files));
    expect(names(await new QuickestFirst(ctx).sort([...files].reverse()))).toEqual(order);
    return order;
  };

  it('runs the quickest file first, and a file the worker has not timed after those it has, the smaller first', async () => {
    expect(await ours(TIMED)).toEqual(['paths-posix', 'extract-vocabulary', 'glob', 'cli', 'vendor', 'markdown']);
  });

  it('runs a file that failed when the worker last ran it before any that passed, however long it takes, and of two that failed the quicker', async () => {
    ran(['tests/cli.test.ts']);
    expect(await ours(TIMED)).toEqual(['cli', 'paths-posix', 'extract-vocabulary', 'glob', 'vendor', 'markdown']);
    // A run of one file, which fails; the other has not run since it failed.
    ended('tests/extract-vocabulary.test.ts', 'failed');
    expect(await ours(TIMED)).toEqual(['extract-vocabulary', 'cli', 'paths-posix', 'glob', 'vendor', 'markdown']);
  });

  it("takes no failure from vitest's cache, which keeps one from a narrowed run until a run of the whole file passes", async () => {
    // Every file passed when the worker last ran it, and the cache still has
    // the longest failed.
    ran([]);
    const kept = { ...TIMED, 'tests/cli.test.ts': { duration: 1_605, failed: true } };
    expect(await ours(kept)).toEqual(['paths-posix', 'extract-vocabulary', 'glob', 'cli', 'vendor', 'markdown']);
  });

  it("keeps a file's verdict through a run that skips it or does not reach it, until a run runs it", async () => {
    ran(['tests/extract-vocabulary.test.ts']);
    for (const state of ['skipped', 'pending', 'queued'] as const) ended('tests/extract-vocabulary.test.ts', state);
    ended('tests/paths-posix.test.ts', 'passed');
    expect(await ours(TIMED)).toEqual(['extract-vocabulary', 'paths-posix', 'glob', 'cli', 'vendor', 'markdown']);
    ended('tests/extract-vocabulary.test.ts', 'passed');
    expect(await ours(TIMED)).toEqual(['paths-posix', 'extract-vocabulary', 'glob', 'cli', 'vendor', 'markdown']);
  });

  it('differs from the order vitest would give in that alone, and asks the cache what vitest asks it', async () => {
    const failed = { ...TIMED, 'tests/extract-vocabulary.test.ts': { duration: 118, failed: true } };
    const timed = Object.keys(TIMED);
    ran(['tests/extract-vocabulary.test.ts']);

    // Vitest's own: the failed file, then the longest.
    const theirs = worker(failed, timed);
    expect(names(await new BaseSequencer(theirs.ctx).sort(theirs.files))).toEqual(['extract-vocabulary', 'cli', 'glob', 'paths-posix']);
    const run = worker(failed, timed);
    expect(names(await new QuickestFirst(run.ctx).sort(run.files))).toEqual(['extract-vocabulary', 'paths-posix', 'glob', 'cli']);

    // A question vitest's cache stopped answering would find nothing, every
    // file would count as never run, and the order would quietly be by size.
    expect(new Set(run.asked)).toEqual(new Set(theirs.asked));
    expect(new Set(run.asked)).toEqual(new Set(Object.keys(TIMED)));
  });

  /**
   * A sandbox of two test files, in a folder of its own: `short`, whose test
   * takes 50 ms, and `long`, whose tests take 200, none and none, the second
   * failing.
   */
  const sandboxes: string[] = [];
  afterEach(() => {
    for (const root of sandboxes.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  function sandbox(): string {
    const root = mkdtempSync(path.join(tmpdir(), `spec-graph-runs-${process.pid}-`));
    sandboxes.push(root);
    mkdirSync(path.join(root, 'tests'));
    const pause = (ms: number) => `await new Promise((end) => setTimeout(end, ${ms}));`;
    writeFileSync(path.join(root, 'tests/short.test.ts'), `test('short holds', async () => { ${pause(50)} });`);
    writeFileSync(
      path.join(root, 'tests/long.test.ts'),
      `test('long holds', async () => { ${pause(200)} }); test('long breaks', () => { throw new Error('broken'); }); test('long quick', () => {});`,
    );
    return root;
  }

  /**
   * Stryker's vitest runner as it runs one mutant after another, in a process
   * of its own run in the sandbox, as Stryker runs a worker: a vitest made
   * from the mutation suite's configuration with the options the runner gives it, and
   * runs of both files narrowed by a test name pattern, each after clearing
   * the files of the run before. Of each run, the order vitest ran the two
   * files in, as the sequencer it resolved gave that order inside the run,
   * and whether vitest's cache had `long` failed after it. `worker` names the
   * process as Stryker names its workers; `others` is a record another worker
   * writes to the shared file after the run of that index, by the files'
   * names.
   */
  type Run = { order: string[]; failed: boolean };
  type Others = { after: number; record: Record<string, boolean> };
  function asStrykerRuns(root: string, patterns: readonly string[], { worker, others }: { worker?: string; others?: Others } = {}): Run[] {
    const ROOT = path.join(import.meta.dirname, '..');
    const script = `
      import { writeFileSync } from 'node:fs';
      import { createVitest } from 'vitest/node';
      process.chdir(${JSON.stringify(root)});
      const ctx = await createVitest('test', {
        root: ${JSON.stringify(root)},
        config: ${JSON.stringify(path.join(ROOT, 'vitest.mutation.config.ts'))},
        globals: true, watch: false, pool: 'forks', maxWorkers: 1, maxConcurrency: 1, bail: 1, coverage: { enabled: false },
      });
      const name = (file) => file.moduleId.slice(file.moduleId.lastIndexOf('/') + 1, -'.test.ts'.length);
      const orders = [];
      const { sort } = ctx.config.sequence.sequencer.prototype;
      ctx.config.sequence.sequencer.prototype.sort = async function (files) {
        const sorted = await sort.call(this, files);
        orders.push(sorted.map(name));
        return sorted;
      };
      const id = (file) => ctx.config.root + '/tests/' + file + '.test.ts';
      const files = ['short', 'long'].map(id);
      const long = ctx.getRootProject().createSpecification(files[1]);
      const others = ${JSON.stringify(others ?? null)};
      const results = [];
      for (const [index, pattern] of ${JSON.stringify(patterns)}.entries()) {
        ctx.state.filesMap.clear();
        for (const project of ctx.projects) project.config.testNamePattern = new RegExp(pattern);
        await ctx.start(files);
        results.push({ order: orders.at(-1), failed: ctx.cache.getTestSpecificationResult(long).failed });
        if (others?.after === index) {
          const record = Object.fromEntries(Object.entries(others.record).map(([file, failed]) => [id(file), failed]));
          writeFileSync(${JSON.stringify(path.join(root, '.vitest-order-record.json'))}, JSON.stringify(record));
        }
      }
      await ctx.close();
      process.exitCode = 0;
      process.stdout.write('@runs@' + JSON.stringify(results));
    `;
    const env = { ...process.env };
    delete env['STRYKER_MUTATOR_WORKER'];
    if (worker !== undefined) env['STRYKER_MUTATOR_WORKER'] = worker;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(out.slice(out.lastIndexOf('@runs@') + '@runs@'.length)) as Run[];
  }
  const orders = (runs: Run[]) => runs.map(({ order }) => order);

  /** The record the sandbox's shared file holds, by the files' names, or none. */
  function held(root: string): Record<string, boolean> | undefined {
    const file = path.join(root, '.vitest-order-record.json');
    if (!existsSync(file)) return undefined;
    const record = JSON.parse(readFileSync(file, 'utf8')) as Record<string, boolean>;
    return Object.fromEntries(Object.entries(record).map(([id, failed]) => [id.slice(id.lastIndexOf('/') + 1, -'.test.ts'.length), failed]));
  }

  it("runs first, inside the next run, the file that failed in the run before, then the quicker whole file, in runs narrowed as Stryker narrows them, where vitest 5's cache keeps an older failure", () => {
    const runs = asStrykerRuns(sandbox(), ['holds$', 'short holds$|long breaks$', 'holds$', 'short holds$|long quick$', 'holds$']);
    // The smaller first, as neither has a time; then the quicker; then the
    // one that failed in the run before; then, as it passed there, the
    // quicker again; and after a run of its one quick test, still `short`, by
    // the cache's time, the whole file's: a record of each run's time, which
    // would run `long` first there, swept no better in spec-core (ADR-0007,
    // 2026-11-09). A record emptied at the start of each run, as an `onInit`
    // of the reporter would empty it, runs the quicker first in the third.
    expect(runs.map(({ order }) => order)).toEqual([
      ['short', 'long'],
      ['short', 'long'],
      ['long', 'short'],
      ['short', 'long'],
      ['short', 'long'],
    ]);
    // Why the order keeps a record: from the second run on vitest's cache has
    // `long` failed, and by it the fourth run would run `long` first. Where it
    // does not, vitest forgets a failure as 4 did, and spec-core's ADR-0008
    // says what a mutation run must show before the record goes.
    expect(runs.map(({ failed }) => failed)).toEqual([false, true, true, true, true]);
  });

  it('begins a worker Stryker starts with the record the workers before it left in the sandbox, and a process that is not one of its workers with none, writing none', () => {
    const root = sandbox();
    // The first worker of a run: the smaller first, as neither has a time,
    // then the quicker, which passes, and `long`, which fails. It leaves its
    // record in the sandbox, and vitest leaves the times in its cache there.
    expect(orders(asStrykerRuns(root, ['holds$', 'short holds$|long breaks$'], { worker: '1' }))).toEqual([
      ['short', 'long'],
      ['short', 'long'],
    ]);
    expect(held(root)).toEqual({ short: false, long: true });

    // A process that is not a worker reads no record: the quicker first, by
    // the times vitest's cache kept, which is how a worker Stryker started
    // after a timeout began with the record in its memory alone. It leaves
    // the file as it found it.
    expect(orders(asStrykerRuns(root, ['holds$']))).toEqual([['short', 'long']]);
    expect(held(root)).toEqual({ short: false, long: true });

    // A worker started in its place begins with `long` failed, as the first
    // left it, and as vitest 4's cache file had it.
    expect(orders(asStrykerRuns(root, ['holds$'], { worker: '2' }))).toEqual([['long', 'short']]);
    expect(held(root)).toEqual({ short: false, long: false });
  });

  it("reads the sandbox's record once, when the worker starts, and from then on goes by the worker's own runs, writing its record whole after each", () => {
    const root = sandbox();
    asStrykerRuns(root, ['holds$', 'short holds$|long breaks$'], { worker: '1' });
    // The second worker begins with `long` failed and passes it. Another
    // worker then writes `long` failed again, and this one runs the quicker
    // first, by its own run: a record read back before each sort would be
    // vitest 5's cache again, a file failed in every worker once it failed in
    // one (spec-core's ADR-0008, amended 2026-11-12).
    const runs = asStrykerRuns(root, ['holds$', 'holds$'], { worker: '2', others: { after: 0, record: { short: false, long: true } } });
    expect(orders(runs)).toEqual([
      ['long', 'short'],
      ['short', 'long'],
    ]);
    // And over what the other wrote, its own record, whole.
    expect(held(root)).toEqual({ short: false, long: false });
  });

  it("is the mutation suite's alone, over the suite `npm test` runs less the five files it leaves out", () => {
    const unit = unitSuite.test!;
    const { exclude, sequence, reporters, ...suite } = mutationSuite.test!;
    expect(sequence).toEqual({ sequencer: QuickestFirst });
    // `npm test` reports every failure and runs its files side by side:
    // vitest's order is the one for that.
    expect(unit.sequence).toBeUndefined();
    expect(suite).toEqual({
      include: unit.include,
      environment: unit.environment,
      testTimeout: unit.testTimeout,
      hookTimeout: unit.hookTimeout,
    });
    expect(exclude).toEqual(['tests/mutation-order.test.ts', 'tests/mutation-gate.test.ts', 'tests/mutation-unmeasured.test.ts', 'tests/bin.test.ts', 'tests/growth.test.ts', '**/node_modules/**']);
    // So are the reporters it names: vitest's default, which the tests below
    // hold to what vitest makes of it, and the one that keeps the order's
    // record.
    expect(reporters).toEqual(['default', lastRun]);
    expect(unit.reporters).toBeUndefined();
  });
});

describe("the order's record, shared through a file", () => {
  let work = '';
  beforeEach(() => {
    work = mkdtempSync(path.join(tmpdir(), `spec-graph-record-${process.pid}-`));
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  it("is kept in the folder of one of Stryker's workers, and nowhere for any other process", () => {
    expect(recordFile({ STRYKER_MUTATOR_WORKER: '3' }, work)).toBe(path.join(work, RECORD_FILE));
    expect(recordFile({ STRYKER_MUTATOR_WORKER: '0' }, work)).toBe(path.join(work, RECORD_FILE));
    expect(recordFile({}, work)).toBeUndefined();
    expect(recordFile({ STRYKER_MUTATOR_WORKER: undefined, MUTATION_SHARD: '2' }, work)).toBeUndefined();
  });

  it('reads back what was written, and writes it whole over what was there, leaving no file of its own beside it', () => {
    const file = path.join(work, 'record.json');
    writeRecord(file, new Map([['/s/tests/a.test.ts', true], ['/s/tests/b.test.ts', false]]));
    expect(readRecord(file)).toEqual(new Map([['/s/tests/a.test.ts', true], ['/s/tests/b.test.ts', false]]));
    writeRecord(file, new Map([['/s/tests/b.test.ts', true]]));
    expect(readRecord(file)).toEqual(new Map([['/s/tests/b.test.ts', true]]));
    expect(readdirSync(work)).toEqual(['record.json']);
  });

  it('reads nothing from a file that is missing, unreadable or not a record, and keeps only the verdicts that are true or false', () => {
    const file = path.join(work, 'record.json');
    expect(readRecord(file)).toEqual(new Map());
    for (const text of ['', '{"a": tr', 'null', '[["a", true]]', '"a"', '7']) {
      writeFileSync(file, text);
      expect(readRecord(file), text).toEqual(new Map());
    }
    writeFileSync(file, JSON.stringify({ a: true, b: false, c: 'true', d: 1, e: null, f: { failed: true } }));
    expect(readRecord(file)).toEqual(new Map([['a', true], ['b', false]]));
    expect(readRecord(work)).toEqual(new Map());
  });

  it('writes nothing where it cannot, and does not stop the run for it', () => {
    const file = path.join(work, 'gone', 'record.json');
    expect(() => writeRecord(file, new Map([['a', true]]))).not.toThrow();
    expect(readRecord(file)).toEqual(new Map());
    expect(readdirSync(work)).toEqual([]);
  });
});

describe('what a mutation run reports', () => {
  const ROOT = path.join(import.meta.dirname, '..');

  /**
   * The reporters vitest gives a run of a suite on a GitHub runner, where
   * every step has GITHUB_ACTIONS set to true, resolved by vitest itself from
   * the configuration file, as Stryker's runner has it resolve them: it names
   * none of its own. Vitest 5 reads the variable once, when it is first
   * imported, so the suite is resolved in a process started with it.
   */
  function onARunner(name: string): string[] {
    const resolve = [
      "import { resolveConfig } from 'vitest/node';",
      `const { test } = await resolveConfig({ root: ${JSON.stringify(ROOT)}, config: ${JSON.stringify(path.join(ROOT, name))} });`,
      "const names = test.reporters.map((reporter) => (Array.isArray(reporter) ? String(reporter[0]) : 'inline'));",
      // After anything vitest prints on the way.
      "process.stdout.write('@reporters@' + JSON.stringify(names));",
    ].join(' ');
    const env = { ...process.env, GITHUB_ACTIONS: 'true' };
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', resolve], { cwd: ROOT, env, encoding: 'utf8' });
    return JSON.parse(out.slice(out.lastIndexOf('@reporters@') + '@reporters@'.length)) as string[];
  }

  it("is vitest's default reporter and the order's record alone, so that no mutant's run adds a summary to the step's", () => {
    // Where a suite names none, vitest adds its github-actions reporter on a
    // runner, and it appends a summary of every run to the step's own: some
    // 3,450 of them in the largest shard of main's old sweep of 29c7b8a, about two
    // thirds of the 1MiB GitHub uploads a step (vitest.mutation.config.ts).
    // The record is the reporter given inline, as the test above has it.
    expect(onARunner('vitest.mutation.config.ts')).toEqual(['default', 'inline']);
  });

  it('and not the suite `npm test` runs, whose run on a runner keeps the annotations and the summary vitest gives it', () => {
    expect(onARunner('vitest.config.ts')).toContain('github-actions');
  });
});

describe("the mutation suite's bound on a test", () => {
  it("stops a test that waits on what never comes before Stryker's clock ends the mutant, so that it is a kill and not a Timeout the gate fails", () => {
    // A Timeout of the clock is never caught (spec-core's ADR-0010), and the
    // clock is `timeoutMS` over the covering tests' own time. A test's bound
    // under it fails the test first. Raising the clock costs only the
    // minutes a hung mutant waits; lowering a test's bound under what a
    // slow runner takes would fail tests that pass.
    expect(stryker.timeoutMS).toBeGreaterThanOrEqual(40_000);
    const bounds = [mutationSuite.test?.testTimeout, mutationSuite.test?.hookTimeout];
    for (const bound of bounds) {
      expect(bound).toBeGreaterThan(0);
      expect(bound).toBeLessThan(stryker.timeoutMS ?? 0);
    }
  });
});

describe("the mutation suite's bounds in the gate's confirm pass", () => {
  it("are four times as wide under MUTATION_LIMIT_FACTOR 4, as Stryker's clock is, so a mutant stopped on time alone is rerun with every limit wider (spec-core's ADR-0010, 2026-12-12)", () => {
    // Node reads the configuration as vitest would, its types stripped, in a process of its own.
    const config = new URL('../vitest.mutation.config.ts', import.meta.url).href;
    const bounds = (factor: string): number[] =>
      JSON.parse(
        execFileSync(process.execPath, ['--input-type=module', '-e', `const c = (await import(${JSON.stringify(config)})).default; console.log(JSON.stringify([c.test.testTimeout, c.test.hookTimeout]));`], {
          encoding: 'utf8',
          env: { ...process.env, MUTATION_LIMIT_FACTOR: factor },
        }),
      ) as number[];
    expect(bounds('')).toEqual([30_000, 30_000]);
    expect(bounds('4')).toEqual([120_000, 120_000]);
  });
});
