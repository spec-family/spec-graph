import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { phaseFromPath, phaseOf, rowPhaseOf, STATUS_KEYS, supersessionTargetsIn } from '../src/lifecycle.js';
import { analyseSources, type Source } from '../src/runner.js';
import type { Phase } from '../src/types.js';

/**
 * The lifecycle vocabulary, held to its reference rather than to `lifecycle.ts`.
 *
 * The reference's "Every status word" table is the promise a user reads; each
 * word in it must read as the phase its row names, through a document that
 * declares it. A word the table drops, or one that stops meaning what the
 * table says, fails here. See ADR-0002 and ADR-0011.
 */

interface Vocabulary {
  readonly words: readonly (readonly [Phase, string])[];
  readonly keys: readonly string[];
  readonly headings: readonly string[];
  readonly tableKeys: readonly string[];
  readonly directories: readonly string[];
}

/** Reads the tables under the reference's "Every status word" summary. */
function documented(): Vocabulary {
  const reference = readFileSync('docs/reference/lifecycle.md', 'utf8');
  const start = reference.indexOf('<summary>Every status word');
  const block = reference.slice(start, reference.indexOf('</details>', start));
  const ticked = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);
  const row = (label: string): string[] => {
    const line = block.split('\n').find((candidate) => candidate.startsWith(`| ${label}`));
    if (!line) throw new Error(`the reference has no "${label}" row`);
    return ticked(line.split('|')[2] as string);
  };

  const words: [Phase, string][] = [];
  for (const match of block.matchAll(/^\| `([a-z]+)` \| (.*) \|$/gm)) {
    for (const word of ticked(match[2] as string)) words.push([match[1] as Phase, word]);
  }
  return {
    words,
    keys: row('Front matter'),
    headings: row('A section'),
    tableKeys: row('A two-column table'),
    directories: row('A directory'),
  };
}

const corpus = (files: Record<string, string>): Source[] => Object.entries(files).map(([path, text]) => ({ path, text }));

const number = (index: number): string => String(index + 1).padStart(4, '0');

