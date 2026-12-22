import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { describe, expect, it } from 'vitest';

import { EXIT_FAILED, EXIT_OK, main } from '../src/cli.js';
import { createWalkMatcher, DEFAULT_IGNORED_DIRECTORIES, mayHoldBeneath } from '../src/glob.js';
import { scanMarkdown } from '../src/markdown.js';
import { createRegisterCheck, parseRelease } from '../src/registers.js';
import { ACCOUNT_RULES, opensBlock, readTableLines, releaseAccount } from '../src/release-account.js';
import { analyseSources } from '../src/runner.js';
import { findSkippedRows } from '../src/sections.js';
import type { RegistersConfig, ReleaseAccount, RuleId, UncountedLine, UnreadRegister } from '../src/types.js';

/**
 * A release as an account of its registers (ADR-0035): what is there less
 * what was read, the table lines no counted row explains, and the counted
 * rows whose target does not read or that the release reaches. The cases
 * marked F1 to F6, S2, S3 and L1 are the review's.
 */

const NBSP = String.fromCharCode(0xa0);
const IDEOGRAPHIC = String.fromCharCode(0x3000);

const CONFIG: RegistersConfig = {
  files: ['review.md'],
  statuses: { open: {}, decided: {}, done: { closes: true } },
};
const HEADER = ['| Key | Problem | Status |', '| :--- | :--- | :--- |'];
/** A register whose header is on line 3, its delimiter on 4 and its rows from 5. */
const register = (...rows: string[]): string => ['# Review', '', ...HEADER, ...rows, ''].join('\n');
const CLOSED = register('| `refund-limit` | Over. | done |');

/** The account of a release 0.6.0 over these files, read from text. */
const accountOf = (sources: readonly { path: string; text: string }[], waived: readonly RuleId[] = []): ReleaseAccount =>
  analyseSources(sources, { registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))!, waived }).account!;
/** Each line the account found uncounted in review.md, as `line role cause`. */
const uncounted = (text: string): string[] => accountOf([{ path: 'review.md', text }]).uncounted.map(({ line, role, cause }) => `${line} ${role} ${cause}`);

describe('a line that opens a block GitHub ends a table at', () => {
  it('is a heading or a fence opener, read past block-quote markers', () => {
    const opens = ['#', '# Next', '#\tNext', '###### Next', '   ### Next', '```', '````md', '~~~', ' ~~~~ text', '> ## Next', '>    # Next', '> > # Next', '>## Next', '~~~ a`b', '~~~`', '> ```js'];
    expect(opens.filter((line) => !opensBlock(line))).toEqual([]);
    const not = ['', '>', '> ', '#1 | a', '#######', '####### Next', '#x', '    # Next', '>     # Next', '``', ' ``', '~~', '...', '| a | b |', 'Signed off.', '```a`b', '``` `', '```md`', '> ```a`b', '````` ```'];
    expect(not.filter((line) => opensBlock(line))).toEqual([]);
  });
});

describe('the naive reader', () => {
  const roles = (text: string): [number, string][] => [...readTableLines(text)];

  it('takes a delimiter row under a line that is not blank for a header, and its body to the next blank line', () => {
    expect(roles('Title\n\n| a | b |\n| :- | -: |\n| 1 | 2 |\n| 3 | 4 |\n\nafter\n')).toEqual([
      [3, 'header'],
      [4, 'delimiter'],
      [5, 'body'],
      [6, 'body'],
    ]);
    // A line of spaces and tabs is blank, and ends the body.
    expect(roles('| a |\n| - |\n| 1 |\n \t \n| 2 |\n')).toEqual([
      [1, 'header'],
      [2, 'delimiter'],
      [3, 'body'],
    ]);
    // A body line is a body line whatever it looks like: a delimiter row there opens nothing.
    expect(roles('| a |\n| - |\n| - |\n| b |\n\n| c |\n| - |\n')).toEqual([
      [1, 'header'],
      [2, 'delimiter'],
      [3, 'body'],
      [4, 'body'],
      [6, 'header'],
      [7, 'delimiter'],
    ]);
  });

  it('keeps a body going over a line of no-break or ideographic spaces, which is not blank (F5, F6)', () => {
    for (const space of [NBSP, IDEOGRAPHIC]) {
      expect(roles(`| a |\n| - |\n${space}\n| 2 |\n`), space.charCodeAt(0).toString(16)).toEqual([
        [1, 'header'],
        [2, 'delimiter'],
        [3, 'body'],
        [4, 'body'],
      ]);
      // ... and such a line is a header over a delimiter row, as it is not blank.
      expect(roles(`${space}\n| - |\n`)).toEqual([
        [1, 'header'],
        [2, 'delimiter'],
      ]);
    }
  });

  it('strips every character trim removes, and block-quote markers, from a delimiter row (F4)', () => {
    for (const space of ['\t', NBSP, IDEOGRAPHIC, String.fromCharCode(0xfeff)]) {
      expect(roles(`| a | b |\n${space}|${space}:-${space}|${space}-:|${space}\n| 1 | 2 |\n`), space.charCodeAt(0).toString(16)).toEqual([
        [1, 'header'],
        [2, 'delimiter'],
        [3, 'body'],
      ]);
    }
    expect(roles('> > | a |\n> > | - |\n> > | 1 |\n')).toEqual([
      [1, 'header'],
      [2, 'delimiter'],
      [3, 'body'],
    ]);
  });

  it('numbers lines as the extractor does, at a lone carriage return too', () => {
    expect(roles('| a |\r\n| - |\r| 1 |\n| 2 |')).toEqual([
      [1, 'header'],
      [2, 'delimiter'],
      [3, 'body'],
      [4, 'body'],
    ]);
  });

  it('opens no table at a line that is no delimiter row, or one with nothing above it', () => {
    for (const text of [
      // Nothing above the delimiter row, or a blank line.
      '| - |\n| 1 |\n',
      '| a |\n\n| - |\n| 1 |\n',
      '| a |\n \t\n| - |\n',
      // A setext heading and front matter have no `|`.
      'Title\n---\n',
      '---\nid: a\n---\n',
      // No `-`, a letter, a backslash.
      '| a |\n|:|\n',
      '| a |\n| - | b |\n',
      '| a |\n| - \\| - |\n',
      // A line of markers or spaces alone has neither.
      'a\n>\n',
      `a\n${NBSP}\n`,
      'a\n> >\n',
    ]) {
      expect(roles(text), JSON.stringify(text)).toEqual([]);
    }
  });

  /** mulberry32: small, seeded, the same on every host. */
  const random = (seed: number): (() => number) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  it('alone sees every row line the extractor reads, over generated tables (M2)', () => {
    // Every character trim removes but the two that end a line.
    const spaces: string[] = [];
    for (let code = 0; code <= 0xffff; code += 1) {
      const c = String.fromCharCode(code);
      if (c.trim().length === 0 && c !== '\n' && c !== '\r') spaces.push(c);
    }
    const alphabet = ['|', '-', ':', '>', 'a', ' ', ...spaces];
    // Lines a table is made of, each written into at random.
    const shapes = ['|a|b|', 'a|b', '|-|-|', '-|-', '| :- | -: |', '|a|', '|-|', '> |a|', '> |-|', 'a', '|'];
    const pick = <T,>(rand: () => number, from: readonly T[]): T => from[Math.floor(rand() * from.length)]!;
    const rand = random(35);
    let rows = 0;
    let pastSpaces = 0;
    for (let n = 0; n < 3000; n += 1) {
      const lines: string[] = [];
      for (let count = 2 + Math.floor(rand() * 4); lines.length < count; ) {
        if (rand() < 0.15) {
          // A line of nothing but what trim removes.
          lines.push(Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(rand, spaces)).join(''));
          continue;
        }
        let line = pick(rand, shapes);
        for (let edits = Math.floor(rand() * 3); edits > 0; edits -= 1) {
          const at = Math.floor(rand() * (line.length + 1));
          line = line.slice(0, at) + pick(rand, alphabet) + line.slice(at);
        }
        lines.push(line);
      }
      const eol = pick(rand, ['\n', '\r\n', '\r']);
      const text = lines.join(eol) + eol;
      const naive = readTableLines(text);
      for (const table of scanMarkdown(text).tables) {
        for (const row of table.rows) {
          rows += 1;
          if (lines.slice(0, row.line - 1).some((line) => line.trim().length === 0)) pastSpaces += 1;
          expect(naive.get(row.line), JSON.stringify(text)).toBe('body');
        }
      }
    }
    // The generator reaches the extractor's tables, rows and all.
    expect([rows > 300, pastSpaces > 20]).toEqual([true, true]);
  });
});

