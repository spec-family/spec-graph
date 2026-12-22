import { describe, expect, it } from 'vitest';

import { applyBaseline, formatBaseline, parseBaseline } from '../src/baseline.js';
import { EXIT_ERROR, EXIT_FAILED, EXIT_OK, main } from '../src/cli.js';
import { parseConfig } from '../src/config.js';
import { compareVersions, createRegisterCheck, isMajor, parseRelease, RELEASE_RULES, releaseTargetOf, summariseRegisters, type Version } from '../src/registers.js';
import { formatJson, formatReport } from '../src/report.js';
import { analyseSources } from '../src/runner.js';
import type { RegistersConfig } from '../src/types.js';

/**
 * A register row that names the release it must be closed before, and the
 * `check --release` run that gates it (ADR-0032).
 */

const CONFIG: RegistersConfig = {
  files: ['review.md'],
  statuses: { open: {}, proposed: {}, decided: {}, done: { closes: true } },
};
const header = ['| Key | Problem | Status |', '| :--- | :--- | :--- |'];
const register = (...rows: string[]): string => ['# Review', '', ...header, ...rows, ''].join('\n');
const version = (text: string): Version => parseRelease(text)!;

/** What a report holds past what `analysed` answers, none of it read here. */
const REST_OF_REPORT = {
  files: [],
  summary: { documents: 0, items: 0, edges: 0, openObligations: 0, errors: 0, warnings: 0, infos: 0, durationMs: 0 },
  problems: [],
  ok: true,
};

function analysed(review: string, release: string | null = null, config: RegistersConfig = CONFIG) {
  const check = createRegisterCheck(config, release === null ? null : version(release))!;
  const result = analyseSources([{ path: 'review.md', text: review }], { registers: check });
  return { check, ...result };
}

const findings = (review: string, release: string | null = null, config: RegistersConfig = CONFIG): string[] =>
  analysed(review, release, config)
    .diagnostics.filter((d) => d.rule === 'unmet-release-target' || d.rule === 'malformed-release-target')
    .map((d) => `${d.rule} ${d.severity} ${d.at.span.start.line}:${d.at.span.start.column}: ${d.message}`);

const hints = (review: string, release: string | null = null, config: RegistersConfig = CONFIG): string[] =>
  analysed(review, release, config)
    .diagnostics.filter((d) => d.rule === 'unmet-release-target' || d.rule === 'malformed-release-target')
    .map((d) => d.hint ?? '');

