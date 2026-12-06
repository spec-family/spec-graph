/**
 * The gate on a release tag (scripts/release.mjs).
 *
 * A tag is what publishes (ADR-0021), and npm never lets a version number be
 * used again, so every mistake this catches is one that cannot be taken back:
 * a tag that names a version the package does not have, notes that describe a
 * different release, a candidate arriving as the default install. The check
 * runs before anything is built, and these tests are what say it is right.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { changelogSection, releaseOf } from '../scripts/release.mjs';

const CHANGELOG = [
  '# Changelog',
  '',
  'Notable changes, newest first.',
  '',
  '## Unreleased',
  '',
  '- Something not yet released.',
  '',
  '## [0.2.0] - 2026-10-01',
  '',
  'A feature.',
  '',
  '### Fixed',
  '',
  '- A defect.',
  '',
  '## 0.2.0-rc.1',
  '',
  '- The candidate.',
  '',
  '## 0.1.1',
  '',
  '## 0.1.0',
  '',
  'The first release.',
  '',
].join('\n');

describe('a tag that names a release', () => {
  it('is accepted with the notes and the dist-tag the workflow publishes under', () => {
    expect(releaseOf('v0.1.0', '0.1.0', CHANGELOG)).toEqual({ version: '0.1.0', distTag: 'latest', notes: 'The first release.' });
  });

  it('sends a prerelease to next, so no upgrade picks it up by accident', () => {
    // `npm install @spec-family/spec-graph` with no version takes `latest`.
    expect(releaseOf('v0.2.0-rc.1', '0.2.0-rc.1', CHANGELOG)).toEqual({
      version: '0.2.0-rc.1',
      distTag: 'next',
      notes: '- The candidate.',
    });
  });
});

describe('a tag that names no release', () => {
  it('is refused when it disagrees with the version, and says which way to fix it', () => {
    // Either could be the mistake, so the message names both and picks neither.
    expect(releaseOf('v0.1.1', '0.1.0', CHANGELOG)).toBe(
      "the tag v0.1.1 does not name the package's version 0.1.0: tag v0.1.0, or change the version",
    );
  });

  it('is refused without the v, rather than read as the version it resembles', () => {
    expect(releaseOf('0.1.0', '0.1.0', CHANGELOG)).toContain('does not name');
  });

  it('is refused when the changelog has nothing to say about the version', () => {
    expect(releaseOf('v0.3.0', '0.3.0', CHANGELOG)).toBe(
      'CHANGELOG.md has no "## 0.3.0" section with text in it; describe the release before tagging it',
    );
  });

  it('is refused when the section exists and is empty, which reads as done and is not', () => {
    expect(releaseOf('v0.1.1', '0.1.1', CHANGELOG)).toContain('no "## 0.1.1" section');
  });
});

describe('the notes a version heading covers', () => {
  it('run to the next heading of its level, keeping the ones below it', () => {
    // The sections in this file are a lead paragraph and then `###` headings;
    // a stricter reading would publish the first paragraph and drop the rest.
    expect(changelogSection(CHANGELOG, '0.2.0')).toBe('A feature.\n\n### Fixed\n\n- A defect.');
  });

  it('stop at a top-level heading too, and survive CRLF', () => {
    expect(changelogSection('## 1.0.0\r\n\r\n- a\r\n# Appendix\r\ny\r\n', '1.0.0')).toBe('- a');
  });

  it('come from the version asked for, not from one that starts the same way', () => {
    expect(changelogSection('## 0.1.0-rc.1\n\nx\n', '0.1.0')).toBeNull();
    expect(changelogSection('## 0.1.00\n\nx\n', '0.1.0')).toBeNull();
  });

  it('come from a version heading, not from a subsection that happens to be numbered', () => {
    expect(changelogSection('### 0.1.0\n\nx\n', '0.1.0')).toBeNull();
  });

  it('are read under a bracketed heading with a date as readily as a bare one', () => {
    // This file writes `## 0.8.0`; Keep a Changelog writes `## [0.8.0] - date`.
    // Both name the same release, and a release should not turn on which.
    expect(changelogSection('## [0.2.0] - 2026-10-01\n\nx\n', '0.2.0')).toBe('x');
    expect(changelogSection('## 0.2.0\n\nx\n', '0.2.0')).toBe('x');
  });
});

describe('this repository', () => {
  it('describes the version package.json names', () => {
    // The workflow refuses a tag without notes, an hour after the pull request
    // that should have caught it. This fails on that pull request instead.
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    expect(releaseOf(`v${version}`, version, readFileSync('CHANGELOG.md', 'utf8'))).toMatchObject({ version });
  });
});

/**
 * A workflow read as it is written here: blocks by indentation, two spaces a
 * level, without comments or blank lines. A test compares a whole block, so a
 * line this reading cannot follow fails that test and does not pass unread.
 */