describe('the uncounted leg', () => {
  it('passes a register whose every table line is a register table header, its delimiter row or a counted row', () => {
    expect(accountOf([{ path: 'review.md', text: CLOSED }])).toEqual({ unread: [], uncounted: [], malformed: [], blocking: [], waived: [], passed: true });
    // A register table with no rows reads as one, and the release waits on nothing in it (Q5).
    expect(accountOf([{ path: 'review.md', text: register() }]).passed).toBe(true);
    expect(accountOf([{ path: 'review.md', text: CLOSED.replaceAll('\n', '\r\n') }]).passed).toBe(true);
    // A register that holds its table in a block quote.
    expect(uncounted(['# Review', '', ...[...HEADER, '| `a` | Over. | done |'].map((line) => `> ${line}`), ''].join('\n'))).toEqual([]);
  });

  it('counts a row left out for its key, with a delimiter row under it, as the body line it is (F1)', () => {
    expect(uncounted(register('| `a` | Over. | done |', '| `a` | Again. | open (before v0.6.0) |', '| --- | --- | --- |'))).toEqual([
      '6 body left-out',
      '7 body placeholder',
    ]);
  });

  it('counts a row whose key names nothing as the body line it is (F2, L1)', () => {
    expect(uncounted(register('| `a` | Over. | done |', '| TBD | Lost. | open (before v0.6.0) |', '| - | - | - |'))).toEqual(['6 body placeholder', '7 body placeholder']);
    expect(uncounted(register('| <a id="refund-limit"></a> | Over. | open (before v0.6.0) |'))).toEqual(['5 body anchor-only']);
    expect(uncounted(register('|  | Over. | open (before v0.6.0) |'))).toEqual(['5 body empty']);
    expect(uncounted(register('| ?! | Over. | open (before v0.6.0) |'))).toEqual(['5 body punctuation']);
  });

  it('reads a delimiter row as the extractor trims it, with a tab, a no-break space or a lone carriage return in it (F4)', () => {
    const lost = '| TBD | Lost. | open (before v0.6.0) |';
    for (const delimiter of ['| :--- |\t:--- | :--- |', `| :--- |${NBSP}:--- | :--- |`]) {
      expect(uncounted(['# Review', '', HEADER[0], delimiter, lost, ''].join('\n')), delimiter).toEqual(['5 body placeholder']);
    }
    expect(uncounted(['# Review', '', ...HEADER, lost, ''].join('\r'))).toEqual(['5 body placeholder']);
  });

  it('counts the rows past a line of no-break or ideographic spaces, which ends no table on GitHub (F5, F6)', () => {
    for (const space of [NBSP, IDEOGRAPHIC]) {
      const account = accountOf([{ path: 'review.md', text: register('| `a` | Over. | done |', space, '| `b` | Again. | open (before v0.6.0) |') }]);
      expect(account.uncounted.map(({ line, role }) => `${line} ${role}`)).toEqual(['6 body', '7 body']);
      expect(account.passed).toBe(false);
    }
    // The extractor starts a register table past the line, and the reader
    // reads its header and delimiter row as body: lines no counted row
    // explains, of a table whose header is a register's all the same.
    expect(uncounted(register('| `a` | Over. | done |', NBSP, ...HEADER, '| `b` | Again. | done |'))).toEqual([
      '6 body looks-blank',
      '7 body not-counted',
      '8 body not-counted',
    ]);
  });

  it('counts the lines after a comment that never closes (L1)', () => {
    expect(uncounted(register('| `a` | Over. | done |', '<!-- hidden', '| `b` | Again. | open (before v0.6.0) |'))).toEqual([
      '6 body after-unclosed-comment',
      '7 body after-unclosed-comment',
    ]);
  });

  it('says a heading or a fence right under a table needs a blank line above it, as GitHub ends the table there', () => {
    const under = (line: string): string[] => uncounted(register('| `a` | Over. | done |', line));
    for (const line of ['#', '# Next', '#\tNext', '###### Next', '   ### Next', '```', '```md', '~~~', ' ~~~~ text']) {
      expect(under(line), line).toEqual(['6 body heading-or-fence']);
    }
    // A run of seven, no space after the run, code by its indent, two
    // backticks, and a run of another mark open nothing.
    for (const line of ['#######', '#x', '    # Next', '``', ' ``', '...']) {
      expect(under(line), line).toEqual(['6 body not-counted']);
    }
    // A row whose key starts with `#` is a row of the table, and counted.
    expect(under('#1 | a')).toEqual([]);
    // In a block quote, indentation counts from after a marker and its space.
    const quoted = (line: string): string[] =>
      uncounted(['# Review', '', ...[...HEADER, '| `a` | Over. | done |'].map((row) => `> ${row}`), line, ''].join('\n'));
    expect(quoted('> ## Next')).toEqual(['6 body heading-or-fence']);
    expect(quoted('>    # Next')).toEqual(['6 body heading-or-fence']);
    expect(quoted('>     # Next')).toEqual(['6 body not-counted']);
  });

  it('gives a heading in the middle of a body its own cause, and the lines after it theirs', () => {
    expect(uncounted(register('| `a` | Over. | done |', '## Next', ...HEADER, '| TBD | Lost. | open |'))).toEqual([
      '6 body heading-or-fence',
      '7 body not-counted',
      '8 body not-counted',
      '9 body placeholder',
    ]);
    // Only the line right under the table: GitHub has ended it there.
    expect(uncounted(register('| `a` | Over. | done |', '## Next', '### More'))).toEqual(['6 body heading-or-fence', '7 body not-counted']);
    // A `#` line in a fence, and the fence's closing line, are under no table on GitHub.
    expect(uncounted(register('| `a` | Over. | done |', '```sh', '# not a heading', '```'))).toEqual([
      '6 body heading-or-fence',
      '7 body not-counted',
      '8 body not-counted',
    ]);
  });

  it('names the first character of a line that looks blank and is not, and counts a line of spaces and tabs as blank', () => {
    const under = (line: string): readonly UncountedLine[] =>
      accountOf([{ path: 'review.md', text: register('| `a` | Over. | done |', line, '| `b` | Again. | done |') }]).uncounted.filter((entry) => entry.line === 6);
    const at = { file: 'review.md', line: 6, role: 'body' };
    const of = (...codes: number[]): string => String.fromCodePoint(...codes);
    // White space, characters a renderer leaves out, and a Braille pattern with no dots.
    for (const code of [0xb, 0xc, 0x85, 0xa0, 0x2003, 0x2028, 0x3000, 0xad, 0x200b, 0x2060, 0xfeff, 0x3164, 0x2800, 0xe0020]) {
      const character = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
      for (const line of [of(code), ` \t${of(code)}\t `, `> ${of(code)}`]) {
        expect(under(line), character).toEqual([{ ...at, cause: 'looks-blank', character }]);
      }
    }
    expect(under(of(0x20, 0x200b, 0xa0, 0x200b))).toEqual([{ ...at, cause: 'looks-blank', character: 'U+200B' }]);
    for (const line of ['', ' ', '\t', ' \t ']) expect(under(line), JSON.stringify(line)).toEqual([]);
    // The markers of a block quote and no more: no character to name.
    for (const line of ['>', '> ', ' > >\t']) expect(under(line), line).toStrictEqual([{ ...at, cause: 'looks-blank' }]);
    // Anything that shows, before the character, after it or beside the
    // markers. A `>` after other text is no marker, so it shows too.
    for (const line of [`${NBSP}x`, `x${NBSP}`, '> x', `${NBSP}>`, '-', of(0x1f600), of(0xfffd)]) {
      expect(under(line), line).toEqual([{ ...at, cause: 'not-counted' }]);
    }
  });

  it('gives a line that looks blank the cause that says more, where there is one', () => {
    // An empty key cell, a table of another kind, and a comment that never closes.
    expect(uncounted(register('| `a` | Over. | done |', '| |'))).toEqual(['6 body empty']);
    expect(uncounted([CLOSED, '| Name | Value |', '| --- | --- |', '| a | b |', `|${NBSP}|`, ''].join('\n')).at(-1)).toBe('10 body not-a-register-table');
    expect(uncounted(register('| `a` | Over. | done |', '<!-- hidden', NBSP))).toEqual([
      '6 body after-unclosed-comment',
      '7 body after-unclosed-comment',
    ]);
  });

  it('says what to do with a line that looks blank, where the table goes on and where it ends', () => {
    const open = '| `b` | Again. | open (before v0.6.0) |';
    for (const form of ['any', 'strict'] as const) {
      const registers = createRegisterCheck({ ...CONFIG, form }, parseRelease('0.6.0'))!;
      const run = (...rows: string[]) => analyseSources([{ path: 'review.md', text: register('| `a` | Over. | done |', ...rows) }], { registers });
      const said = (...rows: string[]): string[] =>
        run(...rows)
          .diagnostics.filter((d) => d.rule === 'uncounted-register-row')
          .map((d) => `${d.target} ${d.message} | ${d.hint}`);
      const line = 'this table row in a register is no row the run counted, so no release can gate it: ';
      // GitHub ends the table at some of these and not at others, so the
      // reason says what holds of each: the release reads on past it.
      for (const blank of [NBSP, `\t${NBSP}`, `    ${NBSP}`, `> ${NBSP}`]) {
        expect(said(blank), form).toEqual([
          `review.md:6 ${line}it looks blank and holds U+00A0, so it is no blank line, and the release reads on past it | delete it where the table goes on, or make it an empty line where the table ends`,
        ]);
        expect(run(blank, open).account, form).toMatchObject({ uncounted: [{ line: 6 }, { line: 7 }], blocking: [], passed: false });
      }
      for (const blank of ['>', '> >', '    >']) {
        expect(said(blank), form).toEqual([
          `review.md:6 ${line}it holds nothing but ">", so it is no blank line, and the release reads on past it | delete it where the table goes on, or put an empty line in its place where the table ends`,
        ]);
        expect(run(blank, open).account, form).toMatchObject({ uncounted: [{ line: 6 }, { line: 7 }], blocking: [], passed: false });
      }
      // Following the hint, each way: the row under a deleted line is counted
      // and still open, and text under an empty line is no row of the table.
      expect(run(open).account, form).toMatchObject({ uncounted: [], blocking: [{ line: 6 }], passed: false });
      expect(run(NBSP, 'Text.').account, form).toMatchObject({ uncounted: [{ line: 6 }, { line: 7 }], passed: false });
      expect(run('', 'Text.').account, form).toMatchObject({ uncounted: [], passed: true });
    }
  });

  it('says of a heading right under a table that it needs a blank line above it', () => {
    const result = analyseSources([{ path: 'review.md', text: register('| `a` | Over. | done |', '## Next') }], {
      registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))!,
    });
    expect(result.diagnostics.filter((d) => d.rule === 'uncounted-register-row').map((d) => `${d.target} ${d.message} | ${d.hint}`)).toEqual([
      'review.md:6 this table row in a register is no row the run counted, so no release can gate it: it opens a heading or a code fence, where GitHub ends the table | put a blank line above it: GitHub ends the table at this line, but the release reads on to a blank line',
    ]);
  });

  it('refuses a table whose header is no register table header, rows and all (Q3)', () => {
    const other = ['| Name | Value |', '| --- | --- |'];
    expect(uncounted([CLOSED, ...other, '| a | b |', ''].join('\n'))).toEqual([
      '7 header not-a-register-table',
      '8 delimiter not-a-register-table',
      '9 body not-a-register-table',
    ]);
    expect(uncounted([CLOSED, ...other, ''].join('\n'))).toEqual(['7 header not-a-register-table', '8 delimiter not-a-register-table']);
  });

  it('counts a register table header written as a row of the table above, and the delimiter row under it', () => {
    const text = register('| `a` | Over. | done |', ...HEADER, '| `b` | Again. | open (before v0.6.0) |');
    // The header is a row the graph counts, with a key `Key`; the delimiter
    // row under it is a row whose key names nothing.
    expect(uncounted(text)).toEqual(['7 body punctuation']);
  });

  it('counts a register row left out for a key a log holds (S2)', () => {
    const account = accountOf([
      { path: 'journal.md', text: '---\nid: refund-limit\n---\n\n# Journal\n' },
      { path: 'review.md', text: register('| `refund-limit` | Over. | open (before v0.6.0) |') },
    ]);
    expect(account.uncounted).toEqual([{ file: 'review.md', line: 5, role: 'body', cause: 'left-out' }]);
    expect(account.blocking).toEqual([]);
  });

  it('counts a pipe table in a fence in a register, which it cannot tell from one outside', () => {
    expect(uncounted([CLOSED, '```md', '| a | b |', '| - | - |', '| 1 | 2 |', '```', ''].join('\n'))).toEqual([
      '8 header not-counted',
      '9 delimiter not-counted',
      '10 body not-counted',
      // The fence's closing line is no blank line, and so a body line.
      '11 body not-counted',
    ]);
    // A comment that closes hides nothing after it.
    expect(uncounted(['<!-- A note. -->', CLOSED, '```md', '| a | b |', '| - | - |', '```', ''].join('\n'))).toEqual([
      '9 header not-counted',
      '10 delimiter not-counted',
      '11 body not-counted',
    ]);
  });

  it('counts every row line the extractor read, where the reader saw none, in line order', () => {
    // Text the reader sees no first table in, and the scan that read both.
    const text = register('| `a` | Over. | done |', '| TBD | Lost. | open |', '', '# More', '', ...HEADER, '| - | Lost. | open |');
    const hidden = text.replace('| :--- | :--- | :--- |', '| :--- | x | :--- |');
    const check = createRegisterCheck(CONFIG, parseRelease('0.6.0'))!;
    const { corpus } = analyseSources([{ path: 'review.md', text }], { registers: check });
    const account = releaseAccount({ registers: [{ path: 'review.md', scanned: { ...scanMarkdown(text), text: hidden } }], corpus, check, unread: [], waived: [] });
    expect(account.uncounted.map(({ line, role }) => `${line} ${role}`)).toEqual(['6 body', '12 body']);
  });

  it('says a heading left out for its id under a table is no row left out for its key', () => {
    // A heading right under a row is a body line to the reader, as GitHub
    // ends the table there; its region's id is another's, which loses no row.
    const sources = [
      { path: 'a-plan.md', text: '# Plan\n\n## ADR-0007: Sharding\n\nStatus: Accepted\n' },
      { path: 'review.md', text: ['# Review', '', ...HEADER, '| `a` | Over. | done |', '## ADR-0007: Sharding', '', 'Status: Accepted', ''].join('\n') },
    ];
    expect(accountOf(sources).uncounted).toEqual([{ file: 'review.md', line: 6, role: 'body', cause: 'heading-or-fence' }]);
    // The heading's own collision leaves its region out, and nothing in it is checked.
    const result = analyseSources(sources, { registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))! });
    expect(result.diagnostics.filter((d) => d.rule === 'duplicate-id').map((d) => d.message)).toEqual([
      '"ADR-0007" is already the id of a-plan.md:3:1, so this region is left out of the graph: nothing in it is checked',
    ]);
  });

  it('says of each line no counted row explains why no release can gate it, and what to do', () => {
    const text = [
      '# Review',
      '',
      ...HEADER,
      '|  | Lost. | open |',
      '| <a id="x"></a> | Lost. | open |',
      '| TBD | Lost. | open |',
      '| ?! | Lost. | open |',
      '| `a` | Over. | done |',
      '| `a` | Again. | done |',
      'Signed off.',
      '',
      '| a | b |',
      '| - | - |',
      '| c | d |',
      '',
      '<!--',
      ...HEADER,
      '| `b` | Over. | done |',
      '',
    ].join('\n');
    const said = (severities: object): string[] =>
      analyseSources([{ path: 'review.md', text }], { registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))!, severities })
        .diagnostics.filter((d) => d.rule === 'uncounted-register-row')
        .map((d) => `${d.at.span.start.line}-${d.at.span.end.line} ${d.target} [${d.nodes.join()}] ${d.message} | ${d.hint}`);
    const line = (n: number, role: string, why: string, hint: string): string =>
      `${n}-${n} review.md:${n} [] this ${role} in a register is no row the run counted, so no release can gate it: ${why} | ${hint}`;
    const foreign = ["its table's header is not a register's", "give the table a register's header, or move it out of the register"] as const;
    const hidden = ['a comment above it never closes, so nothing after the comment is read', 'close the comment with -->'] as const;
    const leftOut = line(10, 'table row', "its key is already another's, so the row is left out", 'give the row a key of its own');
    const rest = [
      line(11, 'table row', 'nothing read it as a register row', "write it as a row of the register's table, or move it out of the register"),
      line(13, 'table header', ...foreign),
      line(14, "table's delimiter row", ...foreign),
      line(15, 'table row', ...foreign),
      line(18, 'table header', ...hidden),
      line(19, "table's delimiter row", ...hidden),
      line(20, 'table row', ...hidden),
    ];
    const keyless = [
      line(5, 'table row', 'its key cell is empty', 'give the row its key'),
      line(6, 'table row', 'its key cell holds an anchor and no key', 'write the key after the anchor, or as it'),
      line(7, 'table row', 'its key cell holds a placeholder, which names no row', 'give the row its key'),
      line(8, 'table row', 'its key cell holds no letter or digit', 'give the row a key with a letter or a digit in it'),
    ];
    expect(said({ 'duplicate-key': 'warn' })).toEqual([...keyless, leftOut, ...rest]);
    // A duplicate-key at error claims its own line, and no other.
    expect(said({})).toEqual([...keyless, ...rest]);
  });

  it('says a register-shaped table outside the registers holds ids, not keys', () => {
    const notes = { path: 'notes.md', text: ['# Notes', '', ...HEADER, '| `a` | Over. | done |', '| `a` | Again. | done |', ''].join('\n') };
    const result = analyseSources([notes, { path: 'review.md', text: CLOSED }], { registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))! });
    expect(result.diagnostics.map((d) => `${d.rule} ${d.at.file}:${d.at.span.start.line}`)).toEqual(['duplicate-id notes.md:6']);
  });

  it('keeps out a register under each directory the walk skips by the pattern its hint names, and keeps every other register (L1)', () => {
    for (const directory of DEFAULT_IGNORED_DIRECTORIES.filter((name) => !['.git', '.hg', '.svn'].includes(name))) {
      const path = `packages/a/${directory}/docs/review.md`;
      const [finding] = analyseSources([], {
        registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))!,
        unreadRegisters: [{ reason: 'left-out', path, directories: [directory] }],
      }).diagnostics;
      const pattern = /^add "([^"]*)" to "registers\.files" where it is not a register of yours, or /.exec(finding!.hint ?? '')?.[1];
      expect(pattern).toBe(`!**/${directory}/**`);
      const kept = createRegisterCheck({ ...CONFIG, files: ['**/review.md', pattern!] })!;
      expect([path, `${directory}/review.md`, `a/b/${directory}/c/d/review.md`].filter(kept.isRegister)).toEqual([]);
      const others = ['review.md', 'docs/review.md', `docs/${directory}x/review.md`, `docs/x${directory}/review.md`, `${directory}x/review.md`];
      expect(others.filter(kept.isRegister)).toEqual(others);
    }
  });

  it('says which directory the run could not list, apart from a register it could not read', () => {
    const result = analyseSources([{ path: 'review.md', text: CLOSED }], {
      registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))!,
      unreadRegisters: [
        { reason: 'unreadable', path: 'docs/locked', listing: true },
        { reason: 'unreadable', path: 'docs/x.md' },
      ],
    });
    expect(result.diagnostics.map((d) => `${d.message} | ${d.hint}`)).toEqual([
      'docs/locked is a directory a pattern of "registers.files" reaches into, and the run could not list it, so the release gates no register in it | let the run list it, or take it out of "registers.files"',
      'docs/x.md is a register "registers.files" names, and the run could not read it, so the release gates none of its rows | let the run read it, or take it out of "registers.files"',
    ]);
  });

  it('gives an unread register no line of its own, and lists a register with no register table as unread (L1)', () => {
    const misspelt = [{ path: 'review.md', text: ['# Review', '', '| Kye | Problem | Stauts |', '| :--- | :--- | :--- |', '| `b` | Again. | open (before v0.6.0) |', ''].join('\n') }];
    const account = accountOf(misspelt);
    expect(account.unread).toEqual([{ reason: 'no-table', path: 'review.md' }]);
    expect(account.uncounted).toEqual([]);
    // The finding is the account's: a run told no unread register finds this one.
    const result = analyseSources(misspelt, { registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))! });
    expect(result.diagnostics.map((d) => `${d.rule} ${d.at.file} ${d.target} ${d.message} | ${d.hint}`)).toEqual([
      'unread-register review.md review.md review.md is a register "registers.files" names, and the run found no register table in it: none has a key column and a status or relation column beside it, so the release gates none of its rows | give its table the header of a register, with a delimiter row under it, or take it out of "registers.files"',
    ]);
    // A file that is no register is not accounted.
    expect(accountOf([{ path: 'notes.md', text: '| a |\n| - |\n| TBD |\n' }, { path: 'review.md', text: CLOSED }]).passed).toBe(true);
  });

  it('lists a register source it made no document of as unread, once, and no source that is no register (M1)', () => {
    const ignored = `<!-- @spec-ignore -->\n\n${register('| `refund-limit` | Over. | open (before v0.6.0) |')}`;
    const account = accountOf([{ path: 'review.md', text: ignored }]);
    expect(account.unread).toEqual([{ reason: 'no-document', path: 'review.md' }]);
    expect(account.passed).toBe(false);
    const result = analyseSources([{ path: 'review.md', text: ignored }], { registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))! });
    expect(result.diagnostics.map((d) => `${d.rule} ${d.at.file} ${d.hint}`)).toEqual([
      'unread-register review.md remove @spec-ignore from it, or take it out of "registers.files"',
    ]);
    // A register the caller already names unread is not named again; one it
    // names for another path, or a pattern, leaves this one to be named.
    const given = (unreadRegisters: readonly UnreadRegister[]): readonly UnreadRegister[] =>
      analyseSources([{ path: 'review.md', text: ignored }], { registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))!, unreadRegisters }).account!.unread;
    const pattern: UnreadRegister = { reason: 'no-file', pattern: 'docs/*.md', config: '.spec-graph.json' };
    expect(given([pattern, { reason: 'unreadable', path: 'review.md' }])).toEqual([pattern, { reason: 'unreadable', path: 'review.md' }]);
    expect(given([pattern])).toEqual([pattern, { reason: 'no-document', path: 'review.md' }]);
    expect(given([{ reason: 'unreadable', path: 'docs/x.md' }])).toEqual([
      { reason: 'unreadable', path: 'docs/x.md' },
      { reason: 'no-document', path: 'review.md' },
    ]);
    // Given twice, it is one register.
    expect(accountOf([{ path: 'review.md', text: ignored }, { path: 'review.md', text: ignored }]).unread).toEqual([{ reason: 'no-document', path: 'review.md' }]);
    // A source that is no register, ignored or not, is not accounted; a register made a document of is read.
    expect(accountOf([{ path: 'notes.md', text: ignored }, { path: 'review.md', text: CLOSED }])).toMatchObject({ unread: [], passed: true });
    // With no registers configured there is no account, and the caller's list is not added to.
    expect(analyseSources([{ path: 'review.md', text: ignored }]).account).toBeUndefined();
  });

  it('keeps the rows of a register whose own id another document holds, and says so (S2)', () => {
    const sources = [
      { path: 'a-plan.md', text: '---\nid: plan\n---\n\n# Plan\n' },
      { path: 'review.md', text: `---\nid: plan\n---\n\n${register('| `a` | Over. | done |', '| `b` | Over. | pending |')}` },
    ];
    const result = analyseSources(sources, { registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))! });
    expect(result.account?.passed).toBe(true);
    expect(result.diagnostics.map((d) => [d.rule, d.at.file, d.message])).toEqual([
      ['unknown-register-status', 'review.md', '"b" has the status "pending", which the configuration does not know'],
      ['duplicate-id', 'review.md', '"plan" is already the id of a-plan.md:1:1, so this file is left out of the graph: only the rows of its register are checked'],
    ]);
    // A file that is no register keeps nothing.
    const plain = analyseSources(sources, { registers: createRegisterCheck({ ...CONFIG, files: ['other.md'] }, parseRelease('0.6.0'))! });
    expect(plain.diagnostics.filter((d) => d.rule === 'duplicate-id').map((d) => d.message)).toEqual([
      '"plan" is already the id of a-plan.md:1:1, so this file is left out of the graph: nothing in it is checked',
    ]);
  });
});

