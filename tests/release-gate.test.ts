import { mkdir, rm, writeFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { formatBaseline } from '../src/baseline.js';
import { EXIT_FAILED, EXIT_OK, main } from '../src/cli.js';
import { createRegisterCheck, parseRelease, RELEASE_GATE, RELEASE_RULES, RELEASE_SEVERITIES } from '../src/registers.js';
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