describe('the documented status words', () => {
  it('are read from the reference, all five rows of them', () => {
    const { words } = documented();
    expect(new Set(words.map(([phase]) => phase))).toEqual(new Set(['retired', 'record', 'frozen', 'active', 'draft']));
    // A table that failed to parse would pass every test below vacuously.
    expect(words.length).toBeGreaterThan(80);
  });

  it('each give a document that declares it the phase of its row', () => {
    const { words } = documented();
    const files: Record<string, string> = {};
    words.forEach(([, word], index) => {
      files[`docs/adr/${number(index)}-status.md`] = `---\nstatus: ${word}\n---\n\n# Status ${word}\n`;
    });
    const { graph } = analyseSources(corpus(files));
    const read = words.map(([, word], index) => [graph.document(`ADR-${number(index)}`)?.phase, word]);
    expect(read).toEqual(words.map(([phase, word]) => [phase, word]));
  });

  it('count in any case, and spaced as well as hyphenated', () => {
    for (const [phase, word] of documented().words) {
      expect(phaseOf(word.toUpperCase()), word).toBe(phase);
      expect(phaseOf(word.replace(/-/g, ' ')), word).toBe(phase);
    }
  });

  // "A hyphenated word matches spaced, or joined by an underscore, as well."
  it('each open a register row with the phase of its row, and none opens one of another phase, so the first found is the phase', () => {
    const { words } = documented();
    for (const [phase, word] of words) {
      expect(rowPhaseOf(word), word).toBe(phase);
      expect(rowPhaseOf(`${word.replace(/-/g, ' ')}: a note`), word).toBe(phase);
    }
    const opening = words.flatMap(([pa, a]) => words.filter(([pb, b]) => pa !== pb && `${b}-`.startsWith(`${a}-`)).map(([, b]) => `${a} < ${b}`));
    expect(opening).toEqual([]);
  });

  it('count joined by an underscore as well, which emphasis stripping does not take', () => {
    for (const [phase, word] of documented().words) {
      expect(phaseOf(word.replace(/-/g, '_')), word).toBe(phase);
      expect(phaseOf(`**${word.replace(/-/g, '_')}**`), word).toBe(phase);
    }
    const { graph } = analyseSources(corpus({ 'docs/adr/0001-a.md': '---\nstatus: _not_planned_\n---\n\n# A\n' }));
    expect(graph.document('ADR-0001')?.phase).toBe('retired');
    // A digit is a letter of a word here, as it is everywhere else in a status.
    expect(phaseOf('v2_released')).toBe('active');
    expect(phaseOf('released_2')).toBe('active');
    // Emphasis around a word is still only emphasis.
    expect(phaseOf('_Accepted_')).toBe('active');
    expect(phaseOf('__Draft__ (2026-03-01)')).toBe('draft');
  });

  it('count only whole', () => {
    // `approved` and `live` are in the table; these words only contain them.
    expect(phaseOf('Unapproved')).toBe('unknown');
    expect(phaseOf('Delivered')).toBe('unknown');
    // `inactive` is a word of its own, and not `active`.
    expect(phaseOf('Inactive')).toBe('retired');
  });

  it('take the higher row when a status holds two', () => {
    expect(phaseOf('Final, and accepted by the board')).toBe('frozen');
    expect(phaseOf('Accepted, later superseded by ADR-0009')).toBe('retired');
    // ADR-0011: an archived brief that was superseded is retired, not a record.
    expect(phaseOf('archived, superseded by B-0007')).toBe('retired');
    expect(phaseOf('archived')).toBe('record');
  });

  it('read a question decided as active, and one still to be decided as a draft', () => {
    // A register writes `decided` when its question is answered, and spec-brief
    // settles a row it awaits on that word; read as unknown, a row went from
    // draft to unknown when it was settled.
    expect(phaseOf('decided: the refund rules (commit "abc1234")')).toBe('active');
    expect(phaseOf('Settled')).toBe('active');
    expect(phaseOf('**Resolved** (2026-11-11)')).toBe('active');
    expect(phaseOf('Undecided')).toBe('draft');
    expect(phaseOf('unresolved')).toBe('draft');
    expect(phaseOf('Draft, to be decided at the review')).toBe('draft');
    expect(phaseOf('Yet to be settled')).toBe('draft');
    expect(phaseOf('Not yet resolved')).toBe('draft');
    expect(phaseOf('not_decided')).toBe('draft');
    // Retirement still wins over a decision.
    expect(phaseOf('Decided, later superseded by D-9')).toBe('retired');
    const { graph } = analyseSources(
      corpus({
        'docs/decisions.md': [
          '# Decisions',
          '',
          '| ID | Question | Status |',
          '| --- | --- | --- |',
          '| D-1 | Fees | decided |',
          '| D-2 | Refunds | to be decided |',
          '| D-3 | Taxes | open |',
        ].join('\n'),
      }),
    );
    expect(['D-1', 'D-2', 'D-3'].map((id) => graph.document(id)?.phase)).toEqual(['active', 'draft', 'draft']);
  });

  it('read provisionally accepted as a draft, though it holds accepted', () => {
    expect(phaseOf('Provisionally accepted')).toBe('draft');
    expect(phaseOf('provisionally-accepted (2026-03-01)')).toBe('draft');
    expect(phaseOf('Accepted')).toBe('active');
    const { graph } = analyseSources(corpus({ 'docs/adr/0001-a.md': '---\nstatus: Provisionally accepted\n---\n\n# A\n' }));
    expect(graph.document('ADR-0001')?.phase).toBe('draft');
  });
});

describe('what a status is stripped of before it is read', () => {
  it('reads past a comment, and none of the comment', () => {
    expect(phaseOf('Accepted <!-- TODO: mark superseded once ADR-0009 lands -->')).toBe('active');
  });

  it('reads a line break in a table cell as a break between words', () => {
    expect(phaseOf('Superseded<br>by ADR-0009')).toBe('retired');
  });

  it('reads an emoji between two words as a break between them', () => {
    expect(phaseOf('Proposed➡Accepted')).toBe('active');
  });

  it('reads a run of spaces as one', () => {
    expect(phaseOf('Signed  off')).toBe('active');
    expect(phaseOf('In  progress')).toBe('draft');
  });

  it('finds nothing in a status that is only decoration', () => {
    expect(phaseOf('✅ — 2026-03-01')).toBe('unknown');
    expect(phaseOf('')).toBe('unknown');
  });
});