describe('the verdict', () => {
  it('fails a release run on a leg that is not empty, with no finding at error', () => {
    const result = analyseSources([{ path: 'review.md', text: register('| `a` | Over. | done |', '| TBD | Lost. | open (before v0.6.0) |') }], {
      registers: createRegisterCheck(CONFIG, parseRelease('0.6.0'))!,
    });
    expect(result.diagnostics.map((d) => `${d.rule} ${d.severity}`)).toEqual(['uncounted-register-row warn']);
    expect(result.account?.passed).toBe(false);
    // An ordinary run reports the same account, at a warning, and gates no
    // release: no open row blocks it, whatever its target.
    const plain = analyseSources([{ path: 'review.md', text: register('| TBD | Lost. | open |', '| `a` | Over. | open (before v0.6.0) |') }], {
      registers: createRegisterCheck(CONFIG)!,
    });
    expect([plain.account?.passed, plain.account?.blocking, plain.diagnostics.map((d) => `${d.rule} ${d.severity}`)]).toEqual([false, [], ['uncounted-register-row warn']]);
    // A run told no waiver waives nothing.
    expect([result.account?.waived, plain.account?.waived]).toEqual([[], []]);
  });

  it('passes a leg a typed --rule waived, and only that one', () => {
    const text = register('| TBD | Lost. | open (before v0.6.0) |', '| `a` | Over. | open (before v0.6.0) |', '| `b` | Over. | done (before 0.6) |');
    expect(accountOf([{ path: 'review.md', text }], ['uncounted-register-row', 'unmet-release-target']).passed).toBe(false);
    expect(accountOf([{ path: 'review.md', text }], ['uncounted-register-row', 'unmet-release-target', 'malformed-release-target'])).toEqual({
      unread: [],
      uncounted: [{ file: 'review.md', line: 5, role: 'body', cause: 'placeholder' }],
      malformed: [{ file: 'review.md', line: 7, key: 'b' }],
      blocking: [{ file: 'review.md', line: 6, key: 'a', target: '0.6.0' }],
      waived: ['uncounted-register-row', 'unmet-release-target', 'malformed-release-target'],
      passed: true,
    });
    expect(ACCOUNT_RULES).toEqual(['unread-register', 'uncounted-register-row', 'malformed-release-target', 'unmet-release-target', 'malformed-register-line']);
  });

  it('holds an untargeted row the next major reaches, with no target', () => {
    const text = register('| `a` | Over. | open |', '| `b` | Over. | done |');
    const registers = createRegisterCheck({ ...CONFIG, untargeted: 'major' }, parseRelease('1.0.0'))!;
    expect(analyseSources([{ path: 'review.md', text }], { registers }).account?.blocking).toEqual([{ file: 'review.md', line: 5, key: 'a', target: null }]);
  });
});

