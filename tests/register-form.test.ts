import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { parseConfig } from '../src/config.js';
import { disagreement, readForm, type FormRow } from '../src/register-form.js';
import { createRegisterCheck, registerRows, releaseTargetOf, summariseRegisters, TARGET_OPENS, type RegisterCheck } from '../src/registers.js';
import { readTableLines } from '../src/release-account.js';
import { runRules } from '../src/rules.js';
import { analyseSources } from '../src/runner.js';
import { schemaOf } from '../src/sections.js';
import type { DocumentNode, FormReason, RegistersConfig } from '../src/types.js';

/**
 * The strict form of a register (ADR-0036): an allowlist reader of a
 * register's raw text that admits only lines GitHub renders as spec-graph
 * reads them, and the account's fifth leg that holds what it finds.
 */

const FORM: RegistersConfig = {
  files: ['r.md'],
  statuses: { open: {}, decided: {}, done: { closes: true }, Shipped: { closes: true } },
  form: 'strict',
};

const strict = () => createRegisterCheck(FORM)!;

/** The reader's verdict on a text: `in form`, or the first line outside it as `line reason detail`. */
const verdict = (text: string, bom = false): string => {
  const { refusal } = readForm(text, bom, strict());
  return refusal === null ? 'in form' : [refusal.line, refusal.reason, refusal.detail].filter((part) => part !== '').join(' ');
};

/**
 * The rows the form reads in a text, up to its first line outside the form,
 * on a line the account's naive reader reads as no body line. That reader's
 * body lines are what the account's uncounted leg holds to a counted row
 * (ADR-0035), so a row on any other line is one it would never have held.
 */
const strays = (text: string): string[] => {
  const roles = readTableLines(text);
  return readForm(text, false, strict()).rows.filter((row) => roles.get(row.line) !== 'body').map((row) => `${JSON.stringify(text)} ${row.line}`);
};

/** Each text with its verdict, so that a failure names the text. No text here, refused or not, may hold a stray row. */
const verdicts = (cases: readonly (readonly [string, string])[]): void => {
  expect(cases.flatMap(([text]) => strays(text))).toEqual([]);
  expect(cases.map(([text]) => `${JSON.stringify(text)} ${verdict(text)}`)).toEqual(cases.map(([text, expected]) => `${JSON.stringify(text)} ${expected}`));
};

const lines = (...each: string[]): string => each.join('\n');

/** A register whose header is on line 3, its delimiter on 4 and its rows from 5. */
const table = (...rows: string[]): string => lines('# R', '', '| Key | Title | Status |', '| --- | --- | --- |', ...rows);

