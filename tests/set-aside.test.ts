import { describe, expect, it } from 'vitest';

import { isSetAside, phaseOf } from '../src/lifecycle.js';
import { analyseSources, type Source } from '../src/runner.js';

/**
 * A document set aside, `deferred` or `postponed`, is retired: it takes no
 * new work. Its open items are paused rather than dropped, and wait in it to
 * be taken up, so `orphaned-obligation` does not ask for them to be moved
 * (ADR-0003, amended 2026-12-06). Every document is made up for the test.
 */

const analyse = (files: Record<string, string>) =>
  analyseSources(Object.entries(files).map(([path, text]): Source => ({ path, text })), {});

const brief = (status: string): string =>
  ['---', `status: ${status}`, '---', '', '# Cache', '', '## Invariants', '', '- [ ] Eviction never drops a pinned entry.', '- [ ] Every read is counted.', ''].join('\n');

const orphans = (files: Record<string, string>): string[] =>
  analyse(files)
    .diagnostics.filter((diagnostic) => diagnostic.rule === 'orphaned-obligation')
    .map((diagnostic) => `${diagnostic.at.file} ${diagnostic.message}`);

describe('a document set aside', () => {
  it('holds its open items without orphaning them, deferred or postponed', () => {
    for (const status of ['deferred', 'Postponed', 'Deferred (2026-11-01)', 'Deferred until the next release']) {
      const result = analyse({ 'docs/briefs/cache.md': brief(status) });
      expect(result.diagnostics.filter((d) => d.rule === 'orphaned-obligation'), status).toEqual([]);
      // Still retired, and so taking no new work.
      expect(result.graph.documents.map((document) => document.phase), status).toEqual(['retired']);
    }
  });

  it('takes no new work: an item handed to it is a ghost handover, and a premise resting on it is stale', () => {
    const live = ['---', 'status: accepted', '---', '', '# Live', '', 'This builds on [the cache](cache.md).', '', '## Open Questions', '', '- [ ] Who owns retention? Deferred to [the cache](cache.md).', ''].join('\n');
    const found = analyse({ 'docs/briefs/cache.md': brief('deferred'), 'docs/briefs/live.md': live }).diagnostics;
    expect(found.map((d) => `${d.rule} ${d.at.file}`).sort()).toEqual(['ghost-handover docs/briefs/live.md', 'stale-premise docs/briefs/live.md']);
  });

  it('is not one that another retirement word reads, nor one a retiring directory alone retires', () => {
    expect(orphans({ 'docs/briefs/cache.md': brief('superseded') })).toEqual(['docs/briefs/cache.md retired document still holds 2 open obligations']);
    expect(orphans({ 'docs/briefs/cache.md': brief('deferred, superseded by the new cache') })).toEqual([
      'docs/briefs/cache.md retired document still holds 2 open obligations',
    ]);
    // `on hold` is no status word, so the directory retires the document, and the word sets nothing aside.
    expect(orphans({ 'docs/superseded/cache.md': brief('on hold') })).toEqual(['docs/superseded/cache.md retired document still holds 2 open obligations']);
    expect(orphans({ 'docs/briefs/cache.md': brief('final') })).toEqual(['docs/briefs/cache.md frozen document still holds 2 open obligations']);
  });

  it('is read by the word the status is read by', () => {
    expect([isSetAside('deferred'), isSetAside('postponed'), isSetAside('Deferred to Q3')]).toEqual([true, true, true]);
    expect([isSetAside('superseded'), isSetAside('rejected, deferred'), isSetAside('accepted'), isSetAside('on hold')]).toEqual([false, false, false, false]);
    expect([isSetAside(null), isSetAside(undefined), isSetAside('{deferred | accepted}')]).toEqual([false, false, false]);
    // A denied word is not read: `not deferred` sets nothing aside, and says no phase.
    expect([isSetAside('not deferred'), phaseOf('not deferred')]).toEqual([false, 'unknown']);
    expect([phaseOf(null), phaseOf(undefined), phaseOf('deferred'), phaseOf('not planned')]).toEqual(['unknown', 'unknown', 'retired', 'retired']);
  });
});