describe('a row the extractor skips', () => {
  it('says why it names nothing', () => {
    const text = register('|  | x | open |', '| <a id="r"></a> | x | open |', '| TBD | x | open |', '| n/a | x | open |', '| ... | x | open |', '| `r-1` | x | open |', '| R1 | x | open |');
    expect(findSkippedRows(scanMarkdown(text))).toEqual([
      { line: 5, reason: 'empty' },
      { line: 6, reason: 'anchor-only' },
      { line: 7, reason: 'placeholder' },
      { line: 8, reason: 'placeholder' },
      { line: 9, reason: 'punctuation' },
    ]);
    // A row short of the key column has no key cell, as an empty one has none.
    expect(findSkippedRows(scanMarkdown('| Status | Key |\n| - | - |\n| open |\n| open | `a` |\n'))).toEqual([{ line: 3, reason: 'empty' }]);
    // A table that is no register's skips no row of it.
    expect(findSkippedRows(scanMarkdown('| Name | Value |\n| - | - |\n| TBD | x |\n'))).toEqual([]);
  });
});

describe('the matchers the account reads its scope by', () => {
  it('reads a path as the walk would, from its name', () => {
    const reads = createWalkMatcher(['**/*.md'], []);
    expect(['docs/review.md', 'review.md', 'build/review.md', 'docs/node_modules/a/review.md', 'docs/review.txt'].map(reads)).toEqual([true, true, false, false, false]);
    expect(createWalkMatcher(['**/*.md'], ['!build'])('build/review.md')).toBe(true);
    expect(createWalkMatcher(['**/*.md'], ['docs/**'])('docs/review.md')).toBe(false);
    expect(createWalkMatcher(['docs/**/*.md'], [])('notes/review.md')).toBe(false);
    // A pattern that names a skipped directory starts the walk inside it.
    expect(createWalkMatcher(['build/review.md'], [])('build/review.md')).toBe(true);
    expect(createWalkMatcher(['build/**/*.md'], [])('build/a/review.md')).toBe(true);
    expect(createWalkMatcher(['build/**/*.md'], [])('build/dist/review.md')).toBe(false);
    // Any start that holds the path reads it, and one an ignore names is no start.
    expect(createWalkMatcher(['docs/**/*.md', 'notes/**/*.md'], [])('docs/review.md')).toBe(true);
    expect(createWalkMatcher(['docs/**/*.md', 'notes/**/*.md'], ['docs'])('docs/review.md')).toBe(false);
    expect(createWalkMatcher(['docs/a/**/*.md'], [])('docs/a/review.md')).toBe(true);
    // A bare name leaves a directory of that name, never a file.
    expect(createWalkMatcher(['**/*.md'], ['review.md'])('docs/review.md')).toBe(true);
    // A glob in an ignore leaves each directory whose path it matches, and what
    // is beneath it, though it matches no file there.
    const docs = createWalkMatcher(['**/*.md'], ['doc?']);
    expect(['docs/review.md', 'docs/drafts/review.md', 'notes/review.md'].map(docs)).toEqual([false, false, true]);
    const drafts = createWalkMatcher(['**/*.md'], ['docs/draft?']);
    expect(['docs/review.md', 'docs/drafts/review.md', 'docs/drafts/a/review.md'].map(drafts)).toEqual([true, false, false]);
  });

  it('asks whether a directory may hold a path the patterns name', () => {
    expect(mayHoldBeneath(['docs/review.md'], 'docs')).toBe(true);
    expect(mayHoldBeneath(['docs/review.md'], 'notes')).toBe(false);
    expect(mayHoldBeneath(['*.md'], 'docs')).toBe(false);
    expect(mayHoldBeneath(['docs/**/review.md', '!docs/private/**'], 'docs/private')).toBe(false);
    expect(mayHoldBeneath(['!docs/private/**', 'docs/**/review.md'], 'docs/private')).toBe(true);
    expect(mayHoldBeneath(['docs/**/review.md', '!docs/private/**'], 'docs/a')).toBe(true);
    expect(mayHoldBeneath(['docs/[ab]/x.md'], 'docs/[ab]')).toBe(true);
    expect(mayHoldBeneath(['docs/review.md'], '')).toBe(true);
  });
});