describe('the strict form reader', () => {
  it('refuses a character the file rules refuse anywhere, and reads a CRLF file as an LF one', () => {
    verdicts([
      ['A\u{200B}b', '1 character U+200B'],
      ['A\u{AD}b', '1 character U+00AD'],
      ['A\u{34F}b', '1 character U+034F'],
      ['A\u{1}b', '1 character U+0001'],
      ['A\rb', '1 character U+000D'],
      ['A\u{2028}b', '1 character U+2028'],
      ['A\u{2029}b', '1 character U+2029'],
      ['A\u{D800}b', '1 character U+D800'],
      ['A\u{FFFD}b', '1 character U+FFFD'],
      ['A\u{E0001}b', '1 character U+E0001'],
      [lines('# R', '', '```', 'A\u{200B}', '```'), '4 character U+200B'],
      ['A\tb', '1 plain-text U+0009'],
      ['A\u{A0}b', '1 plain-text U+00A0'],
      ['A \u{1F600} b', 'in form'],
      ['# R\r\n\r\nA b\r\n', 'in form'],
    ]);
    expect(verdict('# R', true)).toBe('1 character U+FEFF');
    expect(verdict('# R', false)).toBe('in form');
  });

  it('reads a line as a heading, a list item or prose only where GitHub reads it as one', () => {
    verdicts([
      ['', 'in form'],
      [' A', '1 indented'],
      ['\tA', '1 indented'],
      ['A ', '1 trailing-space'],
      ['A b]: c', '1 definition'],
      ['A `]:` b', '1 definition'],
      ['# A', 'in form'],
      ['###### A', 'in form'],
      ['####### A', '1 heading'],
      ['#A', '1 heading'],
      ['#', '1 heading'],
      ['# A (before v1.0.0)', '1 target'],
      ['# A & b', '1 plain-text U+0026'],
      ['- A', 'in form'],
      ['* A', 'in form'],
      ['1. A', 'in form'],
      ['123456789. A', 'in form'],
      ['1234567890. A', 'in form'],
      ['- ---', '1 no-text'],
      ['- *', '1 no-text'],
      ['1. *', '1 no-text'],
      ['1) A', '1 list-item'],
      ['1)', '1 list-item'],
      ['1.', '1 list-item'],
      ['1)A', 'in form'],
      ['A 1) b', 'in form'],
      ['\u{2192} A', 'in form'],
      ['\u{3000}A', '1 line-start U+3000'],
      ['`a - b` c', 'in form'],
      ['-A', '1 line-start U+002D'],
      ['+ A', '1 line-start U+002B'],
      ['> A', '1 line-start U+003E'],
      ['===', '1 line-start U+003D'],
      ['<b>A</b>', '1 line-start U+003C'],
      ['&amp; A', '1 line-start U+0026'],
      ['!A', '1 line-start U+0021'],
      ['$A', '1 line-start U+0024'],
      ['_ A', '1 line-start U+005F'],
      ['***', '1 no-text'],
      ['___', '1 no-text'],
      ['*', '1 no-text'],
      ['A b', 'in form'],
      ['1 b', 'in form'],
      ['(A)', 'in form'],
      ['[A](b)', 'in form'],
      ['\\*A', 'in form'],
      ['"A"', 'in form'],
      ["'A'", 'in form'],
      ['`A`', 'in form'],
      ['``A`B``', 'in form'],
      ['*A*', 'in form'],
      ['_A_', 'in form'],
      ['\u{AB}A\u{BB}', 'in form'],
      ['\u{C4} b', 'in form'],
      ['\u{6578}\u{5B57}', 'in form'],
    ]);
  });

  it('reads front matter of four keys with plain values, and refuses keys that read as a register header', () => {
    verdicts([
      [lines('---', 'title: A', 'status: open', 'date: 2026-12-01', '---', '', '# R'), 'in form'],
      // An id alone is no register header to spec-graph's recognizer, which
      // wants a status or a relation column beside it.
      [lines('---', 'id: K-1', 'title: A', '---', '', '# R'), 'in form'],
      [lines('---', 'id: K-1', '---'), 'in form'],
      [lines('---', 'id: K-1', 'status: open', '---', '', '# R'), '1 front-matter-header'],
      [lines('---', 'status: open', 'id: K-1', '---'), '1 front-matter-header'],
      [lines('---', 'title: A'), '1 front-matter'],
      ['---', '1 front-matter'],
      [lines('---', 'title: A', '', '---'), '3 front-matter'],
      [lines('---', 'title: A/B', '---'), '2 front-matter'],
      [lines('---', 'title: A: B', '---'), '2 front-matter'],
      [lines('---', 'author: A', '---'), '2 front-matter'],
      [lines('---', 'xid: K-1', '---'), '2 front-matter'],
      [lines('---', 'title: A', 'title: B', '---'), '3 front-matter title'],
      [lines('---', 'title: A ', '---'), '2 trailing-space'],
      [lines('# R', '---', 'A'), '2 line-start U+002D'],
      [lines('---', 'title: A', '---', '---'), '4 line-start U+002D'],
    ]);
  });

  it('reads a fence of three backticks or tildes with a listed word, to the line that closes it on both readers', () => {
    verdicts([
      [lines('```', '<b> | x ]: (before v1.0.0)  ', '```'), 'in form'],
      [lines('```text', 'A', '```'), 'in form'],
      [lines('~~~yaml', 'A', '~~~'), 'in form'],
      [lines('```mermaid', 'A', '```'), '1 fence'],
      [lines('````', 'A', '````'), '1 fence'],
      [lines('``` text', 'A', '```'), '1 fence'],
      ['```A', '1 fence'],
      [lines('```', 'A'), '1 unclosed-fence'],
      [lines('```', 'A', '~~~'), '1 unclosed-fence'],
      [lines('```', '~~~', '```'), 'in form'],
      [lines('~~~', '```', '~~~'), 'in form'],
      [lines('```', '````', '```'), '2 fence-closer'],
      [lines('```', ' ```', '```'), '2 fence-closer'],
      [lines('~~~', '~~~~', '~~~'), '2 fence-closer'],
      [lines('```', '```  ', '```'), '2 fence-closer'],
      [lines('```', '``` x', '```'), 'in form'],
      [lines('```', '    ```', '```'), 'in form'],
      [lines('```', 'A', '```', 'B ]: c'), '4 definition'],
    ]);
  });

  it('reads an HTML comment only as a whole-line @spec-edge directive between blank lines', () => {
    verdicts([
      [lines('# R', '', '<!-- @spec-edge kind="delegates-to" to="ADR-0011" -->', '', 'A'), 'in form'],
      [lines('<!-- @spec-edge to="A" -->', '', 'A'), 'in form'],
      [lines('# R', '', '<!-- @spec-edge to="A" -->'), 'in form'],
      [lines('# R', '<!-- @spec-edge to="A" -->', '', 'A'), '2 comment'],
      [lines('# R', '', '<!-- @spec-edge to="A" -->', 'A'), '3 comment'],
      ['<!-- @spec-history -->', '1 comment'],
      ['<!-- A -->', '1 comment'],
      ['<!-- @spec-edge-->', '1 comment'],
      ['<!-- @spec-edge to="A" --> B', '1 comment'],
      ['<!-- @spec-edge to="A" --> -->', '1 comment'],
      ['<!-- @spec-edge to="A"', '1 comment'],
      ['<!-- @spec-edge to="A (before v1.0.0)" -->', '1 target'],
    ]);
  });

  it('reads a register table under a blank line or a heading, with one key and one status column in plain words', () => {
    verdicts([
      [table('| K-1 | A | open |'), 'in form'],
      [lines('| Key | Status |', '| --- | --- |', '| K-1 | open |'), 'in form'],
      [lines('# R', '| Key | Status |', '| --- | --- |', '| K-1 | open |'), 'in form'],
      [lines('A', '| Key | Status |', '| --- | --- |'), '2 table-start'],
      [lines('| `Key` | Status |', '| --- | --- |'), '1 header `Key`'],
      [lines('| Key | *Status* |', '| --- | --- |'), '1 header *Status*'],
      [lines('| Name | Status |', '| --- | --- |'), '1 header'],
      [lines('| Key | Supersedes |', '| --- | --- |'), '1 header'],
      [lines('| Key | Status | ID |', '| --- | --- | --- |'), '1 header ID'],
      [lines('| Key | Status | State |', '| --- | --- | --- |'), '1 header State'],
      [lines('| Key | Decision | Status |', '| --- | --- | --- |', '| K-1 | A | open |'), 'in form'],
      [lines('| Decision | Status |', '| --- | --- |', '| D-1 | open |'), 'in form'],
      [lines('| Key | Name | Decision | Status |', '| --- | --- | --- | --- |'), '1 header Decision'],
      [lines('|Key | Status |', '| --- | --- |'), '1 header'],
      [lines('| Key | Status', '| --- | --- |'), '1 header'],
      [lines('| Key | Status|', '| --- | --- |'), '1 header'],
      [lines('| Key | Status |', '| --- |'), '2 delimiter'],
      [lines('| Key | Status |', '| --- | --- | --- |'), '2 delimiter'],
      [lines('| Key | Status |', '--- | ---'), '2 delimiter'],
      ['| Key | Status |', '1 delimiter'],
      [lines('| Key | Status |', ''), '2 delimiter'],
      [lines('| Key | Status |', '|---|:-:|', '| K-1 | open |'), 'in form'],
    ]);
  });

  it('reads a row of as many padded cells as the header, to the blank line that ends the table', () => {
    verdicts([
      [table('| K-1 | A | open |', '', 'A'), 'in form'],
      [table('A'), '5 table-end'],
      [table('| K-1 | A |'), '5 row'],
      [table('| K-1 | A | open | B |'), '5 row'],
      [table('| K-1 | A | open'), '5 row'],
      [table('| K-1 | A | open | B'), '5 row'],
      [table('|K-1 | A | open |'), '5 row'],
      [table('| K-1 | A \\| B | open |'), 'in form'],
      [table('| K-1 | A \\\\| B | open |'), '5 backslash'],
      [table('| K-1 | A | done `a|b` |'), '5 row'],
      [table('| K-1 | A & B | open |'), '5 plain-text U+0026'],
      [table('| K-1 | see (before v1.0.0) | open |'), '5 target'],
      [table('| K-1 | see `(before v1.0.0)` | open |'), 'in form'],
    ]);
  });

  it('reads a key spec-graph can report character for character, after an anchor only of the same key', () => {
    verdicts([
      [table('| `K-1` | A | open |'), 'in form'],
      [table('| <a id="K-1"></a> K-1 | A | open |'), 'in form'],
      [table('| <a id="K-1"></a>`K-1` | A | open |'), 'in form'],
      [table('| a.b/c-3 | A | open |'), 'in form'],
      [table('| <a id="K-2"></a> K-1 | A | open |'), '5 key <a id="K-2"></a> K-1'],
      [table('| <a id="K-1"></a>  K-1 | A | open |'), '5 key <a id="K-1"></a>  K-1'],
      [table('| K 1 | A | open |'), '5 key K 1'],
      [table('| `K-1 | A | open |'), '5 key `K-1'],
      // Only the plain space pads a cell.
      [table('|  K-1  | A | open |'), 'in form'],
      [table('| \u{A0}K-1 | A | open |'), '5 key \u{A0}K-1'],
      [table('| K-1\u{3000} | A | open |'), '5 key K-1\u{3000}'],
      [table('| -K | A | open |'), '5 key -K'],
      [table('| www.example.org | A | open |'), '5 autolink'],
      [table('| x.WWW.y | A | open |'), '5 autolink'],
    ]);
  });

  it('reads a status as a configured word written as the configuration writes it, and a target in its one form', () => {
    verdicts([
      [table('| K-1 | A | opened |'), '5 unknown-status opened'],
      [table('| K-1 | A | Open |'), '5 unknown-status Open'],
      [table('| K-1 | A | shipped |'), '5 unknown-status shipped'],
      [table('| K-1 | A | done-ish |'), '5 unknown-status done-ish'],
      [table('| K-1 | A |  |'), '5 unknown-status'],
      [table('| K-1 | A | Shipped: in 1.2 |'), 'in form'],
      [table('| K-1 | A | decided |'), 'in form'],
      [table('| K-1 | A | open (before v1.2.0) |'), 'in form'],
      [table('| K-1 | A | open (before 1.2.0) |'), '5 open-status open (before 1.2.0)'],
      [table('| K-1 | A | open: later |'), '5 open-status open: later'],
      [table('| K-1 | A | open  (before v1.2.0) |'), '5 open-status open  (before v1.2.0)'],
      [table('| K-1 | A | open (Before v1.2.0) |'), '5 open-status open (Before v1.2.0)'],
      [table('| K-1 | A | open & b |'), '5 open-status open & b'],
      [table('| K-1 | A | done |'), 'in form'],
      [table('| K-1 | A | done: in 12 |'), 'in form'],
      [table('| K-1 | A | done; see x |'), 'in form'],
      [table('| K-1 | A | done, by `K-2` |'), 'in form'],
      [table('| K-1 | A | done x |'), 'in form'],
      [table('| K-1 | A | done(x) |'), '5 closed-status done(x)'],
      [table('| K-1 | A | done (before v1.2.0) |'), 'in form'],
      [table('| K-1 | A | done: shipped (before v1.2.0) |'), 'in form'],
      [table('| K-1 | A | done (before v1.2.0) (before v1.3.0) |'), '5 closed-status done (before v1.2.0) (before v1.3.0)'],
      [table('| K-1 | A | done (before 1.2) |'), '5 closed-status done (before 1.2)'],
      [table('| K-1 | A | done (before  v1.2.0) |'), '5 closed-status done (before  v1.2.0)'],
      [table('| K-1 | A | done: `(before v1.2.0)` |'), '5 closed-status done: `(before v1.2.0)`'],
      [table('| K-1 | A | done: \u{FF08}before v1.2.0) |'), '5 target'],
      [table('| K-1 | A | done: (bef\u{F6}re v1.2.0) |'), '5 target'],
      [table('| K-1 | A | done: (be*fore* v1.2.0) |'), '5 target'],
      [table('| K-1 | A | done: http://x.org |'), '5 autolink'],
      [table('| K-1 | A | done: a & b |'), '5 plain-text U+0026'],
    ]);
  });

  it('reads inline text as plain text, escapes, code spans, emphasis marks and links, and nothing else', () => {
    verdicts([
      ['A \\q', '1 backslash'],
      ['A b\\', '1 backslash'],
      ['A \\@ b', '1 backslash'],
      ['A \\* b', 'in form'],
      ['A \\*', 'in form'],
      ['A \\\\ b', 'in form'],
      ['A \\& b', 'in form'],
      ['A \\(before v1.0.0)', '1 target'],
      ['A ( before v1.0.0)', '1 target'],
      ['A (\u{301}before v1.0.0)', '1 target'],
      // A letter and its mark as one character fold as the two do.
      ['A (bef\u{F6}re v1.0.0)', '1 target'],
      ['A `b` c', 'in form'],
      ['A `(before v1.0.0)` and `b`', 'in form'],
      ['A `b` c `d` e', 'in form'],
      // Read to the last tick, the two spans would be one and quote the `<`.
      ['A `b` < `d` e', '1 plain-text U+003C'],
      ['A `b c', '1 code-span'],
      ['A ``b`c`` d', 'in form'],
      ['A ``b` c', '1 code-span'],
      ['A `b`` c', '1 code-span'],
      ['A `<b> & c` d', 'in form'],
      ['A `x://y` c', 'in form'],
      ['A `www.x` c', 'in form'],
      ['A *b* _c_ ~d~ **e**', 'in form'],
      ['A [b](c) d', 'in form'],
      ['A [b](c) [d](e)', 'in form'],
      ['A [b](c&d) e', 'in form'],
      ['A [b](http://c) d', 'in form'],
      ['A [b] d', '1 link'],
      ['A [b] (c)', '1 link'],
      ['A [b[c](d)', '1 link'],
      ['A ![b](c)', '1 link'],
      ['A [^1] b', '1 link'],
      ['A [^1](b) c', '1 link'],
      ['A [b](c d)', '1 link'],
      ['A [b](<c>)', '1 link'],
      ['A [b', '1 link'],
      ['A b] c', '1 link'],
      ['A http://b', '1 autolink'],
      ['A www.b', '1 autolink'],
      ['A WWW.b', '1 autolink'],
      ['A b@c', '1 plain-text U+0040'],
      ['A b | c', '1 plain-text U+007C'],
      ['A < b', '1 plain-text U+003C'],
      ['A (before v1.0.0)', '1 target'],
      ['A `(before v1.0.0)` b', 'in form'],
      ['A \u{FF08}before v1.0.0)', '1 target'],
      ['A `\u{FF08}before v1.0.0)` b', '1 target'],
    ]);
  });

  it('gives the rows it read before the first line outside the form, each with its key and its word as written', () => {
    expect(readForm(table('| <a id="K-1"></a> `K-1` | A | Shipped: x |', '| K-2 | B | open (before v1.0.0) |', '|  K-3  |  C  |  open  |'), false, strict())).toEqual({
      rows: [
        { line: 5, key: 'K-1', word: 'Shipped' },
        { line: 6, key: 'K-2', word: 'open' },
        { line: 7, key: 'K-3', word: 'open' },
      ],
      refusal: null,
    });
    expect(readForm(table('| K-1 | A | open |', 'A', '', '| Key | Status |', '| --- | --- |', '| K-2 | open |'), false, strict())).toEqual({
      rows: [{ line: 5, key: 'K-1', word: 'open' }],
      refusal: { line: 6, reason: 'table-end', detail: '' },
    });
  });

  it('lets a bug through, rather than reading it as a line outside the form', () => {
    const broken = { ...strict(), statuses: { get: () => { throw new TypeError('bug'); } } } as unknown as RegisterCheck;
    expect(() => readForm(table('| K-1 | A | open |'), false, broken)).toThrow(TypeError);
  });

  it('reads a row only where the naive reader of the account reads a body line', () => {
    // `verdicts` holds this over each text of this file it reads. Here are
    // the texts that surely hold rows, and those refused right after one.
    const texts = [
      ...PASSING.filter((name) => name !== 'pass-inline').map((name) => read(`${name}.md`)),
      table('| K-1 | A | open |', '| K-2 | B | done |'),
      lines('| Key | Status |', '| --- | --- |', '| K-1 | open |'),
      lines('# R', '| Key | Status |', '|---|:-:|', '| K-1 | open |', '', '## S', '', '| ID | Status |', '| --- | --- |', '| D-1 | done |', ''),
      lines('# R\r', '\r', '| Key | Status |\r', '| --- | --- |\r', '| K-1 | open |\r', ''),
    ];
    for (const text of texts) {
      const { rows, refusal } = readForm(text, false, strict());
      expect(refusal).toBeNull();
      expect(rows.length).toBeGreaterThan(0);
      expect(strays(text)).toEqual([]);
    }
    const row = '| K-1 | A | open |';
    const refused = [
      ...[...RECORDED, ...UNRECORDED].map(([name]) => read(`${name}.md`)).filter((text) => readForm(text, false, strict()).rows.length > 0),
      ...['A', '- A', '# A', '```', '---', '<!-- A -->', '| K-2 | B |', '| --- | --- | --- |', '| K-2 | `a|b` | open |', ' | K-2 | B | open |'].map((next) => table(row, next)),
      ...['# A & B', '~~~js', '| Key | Status |\n| K-2 | open |'].map((next) => table(row, '', next)),
    ];
    for (const text of refused) {
      const { rows, refusal } = readForm(text, false, strict());
      expect(refusal, text).not.toBeNull();
      expect(rows.length, text).toBeGreaterThan(0);
      expect(strays(text)).toEqual([]);
    }
  });
});