describe('where a status is looked for', () => {
  it('reads each documented front-matter key', () => {
    const { keys } = documented();
    const files: Record<string, string> = {};
    keys.forEach((key, index) => {
      files[`docs/adr/${number(index)}-key.md`] = `---\n${key}: accepted\n---\n\n# Key ${key}\n`;
    });
    const { graph } = analyseSources(corpus(files));
    expect(keys.map((key, index) => [key, graph.document(`ADR-${number(index)}`)?.phase])).toEqual(
      keys.map((key) => [key, 'active']),
    );
  });

  it('documents every key the code exports, in the order it prefers them', () => {
    expect(STATUS_KEYS).toEqual(documented().keys);
  });

  it('prefers the first documented key a document holds', () => {
    const { keys } = documented();
    // Each key over every key after it: `status: accepted` beside `state: draft` is active.
    const files: Record<string, string> = {};
    keys.forEach((_, index) => {
      const lines = keys.slice(index).map((key, offset) => `${key}: ${offset === 0 ? 'accepted' : 'draft'}`);
      files[`docs/adr/${number(index)}-keys.md`] = `---\n${lines.reverse().join('\n')}\n---\n\n# Keys\n`;
    });
    const { graph } = analyseSources(corpus(files));
    expect(keys.map((_, index) => graph.document(`ADR-${number(index)}`)?.phase)).toEqual(keys.map(() => 'active'));
  });

  it('reads the section under each documented heading, however it is decorated', () => {
    const { headings } = documented();
    const written = [...headings, '**Status**', 'Status:', '`Status`', 'Status :'];
    const files: Record<string, string> = {};
    written.forEach((heading, index) => {
      files[`docs/adr/${number(index)}-heading.md`] = `# Heading\n\n## ${heading}\n\nAccepted\n\n## Context\n`;
    });
    const { graph } = analyseSources(corpus(files));
    expect(written.map((heading, index) => [heading, graph.document(`ADR-${number(index)}`)?.phase])).toEqual(
      written.map((heading) => [heading, 'active']),
    );
  });

  it('reads a table at the top by each documented key, in the header row or a row below it', () => {
    const { tableKeys } = documented();
    const files: Record<string, string> = {};
    tableKeys.forEach((key, index) => {
      files[`docs/adr/${number(index * 2)}-header.md`] = `# Header\n\n| ${key} | Accepted |\n| --- | --- |\n| Owner | Platform |\n`;
      files[`docs/adr/${number(index * 2 + 1)}-row.md`] = `# Row\n\n| Field | Value |\n| --- | --- |\n| ${key.toUpperCase()} | Draft |\n`;
    });
    const { graph } = analyseSources(corpus(files));
    expect(
      tableKeys.map((key, index) => [key, graph.document(`ADR-${number(index * 2)}`)?.phase, graph.document(`ADR-${number(index * 2 + 1)}`)?.phase]),
    ).toEqual(tableKeys.map((key) => [key, 'active', 'draft']));
  });

  it('retires a document beneath each documented directory, and nothing beside one', () => {
    const { directories } = documented();
    const files: Record<string, string> = {};
    directories.forEach((directory, index) => {
      files[`docs/adr/${directory}/${number(index)}-old.md`] = '# Old\n';
    });
    const { graph } = analyseSources(corpus(files));
    expect(directories.map((directory, index) => [directory, graph.document(`ADR-${number(index)}`)?.phase])).toEqual(
      directories.map((directory) => [directory, 'retired']),
    );
    // A file's own name is not a directory, with an extension or without one.
    expect(phaseFromPath('docs/adr/archive')).toBe('unknown');
    expect(phaseFromPath('docs/adr/archive.md')).toBe('unknown');
    expect(phaseFromPath('docs/adr/archive/0001.md')).toBe('retired');
  });
});

