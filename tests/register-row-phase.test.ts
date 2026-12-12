import { describe, expect, it } from 'vitest';

import { phaseOf, rowPhaseOf } from '../src/lifecycle.js';
import { analyseSources } from '../src/runner.js';
import type { AnyRuleId } from '../src/types.js';

/**
 * A register row's phase is read from the term its status cell opens with,
 * and never from its note: the slugs it cites, the commit it names, the
 * prose after it (ADR-0027, amended 2026-12-12). A document's status is
 * read whole, as before.
 */

describe('a register row\'s status', () => {
  it.each([
    ['done: [`release-blockers-fail-closed`](rules/release-process.md#release-blockers-fail-closed)', 'active'],
    ['done: [`x-fail-closed`](rules/x.md#x-fail-closed)', 'active'],
    ['done [x-fail-closed](rules/x.md#x-fail-closed)', 'active'],
    ['done: the refund rules (commit "Closed the refund gap, superseded the old check")', 'active'],
    ['decided: [[x-rejected]]', 'active'],
    ['open: blocked by `x-deprecated`', 'draft'],
    ['Superseded by [ADR-0003](0003-many-writers.md)', 'retired'],
    ['not planned: kept as [x-done](x.md)', 'retired'],
    ['In progress, see [x-closed](x.md)', 'draft'],
    ['provisionally accepted', 'draft'],
    ['**Done**', 'active'],
    ['✅ Done', 'active'],
    ['`done`', 'active'],
    ['[Accepted](https://example.test/x-withdrawn)', 'active'],
    ['~~Proposed~~ Accepted', 'active'],
    ['2026-01-01 Accepted', 'active'],
    ['Partially accepted', 'unknown'],
    ['Not accepted', 'unknown'],
    ['{proposed | accepted | rejected}', 'unknown'],
    ['', 'unknown'],
  ])('%j reads as %s', (cell, phase) => {
    expect(rowPhaseOf(cell)).toBe(phase);
  });

  it('is none where nothing is written', () => {
    expect(rowPhaseOf(null)).toBe('unknown');
    expect(rowPhaseOf(undefined)).toBe('unknown');
  });

  it('is read whole in a document, where a later word can retire it', () => {
    expect(phaseOf('Accepted, superseded by ADR-0009')).toBe('retired');
    expect(rowPhaseOf('Accepted, superseded by ADR-0009')).toBe('active');
  });
});

describe('a register row that cites a slug', () => {
  const register = (status: string): string =>
    [
      '# Decisions',
      '',
      '| ID | Status | Depends on |',
      '| :- | :----- | :--------- |',
      '| ADR-0001 | Superseded | - |',
      `| ADR-0002 | ${status} | ADR-0001 |`,
    ].join('\n');

  const read = (status: string): { phase: string | undefined; rules: AnyRuleId[] } => {
    const { graph, diagnostics } = analyseSources([
      { path: 'docs/decisions.md', text: register(status) },
      { path: 'docs/rules/x.md', text: '# X\n\n## x-fail-closed\n\nThe rule.\n' },
    ]);
    return {
      phase: graph.document('ADR-0002')?.phase,
      rules: diagnostics.filter((d) => d.nodes.includes('ADR-0002')).map((d) => d.rule),
    };
  };

  it('keeps the phase of its status word, and the findings a bare one gets', () => {
    const bare = read('done');
    const cited = read('done: [`x-fail-closed`](rules/x.md#x-fail-closed) (commit "Closed it")');
    expect(bare.phase).toBe('active');
    expect(cited.phase).toBe('active');
    expect(bare.rules).toContain('stale-premise');
    expect(cited.rules).toEqual(bare.rules);
  });
});

describe('a specification a heading declares in a register', () => {
  it('reads its status whole, as a document does', () => {
    const { graph } = analyseSources([
      { path: 'docs/register.md', text: '# Register\n\n## ADR-0001: One writer\n\n**Status:** Accepted, superseded by ADR-0002\n\n## ADR-0002: Many writers\n\n**Status:** Accepted\n' },
    ]);
    expect(graph.document('ADR-0001')?.phase).toBe('retired');
    expect(graph.document('ADR-0002')?.phase).toBe('active');
  });
});