describe('a release target', () => {
  it('is (before vX.Y.Z) anywhere in the status cell, in any case and with any spaces inside', () => {
    const read = (cell: string) => {
      const { target, malformed } = releaseTargetOf(cell);
      return [target === null ? null : [target.major, target.minor, target.patch], malformed.length];
    };
    expect(read('decided (before v0.6.0)')).toEqual([[0, 6, 0], 0]);
    expect(read('decided (Before  V12.30.4 )')).toEqual([[12, 30, 4], 0]);
    expect(read('done: [refunds](spec/refunds.md) (before v1.0.0) since May')).toEqual([[1, 0, 0], 0]);
    expect(read('open(before\tv0.0.10)')).toEqual([[0, 0, 10], 0]);
    expect(read('( before v2.0.0)')).toEqual([[2, 0, 0], 0]);
  });

  it('is none where nothing opens with the word before', () => {
    for (const cell of ['decided', 'decided before v0.6.0', 'decided (beforehand)', 'decided (as before v0.6.0)', 'decided (v0.6.0)', 'decided (beforev1.0.0)', '', null]) {
      expect(releaseTargetOf(cell)).toEqual({ target: null, malformed: [], more: 0 });
    }
  });

  it('is malformed where the word opens a parenthesis that is not one, and a malformed target is no target', () => {
    const malformed = (cell: string) => releaseTargetOf(cell);
    for (const [cell, text] of [
      ['decided (before 0.7)', '(before 0.7)'],
      ['decided (before v0.7)', '(before v0.7)'],
      ['decided (before v1.0.0-rc.1)', '(before v1.0.0-rc.1)'],
      ['decided (before v01.0.0)', '(before v01.0.0)'],
      ['decided (before v1.00.0)', '(before v1.00.0)'],
      ['decided (before v1.0.00)', '(before v1.0.00)'],
      ['decided (before the migration)', '(before the migration)'],
      ['decided (before v1.0.0 or so)', '(before v1.0.0 or so)'],
      ['decided (before)', '(before)'],
      ['decided (before v1.0.0  ', '(before v1.0.0'],
    ] as const) {
      expect(malformed(cell)).toEqual({ target: null, malformed: [{ text, second: false }], more: 0 });
    }
  });

  it('is one per row: a second is malformed, and the first that reads is the target', () => {
    expect(releaseTargetOf('decided (before v1.0.0) (before v0.9.0)')).toEqual({
      target: { major: 1, minor: 0, patch: 0 },
      malformed: [{ text: '(before v0.9.0)', second: true }],
      more: 0,
    });
    expect(releaseTargetOf('decided (before 0.9) (before v1.0.0)')).toEqual({
      target: { major: 1, minor: 0, patch: 0 },
      malformed: [{ text: '(before 0.9)', second: false }],
      more: 0,
    });
  });

  it('is closed by the first parenthesis after it, one inside another by the same one', () => {
    expect(releaseTargetOf('open) (before (before v1.0.0) b) (before 0.7) (before x')).toEqual({
      target: { major: 1, minor: 0, patch: 0 },
      malformed: [
        { text: '(before (before v1.0.0)', second: false },
        { text: '(before 0.7)', second: false },
        { text: '(before x', second: false },
      ],
      more: 0,
    });
  });

  it('is looked for past the malformed ones that are kept, and the rest are counted', () => {
    const read = (cell: string) => {
      const { target, malformed, more } = releaseTargetOf(cell);
      return [target === null ? null : target.minor, malformed.length, malformed.at(-1)!.text, more];
    };
    const opened = (count: number) => Array.from({ length: count }, (_, i) => `(before ${i + 1})`).join(' ');
    expect(read(opened(8))).toEqual([null, 8, '(before 8)', 0]);
    expect(read(opened(9))).toEqual([null, 8, '(before 8)', 1]);
    expect(read(`${opened(9)} (before v0.6.0)`)).toEqual([6, 8, '(before 8)', 1]);
    // A second target that reads is one of them.
    expect(read(`${opened(8)} (before v0.6.0) (before v0.7.0)`)).toEqual([6, 8, '(before 8)', 1]);
    expect(read(`(before v0.6.0) ${'(before v0.7.0) '.repeat(10)}`)).toEqual([6, 8, '(before v0.7.0)', 2]);
  });
});

