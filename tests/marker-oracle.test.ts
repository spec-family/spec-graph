import { describe, expect, it } from 'vitest';

/**
 * The marker reader against the expression it replaced.
 *
 * Until 0.32.0 one expression found the markers of an item's body. It read a
 * run of blanks once for each way of sharing it out, so a long comment or
 * code block took it minutes, and a walk over the body replaced it (ADR-0017,
 * amended 2026-12-23). The walk was to find the same markers at the same
 * places, and this asks it to: both read every body that can be put together
 * from a few of the pieces the grammar is made of, and the whole list of each
 * is compared. On bodies this short the expression takes under a millisecond.
 *
 * The first change that means to alter what a marker is takes this file out.
 * The rules themselves are held one by one in tests/state.test.ts, with the
 * characters and the lengths that no body here has.
 *
 * The reader is imported inside the test: a module that throws while it loads
 * fails no test.
 */

/** The expression of 0.32.0, over the two phrases the pieces hold, and what its matches were asked. */
const EXPRESSION =
  /(?:^|\n|[.?!]\s+|[(\[])(?:[ \t>•]|(?:[-*+]|\d{1,9}[.)])[ \t]+)*(\*{1,2}|_{1,2})?\s*(done|tbd)(\*{1,2}|_{1,2})?\s*(?:[(\[][^)\]\n]{0,60}[)\]])?\s*([:：]|[-–—]\s|\.|$|\n)?/gim;

function expected(body: string): string[] {
  const out: string[] = [];
  EXPRESSION.lastIndex = 0;
  for (let m = EXPRESSION.exec(body); m !== null; m = EXPRESSION.exec(body)) {
    const phrase = m[2]!;
    const emphasised = m[1] !== undefined && m[3] !== undefined;
    const punctuated = /^[:：.–—-]/.test(m[4] ?? '');
    if (!emphasised && !punctuated && phrase !== phrase.toUpperCase()) continue;
    const start = m.index + m[0].indexOf(phrase);
    out.push(`${start}-${start + phrase.length} ${phrase} ${phrase === 'done' ? 'satisfied' : 'unresolved'}`);
    EXPRESSION.lastIndex = start + phrase.length;
  }
  return out;
}

/** Two phrases, one that closes an item and one that leaves it open, and the marks, stops, brackets and blanks around them. */
const PIECES = ['done', 'TBD', '**', '*', '_', '-', '1', '.', ')', '(', ' ', '\n', '\u00a0', '>', ':', '—', 'x'];

/**
 * How many pieces a body has at most: 88,741 bodies, and 5,220 in a mutation
 * run. There a mutant that never ends is stopped by Stryker's hit counter at a
 * hundred times what the whole suite asks of it unmutated. Over all of the
 * bodies that is up to a minute, and its clock, which the gate fails a mutant
 * for, may come first (ADR-0017, amended 2026-12-23).
 */
const LENGTH = process.env['STRYKER_MUTATOR_WORKER'] === undefined ? 4 : 3;

describe('the marker reader and the expression it replaced', () => {
  it('find the same markers at the same places in every short body', async () => {
    const { findMarkers } = await import('../src/state.js');
    const read = (body: string): string[] => findMarkers(body).map(({ start, end, raw, disposition }) => `${start}-${end} ${raw} ${disposition}`);
    const differ: { body: string; expression: string[]; reader: string[] }[] = [];
    let bodies = 0;
    let found = 0;
    const compare = (body: string, pieces: number): void => {
      const [expression, reader] = [expected(body), read(body)];
      bodies += 1;
      found += expression.length;
      if (expression.join() !== reader.join()) differ.push({ body, expression, reader });
      if (pieces < LENGTH) for (const piece of PIECES) compare(body + piece, pieces + 1);
    };
    compare('', 0);
    expect(differ.slice(0, 10)).toEqual([]);
    expect(bodies).toBe(LENGTH === 4 ? 88_741 : 5_220);
    expect(found).toBeGreaterThan(bodies / 50);
  });
});