describe('a release run, end to end', () => {
  interface Report {
    readonly ok: boolean;
    readonly findings: readonly { readonly rule: string; readonly severity: string; readonly file: string; readonly line: number }[];
    readonly account: ReleaseAccount;
    readonly registers: readonly { readonly file: string; readonly rows: number }[];
  }

  /** A repository at its own path with these files, a configuration among them unless one is given, and a run of the CLI in it. */
  const inRepository = async (
    name: string,
    files: Readonly<Record<string, string>>,
    body: (run: (...argv: string[]) => Promise<{ code: number; out: string }>, json: (...argv: string[]) => Promise<[number, Report]>, root: string) => Promise<void>,
  ): Promise<void> => {
    const root = `tests/fixtures/.tmp/release-account-${name}-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      // A document besides the registers, as a run that reads none is refused.
      const all = { '.spec-graph.json': JSON.stringify({ patterns: ['**/*.md'], registers: CONFIG }), 'notes.md': '# Notes\n', ...files };
      for (const [path, text] of Object.entries(all)) {
        await mkdir(dirname(`${root}/${path}`), { recursive: true });
        await writeFile(`${root}/${path}`, text);
      }
      const run = async (...argv: string[]): Promise<{ code: number; out: string }> => {
        let out = '';
        const code = await main({ argv, cwd: `${process.cwd()}/${root}`, stdout: (text) => (out += text), stderr: () => {}, env: { NO_COLOR: '1' }, isTTY: false });
        return { code, out };
      };
      await body(
        run,
        async (...argv) => {
          const { code, out } = await run(...argv, '--format', 'json');
          return [code, JSON.parse(out)];
        },
        root,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  const findings = (report: Report): string[] => report.findings.map((d) => `${d.rule} ${d.severity} ${d.file}:${d.line}`);

  const configured = (extra: object): string => JSON.stringify({ patterns: ['**/*.md'], registers: CONFIG, ...extra });
  /** Corpora a release 0.6.0 fails on, the review's repros among them. */
  const MUST_FAIL: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    F1: { 'review.md': register('| `a` | Over. | done |', '| `a` | Again. | open (before v0.6.0) |', '| --- | --- | --- |') },
    F2: { 'review.md': register('| `a` | Over. | done |', '| TBD | Lost. | open (before v0.6.0) |', '| - | - | - |') },
    'F4 tab': { 'review.md': ['# Review', '', HEADER[0], '| :--- |\t:--- | :--- |', '| TBD | Lost. | open (before v0.6.0) |', ''].join('\n') },
    'F4 carriage return': { 'review.md': ['# Review', '', ...HEADER, '| TBD | Lost. | open (before v0.6.0) |', ''].join('\r') },
    'F4 no-break space': { 'review.md': ['# Review', '', HEADER[0], `| :--- |${NBSP}:--- | :--- |`, '| TBD | Lost. | open (before v0.6.0) |', ''].join('\n') },
    F5: { 'review.md': register('| `a` | Over. | done |', NBSP, '| `b` | Again. | open (before v0.6.0) |') },
    F6: { 'review.md': register('| `a` | Over. | done |', IDEOGRAPHIC, '| `b` | Again. | open (before v0.6.0) |') },
    'S3 ignore': { '.spec-graph.json': configured({ ignore: ['docs/*'], registers: { ...CONFIG, files: ['docs/review.md'] } }), 'docs/review.md': CLOSED },
    'S3 misspelled': { '.spec-graph.json': configured({ registers: { ...CONFIG, files: ['review.md', 'reveiw.md'] } }), 'review.md': CLOSED },
    'S3 default directory': { '.spec-graph.json': configured({ registers: { ...CONFIG, files: ['build/review.md'] } }), 'build/review.md': CLOSED },
    'L1 anchor-only': { 'review.md': register('| <a id="refund-limit"></a> | Over. | open (before v0.6.0) |') },
    'L1 unclosed comment': { 'review.md': register('| `a` | Over. | done |', '<!-- hidden', '| `b` | Again. | open (before v0.6.0) |') },
    'L1 mistyped header': { 'review.md': ['# Review', '', '| Kye | Problem | Stauts |', '| :--- | :--- | :--- |', '| `b` | Again. | open (before v0.6.0) |', ''].join('\n') },
    'L1 @spec-ignore': { 'review.md': `<!-- @spec-ignore -->\n${CLOSED}` },
    'key a log holds': {
      '.spec-graph.json': configured({ historyPatterns: ['journal.md'] }),
      'journal.md': '---\nid: refund-limit\n---\n\n# Journal\n',
      'review.md': register('| `refund-limit` | Over. | open (before v0.6.0) |'),
    },
    'table under another header': { 'review.md': [CLOSED, '| Name | Value |', '| --- | --- |', '| a | b |', ''].join('\n') },
    'header-only table': { 'review.md': [CLOSED, '| Name | Value |', '| --- | --- |', ''].join('\n') },
    'block quote': { 'review.md': ['# Review', '', ...[...HEADER, '| `a` | Over. | done |', '| TBD | Lost. | open (before v0.6.0) |'].map((line) => `> ${line}`), ''].join('\n') },
    'header as a row': { 'review.md': register('| `a` | Over. | done |', ...HEADER, '| `b` | Again. | done |') },
  };
  /** Corpora a release 0.6.0 passes. */
  const MUST_PASS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    closed: { 'review.md': CLOSED },
    'no rows': { 'review.md': register() },
    CRLF: { 'review.md': CLOSED.replaceAll('\n', '\r\n') },
    'S2 file id': { 'a-plan.md': '---\nid: plan\n---\n\n# Plan\n', 'review.md': `---\nid: plan\n---\n\n${CLOSED}` },
    'vendor given back': { '.spec-graph.json': configured({ ignore: ['!vendor'], registers: { ...CONFIG, files: ['vendor/review.md'] } }), 'vendor/review.md': CLOSED },
    // docs/reference/registers.md's configuration and row, a release before the one the row names.
    'the reference': {
      '.spec-graph.json': configured({
        registers: {
          files: ['docs/review.md'],
          resolution: 'Proposed resolution',
          statuses: { open: {}, proposed: { needs: ['resolution'] }, decided: {}, done: { closes: true, needs: ['citation', 'commit'] } },
        },
      }),
      'docs/review.md': [
        '# Review',
        '',
        '| Key | Problem | Proposed resolution | Status |',
        '| :--- | :--- | :--- | :--- |',
        '| `refund-limit` | Refunds can exceed the capture. | Refuse them. | decided (before v0.7.0) |',
        '',
      ].join('\n'),
    },
  };

  it('fails on each must-fail corpus and passes each must-pass one, its JSON ok the exit', async () => {
    const verdicts: string[] = [];
    for (const [corpora, expected] of [
      [MUST_FAIL, EXIT_FAILED],
      [MUST_PASS, EXIT_OK],
    ] as const) {
      for (const [name, files] of Object.entries(corpora)) {
        await inRepository(`corpus-${Object.keys(verdicts).length}`, files, async (_run, json) => {
          const [code, report] = await json('check', '--release', '0.6.0');
          verdicts.push(`${name}: ${code === expected ? 'as expected' : `exit ${code}`}, ${report.ok === (code === EXIT_OK) ? 'ok is the exit' : `ok ${report.ok}`}`);
        });
      }
    }
    expect(verdicts).toEqual([...Object.keys(MUST_FAIL), ...Object.keys(MUST_PASS)].map((name) => `${name}: as expected, ok is the exit`));
  });

  it('fails a release whatever the configuration, a baseline and a log do to its findings, until a --rule typed for it waives each leg', async () => {
    const review = register('| TBD | Lost. | open (before v0.6.0) |', '| `a` | Over. | open (before v0.6.0) |', '| `b` | Over. | done (before 0.6) |');
    const lowered = Object.fromEntries(['duplicate-key', ...ACCOUNT_RULES].map((rule) => [rule, 'off']));
    // Held to the strict form, so that its fifth leg holds a line too: row b's target.
    const held = { ...CONFIG, files: ['review.md', 'missing.md'], form: 'strict' };
    await inRepository(
      'everything',
      {
        '.spec-graph.json': configured({ historyPatterns: ['review.md'], severities: lowered, registers: held }),
        'review.md': review,
      },
      async (run, json, root) => {
        expect((await run('check', '--record-baseline', 'debt.json')).code).toBe(EXIT_OK);
        await writeFile(`${root}/.spec-graph.json`, configured({ strict: true, historyPatterns: ['review.md'], severities: lowered, registers: held }));
        const gate = ['check', '--release', '0.6.0', '--baseline', 'debt.json'];
        const [code, report] = await json(...gate);
        expect(code).toBe(EXIT_FAILED);
        expect(findings(report)).toEqual([
          'unread-register error .spec-graph.json:1',
          'uncounted-register-row error review.md:5',
          'unmet-release-target error review.md:6',
          'malformed-release-target error review.md:7',
        ]);
        expect(report.account.passed).toBe(false);
        const waive = ACCOUNT_RULES.flatMap((rule) => ['--rule', `${rule}=off`]);
        const [waived, all] = await json(...gate, ...waive);
        expect([waived, all.ok, all.account.passed, all.account.waived, findings(all)]).toEqual([EXIT_OK, true, true, [...ACCOUNT_RULES], []]);
        // One leg left is a failed release.
        const [left, one] = await json(...gate, ...waive.slice(0, -2));
        expect([left, one.ok, one.account.waived]).toEqual([EXIT_FAILED, false, ACCOUNT_RULES.slice(0, -1)]);
      },
    );
  });

  it('waives a leg by a typed --rule below error, never by error, and lists each waiver whether or not its leg held anything', async () => {
    await inRepository('waivers', { 'review.md': register('| `a` | Over. | done |', '| TBD | Lost. | open |') }, async (_run, json) => {
      const release = ['check', '--release', '0.6.0'];
      for (const level of ['off', 'warning', 'warn', 'info']) {
        const [code, report] = await json(...release, '--rule', `uncounted-register-row=${level}`);
        expect([level, code, report.account.waived, report.account.passed]).toEqual([level, EXIT_OK, ['uncounted-register-row'], true]);
      }
      const [code, report] = await json(...release, '--rule', 'uncounted-register-row=error');
      expect([code, report.account.waived, findings(report)]).toEqual([EXIT_FAILED, [], ['uncounted-register-row error review.md:6']]);
      const [other, otherReport] = await json(...release, '--rule', 'unmet-release-target=off');
      expect([other, otherReport.account.waived]).toEqual([EXIT_FAILED, ['unmet-release-target']]);
      // An ordinary check waives nothing, and its exit is its findings'.
      const [plain, plainReport] = await json('check', '--rule', 'uncounted-register-row=off');
      expect([plain, plainReport.account.waived, plainReport.account.passed, findings(plainReport)]).toEqual([EXIT_OK, [], false, []]);
      const [warned, warnedReport] = await json('check');
      expect([warned, findings(warnedReport)]).toEqual([EXIT_OK, ['uncounted-register-row warning review.md:6']]);
    });
  });

  it('reports a row left out for its key once, by whichever finding the run reports at error (F1)', async () => {
    await inRepository('f1', { 'review.md': register('| `a` | Over. | done |', '| `a` | Again. | open (before v0.6.0) |') }, async (run, json, root) => {
      const release = ['check', '--release', '0.6.0'];
      const [code, report] = await json(...release);
      expect([code, findings(report)]).toEqual([EXIT_FAILED, ['duplicate-key error review.md:6']]);
      expect(report.account.uncounted).toEqual([{ file: 'review.md', line: 6, role: 'body', cause: 'left-out' }]);
      const [off, offReport] = await json(...release, '--rule', 'duplicate-key=off');
      expect([off, findings(offReport)]).toEqual([EXIT_FAILED, ['uncounted-register-row error review.md:6']]);
      await writeFile(`${root}/.spec-graph.json`, configured({ severities: { 'duplicate-key': 'warn' } }));
      const [warned, warnedReport] = await json(...release);
      expect([warned, findings(warnedReport)]).toEqual([EXIT_FAILED, ['uncounted-register-row error review.md:6', 'duplicate-key warning review.md:6']]);
      // A baseline forgives no finding at a line the release counts lost.
      await writeFile(`${root}/.spec-graph.json`, configured({}));
      expect((await run('check', '--record-baseline', 'debt.json')).code).toBe(EXIT_OK);
      const [based, basedReport] = await json(...release, '--baseline', 'debt.json');
      expect([based, findings(basedReport)]).toEqual([EXIT_FAILED, ['duplicate-key error review.md:6']]);
      // A warning there fails nothing, so the baseline forgives it as any.
      const [eased, easedReport] = await json(...release, '--baseline', 'debt.json', '--rule', 'duplicate-key=warn');
      expect([eased, findings(easedReport)]).toEqual([EXIT_FAILED, ['uncounted-register-row error review.md:6']]);
      // An ordinary check forgives it, as any.
      const [plain, plainReport] = await json('check', '--baseline', 'debt.json');
      expect([plain, findings(plainReport)]).toEqual([EXIT_OK, []]);
    });
  });

  it('reads the register under vendor/ that an ignore gives back, and names the flag that gives it back', async () => {
    const files = { '.spec-graph.json': configured({ registers: { ...CONFIG, files: ['vendor/review.md'] } }), 'vendor/review.md': CLOSED };
    await inRepository('vendor', files, async (_run, json) => {
      const [code, report] = await json('check', '--release', '0.6.0');
      expect([code, report.account.unread]).toEqual([EXIT_FAILED, [{ reason: 'left-out', path: 'vendor/review.md', directories: ['vendor'] }]]);
      const [given] = await json('check', '--release', '0.6.0', '--ignore', '!vendor');
      expect(given).toBe(EXIT_OK);
    });
  });

  it('puts the account in the JSON and a line in the text, and counts each register its rows', async () => {
    const review = register('| TBD | Lost. | open |', '| `a` | Over. | open (before v0.6.0) |', '| `b` | Over. | done (before 0.6) |');
    await inRepository('report', { 'review.md': review }, async (run, json, root) => {
      const [, report] = await json('check', '--release', '0.6.0');
      expect(report.account).toEqual({
        unread: [],
        uncounted: [{ file: 'review.md', line: 5, role: 'body', cause: 'placeholder' }],
        malformed: [{ file: 'review.md', line: 7, key: 'b' }],
        blocking: [{ file: 'review.md', line: 6, key: 'a', target: '0.6.0' }],
        waived: [],
        passed: false,
      });
      expect(report.registers.map(({ file, rows }) => [file, rows])).toEqual([['review.md', 2]]);
      expect((await run('check', '--release', '0.6.0')).out).toContain('release 0.6.0: every register read, 1 row uncounted, 1 target malformed, 1 open row reaches it\n');
      // The verdict follows a blank line.
      expect((await run('check', '--release', '0.6.0', '--rule', 'uncounted-register-row=off', '--rule', 'unmet-release-target=warn')).out).toContain(
        'release 0.6.0: every register read, 1 row uncounted, 1 target malformed, 1 open row reaches it (waived: uncounted-register-row, unmet-release-target)\n\n',
      );
      // An ordinary check has an account, and no release for its line.
      expect((await run('check')).out).not.toContain('every register read');
      // Counted each in the plural, and nothing to say of what is not there.
      await writeFile(`${root}/.spec-graph.json`, configured({ registers: { ...CONFIG, files: ['review.md', 'one.md', 'two.md'] } }));
      await writeFile(`${root}/review.md`, register('| TBD | Lost. | open |', '| - | Lost. | open |', '| `a` | Over. | open (before v0.6.0) |', '| `b` | Over. | open (before v0.5.0) |', '| `c` | Over. | done (before 0.6) |', '| `d` | Over. | done (before 0.5) |'));
      expect((await run('check', '--release', '0.6.0')).out).toContain('release 0.6.0: 2 registers unread, 2 rows uncounted, 2 targets malformed, 2 open rows reach it\n');
      // A register held to the strict form and outside it is counted by register.
      await writeFile(`${root}/.spec-graph.json`, configured({ registers: { ...CONFIG, files: ['review.md', 'one.md'], form: 'strict' } }));
      await writeFile(`${root}/review.md`, register('| K2 | Over. | done |'));
      expect((await run('check', '--release', '0.6.0')).out).toContain('release 0.6.0: 1 register unread, every row counted, 1 register outside the form, no open row reaches it\n');
      await writeFile(`${root}/one.md`, register('| K3 | Over. | done |'));
      expect((await run('check', '--release', '0.6.0')).out).toContain('release 0.6.0: every register read, every row counted, 2 registers outside the form, no open row reaches it\n');
      await writeFile(`${root}/.spec-graph.json`, configured({}));
      await writeFile(`${root}/review.md`, CLOSED);
      expect((await run('check', '--release', '0.6.0')).out).toContain('release 0.6.0: every register read, every row counted, no open row reaches it\n');
    });
  });
});

describe('a register held to the strict form', () => {
  it('fails a release on a status cell GitHub ends at a pipe in a code span, which the extractor reads whole', () => {
    // GitHub ends the cell at the pipe inside the code span, and the row has
    // a cell more than its header; the extractor reads the status whole. The
    // default form counts the row with a status no reader of the page sees
    // (ADR-0036).
    const text = register('| `a` | Over. | done `a|b` |');
    const registers = createRegisterCheck({ ...CONFIG, form: 'strict' }, parseRelease('0.6.0'))!;
    const account = analyseSources([{ path: 'review.md', text }], { registers }).account!;
    expect([account.passed, account.unformed]).toEqual([false, [{ file: 'review.md', line: 5, reason: 'row', detail: '' }]]);
    expect(accountOf([{ path: 'review.md', text }]).passed).toBe(true);
  });
});
