import { describe, expect, it } from 'vitest';

import type { Source } from '../src/runner.js';

/**
 * Links that point at no place in particular: an empty anchor, which is the
 * top of a document, and an ellipsis standing for a link not written yet.
 *
 * Round 29 found both reported as broken references: `[Back to top](#)` in
 * READMEs, `[x](b.md#)`, and `[NN](…)` in a journal's sentence describing a
 * template.
 *
 * The pipeline is imported inside each test: a module that throws while it
 * loads fails no test, and a sweep reads that as a survived mutant.
 */

async function analysed(files: Record<string, string>) {
  const { analyseSources } = await import('../src/runner.js');
  const result = analyseSources(Object.entries(files).map(([path, text]): Source => ({ path, text })));
  return {
    broken: result.diagnostics.filter((d) => d.rule === 'broken-reference').map((d) => d.target ?? ''),
    rules: result.diagnostics.map((d) => d.rule),
    edges: result.corpus.edges.filter((edge) => edge.kind !== 'contains').map((edge) => `${edge.from} -> ${edge.to}`),
  };
}

describe('an empty anchor', () => {
  it('is the top of the document it follows, in the citing document or another', async () => {
    const result = await analysed({
      'docs/a.md': '# A\n\n## Usage\n\n[Back to top](#)\n\nSee [B](b.md#) and [B again](./b.md#).\n',
      'docs/b.md': '# B\n',
    });
    expect(result.rules).toEqual([]);
    expect(result.edges).toEqual(['a -> a', 'a -> b']);
  });

  it('reaches no document that is not there, and an anchor that is not there is still broken', async () => {
    const result = await analysed({
      'docs/a.md': '# A\n\nSee [gone](gone.md#), [nope](#nope) and [B](b.md#nope).\n',
      'docs/b.md': '# B\n',
    });
    expect(result.broken).toEqual(['gone.md#', '#nope', 'b.md#nope']);
  });
});

describe('an ellipsis for a destination', () => {
  it('is a link not written yet, in either spelling and any length', async () => {
    const result = await analysed({
      'docs/a.md': '# A\n\nEach entry links its number, as [NN](…), [NN](……), [NN](...) or [NN](....).\n',
    });
    expect(result.broken).toEqual([]);
    expect(result.edges).toEqual([]);
  });

  it('is not a destination an ellipsis only starts, ends or sits inside', async () => {
    const result = await analysed({
      'docs/a.md': '# A\n\nSee [1](…x), [2](more…), [3](a...b.md) and [4](…/c.md).\n',
    });
    expect(result.broken).toEqual(['…x', 'more…', 'a...b.md', '…/c.md']);
  });
});