describe('the successor a status names', () => {
  it('is read however the supersession is punctuated', () => {
    const written = [
      'Superseded by ADR-0009',
      'Superceded by ADR-0009',
      'Superseded: ADR-0009',
      'Superseded by: ADR-0009',
      'Superseded - ADR-0009',
      'Superseded — ADR-0009',
      'Superseded—ADR-0009',
      'Superseded – ADR-0009',
      'Superseded–ADR-0009',
      'Superseded (ADR-0009)',
      'Superseded by **ADR-0009**',
      'Superseded by [ADR-0009](https://example.com/adr/9)',
      'Replaced by ADR-0009',
      'Replaced with ADR-0009',
      'Obsoleted by ADR-0009',
      'Superseded by ADR-0009, ',
    ];
    expect(written.map((status) => [status, supersessionTargetsIn(status)])).toEqual(
      written.map((status) => [status, ['ADR-0009']]),
    );
  });

  it('is a link\'s destination where that names a document, and its label where it does not', () => {
    // The destination is what the link names; its label is prose about it.
    expect(supersessionTargetsIn('Superseded by [ADR-0009](0009-sharding.md)')).toEqual(['0009-sharding.md']);
    expect(supersessionTargetsIn('Superseded by [the rule](../rules/x.md#rule-one)')).toEqual(['../rules/x.md#rule-one']);
    expect(supersessionTargetsIn('Superseded by [ADR-0009](0009-sharding.md "the new one")')).toEqual(['0009-sharding.md']);
    expect(supersessionTargetsIn('Superseded by [ADR-0009](https://example.com/adr/9)')).toEqual(['ADR-0009']);
    expect(supersessionTargetsIn('Superseded by [ADR-0009](diagram.png)')).toEqual(['ADR-0009']);
    expect(supersessionTargetsIn('Superseded by [ADR-0009]()')).toEqual(['ADR-0009']);
    // A link is one target, read before the rest is split, wherever it stands.
    expect(supersessionTargetsIn('Superseded by ADR-1, [ADR-2, and 3](0002.md) and ADR-4')).toEqual(['ADR-1', '0002.md', 'ADR-4']);
    expect(supersessionTargetsIn('Superseded by [_ADR-2_](https://example.com) and _ADR-3_')).toEqual(['ADR-2', 'ADR-3']);
    // A link is left whole while the rest is unwrapped: its destination keeps a _ a space stands before.
    expect(supersessionTargetsIn('Superseded by [x]( _drafts/x.md )')).toEqual(['_drafts/x.md']);
  });

  it('is a name or a few words, never a sentence', () => {
    expect(supersessionTargetsIn(`Superseded by ${'x'.repeat(199)}`)).toEqual(['x'.repeat(199)]);
    expect(supersessionTargetsIn(`Superseded by ${'x'.repeat(200)}`)).toEqual([]);
    expect(supersessionTargetsIn(`Superseded by [x](${'x'.repeat(196)}.md)`)).toEqual([`${'x'.repeat(196)}.md`]);
    expect(supersessionTargetsIn(`Superseded by [x](${'x'.repeat(197)}.md)`)).toEqual([]);
  });

  it('is a record\'s name whole, split only at a standalone and', () => {
    // Split at `-and-`, `…-cache-and-queue` named nothing: no edge and no finding.
    expect(supersessionTargetsIn('Superseded by 2026-12-01-cache-and-queue')).toEqual(['2026-12-01-cache-and-queue']);
    expect(supersessionTargetsIn('Superseded by read-and-write-split')).toEqual(['read-and-write-split']);
    expect(supersessionTargetsIn('Superseded by x-y and y-z')).toEqual(['x-y', 'y-z']);
    expect(supersessionTargetsIn('Superseded by x-y\tand\ty-z')).toEqual(['x-y', 'y-z']);
    expect(supersessionTargetsIn('Superseded by x-y, y-z; z-w')).toEqual(['x-y', 'y-z', 'z-w']);
    // Unwrapping keeps the space before the word, so the and still stands alone.
    expect(supersessionTargetsIn('Superseded by x-y and _y-z_')).toEqual(['x-y', 'y-z']);
    expect(supersessionTargetsIn('Superseded by ADR-1 andADR-2')).toEqual(['ADR-1 andADR-2']);
    expect(supersessionTargetsIn('Superseded by brand-new')).toEqual(['brand-new']);
    // A bracket between two words parts them, as a space does: `x-yz` is another name.
    expect(supersessionTargetsIn('Superseded by x-y(z)')).toEqual(['x-y z']);
    expect(supersessionTargetsIn('Superseded by (x-y), "y-z"')).toEqual(['x-y', 'y-z']);
  });

  it('keeps a _ inside a name or a path, and takes off only the _ that wraps a word', () => {
    expect(supersessionTargetsIn('Superseded by _2026-12-01-x_')).toEqual(['2026-12-01-x']);
    expect(supersessionTargetsIn('_Superseded by ADR-0009_')).toEqual(['ADR-0009']);
    expect(supersessionTargetsIn('_Superseded_ by ADR-0009')).toEqual(['ADR-0009']);
    expect(supersessionTargetsIn('Superseded _by_ ADR-0009')).toEqual(['ADR-0009']);
    expect(supersessionTargetsIn('Superseded by ADR_0009')).toEqual(['ADR_0009']);
    expect(supersessionTargetsIn('Superseded by docs/_drafts/x.md')).toEqual(['docs/_drafts/x.md']);
    expect(supersessionTargetsIn('Superseded by [x](docs/_drafts/x_.md)')).toEqual(['docs/_drafts/x_.md']);
    expect(supersessionTargetsIn('Superseded by __ADR-0009__, x_')).toEqual(['ADR-0009', 'x']);
    expect(supersessionTargetsIn('Superseded by ___ADR-0009___')).toEqual(['ADR-0009']);
    // The words before a link are unwrapped as the rest are.
    expect(supersessionTargetsIn('_Superseded_ by [ADR-0009](0009-sharding.md)')).toEqual(['0009-sharding.md']);
    expect(supersessionTargetsIn('Superseded by `ADR-0009` and *ADR-0010*')).toEqual(['ADR-0009', 'ADR-0010']);
    expect(supersessionTargetsIn('Superseded by x _a_b_ y, a_ b, _x')).toEqual(['x a_b y', 'a b', 'x']);
  });

  it('is read where a choice stands past the status\'s start, which is no template\'s', () => {
    expect(supersessionTargetsIn('Superseded by ADR-0009; {a|b} was the choice')).toContain('ADR-0009');
  });

  // After the cases above, which kill a changed pattern before it reaches a
  // mebibyte, the template's unanchored among them: Stryker stops a mutant's
  // run at its first failure, and each would take most of an hour here.
  it('reads a status of a mebibyte of _ at once, a supersession or not', () => {
    // From each `_` of a run no space ends, the pattern once scanned the rest
    // of the run: 80,000 took 20 seconds, and this would take most of an hour.
    const run = '_'.repeat(1024 * 1024);
    const started = performance.now();
    expect(supersessionTargetsIn(`Superseded by x${run}x`)).toEqual([]);
    expect(supersessionTargetsIn(`Accepted x${run}x`)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('is every one of several', () => {
    expect(supersessionTargetsIn('Replaced with ADR-0009 and ADR-0010; RFC-0003')).toEqual([
      'ADR-0009',
      'ADR-0010',
      'RFC-0003',
    ]);
  });

  it('is none for a status that names no supersession', () => {
    expect(supersessionTargetsIn('Accepted')).toEqual([]);
    expect(supersessionTargetsIn('Superseded')).toEqual([]);
  });

  it('is read from the first line of a status that wraps onto a second', () => {
    expect(supersessionTargetsIn('Superseded by ADR-0009\nsee the migration notes')).toEqual(['ADR-0009']);
    const { graph } = analyseSources(
      corpus({
        'docs/adr/0002-storage.md': [
          '<!-- @spec-node status="Superseded by ADR-0009,',
          'see the migration notes" -->',
          '# Storage',
        ].join('\n'),
        'docs/adr/0009-storage-v2.md': '---\nstatus: accepted\n---\n\n# Storage v2\n',
      }),
    );
    expect(graph.edges.filter((edge) => edge.kind === 'supersedes').map((edge) => `${edge.from} > ${edge.to}`)).toEqual([
      'ADR-0009 > ADR-0002',
    ]);
  });
});
