import { chmod, mkdir, open, rm, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { formatBaseline } from '../src/baseline.js';
import { EXIT_FAILED, EXIT_OK, main } from '../src/cli.js';
import { MAX_FILE_SIZE } from '../src/glob.js';
import { createRegisterCheck, parseRelease, RELEASE_GATE, RELEASE_RULES, RELEASE_SEVERITIES, type RegisterCheck } from '../src/registers.js';
import { RULE_IDS } from '../src/rules.js';
import { analyse, analyseSources, unlistedRegisters } from '../src/runner.js';
import type { RegistersConfig } from '../src/types.js';

/**
 * The release gate held against the configuration (ADR-0032, amended
 * 2026-12-19, and ADR-0035): every rule says whether its finding can change
 * what `check --release` answers, and each that can fails the release
 * whatever strict, the configuration and a baseline say.
 */

const CONFIG: RegistersConfig = {
  files: ['review.md'],
  statuses: { open: {}, decided: {}, done: { closes: true } },
};
const header = ['| Key | Problem | Status |', '| :--- | :--- | :--- |'];
const register = (...rows: string[]): string => ['# Review', '', ...header, ...rows, ''].join('\n');
/** The registers each rule's release runs over: only a register held to the strict form has a line outside it. */
const configOf = (rule: string): RegistersConfig => (rule === 'malformed-register-line' ? { ...CONFIG, form: 'strict' } : CONFIG);

/** For each rule that decides a release, a register whose release 0.6.0 that rule alone fails. */
const FAILS_ALONE: Readonly<Record<string, string>> = {
  // A row whose key is a placeholder, open before v0.6.0, that no release counts.
  'uncounted-register-row': register('| `refund-limit` | Over. | done |', '| TBD | Lost. | decided (before v0.6.0) |'),
  // A closed row's target that does not read.
  'malformed-release-target': register('| `refund-limit` | Over. | done (before 0.6) |'),
  // An open row the release waits on.
  'unmet-release-target': register('| `refund-limit` | Over. | decided (before v0.6.0) |'),
  // A row of a strict register whose key the extractor reads as another, K-2.
  'malformed-register-line': register('| K2 | Over. | done |'),
};

describe('the release gate', () => {
  it('names every rule, and says of each whether its finding decides a release', () => {
    for (const id of RULE_IDS) expect(typeof RELEASE_GATE[id], id).toBe('boolean');
    expect(Object.keys(RELEASE_GATE).sort()).toEqual([...RULE_IDS].sort());
  });

  it('is a table line no counted row explains, a target that does not read, a row the release waits on, a register left unread, and a line of a strict register outside the form', () => {
    const gate = ['malformed-register-line', 'malformed-release-target', 'uncounted-register-row', 'unmet-release-target', 'unread-register'];
    expect([...RELEASE_RULES].sort()).toEqual(gate);
    expect(RELEASE_SEVERITIES).toEqual(Object.fromEntries(gate.map((rule) => [rule, 'error'])));
    // Each rule in the gate has its release run below: a row's from a
    // register, and an unread register's from a repository of its own.
    expect(Object.keys(FAILS_ALONE).sort()).toEqual(gate.filter((rule) => rule !== 'unread-register'));
  });

  it('holds each finding that decides a release in a register declared a log, and no other', () => {
    const rules = (text: string, registers: RegisterCheck, isRecord?: (path: string) => boolean): string[] =>
      analyseSources([{ path: 'review.md', text }], { registers, isRecord }).diagnostics.map((d) => d.rule);
    const log = (): boolean => true;
    for (const [rule, review] of Object.entries(FAILS_ALONE)) {
      const release = createRegisterCheck(configOf(rule), parseRelease('0.6.0'))!;
      const plain = createRegisterCheck(configOf(rule))!;
      const marked = `<!-- @spec-history -->\n\n${review}`;
      // An ordinary run reads a log as history (ADR-0011), and exempts what
      // a finding says of its rows. A line no row is on, and a line outside
      // the form, is about no row, and the release will fail on it: it warns
      // as it does anywhere.
      const history = rule === 'uncounted-register-row' || rule === 'malformed-register-line' ? [rule] : [];
      expect(rules(review, plain, log), rule).toEqual(history);
      expect(rules(marked, plain), rule).toEqual(history);
      // ... and a release run holds it to the release all the same, as
      // `historyPatterns` and `@spec-history` are the configuration's.
      expect(rules(review, release, log), rule).toEqual([rule]);
      expect(rules(marked, release), rule).toEqual([rule]);
    }
    // A finding that does not decide the release is exempt there as anywhere.
    const release = createRegisterCheck(CONFIG, parseRelease('0.6.0'))!;
    const pending = register('| `refund-limit` | Over. | pending |');
    expect(rules(pending, release)).toEqual(['unknown-register-status']);
    expect(rules(pending, release, log)).toEqual([]);
  });

  it('fails a release over a register declared a log, and over a row left out for a key a log holds', async () => {
    const root = `tests/fixtures/.tmp/release-gate-history-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      await mkdir(root, { recursive: true });
      const reported = async (): Promise<[number, string[]]> => {
        let out = '';
        const code = await main({ argv: ['check', '--release', '0.6.0', '--format', 'json'], cwd: `${process.cwd()}/${root}`, stdout: (text) => (out += text), stderr: () => {}, env: { NO_COLOR: '1' }, isTTY: false });
        return [code, JSON.parse(out).findings.map((d: { rule: string; severity: string }) => `${d.rule} ${d.severity}`)];
      };
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], historyPatterns: ['review.md'], registers: CONFIG }));
      await writeFile(`${root}/review.md`, register('| `a` | Over. | done (before 0.6) |', '| `b` | Over. | done |', '| `b` | Again. | open (before v0.6.0) |', '| `c` | Over. | open (before v0.6.0) |'));
      // The second `b`, left out of the graph, is a line no counted row is
      // on; the log exempts its duplicate-key, and the account fails all the same.
      expect(await reported()).toEqual([EXIT_FAILED, ['malformed-release-target error', 'uncounted-register-row error', 'unmet-release-target error']]);
      // The register is no log here: the key's first holder is, and the log
      // exempts the duplicate-key. The row it left out is lost all the same.
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], historyPatterns: ['journal.md'], registers: CONFIG }));
      await writeFile(`${root}/journal.md`, '---\nid: refund-limit\n---\n\n# Journal\n');
      await writeFile(`${root}/review.md`, register('| `refund-limit` | Over. | open (before v0.6.0) |'));
      expect(await reported()).toEqual([EXIT_FAILED, ['uncounted-register-row error']]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('shows the error that fails a release, on a line where a lowered rule speaks too', async () => {
    const root = `tests/fixtures/.tmp/release-gate-form-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      await mkdir(root, { recursive: true });
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], registers: configOf('malformed-register-line') }));
      await writeFile(`${root}/review.md`, register('|  | Lost. | open |', '| `b` | Over. | done (before 0.6) |'));
      const reported = async (...lowered: string[]): Promise<[number, string[]]> => {
        let out = '';
        const argv = ['check', '--release', '0.6.0', '--format', 'json', ...lowered.flatMap((rule) => ['--rule', `${rule}=warning`])];
        const code = await main({ argv, cwd: `${process.cwd()}/${root}`, stdout: (text) => (out += text), stderr: () => {}, env: { NO_COLOR: '1' }, isTTY: false });
        return [code, JSON.parse(out).findings.map((d: { rule: string; severity: string; line: number }) => `${d.rule} ${d.severity} ${d.line}`)];
      };
      // The register's first line outside the form is line 5, which the
      // account holds as uncounted too: one defect is one finding.
      expect(await reported()).toEqual([EXIT_FAILED, ['uncounted-register-row error 5', 'malformed-release-target error 6']]);
      // The form's leg still fails the run, so its error shows.
      const both = ['uncounted-register-row', 'malformed-release-target'];
      expect(await reported(...both)).toEqual([EXIT_FAILED, ['malformed-register-line error 5', 'uncounted-register-row warning 5', 'malformed-release-target warning 6']]);
      // Lowered with them, it says the line again and no more.
      expect(await reported(...both, 'malformed-register-line')).toEqual([0, ['uncounted-register-row warning 5', 'malformed-release-target warning 6']]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  for (const rule of Object.keys(FAILS_ALONE)) {
    it(`fails on ${rule} whatever strict, the configuration and a baseline say, and only a --rule for the run lowers it`, async () => {
      const root = `tests/fixtures/.tmp/release-gate-${rule}-${process.pid}`;
      const review = FAILS_ALONE[rule]!;
      await rm(root, { recursive: true, force: true });
      try {
        await mkdir(root, { recursive: true });
        const configure = (extra: object) => writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], registers: configOf(rule), ...extra }));
        await writeFile(`${root}/review.md`, review);
        const reported = async (...argv: string[]): Promise<[number, string[]]> => {
          let out = '';
          const code = await main({ argv: [...argv, '--format', 'json'], cwd: `${process.cwd()}/${root}`, stdout: (text) => (out += text), stderr: () => {}, env: { NO_COLOR: '1' }, isTTY: false });
          return [code, JSON.parse(out).findings.map((d: { rule: string; severity: string }) => `${d.rule} ${d.severity}`)];
        };
        const fails: [number, string[]] = [EXIT_FAILED, [`${rule} error`]];

        for (const severity of ['off', 'warn', 'info']) {
          await configure({ severities: { [rule]: severity } });
          expect(await reported('check', '--release', '0.6.0')).toEqual(fails);
        }
        await configure({ strict: true, severities: { [rule]: 'warn' } });
        expect(await reported('check', '--release', '0.6.0')).toEqual(fails);

        // A baseline that records the finding does not hold it, and the entry
        // is spent all the same: --ratchet calls nothing stale.
        await configure({});
        const check = createRegisterCheck(configOf(rule), parseRelease('0.6.0'))!;
        const { graph, diagnostics } = analyseSources([{ path: 'review.md', text: review }], { registers: check });
        expect(diagnostics.map((d) => d.rule)).toEqual([rule]);
        await writeFile(`${root}/debt.json`, formatBaseline(graph, diagnostics));
        expect(await reported('check', '--release', '0.6.0', '--baseline', 'debt.json', '--ratchet')).toEqual(fails);
        expect(await reported('check', '--release', '0.6.0', '--baseline', 'debt.json', '--ratchet', '--rule', `${rule}=warn`)).toEqual([EXIT_OK, [`${rule} warning`]]);
        expect(await reported('check', '--release', '0.6.0', '--rule', `${rule}=off`)).toEqual([EXIT_OK, []]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }
});

