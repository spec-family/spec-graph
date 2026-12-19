import { mkdir, rm, writeFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { formatBaseline } from '../src/baseline.js';
import { EXIT_FAILED, EXIT_OK, main } from '../src/cli.js';
import { createRegisterCheck, parseRelease, RELEASE_GATE, RELEASE_RULES, RELEASE_SEVERITIES, type RegisterCheck } from '../src/registers.js';
import { RULE_IDS } from '../src/rules.js';
import { analyseSources } from '../src/runner.js';
import type { RegistersConfig } from '../src/types.js';

/**
 * The release gate held against the configuration (ADR-0032, amended
 * 2026-12-19): every rule says whether its finding can change what
 * `check --release` answers, and each that can fails the release whatever
 * strict, the configuration and a baseline say.
 */

const CONFIG: RegistersConfig = {
  files: ['review.md'],
  statuses: { open: {}, decided: {}, done: { closes: true } },
};
const header = ['| Key | Problem | Status |', '| :--- | :--- | :--- |'];
const register = (...rows: string[]): string => ['# Review', '', ...header, ...rows, ''].join('\n');

/** For each rule that decides a release, a register whose release 0.6.0 that rule alone fails. */
const FAILS_ALONE: Readonly<Record<string, string>> = {
  // The second `refund-limit` is open before v0.6.0, and left out of the graph.
  'duplicate-key': register('| `refund-limit` | Over. | done |', '| `refund-limit` | Again. | decided (before v0.6.0) |'),
  // A closed row's target that does not read.
  'malformed-release-target': register('| `refund-limit` | Over. | done (before 0.6) |'),
  // An open row the release waits on.
  'unmet-release-target': register('| `refund-limit` | Over. | decided (before v0.6.0) |'),
};

describe('the release gate', () => {
  it('names every rule, and says of each whether its finding decides a release', () => {
    for (const id of RULE_IDS) expect(typeof RELEASE_GATE[id], id).toBe('boolean');
    expect(Object.keys(RELEASE_GATE).sort()).toEqual([...RULE_IDS].sort());
  });

  it('is a row left out of the open ones, a target that does not read, and a row the release waits on', () => {
    const gate = ['duplicate-key', 'malformed-release-target', 'unmet-release-target'];
    expect([...RELEASE_RULES].sort()).toEqual(gate);
    expect(RELEASE_SEVERITIES).toEqual(Object.fromEntries(gate.map((rule) => [rule, 'error'])));
    // Each rule in the gate has its release run below.
    expect(Object.keys(FAILS_ALONE).sort()).toEqual(gate);
  });

  it('holds each finding that decides a release in a register declared a log, and no other', () => {
    const release = createRegisterCheck(CONFIG, parseRelease('0.6.0'))!;
    const plain = createRegisterCheck(CONFIG)!;
    const rules = (text: string, registers: RegisterCheck, isRecord?: (path: string) => boolean): string[] =>
      analyseSources([{ path: 'review.md', text }], { registers, isRecord }).diagnostics.map((d) => d.rule);
    const log = (): boolean => true;
    for (const [rule, review] of Object.entries(FAILS_ALONE)) {
      const marked = `<!-- @spec-history -->\n\n${review}`;
      // An ordinary run reads a log as history (ADR-0011) ...
      expect(rules(review, plain, log), rule).toEqual([]);
      expect(rules(marked, plain), rule).toEqual([]);
      // ... and a release run holds it to the release all the same, as
      // `historyPatterns` and `@spec-history` are the configuration's.
      expect(rules(review, release, log), rule).toEqual([rule]);
      expect(rules(marked, release), rule).toEqual([rule]);
    }
    // A finding that does not decide the release is exempt there as anywhere.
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
      expect(await reported()).toEqual([EXIT_FAILED, ['malformed-release-target error', 'duplicate-key error', 'unmet-release-target error']]);
      // The register is no log here: the key's first holder is, and the
      // second row, left out of the graph, has no finding but this one.
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], historyPatterns: ['journal.md'], registers: CONFIG }));
      await writeFile(`${root}/journal.md`, '---\nid: refund-limit\n---\n\n# Journal\n');
      await writeFile(`${root}/review.md`, register('| `refund-limit` | Over. | open (before v0.6.0) |'));
      expect(await reported()).toEqual([EXIT_FAILED, ['duplicate-key error']]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  for (const rule of RELEASE_RULES) {
    it(`fails on ${rule} whatever strict, the configuration and a baseline say, and only a --rule for the run lowers it`, async () => {
      const root = `tests/fixtures/.tmp/release-gate-${rule}-${process.pid}`;
      const review = FAILS_ALONE[rule]!;
      await rm(root, { recursive: true, force: true });
      try {
        await mkdir(root, { recursive: true });
        const configure = (extra: object) => writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], registers: CONFIG, ...extra }));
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
        const check = createRegisterCheck(CONFIG, parseRelease('0.6.0'))!;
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