const written = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replace(/(?:^|\s)#.*$/, '').trimEnd())
    .filter((line) => line !== '');

/** The lines under a key that stands at the margin of `lines`, with their two spaces taken off. */
function under(lines: readonly string[], key: string): string[] {
  const from = lines.findIndex((line) => line === `${key}:` || line.startsWith(`${key}: `));
  if (from === -1) return [];
  const block: string[] = [];
  for (const line of lines.slice(from + 1)) {
    if (!line.startsWith(' ')) break;
    block.push(line.slice(2));
  }
  return block;
}

describe("the release's CI", () => {
  const release = under(written(readFileSync('.github/workflows/release.yml', 'utf8')), 'jobs');
  const ci = written(readFileSync('.github/workflows/ci.yml', 'utf8'));

  it("is main's run of the commit it publishes, read and not run again, and only a push to main's (ADR-0021, amended 2026-12-06)", () => {
    const job = under(release, 'ci');
    expect(job.filter((line) => line.startsWith('uses:'))).toEqual([]);
    // The one permission more than the workflow's: reading the runs.
    expect(under(job, 'permissions')).toEqual(['actions: read']);
    const script = job.join('\n');
    expect(script).toContain('actions/workflows/ci.yml/runs?head_sha=$GITHUB_SHA&event=push&branch=main');
    expect(script).toContain('select(.event == "push" and .head_branch == "main")');
    // A run by hand is no run of main's, whatever commit it names.
    expect(script).not.toContain('workflow_dispatch');
    expect(script).toContain("Re-run main's CI run for this commit (Actions, the run, Re-run jobs), then re-run this job.");
    expect(under(release, 'pack')[0]).toBe('needs: [ci, sweep]');
  });

  // The step is run where the workflow runs it, on Linux and in its bash,
  // with jq; elsewhere bash is another bash, or there is none.
  it.runIf(process.platform === 'linux')('waits ten minutes for a run that is not there yet, and fails at once on one that ended otherwise', () => {
    const job = under(release, 'ci');
    const at = job.findIndex((line) => line.trim() === 'run: |');
    const indent = (job[at] ?? '').indexOf('run:') + 2;
    const body: string[] = [];
    for (const line of job.slice(at + 1)) {
      if (line.length - line.trimStart().length < indent) break;
      body.push(line.slice(indent));
    }
    const script = body.join('\n');
    expect(script).toContain('gh api ');
    const run = (status: string, conclusion: string | null): string => JSON.stringify({ event: 'push', head_branch: 'main', status, conclusion, html_url: `u-${conclusion ?? status}` });
    /** The step, with gh answering each call with the next of `answers` (the last again past the end), and sleep saying how long. */
    const outcome = (answers: string[]): { status: number | null; slept: number[]; said: string } => {
      const dir = mkdtempSync(join(tmpdir(), `spec-graph-release-wait-${process.pid}-`));
      try {
        answers.forEach((answer, i) => writeFileSync(join(dir, String(i)), answer));
        const driver = [
          `gh() { n=$(cat "$DIR/n" 2>/dev/null || echo 0); echo $((n + 1)) > "$DIR/n"; if [ "$n" -ge ${answers.length} ]; then n=${answers.length - 1}; fi; cat "$DIR/$n"; }`,
          'sleep() { echo "slept $1"; }',
          'export GITHUB_STEP_SUMMARY="$DIR/summary" GITHUB_SHA=abc GITHUB_REPOSITORY=o/r',
          'set -e',
          script,
        ].join('\n');
        const bash = spawnSync('bash', ['-c', driver], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', DIR: dir } });
        const slept = (bash.stdout ?? '').split('\n').flatMap((line) => (/^slept (\d+)$/.exec(line) === null ? [] : [Number(line.slice(6))]));
        return { status: bash.status, slept, said: bash.stdout ?? '' };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    // Not listed yet, then running, then passed.
    const late = outcome(['[]', '[]', `[${run('in_progress', null)}]`, `[${run('completed', 'success')}]`]);
    expect([late.status, late.slept]).toEqual([0, [30, 30, 60]]);
    // Never there: twenty waits of thirty seconds, then the failure that says so.
    const never = outcome(['[]']);
    expect(never.status).toBe(1);
    expect(never.slept).toEqual(Array.from({ length: 20 }, () => 30));
    expect(never.said).toContain('no run of a push to main, ten minutes on');
    // Cancelled or failed: at once, and the run named.
    for (const ended of ['cancelled', 'failure']) {
      const one = outcome([`[${run('completed', ended)}]`]);
      expect([one.status, one.slept], ended).toEqual([1, []]);
      expect(one.said, ended).toContain(`${ended} u-${ended}`);
    }
  });

  it('has a run of every commit main was pushed to: no push there ends the run of the one before, and nothing calls CI', () => {
    expect(under(ci, 'on')).toEqual(['push:', '  branches: [main]', 'pull_request:', 'workflow_dispatch:']);
    expect(under(ci, 'concurrency')).toEqual(['group: ci-${{ github.event.pull_request.number || github.sha }}', "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"]);
  });
});