describe('a release a run gates', () => {
  it('is three numbers as semver writes them, with a v or without, and nothing after', () => {
    expect(parseRelease('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseRelease('v0.10.0')).toEqual({ major: 0, minor: 10, patch: 0 });
    expect(parseRelease('V2.0.0')).toEqual({ major: 2, minor: 0, patch: 0 });
    for (const text of ['1.2', '1.2.3.4', '1.2.3-rc.1', '1.2.3+build', '01.2.3', '1.02.3', '1.2.03', 'vv1.2.3', 'x1.2.3', ' 1.2.3', '']) {
      expect(parseRelease(text)).toBeNull();
    }
  });

  it('is ordered by its numbers as numbers', () => {
    expect(compareVersions(version('0.10.0'), version('0.9.0'))).toBeGreaterThan(0);
    expect(compareVersions(version('0.9.9'), version('1.0.0'))).toBeLessThan(0);
    expect(compareVersions(version('1.2.3'), version('1.2.10'))).toBeLessThan(0);
    expect(compareVersions(version('1.3.0'), version('1.2.10'))).toBeGreaterThan(0);
    expect(compareVersions(version('1.2.3'), version('v1.2.3'))).toBe(0);
  });

  it('is a major one at X.0.0 with X at least 1, and never in 0.x', () => {
    expect(['1.0.0', '2.0.0', '0.0.0', '0.1.0', '1.1.0', '1.0.1'].map((text) => isMajor(version(text)))).toEqual([true, true, false, false, false, false]);
  });
});

describe('unmet-release-target', () => {
  const review = register(
    '| `refund-limit` | Over the capture. | decided (before v0.6.0) |',
    '| `refund-early` | Early. | proposed (before v0.5.0) |',
    '| `refund-later` | Later. | open (before v0.7.0) |',
    '| `refund-ten` | Ten. | open (before v0.10.0) |',
    '| `refund-done` | Done. | done (before v0.5.0) |',
    '| `refund-odd` | Odd. | shipped (before v0.6.0) |',
    '| `refund-none` | None. | decided |',
  );

  it('is never reported on an ordinary run', () => {
    expect(findings(review)).toEqual([]);
  });

  it('is each open row whose target is the release or an earlier one, an unknown status open too, a closed row never', () => {
    expect(findings(review, '0.6.0')).toEqual([
      'unmet-release-target error 5:40: "refund-limit" is decided and must be closed before v0.6.0, which the release 0.6.0 reaches',
      'unmet-release-target error 6:29: "refund-early" is proposed and must be closed before v0.5.0, which the release 0.6.0 reaches',
      'unmet-release-target error 10:25: "refund-odd" is shipped and must be closed before v0.6.0, which the release 0.6.0 reaches',
    ]);
    expect(hints(review, '0.6.0')[0]).toBe('close the row, or move its target past 0.6.0');
    expect(findings(review, '0.5.9').map((line) => line.split(':')[0])).toEqual(['unmet-release-target error 6']);
    expect(findings(review, '0.9.0').length).toBe(4);
    expect(findings(review, '0.10.0').length).toBe(5);
  });

  it('holds an untargeted open row to a major release only where the configuration says so', () => {
    const untargeted = { ...CONFIG, untargeted: 'major' as const };
    const rows = register('| `refund-none` | None. | decided |', '| `refund-blank` | Blank. | |', '| `refund-done` | Done. | done |', '| `refund-bad` | Bad. | open (before 0.7) |');
    expect(findings(rows, '1.0.0', untargeted)).toEqual([
      'unmet-release-target error 5:27: "refund-none" is decided and names no release target, and "registers.untargeted" holds such a row to the major release 1.0.0',
      'unmet-release-target error 6:1: "refund-blank" has no status and names no release target, and "registers.untargeted" holds such a row to the major release 1.0.0',
      'unknown-register-status',
      'unmet-release-target error 8:25: "refund-bad" is open and names no release target, and "registers.untargeted" holds such a row to the major release 1.0.0',
      'malformed-release-target warn 8:25: "refund-bad" opens a release target that does not read as (before vX.Y.Z): "(before 0.7)"',
    ].filter((line) => line !== 'unknown-register-status'));
    expect(hints(rows, '2.0.0', untargeted)[0]).toBe('close the row, or give it a target past 2.0.0, such as (before v3.0.0)');
    for (const release of ['0.6.0', '1.1.0', '1.0.1', '0.0.0']) {
      expect(findings(rows, release, untargeted).filter((line) => line.startsWith('unmet'))).toEqual([]);
    }
    expect(findings(rows, '1.0.0').filter((line) => line.startsWith('unmet'))).toEqual([]);
  });

  it('is lowered by --rule like any rule', () => {
    const { diagnostics } = analyseSources([{ path: 'review.md', text: review }], {
      registers: createRegisterCheck(CONFIG, version('0.6.0')),
      severities: { 'unmet-release-target': 'warn' },
    });
    expect(diagnostics.filter((d) => d.rule === 'unmet-release-target').map((d) => d.severity)).toEqual(['warn', 'warn', 'warn']);
  });

  it('names its row and no other, as malformed-release-target does, so a baseline holds each to its row', () => {
    const rows = register('| `refund-limit` | Over. | decided (before v0.6.0) (before 0.7) |');
    const reported = analysed(rows, '0.6.0').diagnostics.filter((d) => d.rule.endsWith('-release-target'));
    expect(reported.map((d) => [d.rule, d.nodes, d.related])).toEqual([
      ['unmet-release-target', ['refund-limit'], []],
      ['malformed-release-target', ['refund-limit'], []],
    ]);
  });
});

describe('malformed-release-target', () => {
  it('is a warning at the status cell, on an open row and a closed one, once for each parenthesis', () => {
    const review = register('| `refund-fee` | Fees. | open (before v0.7) (before later) |', '| `refund-done` | Done. | done (before v1.0) |', '| `refund-two` | Two. | open (before v1.0.0) (before v2.0.0) |');
    expect(findings(review)).toEqual([
      'malformed-release-target warn 5:26: "refund-fee" opens a release target that does not read as (before vX.Y.Z): "(before later)"',
      'malformed-release-target warn 5:26: "refund-fee" opens a release target that does not read as (before vX.Y.Z): "(before v0.7)"',
      'malformed-release-target warn 6:27: "refund-done" opens a release target that does not read as (before vX.Y.Z): "(before v1.0)"',
      'malformed-release-target warn 7:25: "refund-two" names a second release target, "(before v2.0.0)"',
    ]);
    expect(hints(review)).toEqual([
      'write it as (before vX.Y.Z), a v and three numbers, such as (before v1.2.0)',
      'write it as (before vX.Y.Z), a v and three numbers, such as (before v1.2.0)',
      'write it as (before vX.Y.Z), a v and three numbers, such as (before v1.2.0)',
      'a row is closed before one release: keep the earliest target and remove the other',
    ]);
  });

  it('is eight findings of a row at the most, and one that counts the rest and is told from them by nothing but what it says', () => {
    const many = (count: number, options = {}) => {
      const opened = Array.from({ length: count }, (_, i) => `(before ${i + 1})`).join(' ');
      return analyseSources([{ path: 'review.md', text: register(`| \`refund-fee\` | Fees. | open ${opened} |`) }], { registers: createRegisterCheck(CONFIG), ...options }).diagnostics;
    };
    expect(many(8).map((d) => d.message)).toEqual(
      Array.from({ length: 8 }, (_, i) => `"refund-fee" opens a release target that does not read as (before vX.Y.Z): "(before ${i + 1})"`),
    );
    const eleven = many(11);
    expect(eleven.slice(0, 8).map((d) => d.message)).toEqual(many(8).map((d) => d.message));
    expect(eleven.slice(8)).toEqual([
      {
        ...eleven[0],
        message: '"refund-fee" opens more release targets that are malformed, 3 past the 8 listed',
        hint: 'a row is closed before one release: keep one target, written as (before vX.Y.Z), and remove the others',
      },
    ]);
    expect(many(9).at(-1)!.message).toBe('"refund-fee" opens more release targets that are malformed, 1 past the 8 listed');
    // "maxRelated" is how many places a finding lists, and hides no target.
    expect(many(11, { maxRelated: 1 })).toEqual(eleven);
    expect(many(11, { severities: { 'malformed-release-target': 'error' } }).map((d) => d.severity)).toEqual(Array(9).fill('error'));
    expect(many(11, { severities: { 'malformed-release-target': 'off' } })).toEqual([]);
  });

  it('is not read in a register nobody configured', () => {
    const { diagnostics } = analyseSources([{ path: 'review.md', text: register('| `refund-fee` | Fees. | open (before v0.7) |') }]);
    expect(diagnostics.map((d) => d.rule)).toEqual([]);
  });
});

describe('a release run', () => {
  const lines = ['| `refund-done` | Done. | done (before v1.0) |', '| `refund-limit` | Over. | decided (before v0.6.0) |'];
  const rows = register(...lines);
  // A finding of another rule, which a baseline still holds in a release run.
  const withOdd = register(...lines, '| `refund-odd` | Odd. | weird |');

  it('holds no baseline over a release finding, and spends its entry all the same', () => {
    const { graph, diagnostics } = analysed(withOdd, '0.6.0');
    const recorded = parseBaseline(formatBaseline(graph, diagnostics), 'debt.json').baseline;
    const rules = (kept: readonly { rule: string }[]) => kept.map((d) => d.rule);
    expect(rules(diagnostics)).toEqual(['unmet-release-target', 'unknown-register-status', 'malformed-release-target']);

    const plain = applyBaseline(graph, diagnostics, recorded);
    expect([rules(plain.kept), plain.suppressed, plain.stale]).toEqual([[], 3, []]);

    const release = applyBaseline(graph, diagnostics, recorded, (d) => RELEASE_RULES.has(d.rule));
    expect([rules(release.kept), release.suppressed, release.stale]).toEqual([['unmet-release-target', 'malformed-release-target'], 1, []]);
  });

  it('fails on a malformed target on any row, whatever strict, the configuration and a baseline say, and only a --rule for the run lowers it', async () => {
    const { mkdir, rm, writeFile } = await import('node:fs/promises');
    const root = `tests/fixtures/.tmp/release-run-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      await mkdir(root, { recursive: true });
      const configure = (extra: object) => writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], registers: CONFIG, ...extra }));
      await configure({});
      await writeFile(`${root}/review.md`, rows);
      const run = async (...argv: string[]): Promise<{ code: number; out: string }> => {
        let out = '';
        const code = await main({ argv, cwd: `${process.cwd()}/${root}`, stdout: (text) => (out += text), stderr: () => {}, env: { NO_COLOR: '1', SPEC_GRAPH_ASCII: '1' }, isTTY: false });
        return { code, out };
      };
      const reported = async (...argv: string[]): Promise<[number, string[]]> => {
        const { code, out } = await run(...argv, '--format', 'json');
        return [code, JSON.parse(out).findings.map((d: { rule: string; severity: string }) => `${d.rule} ${d.severity}`)];
      };

      // The closed row's malformed target is a warning on a plain run, and
      // fails a release that no open row blocks.
      expect(await reported('check')).toEqual([EXIT_OK, ['malformed-release-target warning']]);
      expect(await reported('check', '--release', '0.5.0')).toEqual([EXIT_FAILED, ['malformed-release-target error']]);
      expect((await run('check', '--release', '0.5.0', '--rule', 'malformed-release-target=warn')).code).toBe(EXIT_OK);
      await configure({ severities: { 'malformed-release-target': 'off' } });
      expect(await reported('check')).toEqual([EXIT_OK, []]);
      expect(await reported('check', '--release', '0.5.0')).toEqual([EXIT_FAILED, ['malformed-release-target error']]);
      await configure({ strict: true });
      expect(await reported('check', '--release', '0.5.0', '--rule', 'malformed-release-target=warn')).toEqual([EXIT_OK, ['malformed-release-target warning']]);
      expect(await reported('check', '--release', '0.5.0')).toEqual([EXIT_FAILED, ['malformed-release-target error']]);

      // A plain check's findings, recorded, pass a plain check and not a
      // release, where every other rule still reads the baseline.
      await configure({});
      await writeFile(`${root}/review.md`, withOdd);
      expect((await run('check', '--record-baseline', 'debt.json')).code).toBe(EXIT_OK);
      expect(await reported('check', '--baseline', 'debt.json', '--ratchet')).toEqual([EXIT_OK, []]);
      expect(await reported('check', '--release', '0.5.0', '--baseline', 'debt.json', '--ratchet')).toEqual([EXIT_FAILED, ['malformed-release-target error']]);
      const lowered = await run('check', '--release', '0.5.0', '--baseline', 'debt.json', '--ratchet', '--rule', 'malformed-release-target=warn');
      expect(lowered.code).toBe(EXIT_OK);
      expect(lowered.out).toContain('1 accepted by debt.json');
      expect(lowered.out).not.toContain('no longer');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('waits on a target written after more malformed ones than are listed, alone where a --rule for the run passes over those', async () => {
    const { mkdir, rm, writeFile } = await import('node:fs/promises');
    const root = `tests/fixtures/.tmp/release-past-the-list-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      await mkdir(root, { recursive: true });
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], registers: CONFIG }));
      const reported = async (...argv: string[]): Promise<[number, string[]]> => {
        let out = '';
        const code = await main({ argv: ['check', ...argv, '--format', 'json'], cwd: `${process.cwd()}/${root}`, stdout: (text) => (out += text), stderr: () => {}, env: { NO_COLOR: '1' }, isTTY: false });
        return [code, JSON.parse(out).findings.map((d: { rule: string; severity: string }) => `${d.rule} ${d.severity}`)];
      };
      for (const count of [8, 9, 20]) {
        await writeFile(`${root}/review.md`, register(`| \`refund-fee\` | Fees. | open ${'(before later) '.repeat(count)}(before v0.6.0) |`));
        const listed = Array(Math.min(count, 9)).fill('malformed-release-target');
        const errors = listed.map((rule) => `${rule} error`);
        expect(await reported('--release', '0.6.0')).toEqual([EXIT_FAILED, [...errors, 'unmet-release-target error']]);
        expect(await reported('--release', '0.6.0', '--rule', 'malformed-release-target=off')).toEqual([EXIT_FAILED, ['unmet-release-target error']]);
        expect(await reported('--release', '0.6.0', '--rule', 'malformed-release-target=warn')).toEqual([
          EXIT_FAILED,
          ['unmet-release-target error', ...listed.map((rule) => `${rule} warning`)],
        ]);
        // Before the release the target names, the malformed ones alone fail
        // the run, the one that counts the rest with them.
        expect(await reported('--release', '0.5.0')).toEqual([EXIT_FAILED, errors]);
        expect((await reported('--release', '0.5.0', '--rule', 'malformed-release-target=warn'))[0]).toBe(EXIT_OK);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fails on a row the release waits on whatever strict and the configuration say, and only a --rule for the run lowers it (ADR-0032, amended 2026-12-19)', async () => {
    const { mkdir, rm, writeFile } = await import('node:fs/promises');
    const root = `tests/fixtures/.tmp/release-unmet-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      await mkdir(root, { recursive: true });
      const configure = (extra: object) =>
        writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], registers: { ...CONFIG, untargeted: 'major' }, ...extra }));
      await writeFile(`${root}/review.md`, register('| `refund-limit` | Over. | decided (before v0.6.0) |', '| `refund-later` | Later. | proposed |'));
      const reported = async (...argv: string[]): Promise<[number, string[]]> => {
        let out = '';
        const code = await main({ argv: [...argv, '--format', 'json'], cwd: `${process.cwd()}/${root}`, stdout: (text) => (out += text), stderr: () => {}, env: { NO_COLOR: '1' }, isTTY: false });
        return [code, JSON.parse(out).findings.map((d: { rule: string; severity: string }) => `${d.rule} ${d.severity}`)];
      };

      for (const severity of ['off', 'warn', 'info']) {
        await configure({ severities: { 'unmet-release-target': severity } });
        expect(await reported('check', '--release', '0.6.0')).toEqual([EXIT_FAILED, ['unmet-release-target error']]);
        // The untargeted row blocks a major release, lowered or not.
        expect(await reported('check', '--release', '1.0.0')).toEqual([EXIT_FAILED, ['unmet-release-target error', 'unmet-release-target error']]);
        expect(await reported('check', '--release', '0.6.0', '--rule', 'unmet-release-target=warn')).toEqual([EXIT_OK, ['unmet-release-target warning']]);
        expect(await reported('check', '--release', '0.6.0', '--rule', 'unmet-release-target=off')).toEqual([EXIT_OK, []]);
        // An ordinary check never reports the rule, and a release before the
        // target waits on nothing.
        expect(await reported('check')).toEqual([EXIT_OK, []]);
        expect(await reported('check', '--release', '0.5.0')).toEqual([EXIT_OK, []]);
      }
      await configure({ strict: true, severities: { 'unmet-release-target': 'warn' } });
      expect(await reported('check', '--release', '0.6.0')).toEqual([EXIT_FAILED, ['unmet-release-target error']]);
      expect(await reported('check', '--release', '0.6.0', '--rule', 'unmet-release-target=warn')).toEqual([EXIT_OK, ['unmet-release-target warning']]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('a row of 100,000 characters', () => {
  const long = (unit: string, size = 100_000): string => unit.repeat(size / unit.length);
  const key = `K-${'a'.repeat(50_000)}1`;

  // A finding for every one of these targets said up to 7,800 times the
  // register, and a check of the first ended in a RangeError: its report was
  // more than one string holds. A finding says its key twice, in its message
  // and its nodes, and quotes no more than the status.
  it.each<readonly [string, string, string]>([
    ['targets nothing closes', 'K-1', long('(before ')],
    ['targets nothing closes, under a long key', key, long('(before ', 50_000)],
    ['targets one parenthesis closes', 'K-1', `${long('(before ')})`],
    ['malformed targets', 'K-1', long('(before x) ', 99_000)],
    ['malformed targets, under a long key', key, long('(before x) ', 49_500)],
    ['second targets, under a long key', key, long('(before v1.0.0) ', 48_000)],
  ])('says no more of it than nine findings can: %s', (_, name, status) => {
    const review = register(`| ${name} | A | open ${status} |`);
    const result = analysed(review, '0.5.0');
    const { diagnostics } = result;
    expect(diagnostics.length).toBe(9);
    const said = diagnostics.reduce((sum, d) => sum + d.message.length + d.nodes.join('').length, 0);
    expect(said).toBeLessThan(9 * 2 * review.length);
    const report = { ...result, ...REST_OF_REPORT, release: '0.5.0', registers: summariseRegisters(result.corpus, result.check) };
    expect(JSON.parse(formatJson(report)).findings.length).toBe(9);
    expect(formatReport(report, { ascii: true })).toContain('more release targets that are malformed');
  });
});

describe('the open rows of a register', () => {
  const review = register(
    '| `refund-ten` | Ten. | open (before v0.10.0) |',
    '| `refund-nine` | Nine. | decided (before v0.9.0) |',
    '| `refund-also` | Also nine. | proposed (before V0.9.0) |',
    '| `refund-none` | None. | decided |',
    '| `refund-done` | Done. | done (before v0.1.0) |',
  );

  it('carry their targets, each target its open rows in version order, and the untargeted rows where they block a major', () => {
    const { check, corpus } = analysed(review, null, { ...CONFIG, untargeted: 'major' });
    expect(summariseRegisters(corpus, check)).toEqual([
      {
        file: 'review.md',
        rows: 5,
        statuses: { open: 1, proposed: 1, decided: 2, done: 1 },
        open: [
          { key: 'refund-ten', status: 'open', line: 5, target: '0.10.0' },
          { key: 'refund-nine', status: 'decided', line: 6, target: '0.9.0' },
          { key: 'refund-also', status: 'proposed', line: 7, target: '0.9.0' },
          { key: 'refund-none', status: 'decided', line: 8 },
        ],
        targets: [
          { version: '0.9.0', open: ['refund-nine', 'refund-also'] },
          { version: '0.10.0', open: ['refund-ten'] },
        ],
        untargeted: ['refund-none'],
      },
    ]);
    const plain = analysed(review);
    expect(Object.keys(summariseRegisters(plain.corpus, plain.check)[0]!)).toEqual(['file', 'rows', 'statuses', 'open', 'targets']);
    const none = analysed(register('| `refund-none` | None. | decided |'));
    expect(summariseRegisters(none.corpus, none.check)[0]!.targets).toEqual([]);
  });

  it('are printed one line per target and one for the untargeted rows, and a release run says its release in JSON', async () => {
    const { mkdir, rm, writeFile } = await import('node:fs/promises');
    const root = `tests/fixtures/.tmp/release-targets-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      await mkdir(root, { recursive: true });
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], registers: { ...CONFIG, untargeted: 'major' } }));
      await writeFile(`${root}/review.md`, review);
      const run = async (...argv: string[]): Promise<{ code: number; out: string; err: string }> => {
        let out = '';
        let err = '';
        const code = await main({
          argv,
          cwd: `${process.cwd()}/${root}`,
          stdout: (text) => (out += text),
          stderr: (text) => (err += text),
          env: { NO_COLOR: '1', SPEC_GRAPH_ASCII: '1' },
          isTTY: false,
        });
        return { code, out, err };
      };
      const plain = await run('check');
      expect(plain.code).toBe(EXIT_OK);
      expect(plain.out).toContain(
        '\ni review.md  4 open - open 1, proposed 1, decided 2, done 1\ni review.md  before v0.9.0: 2 open - refund-nine, refund-also\ni review.md  before v0.10.0: 1 open - refund-ten\ni review.md  untargeted: 1 open, blocking the next major - refund-none\n\n',
      );
      expect(Object.keys(JSON.parse((await run('check', '--format', 'json')).out))).not.toContain('release');

      const gated = await run('check', '--release', 'v0.9.0', '--format', 'json');
      expect(gated.code).toBe(EXIT_FAILED);
      const json = JSON.parse(gated.out);
      expect(json.release).toBe('0.9.0');
      expect(json.findings.map((d: { rule: string }) => d.rule)).toEqual(['unmet-release-target', 'unmet-release-target']);
      expect((await run('check', '--release', '0.8.1')).code).toBe(EXIT_OK);
      expect((await run('check', '--release', '1.0.0')).code).toBe(EXIT_FAILED);
      expect((await run('check', '--release', ' 0.8.1 ')).code).toBe(EXIT_OK);
      expect((await run('check', '--release=0.9.0')).code).toBe(EXIT_FAILED);
      expect((await run('check', '--release=0.8.1')).code).toBe(EXIT_OK);
      expect((await run('check', '--release', '0.9.0', '--release', 'v0.9.0')).code).toBe(EXIT_FAILED);

      const refused = async (argv: string[], message: string) => {
        const result = await run(...argv);
        expect(result.code).toBe(EXIT_ERROR);
        expect(result.err).toContain(message);
      };
      await refused(['check', '--release', '1.0.0-rc.1'], 'spec-graph: --release expects a release as three numbers, such as 1.2.0 or v1.2.0, got "1.0.0-rc.1"');
      await refused(['check', '--release', '1.0'], 'got "1.0"');
      await refused(['check', '--release', '0.9.0', '--release', '1.0.0'], '--release is given "0.9.0" and "1.0.0", and takes one value: give one of the two');
      await refused(['check', '--release', '1.0.0', '--record-baseline', 'debt.json'], '--release is given beside --record-baseline');
      await refused(['query', 'document', '--release', '1.0.0'], '--release belongs to check, not to query');
      await refused(
        ['check', '--no-config', '*.md', '--release', '1.0.0'],
        'spec-graph: --release gates the open rows of the registers a configuration names, and no configuration was read: a gate over no register passes every release\n  add "registers" to the configuration\n',
      );
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'] }));
      await refused(['check', '--release', '1.0.0'], 'configures none: a gate over no register passes every release');
      // Probe P3: patterns that only take files back name no register either (ADR-0035).
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], registers: { ...CONFIG, files: ['!review.md'] } }));
      await refused(['check', '--release', '1.0.0'], 'spec-graph: --release gates the open rows of the registers a configuration names, and .spec-graph.json configures none');
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['*.md'], registers: { ...CONFIG, files: ['review.md', '!draft.md'] } }));
      expect((await run('check', '--release', '0.8.1')).code).toBe(EXIT_OK);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('are in the report and the JSON of an analysis that holds them', () => {
    const { check, ...rest } = analysed(review, null, { ...CONFIG, untargeted: 'major' });
    const result = {
      ...rest,
      ...REST_OF_REPORT,
      registers: summariseRegisters(rest.corpus, check),
    };
    expect(formatReport(result, { ascii: true })).toContain('untargeted: 1 open, blocking the next major - refund-none');
    const two = analysed(register('| `refund-none` | None. | decided |', '| `refund-also` | Also. | open |'), null, { ...CONFIG, untargeted: 'major' });
    expect(formatReport({ ...result, registers: summariseRegisters(two.corpus, two.check) }, { ascii: true })).toContain(
      'untargeted: 2 open, blocking the next major - refund-none, refund-also',
    );
    expect(JSON.parse(formatJson({ ...result, release: '0.9.0' })).release).toBe('0.9.0');
  });
});

describe('"registers.untargeted"', () => {
  const problems = (registers: unknown): readonly string[] => parseConfig(JSON.stringify({ registers }), '.spec-graph.json').problems;

  it('is "major" and nothing else', () => {
    expect(parseConfig(JSON.stringify({ registers: { ...CONFIG, untargeted: 'major' } }), 'x').config.registers).toStrictEqual({ ...CONFIG, untargeted: 'major' });
    expect(parseConfig(JSON.stringify({ registers: CONFIG }), 'x').config.registers).toStrictEqual(CONFIG);
    for (const value of ['minor', 'Major', true, null, 1]) {
      expect(problems({ ...CONFIG, untargeted: value })).toEqual([
        '.spec-graph.json: "registers.untargeted" must be "major", for an open row with no release target to block the next major release',
      ]);
    }
  });
});