/** A row the extractor read, as `disagreement` reads it. */
const extracted = (line: number, id: string, rawStatus: string | null): DocumentNode =>
  ({ id, rawStatus, at: { file: 'r.md', span: { start: { offset: 0, line, column: 1 }, end: { offset: 0, line, column: 1 } } } }) as unknown as DocumentNode;

describe('the agreement of the two readers', () => {
  const rows: FormRow[] = [
    { line: 5, key: 'K-1', word: 'open' },
    { line: 6, key: 'K-2', word: 'Shipped' },
  ];

  it('finds none where each row the extractor read is read at its line with its key and its word', () => {
    expect(disagreement(rows, [extracted(5, 'K-1', 'open'), extracted(6, 'K-2', 'shipped: in 1.2')], Infinity)).toBeNull();
    expect(disagreement(rows, [], Infinity)).toBeNull();
  });

  it('names a row the form did not read, another key and another word', () => {
    expect(disagreement(rows, [extracted(7, 'K-3', 'open')], Infinity)).toEqual({ line: 7, reason: 'row-unread', detail: 'K-3' });
    expect(disagreement(rows, [extracted(5, 'K-01', 'open')], Infinity)).toEqual({ line: 5, reason: 'key-differs', detail: 'K-01' });
    expect(disagreement(rows, [extracted(5, 'K-1', 'Decided (before v1.0.0)')], Infinity)).toEqual({ line: 5, reason: 'status-differs', detail: 'decided' });
    expect(disagreement(rows, [extracted(5, 'K-1', null)], Infinity)).toEqual({ line: 5, reason: 'status-differs', detail: '' });
  });

  it('names the first by line, and none at or after the first line outside the form', () => {
    expect(disagreement(rows, [extracted(7, 'K-3', 'open'), extracted(5, 'K-01', 'open')], Infinity)).toEqual({ line: 5, reason: 'key-differs', detail: 'K-01' });
    expect(disagreement(rows, [extracted(7, 'K-3', 'open')], 7)).toBeNull();
    expect(disagreement(rows, [extracted(7, 'K-3', 'open')], 8)).toEqual({ line: 7, reason: 'row-unread', detail: 'K-3' });
  });
});