/**
 * A register the release gates and the run makes no document of (ADR-0035,
 * which took it over from ADR-0032's 2026-12-19 amendment): the gate answers
 * from the rows the run read, so each way a register goes unread is a finding
 * the release fails on, as an open row is, and a warning in an ordinary check.
 */
describe('a register the release gates and the run makes no document of', () => {
  const OPEN = register('| `refund-limit` | Over. | decided (before v0.6.0) |');
  const CLOSED = register('| `refund-limit` | Over. | done |');

  interface Finding {
    readonly rule: string;
    readonly severity: string;
    readonly message: string;
    readonly hint: string;
    /** The graph's nodes the finding is about: none, for a register the graph does not hold. */
    readonly nodes: readonly string[];
    readonly target: string | null;
    readonly file: string;
    readonly line: number;
    readonly column: number;
  }
  type Checked = [number, Finding[]];

  /** A JSON check of the repository at root, and its findings. */
  const check = async (root: string, ...argv: string[]): Promise<Checked> => {
    let out = '';
    const code = await main({ argv: [...argv, '--format', 'json'], cwd: `${process.cwd()}/${root}`, stdout: (text) => (out += text), stderr: () => {}, env: { NO_COLOR: '1' }, isTTY: false });
    const findings: Finding[] = JSON.parse(out).findings;
    return [code, findings.map(({ rule, severity, message, hint, nodes, target, file, line, column }) => ({ rule, severity, message, hint, nodes, target, file, line, column }))];
  };

  /** A repository with a register at docs/review.md and a note beside it, checked with this configuration and `check --release 0.6.0` unless told otherwise. */
  const inRepository = async (name: string, body: (run: (config: object, ...argv: string[]) => Promise<Checked>, root: string) => Promise<void>): Promise<void> => {
    const root = `tests/fixtures/.tmp/release-gate-unread-${name}-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      await mkdir(`${root}/docs`, { recursive: true });
      await mkdir(`${root}/notes`, { recursive: true });
      await writeFile(`${root}/notes/plan.md`, '# Plan\n');
      await writeFile(`${root}/docs/review.md`, OPEN);
      await body(async (config, ...argv) => {
        await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['**/*.md'], ...config }));
        return check(root, ...(argv.length > 0 ? argv : ['check', '--release', '0.6.0']));
      }, root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  const registers = (...files: string[]): { registers: RegistersConfig } => ({ registers: { ...CONFIG, files } });
  const unmet = (file: string): Checked => [EXIT_FAILED, [expect.objectContaining({ rule: 'unmet-release-target', file })]];

  /** The finding of a register at path the run made no document of, for why, with what reads it. */
  const unread = (path: string, why: string, hint: string): Finding => ({
    rule: 'unread-register',
    severity: 'error',
    message: `${path} is a register "registers.files" names, and ${why}, so the release gates none of its rows`,
    hint: `${hint}, or take it out of "registers.files"`,
    nodes: [],
    target: path,
    file: path,
    line: 1,
    column: 1,
  });
  const LEFT_OUT = ["the run's patterns or an ignore leave it out", 'give the run a pattern that reaches it and no ignore over it'] as const;
  /** The finding of a registers.files pattern that matches no register, in the configuration file that names it. */
  const noRegister = (pattern: string, config = '.spec-graph.json'): Finding => ({
    rule: 'unread-register',
    severity: 'error',
    message: `"registers.files" names "${pattern}", which matches no register, so the release gates no row in one`,
    hint: 'write the register the pattern names, or take the pattern out of "registers.files"',
    nodes: [],
    target: pattern,
    file: config,
    line: 1,
    column: 1,
  });

  it('gives no finding for a register the run reads, and none for a pattern a `!` takes back', async () => {
    await inRepository('read', async (run, root) => {
      expect(await run(registers('docs/review.md'))).toEqual(unmet('docs/review.md'));
      // A `!` takes files back and names none, so it matches no register and is no finding.
      expect(await run(registers('docs/*.md', '!docs/draft.md'))).toEqual(unmet('docs/review.md'));
      await writeFile(`${root}/docs/review.md`, CLOSED);
      expect(await run(registers('docs/review.md'))).toEqual([EXIT_OK, []]);
    });
  });

  it('fails on a register under a directory the run skips by default, and passes over a version-control store', async () => {
    await inRepository('skipped', async (run, root) => {
      // Probe F3: the register is there, under build/, which the run's walk skips.
      await mkdir(`${root}/docs/build`, { recursive: true });
      await writeFile(`${root}/docs/build/review.md`, OPEN);
      // Alone, so the run that reads it reads no second register by its name.
      await rm(`${root}/docs/review.md`);
      const config = registers('docs/**/review.md');
      expect(await run(config)).toEqual([
        EXIT_FAILED,
        [
          unread(
            'docs/build/review.md',
            'the run leaves it out: it is under build/, a directory the walk skips by default',
            'add "!**/build/**" to "registers.files" where it is not a register of yours, or give the directory back with --ignore "!build", or "!build" in "ignore"',
          ),
        ],
      ]);
      // Given back as the hint says, the run reads it and fails on its open row instead.
      expect(await run(config, 'check', '--release', '0.6.0', '--ignore', '!build')).toEqual(unmet('docs/build/review.md'));
      expect(await run({ ...config, ignore: ['!build'] })).toEqual(unmet('docs/build/review.md'));
      // An ordinary check gates nothing, and says so before the release does:
      // the configuration's own scope leaves build/ out.
      expect(await run(config, 'check')).toEqual([EXIT_OK, [expect.objectContaining({ rule: 'unread-register', severity: 'warning', file: 'docs/build/review.md' })]]);
      // A version-control store holds history, not the tree: no register is there.
      await rm(`${root}/docs/build`, { recursive: true });
      await writeFile(`${root}/docs/review.md`, CLOSED);
      for (const store of ['.git', '.hg', '.svn']) {
        await mkdir(`${root}/docs/${store}`, { recursive: true });
        await writeFile(`${root}/docs/${store}/review.md`, OPEN);
      }
      expect(await run(config)).toEqual([EXIT_OK, []]);
    });
  });

  it('fails whatever strict, the configuration and a baseline say, and only a --rule for the run lowers it', async () => {
    await inRepository('waived', async (run, root) => {
      await writeFile(`${root}/docs/review.md`, CLOSED);
      const files = registers('docs/review.md');
      const ignored = { ...files, ignore: ['docs/**'] };
      const finding = unread('docs/review.md', ...LEFT_OUT);
      const fails: Checked = [EXIT_FAILED, [finding]];
      for (const severity of ['off', 'warn', 'info']) {
        expect(await run({ ...ignored, severities: { 'unread-register': severity } })).toEqual(fails);
      }
      expect(await run({ ...ignored, strict: true, severities: { 'unread-register': 'warn' } })).toEqual(fails);

      // A baseline that records the finding does not hold it.
      const { graph, diagnostics } = analyseSources([], {
        registers: createRegisterCheck(files.registers, parseRelease('0.6.0')),
        unreadRegisters: [{ reason: 'left-out', path: 'docs/review.md', directories: [] }],
      });
      expect(diagnostics).toEqual([expect.objectContaining({ rule: 'unread-register', message: finding.message })]);
      await writeFile(`${root}/debt.json`, formatBaseline(graph, diagnostics));
      expect(await run(ignored, 'check', '--release', '0.6.0', '--baseline', 'debt.json', '--ratchet')).toEqual(fails);

      expect(await run(ignored, 'check', '--release', '0.6.0', '--rule', 'unread-register=warn')).toEqual([EXIT_OK, [{ ...finding, severity: 'warning' }]]);
      expect(await run(ignored, 'check', '--release', '0.6.0', '--rule', 'unread-register=off')).toEqual([EXIT_OK, []]);
      expect(await run(ignored, 'check', '--release', '0.6.0', '--rule', 'unread-register=error')).toEqual(fails);
      // Another rule's waiver waives nothing here.
      expect(await run(ignored, 'check', '--release', '0.6.0', '--rule', 'unmet-release-target=off')).toEqual(fails);
      // Without a release nothing is gated, and the configuration's ignore
      // that leaves the register out is a warning there.
      expect(await run(ignored, 'check')).toEqual([EXIT_OK, [{ ...finding, severity: 'warning' }]]);
    });
  });

  it('names the ignore or the patterns that leave a register out', async () => {
    await inRepository('left-out', async (run, root) => {
      await writeFile(`${root}/docs/review.md`, CLOSED);
      const leftOut: Checked = [EXIT_FAILED, [unread('docs/review.md', ...LEFT_OUT)]];
      expect(await run({ ...registers('docs/review.md'), ignore: ['docs/**'] })).toEqual(leftOut);
      expect(await run({ ...registers('docs/review.md'), ignore: ['docs'] })).toEqual(leftOut);
      expect(await run({ ...registers('docs/review.md'), patterns: ['notes/*.md'] })).toEqual(leftOut);
      expect(await run(registers('docs/review.md'), 'check', '--release', '0.6.0', '--ignore', 'docs')).toEqual(leftOut);
      // Named for a directory the walk skips, and under none: the patterns leave it out.
      await writeFile(`${root}/docs/target`, CLOSED);
      expect(await run(registers('docs/review.md', 'docs/target'))).toEqual([EXIT_FAILED, [unread('docs/target', ...LEFT_OUT)]]);

      // A directory the walk skips is named only where giving it back reads
      // the register: not where the patterns never reach it, nor where an
      // ignore, the configuration's or one typed, takes it out again.
      await mkdir(`${root}/build`, { recursive: true });
      await writeFile(`${root}/build/ledger.md`, register('| `ledger-limit` | Over. | done |'));
      const built = registers('docs/review.md', 'build/ledger.md');
      const named: Checked = [
        EXIT_FAILED,
        [unread('build/ledger.md', 'the run leaves it out: it is under build/, a directory the walk skips by default', 'add "!**/build/**" to "registers.files" where it is not a register of yours, or give the directory back with --ignore "!build", or "!build" in "ignore"')],
      ];
      expect(await run(built)).toEqual(named);
      expect(await run({ ...built, patterns: ['docs/**/*.md'] })).toEqual([EXIT_FAILED, [unread('build/ledger.md', ...LEFT_OUT)]]);
      expect(await run({ ...built, ignore: ['!build', 'build/**'] })).toEqual([EXIT_FAILED, [unread('build/ledger.md', ...LEFT_OUT)]]);
      expect(await run(built, 'check', '--release', '0.6.0', '--ignore', 'build/**')).toEqual([EXIT_FAILED, [unread('build/ledger.md', ...LEFT_OUT)]]);
      expect(await run({ ...built, ignore: ['!build'] })).toEqual([EXIT_OK, []]);
    });
  });

  it('leads with the pattern that keeps out a register under any directory the walk skips, nested as deep as it is', async () => {
    await inRepository('node-modules', async (run, root) => {
      await writeFile(`${root}/docs/review.md`, CLOSED);
      await mkdir(`${root}/packages/a/node_modules/kit`, { recursive: true });
      await writeFile(`${root}/packages/a/node_modules/kit/review.md`, OPEN);
      expect(await run(registers('**/review.md'))).toEqual([
        EXIT_FAILED,
        [
          unread(
            'packages/a/node_modules/kit/review.md',
            'the run leaves it out: it is under node_modules/, a directory the walk skips by default',
            'add "!**/node_modules/**" to "registers.files" where it is not a register of yours, or give the directory back with --ignore "!node_modules", or "!node_modules" in "ignore"',
          ),
        ],
      ]);
      // As the hint says, nested as deep as it is.
      expect(await run(registers('**/review.md', '!**/node_modules/**'))).toEqual([EXIT_OK, []]);
      await mkdir(`${root}/vendor/kit`, { recursive: true });
      await writeFile(`${root}/vendor/kit/review.md`, OPEN);
      expect(await run(registers('**/review.md', '!**/node_modules/**'))).toEqual([
        EXIT_FAILED,
        [
          unread(
            'vendor/kit/review.md',
            'the run leaves it out: it is under vendor/, a directory the walk skips by default',
            'add "!**/vendor/**" to "registers.files" where it is not a register of yours, or give the directory back with --ignore "!vendor", or "!vendor" in "ignore"',
          ),
        ],
      ]);
      expect(await run(registers('**/review.md', '!**/node_modules/**', '!**/vendor/**'))).toEqual([EXIT_OK, []]);
      // A built copy of the project's own register, under dist/, is kept out the same way (L1).
      await mkdir(`${root}/packages/a/dist/docs`, { recursive: true });
      await writeFile(`${root}/packages/a/dist/docs/review.md`, OPEN);
      expect(await run(registers('**/review.md', '!**/node_modules/**', '!**/vendor/**'))).toEqual([
        EXIT_FAILED,
        [
          unread(
            'packages/a/dist/docs/review.md',
            'the run leaves it out: it is under dist/, a directory the walk skips by default',
            'add "!**/dist/**" to "registers.files" where it is not a register of yours, or give the directory back with --ignore "!dist", or "!dist" in "ignore"',
          ),
        ],
      ]);
      expect(await run(registers('**/review.md', '!**/node_modules/**', '!**/vendor/**', '!**/dist/**'))).toEqual([EXIT_OK, []]);
    });
  });

  it('names every directory the walk skips on the way to a register, so that following the hint reads it', async () => {
    await inRepository('nested', async (run, root) => {
      const put = async (path: string): Promise<void> => {
        await mkdir(`${root}/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true });
        await writeFile(`${root}/${path}`, CLOSED);
      };
      const release = ['check', '--release', '0.6.0'];
      await rm(`${root}/docs/review.md`);
      await put('build/dist/review.md');
      const twice = registers('build/dist/review.md');
      const under = (directories: string, hint: string): Checked => [
        EXIT_FAILED,
        [unread('build/dist/review.md', `the run leaves it out: it is under ${directories} the walk skips by default`, hint)],
      ];
      expect(await run(twice)).toEqual(
        under(
          'build/ and dist/, directories',
          'add "!**/build/**" to "registers.files" where it is not a register of yours, or give the directories back with --ignore "!build" --ignore "!dist", or "!build" and "!dist" in "ignore"',
        ),
      );
      // Each half of the hint, followed as it is written.
      expect(await run(twice, ...release, '--ignore', '!build', '--ignore', '!dist')).toEqual([EXIT_OK, []]);
      expect(await run({ ...twice, ignore: ['!build', '!dist'] })).toEqual([EXIT_OK, []]);
      // One given back already is not named again, whichever it is.
      const dist = under('dist/, a directory', 'add "!**/dist/**" to "registers.files" where it is not a register of yours, or give the directory back with --ignore "!dist", or "!dist" in "ignore"');
      const build = under('build/, a directory', 'add "!**/build/**" to "registers.files" where it is not a register of yours, or give the directory back with --ignore "!build", or "!build" in "ignore"');
      expect(await run({ ...twice, ignore: ['!build'] })).toEqual(dist);
      expect(await run(twice, ...release, '--ignore', '!dist')).toEqual(build);
      // Where the patterns or an ignore leave it out all the same, giving
      // the directories back is no remedy, and none is named.
      expect(await run({ ...twice, patterns: ['notes/*.md'] })).toEqual([EXIT_FAILED, [unread('build/dist/review.md', ...LEFT_OUT)]]);
      expect(await run({ ...twice, ignore: ['!build', '!dist', 'build/**'] })).toEqual([EXIT_FAILED, [unread('build/dist/review.md', ...LEFT_OUT)]]);

      // Three of them, one twice, and a directory between them the walk reads.
      const deep = 'node_modules/kit/dist/node_modules/out/review.md';
      await put(deep);
      expect(await run(registers('build/dist/review.md', '!**/build/**', deep))).toEqual([
        EXIT_FAILED,
        [
          noRegister('build/dist/review.md'),
          unread(
            deep,
            'the run leaves it out: it is under node_modules/, dist/ and out/, directories the walk skips by default',
            'add "!**/node_modules/**" to "registers.files" where it is not a register of yours, or give the directories back with --ignore "!node_modules" --ignore "!dist" --ignore "!out", or "!node_modules", "!dist" and "!out" in "ignore"',
          ),
        ],
      ]);
      expect(await run(registers(deep), ...release, '--ignore', '!node_modules', '--ignore', '!dist', '--ignore', '!out')).toEqual([EXIT_OK, []]);
      await put('docs/review.md');
      expect(await run(registers('**/review.md', '!**/build/**', '!**/node_modules/**'))).toEqual([EXIT_OK, []]);
    });
  });

  it('warns in an ordinary check of what the configuration leaves out, and of nothing typed paths leave out', async () => {
    await inRepository('typed', async (run, root) => {
      await writeFile(`${root}/docs/review.md`, CLOSED);
      const config = registers('docs/review.md');
      expect(await run(config, 'check', 'notes/plan.md')).toEqual([EXIT_OK, []]);
      expect(await run(config, 'check', 'notes')).toEqual([EXIT_OK, []]);
      // Typed narrowing is no scope of the configuration's, and a release
      // reads every register all the same.
      expect(await run(config, 'check', '--release', '0.6.0', 'notes/plan.md')).toEqual([EXIT_FAILED, [unread('docs/review.md', ...LEFT_OUT)]]);
      // A typed ignore narrows as typed paths do.
      expect(await run(config, 'check', '--ignore', 'docs/**')).toEqual([EXIT_OK, []]);
      // The configuration's own ignore is its scope, typed paths or none.
      const ignored = { ...config, ignore: ['docs/**'] };
      const warned: Checked = [EXIT_OK, [{ ...unread('docs/review.md', ...LEFT_OUT), severity: 'warning' }]];
      expect(await run(ignored, 'check')).toEqual(warned);
      expect(await run(ignored, 'check', 'notes/plan.md')).toEqual(warned);
      expect(await run({ ...config, patterns: ['notes/*.md'] }, 'check')).toEqual(warned);
    });
  });

  it('names a register over the size a file is read up to', async () => {
    await inRepository('size', async (run, root) => {
      await writeFile(`${root}/docs/review.md`, CLOSED);
      // Sparse where the file system allows: the walk reads its size and never its bytes.
      const huge = await open(`${root}/docs/huge.md`, 'w');
      await huge.truncate(MAX_FILE_SIZE + 1);
      await huge.close();
      expect(await run(registers('docs/*.md'))).toEqual([
        EXIT_FAILED,
        [unread('docs/huge.md', 'it is over 20 MiB, the size a file is read up to', 'split it into registers under 20 MiB')],
      ]);
    });
  });

  // Windows reads a file whatever its mode says, and root reads every file.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('names a register the run could not read', async () => {
    await inRepository('unreadable', async (run, root) => {
      await chmod(`${root}/docs/review.md`, 0o000);
      expect(await run(registers('docs/review.md'))).toEqual([EXIT_FAILED, [unread('docs/review.md', 'the run could not read it', 'let the run read it')]]);
    });
  });

  // Windows lists a directory whatever its mode says, and root lists every one.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('names a directory under a registers.files pattern the run could not list', async () => {
    await inRepository('unlistable', async (run, root) => {
      await writeFile(`${root}/docs/review.md`, CLOSED);
      await mkdir(`${root}/docs/locked`, { recursive: true });
      await writeFile(`${root}/docs/locked/review.md`, OPEN);
      await chmod(`${root}/docs/locked`, 0o000);
      try {
        const unlisted = (path: string): Finding => ({
          ...unread(path, 'the run could not list it', 'let the run list it'),
          message: `${path} is a directory a pattern of "registers.files" reaches into, and the run could not list it, so the release gates no register in it`,
        });
        expect(await run(registers('docs/**/review.md'))).toEqual([EXIT_FAILED, [unlisted('docs/locked')]]);
        // A directory no pattern reaches beneath is no register's.
        expect(await run(registers('docs/review.md'))).toEqual([EXIT_OK, []]);
        expect(await run(registers('docs/**/review.md', '!docs/locked/**'))).toEqual([EXIT_OK, []]);
      } finally {
        await chmod(`${root}/docs/locked`, 0o700);
      }
    });
  });

  it('names a register the run read and made no document of', async () => {
    await inRepository('no-document', async (run, root) => {
      await writeFile(`${root}/docs/review.md`, `<!-- @spec-ignore -->\n${OPEN}`);
      expect(await run(registers('docs/review.md'))).toEqual([
        EXIT_FAILED,
        [unread('docs/review.md', 'the run read it and made no document of it, as @spec-ignore in it does', 'remove @spec-ignore from it')],
      ]);
      // Read where the walk for what is there does not go: the run's patterns
      // name a version-control store, and a glob matches a register beside it.
      await writeFile(`${root}/docs/review.md`, CLOSED);
      await mkdir(`${root}/docs/.git`, { recursive: true });
      await writeFile(`${root}/docs/.git/review.md`, `<!-- @spec-ignore -->\n${OPEN}`);
      expect(await run({ ...registers('docs/**/review.md'), patterns: ['docs/**/*.md', 'docs/.git/*.md'] })).toEqual([
        EXIT_FAILED,
        [unread('docs/.git/review.md', 'the run read it and made no document of it, as @spec-ignore in it does', 'remove @spec-ignore from it')],
      ]);
    });
  });

  it('names each pattern that matches no register, in the configuration file that names it', async () => {
    await inRepository('no-register', async (run, root) => {
      await writeFile(`${root}/docs/review.md`, CLOSED);
      expect(await run(registers('docs/review.md', 'docs/reveiw.md'))).toEqual([EXIT_FAILED, [noRegister('docs/reveiw.md')]]);
      // A name a pattern walks into that is a file's is no directory the run
      // could not list: there is no register beneath it.
      expect(await run(registers('docs/review.md', 'docs/review.md/**'))).toEqual([EXIT_FAILED, [noRegister('docs/review.md/**')]]);
      // Every file the pattern matches is one a `!` takes back.
      expect(await run(registers('docs/*.md', '!docs/*.md'))).toEqual([EXIT_FAILED, [noRegister('docs/*.md')]]);
      // One pattern matching a register is no reason to pass another.
      await writeFile(`${root}/docs/old.md`, CLOSED);
      expect(await run({ ...registers('docs/review.md', 'docs/old.md'), ignore: ['docs/old.md'] })).toEqual([EXIT_FAILED, [unread('docs/old.md', ...LEFT_OUT)]]);
      await rm(`${root}/docs/old.md`);
      await rm(`${root}/.spec-graph.json`);
      await writeFile(`${root}/spec-graph.config.json`, JSON.stringify({ patterns: ['**/*.md'], ...registers('docs/reveiw.md') }));
      expect(await check(root, 'check', '--release', '0.6.0')).toEqual([EXIT_FAILED, [noRegister('docs/reveiw.md', 'spec-graph.config.json')]]);
      // A section in package.json is in package.json, whatever its messages call it.
      await rm(`${root}/spec-graph.config.json`);
      await writeFile(`${root}/package.json`, JSON.stringify({ name: 'docs', 'spec-graph': { patterns: ['**/*.md'], ...registers('docs/reveiw.md') } }));
      expect(await check(root, 'check', '--release', '0.6.0')).toEqual([EXIT_FAILED, [noRegister('docs/reveiw.md', 'package.json')]]);
    });
  });

  it('names each directory it could not list that a pattern reaches beneath, and the root as .', () => {
    // The walk that could not list them is POSIX-only to test; what it makes of them is not.
    expect(unlistedRegisters(['docs/**/review.md', '!docs/old/**'], ['', 'docs/locked', 'docs/old', 'notes'])).toEqual([
      { reason: 'unreadable', path: '.', listing: true },
      { reason: 'unreadable', path: 'docs/locked', listing: true },
    ]);
  });

  it('finds no directory it could not list under a root that is not there', async () => {
    const root = `tests/fixtures/.tmp/release-gate-unread-nowhere-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    const { account } = await analyse({ root, patterns: ['**/*.md'], registers: CONFIG, release: parseRelease('0.6.0') });
    expect(account?.unread).toEqual([{ reason: 'no-file', pattern: 'review.md', config: '.spec-graph.json' }]);
  });

  it('names a directory the walk skips by default where orientation alone would read the register in it', async () => {
    await inRepository('orientation', async (_run, root) => {
      await mkdir(`${root}/build`, { recursive: true });
      await writeFile(`${root}/build/ledger.md`, CLOSED);
      const options = { root, patterns: ['notes/*.md'], registers: { ...CONFIG, files: ['build/ledger.md'] }, release: parseRelease('0.6.0') };
      const unreadIn = async (extra: object): Promise<unknown> => (await analyse({ ...options, ...extra })).account?.unread;
      expect(await unreadIn({ orientation: { files: ['**/ledger.md'] } })).toEqual([{ reason: 'left-out', path: 'build/ledger.md', directories: ['build'] }]);
      expect(await unreadIn({})).toEqual([{ reason: 'left-out', path: 'build/ledger.md', directories: [] }]);
      // Given back, the orientation walk reads it.
      expect(await unreadIn({ orientation: { files: ['**/ledger.md'] }, ignore: ['!build'] })).toEqual([]);
    });
  });

  it('is found by analyse() on every run that configures registers, and counts a register read through a link it follows', async () => {
    await inRepository('api', async (_run, root) => {
      const options = { root, ignore: ['docs/**'], registers: { ...CONFIG, files: ['docs/review.md', 'docs/nope.md'] } };
      const found = async (extra: object): Promise<string[]> =>
        (await analyse({ ...options, ...extra })).diagnostics.filter((d) => d.rule === 'unread-register').map((d) => `${d.at.file} ${d.target}`);
      const release = { release: parseRelease('0.6.0') };
      expect(await found({})).toEqual(['.spec-graph.json docs/nope.md', 'docs/review.md docs/review.md']);
      expect(await found(release)).toEqual(['.spec-graph.json docs/nope.md', 'docs/review.md docs/review.md']);
      // Inside the scope the run is told is the configuration's, a register
      // the run's own ignore leaves out is no warning: typed paths narrowed it.
      expect(await found({ scope: { patterns: ['**/*.md'], ignore: [] } })).toEqual(['.spec-graph.json docs/nope.md']);
      expect(await found({ ...release, scope: { patterns: ['**/*.md'], ignore: [] } })).toEqual(['.spec-graph.json docs/nope.md', 'docs/review.md docs/review.md']);
      // Outside the configuration's own scope, what the run's paths reach is
      // no reason to stay quiet: the configuration alone leaves it out.
      expect(await found({ patterns: ['docs/**/*.md'], scope: { patterns: ['notes/*.md'], ignore: [] } })).toEqual(['.spec-graph.json docs/nope.md', 'docs/review.md docs/review.md']);
      // One of the scope's walks reaching it is enough, whatever orientation's reaches.
      expect(await found({ orientation: { files: ['AGENTS.md'] }, scope: { patterns: ['**/*.md'], ignore: [] } })).toEqual(['.spec-graph.json docs/nope.md']);
      // Outside a release run's account, its verdict reads it: a leg left open
      // fails the run with no finding at error, as a configuration that
      // lowers the leg's rule leaves it.
      const lowered = await analyse({ ...options, ...release, ignore: [], registers: { ...CONFIG, files: ['docs/review.md'] }, severities: { 'unmet-release-target': 'warn' } });
      expect([lowered.ok, lowered.summary.errors, lowered.account?.passed]).toEqual([false, 0, false]);
      expect(await analyse({ root, ignore: [] })).not.toHaveProperty('account');
      expect(await found({ ...release, configFile: 'package.json' })).toEqual(['docs/review.md docs/review.md', 'package.json docs/nope.md']);

      // The walk for what is there follows no link; a run that follows one
      // and reads the register behind it read a register that is there.
      await mkdir(`${root}/elsewhere`, { recursive: true });
      await writeFile(`${root}/elsewhere/review.md`, CLOSED);
      try {
        await symlink(resolve(`${root}/elsewhere`), `${root}/docs/shared`, 'junction');
      } catch (error) {
        // A host that refuses a link has nothing to follow.
        if ((error as NodeJS.ErrnoException).code === 'EPERM') return;
        throw error;
      }
      const linked = { ...release, ignore: [], registers: { ...CONFIG, files: ['docs/shared/review.md'] } };
      expect(await found({ ...linked, followSymlinks: true })).toEqual([]);
      expect(await found(linked)).toEqual(['.spec-graph.json docs/shared/review.md']);
    });
  });
});