/** `unit` written over and over, to about `size` characters. */
const long = (unit: string, size = 100_000): string => unit.repeat(Math.ceil(size / unit.length));

/** Runs of ticks of lengths no two of which are the same, so that nothing closes one. */
const unclosed = (): string => Array.from({ length: 440 }, (_, i) => '`'.repeat(440 - i)).join(' ');

/** A code span, and the space that keeps its ticks and the next span's from being one run. */
const SPAN = `\`${'a'.repeat(13)}\` `;

/** Two marks that normalization sorts, each time they stand in this order. */
const MARKS = '\u{301}\u{316}';

describe('the time the form reader takes', () => {
  // Each row is about 100,000 characters of what makes one scan of the reader
  // read the most again, and is read in some 60 milliseconds or fewer. A row
  // marked as slow took from 2 to 7 seconds while its scan started again
  // inside what it had read. The others never were, and hold the next change
  // to that. The spans are long enough that a scan which starts again at each
  // of them ends well within the clock of a mutation run.
  it.each<readonly [string, string, () => string]>([
    ['spaces inside a cell', 'in form', () => table(`| K-1 | a${long(' ')}b | open |`)], // was slow
    ['spaces inside a key cell', '5 key', () => table(`| K${long(' ')}1 | A | open |`)], // was slow
    ['spaces inside a status cell', 'in form', () => table(`| K-1 | A | done:${long(' ')}x |`)], // was slow
    ['spaces around a cell', 'in form', () => table(`| K-1 |${long(' ', 50_000)}a${long(' ', 50_000)}| open |`)],
    ['a cell of spaces', 'in form', () => table(`| K-1 |${long(' ')}| open |`)],
    ['the dashes of a delimiter row', 'in form', () => lines('| Key | Status |', `| --- | ${long('-')} |`)],
    ['the dashes of a delimiter row nothing ends', '2 delimiter', () => lines('| Key | Status |', `| --- | ${long('-')}`)],
    ['the spaces of a delimiter row nothing ends', '2 delimiter', () => lines('| Key | Status |', `| --- |${long(' ', 50_000)}-${long(' ', 50_000)}x`)],
    ['the columns of a table', 'in form', () => lines(`| Key | Status ${long('| a ', 33_000)}|`, `| - | - ${long('| - ', 33_000)}|`, `| K-1 | open ${long('| a ', 33_000)}|`)],
    ['a long key', 'in form', () => table(`| ${long('K-')}1 | A | open |`)],
    ['a long key in ticks nothing closes', '5 key', () => table(`| \`${long('K-')} | A | open |`)],
    ['a long row anchor', 'in form', () => table(`| <a id="${long('K-', 50_000)}1"></a> ${long('K-', 50_000)}1 | A | open |`)],
    ['a row anchor nothing closes', '5 key', () => table(`| <a id="${long('K-')} | A | open |`)],
    ['a closing fence with a long tail', '2 fence-closer', () => lines('```', `\`\`\`${long(' ')}`, '```')],
    ['a long fence, a long tail and a word', 'in form', () => lines('```', `${long('`', 50_000)}${long(' ', 50_000)}x`, '```')],
    ['many fences', 'in form', () => long('```\n~~~\n```\n')],
    ['a long front matter value', 'in form', () => lines('---', `title: a${long(' a')}`, '---')],
    ['a front matter value refused at its end', '2 front-matter', () => lines('---', `title: ${long('a ')}/`, '---')],
    ['headings', 'in form', () => long('# a\n')],
    ['a heading and a long closing run', 'in form', () => `# a ${long('#')}`],
    ['a run of # that opens no heading', '1 heading', () => long('#')],
    ['list items', 'in form', () => long('- a\n')],
    ['a list item of marks', 'in form', () => `- ${long('- ')}a`],
    ['numbered items', 'in form', () => long('1. a\n')],
    ['a numbered item of numbers', 'in form', () => `1. ${long('1. ')}a`],
    ['edge directives', 'in form', () => long('<!-- @spec-edge depends-on ADR-0001 -->\n\n')],
    ['a long edge directive', 'in form', () => `<!-- @spec-edge ${long('a ')}-->`],
    ['an edge directive that closes early', '1 comment', () => `<!-- @spec-edge ${long('--> ')}-->`],
    ['links', 'in form', () => `A ${long('[a](b) ')}b`],
    ['a destination that never closes', '1 link', () => `A [a](${long('b')}`],
    ['labels whose destinations never close', '1 link', () => `A ${long('[a](b ')}b`],
    ['a label that never closes', '1 link', () => `A [${long('a')}`],
    ['emphasis marks', 'in form', () => `A ${long('*_~')}`],
    ['code spans', 'in form', () => `A ${long(SPAN)}b`], // was slow
    ['a code span over runs of another length', 'in form', () => `A \` ${long('`` ')}\``],
    ['runs of ticks nothing closes', '1 code-span', () => `A ${unclosed()}`],
    ['code spans, then runs of ticks nothing closes', '1 code-span', () => `A ${long(SPAN)}${unclosed()}`], // was slow
    ['backslashes', 'in form', () => `A ${long('\\\\')}b`],
    ['escaped pipes', 'in form', () => table(`| K-1 | ${long('\\|')} | open |`)],
    ['targets in code spans', 'in form', () => `A ${long('`(before v1.2.0)` ')}b`], // was slow
    ['targets an open status never closes', '5 open-status', () => table(`| K-1 | A | open ${long('(before ')}x |`)],
    ['targets a closed status never closes', '5 closed-status', () => table(`| K-1 | A | done ${long('(before ')}x |`)],
    ['parentheses and the spaces after them', 'in form', () => `A ${long('(   ')}b`],
    ['marks normalization sorts, in text', 'in form', () => `A${long(MARKS)}`], // was slow
    ['marks normalization sorts, in a closed status', 'in form', () => table(`| K-1 | A | done A${long(MARKS)} |`)], // was slow
  ])('is linear in the text: %s', (_, expected, text) => {
    const written = text();
    const started = performance.now();
    const { refusal } = readForm(written, false, strict());
    const took = performance.now() - started;
    expect(refusal === null ? 'in form' : `${refusal.line} ${refusal.reason}`).toBe(expected);
    expect(took).toBeLessThan(1000);
  });
});

describe('the account of a strict register', () => {
  const check = (config: Partial<RegistersConfig> = {}) => createRegisterCheck({ ...FORM, ...config })!;
  const run = (files: Record<string, string>, config: Partial<RegistersConfig> = {}) =>
    analyseSources(
      Object.entries(files).map(([path, text]) => ({ path, text })),
      { registers: check(config) },
    );
  const findings = (result: ReturnType<typeof run>): string[] => result.diagnostics.map((d) => `${d.rule} ${d.at.file}:${d.at.span.start.line}`);

  it('holds the first line outside the form as its fifth leg, and fails on it', () => {
    const result = run({ 'r.md': table('| K2 | A | open |') });
    expect(result.account!.unformed).toEqual([{ file: 'r.md', line: 5, reason: 'key-differs', detail: 'K-2' }]);
    expect(result.account!.passed).toBe(false);
    expect(findings(result)).toEqual(['malformed-register-line r.md:5']);
    const passing = run({ 'r.md': table('| K-2 | A | open |') });
    expect(passing.account!.unformed).toEqual([]);
    expect(passing.account!.passed).toBe(true);
  });

  it('holds no form of a register the configuration holds to none', () => {
    for (const config of [{ form: 'any' as const }, { form: undefined }]) {
      expect(check(config).strict).toBe(false);
      const { account, diagnostics } = run({ 'r.md': table('| K2 | A | open |') }, config);
      expect(Object.keys(account!)).not.toContain('unformed');
      expect(account!.passed).toBe(true);
      expect(diagnostics).toEqual([]);
    }
    expect(check().strict).toBe(true);
  });

  it('names a line before the rows outside the form first, and a row the readers disagree on before a later line', () => {
    expect(run({ 'r.md': lines('# R & S', '', '| Key | Title | Status |', '| --- | --- | --- |', '| K2 | A | open |') }).account!.unformed).toEqual([
      { file: 'r.md', line: 1, reason: 'plain-text', detail: 'U+0026' },
    ]);
    expect(run({ 'r.md': table('| K2 | A | open |', 'A') }).account!.unformed).toEqual([{ file: 'r.md', line: 5, reason: 'key-differs', detail: 'K-2' }]);
    expect(run({ 'r.md': String.fromCharCode(0xfeff) + table('| K-1 | A | open |') }).account!.unformed).toEqual([
      { file: 'r.md', line: 1, reason: 'character', detail: 'U+FEFF' },
    ]);
  });

  it('holds each register to its own rows', () => {
    const result = run({ 'a.md': table('| A-1 | A | open |'), 'b.md': table('| B-1 | A | open |', '| B-2 | B | open |') }, { files: ['a.md', 'b.md'] });
    expect(result.account!.unformed).toEqual([]);
    expect(result.account!.passed).toBe(true);
  });

  it('says a line once where the account already says it, and apart where it says another line', () => {
    const placeholder = run({ 'r.md': table('| TBD | A | open |') });
    expect(placeholder.account!.unformed).toEqual([]);
    expect(findings(placeholder)).toEqual(['uncounted-register-row r.md:5']);
    const empty = run({ 'r.md': table('|  | A | open |') });
    expect(empty.account!.unformed).toEqual([{ file: 'r.md', line: 5, reason: 'key', detail: '' }]);
    expect(findings(empty)).toEqual(['uncounted-register-row r.md:5']);
    const target = run({ 'r.md': table('| K-1 | A | done (before 0.6) |') });
    expect(target.account!.unformed).toEqual([{ file: 'r.md', line: 5, reason: 'closed-status', detail: 'done (before 0.6)' }]);
    expect(findings(target)).toEqual(['malformed-release-target r.md:5']);
    expect(findings(run({ 'r.md': table('| TBD | A | open |', '| K2 | B | open |') }))).toEqual([
      'uncounted-register-row r.md:5',
      'malformed-register-line r.md:6',
    ]);
    expect(findings(run({ 'r.md': table('| K-1 | A | pending |') }))).toEqual(['unknown-register-status r.md:5', 'malformed-register-line r.md:5']);
  });

  it('marks the summary of a strict register as strict', () => {
    for (const [config, expected] of [
      [{}, ['strict']],
      [{ form: 'any' as const }, [undefined]],
    ] as const) {
      const registers = check(config);
      const { corpus } = analyseSources([{ path: 'r.md', text: table('| K-1 | A | open |') }], { registers });
      expect(summariseRegisters(corpus, registers).map((summary) => summary.form)).toEqual(expected);
      expect(Object.keys(summariseRegisters(corpus, registers)[0]!).includes('form')).toBe(expected[0] !== undefined);
    }
  });
});

describe('a finding of the strict form', () => {
  const REASONS: readonly FormReason[] = [
    'character',
    'indented',
    'trailing-space',
    'definition',
    'line-start',
    'no-text',
    'heading',
    'list-item',
    'front-matter',
    'front-matter-header',
    'fence',
    'unclosed-fence',
    'fence-closer',
    'comment',
    'table-start',
    'header',
    'delimiter',
    'table-end',
    'row',
    'key',
    'unknown-status',
    'open-status',
    'closed-status',
    'plain-text',
    'backslash',
    'code-span',
    'link',
    'autolink',
    'target',
    'row-unread',
    'key-differs',
    'status-differs',
  ];
  const said = (reason: FormReason, detail: string) => {
    const { graph, corpus } = analyseSources([]);
    const [finding] = runRules(graph, corpus, { unformedLines: [{ file: 'docs/r.md', line: 7, reason, detail }] });
    return finding!;
  };
  const PREFIX = 'this line of a strict register is outside the form GitHub renders as spec-graph reads it: ';

  it('names its line and says why, with a hint of its own for each reason', () => {
    expect(said('table-end', '')).toEqual({
      rule: 'malformed-register-line',
      severity: 'warn',
      message: `${PREFIX}a register's table goes on at a line that is no row, which GitHub reads as a row and spec-graph does not`,
      at: { file: 'docs/r.md', span: { start: { offset: 0, line: 7, column: 1 }, end: { offset: 0, line: 7, column: 1 } } },
      nodes: [],
      target: 'docs/r.md:7',
      related: [],
      hint: 'put a blank line between the table and what follows it',
    });
    const each = REASONS.map((reason) => said(reason, 'X-9'));
    expect(each.filter((finding) => !finding.message.startsWith(PREFIX) || finding.message.length <= PREFIX.length)).toEqual([]);
    expect(new Set(each.map((finding) => finding.message)).size).toBe(REASONS.length);
    expect(each.filter((finding) => (finding.hint ?? '') === '')).toEqual([]);
    expect(new Set(each.map((finding) => finding.hint)).size).toBe(REASONS.length);
    const naming = ['character', 'line-start', 'front-matter', 'header', 'key', 'unknown-status', 'open-status', 'closed-status', 'plain-text', 'row-unread', 'key-differs', 'status-differs'];
    expect(REASONS.filter((reason, at) => naming.includes(reason) !== each[at]!.message.includes('X-9'))).toEqual([]);
    expect(['character', 'plain-text', 'key-differs', 'status-differs'].filter((reason) => !said(reason as FormReason, 'X-9').hint!.includes('X-9'))).toEqual([]);
  });

  it('says what it names only where the line names something', () => {
    const why = (reason: FormReason, detail: string) => said(reason, detail).message.slice(PREFIX.length);
    expect(why('front-matter', '')).toBe("its front matter is not the form's");
    expect(why('front-matter', 'title')).toBe('its front matter gives title twice');
    expect(why('header', '')).toBe("its table header is no register's header of the form, one key column and one status column");
    expect(why('header', 'ID')).toBe("its table header's cell ID holds markup, or names a key or a status column twice");
    expect(why('unknown-status', '')).toBe('its status cell opens with no word');
    expect(why('unknown-status', 'opened')).toBe('its status cell opens with "opened", which is no configured status word as the configuration writes it');
  });
});

describe('the configuration of the form', () => {
  const registersOf = (form: unknown) => parseConfig(JSON.stringify({ registers: { files: ['r.md'], statuses: { open: {} }, form } }), '.spec-graph.json');

  it('takes "any" and "strict", and nothing else', () => {
    for (const form of ['any', 'strict'] as const) {
      expect(registersOf(form).problems).toEqual([]);
      expect(registersOf(form).config.registers).toStrictEqual({ files: ['r.md'], statuses: { open: {} }, form });
    }
    expect(registersOf(undefined).config.registers).toStrictEqual({ files: ['r.md'], statuses: { open: {} } });
    for (const form of ['loose', 'Strict', true, null]) {
      expect(registersOf(form).problems).toEqual([
        '.spec-graph.json: "registers.form" must be "any" or "strict", for each register to be held to a form GitHub renders as it is read',
      ]);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Renderer evidence                                                          */
/* -------------------------------------------------------------------------- */

const FIXTURES = 'tests/fixtures/register-form';
const read = (name: string): string => readFileSync(`${FIXTURES}/${name}`, 'utf8');

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
/** An HTML fragment's text, as a reader of the page sees it. */
const textOf = (html: string): string => html.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name]!);

/** Each rendered register row's key and status text, read off the HTML GitHub returned. */
const renderedRows = (html: string): string[][] =>
  [...html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/g)].flatMap(([, body]) => {
    const [headers = [], ...rows] = [...body!.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, row]) =>
      [...row!.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(([, cell]) => textOf(cell!)),
    );
    const schema = schemaOf(headers);
    const status = schema?.status ?? null;
    return schema === null || status === null ? [] : rows.map((cells) => [cells[schema.id]!, cells[status]!]);
  });

/**
 * The recorded fixtures GitHub renders otherwise than spec-graph reads them:
 * each with the reader's verdict and the witness in its recording. The
 * recordings are GitHub's `POST /markdown` in `gfm` mode; the README beside
 * them says how to record one again.
 */
const RECORDED: readonly (readonly [string, string, RegExp])[] = [
  ['fail-autolink', '1 autolink', /<a href="http:\/\/www\.example\.org\/%60\(before"/],
  ['fail-backslash-pipe', '3 backslash', /<td>A \| B<\/td>/],
  ['fail-code-span-pipe', '3 row', /<td>done `a<\/td>/],
  ['fail-emphasis-target', '1 target', /\(be<em>fore<\/em> v3\.1\.0\)/],
  ['fail-escaped-at', '1 backslash', /<a href="mailto:a@b\.org">/],
  ['fail-fence-closer', '2 fence-closer', /<code class="notranslate"><\/code><\/pre>\n<markdown-accessiblity-table>/],
  ['fail-html-comment', '1 comment', /^ \(before v3\.1\.0\)$/m],
  ['fail-indented', '2 indented', /<br>\n\(before v3\.1\.0\)/],
  ['fail-link-definition', '1 definition', /^$/],
  ['fail-numbered-paren', '1 list-item', /<ol start="10">/],
  ['fail-table-end', '4 table-end', /<td>K-2 right under the table \(before v3\.1\.0\)<\/td>/],
];

/** Refusals no recording can show: the Markdown API renders no front matter and draws no `mermaid`. */
const UNRECORDED: readonly (readonly [string, string])[] = [
  ['fail-fence-word', '1 fence'],
  ['fail-front-matter-header', '1 front-matter-header'],
];

const PASSING = ['pass-closed-rows', 'pass-inline', 'pass-register'];

describe('the form against what GitHub renders', () => {
  it('has a verdict for each fixture', () => {
    const named = [...RECORDED.flatMap(([name]) => [`${name}.html`, `${name}.md`]), ...UNRECORDED.map(([name]) => `${name}.md`), ...PASSING.flatMap((name) => [`${name}.html`, `${name}.md`])];
    expect(readdirSync(FIXTURES).filter((name) => name !== 'README.md').sort()).toEqual(named.sort());
  });

  it('reads each row of a fixture in the form as GitHub renders it, and each target it shows', () => {
    for (const name of PASSING) {
      const text = read(`${name}.md`);
      const html = read(`${name}.html`);
      const registers = strict();
      const { corpus } = analyseSources([{ path: 'r.md', text }], { registers });
      const rows = registerRows(corpus, registers);
      const rendered = renderedRows(html);
      expect(rows.map((row) => [row.id, row.rawStatus]), name).toEqual(rendered);
      const reading = readForm(text, false, registers);
      expect(reading.refusal, name).toBeNull();
      expect(reading.rows.map(({ key, word }) => [key, word]), name).toEqual(rendered.map(([key, status]) => [key, status!.split(/[ :;,(]/)[0]]));
      const shown = textOf(html.replace(/<pre[\s\S]*?<\/pre>/g, '').replace(/<code[\s\S]*?<\/code>/g, ''));
      expect([...shown.matchAll(TARGET_OPENS)].length, name).toBe(rows.filter((row) => releaseTargetOf(row.rawStatus).target !== null).length);
    }
  });

  it('refuses each fixture GitHub renders otherwise, at the line its recording shows', () => {
    expect(RECORDED.map(([name]) => `${name} ${verdict(read(`${name}.md`))}`)).toEqual(RECORDED.map(([name, expected]) => `${name} ${expected}`));
    expect(RECORDED.filter(([name, , witness]) => !witness.test(read(`${name}.html`))).map(([name]) => name)).toEqual([]);
    expect(UNRECORDED.map(([name]) => `${name} ${verdict(read(`${name}.md`))}`)).toEqual(UNRECORDED.map(([name, expected]) => `${name} ${expected}`));
  });
});
