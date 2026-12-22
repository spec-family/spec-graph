import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { parseDirectives } from '../src/directives.js';
import { scanMarkdown } from '../src/markdown.js';
import { findMarkers, KNOWN_STATE_WORDS, resolveItemState, type ResolvedState } from '../src/state.js';
import { createLineIndex } from '../src/source.js';
import type { Disposition, StateSignal } from '../src/types.js';

/** Resolves the state of the first list item in a snippet. */
function stateOf(md: string, options: { section?: string[]; obligationSection?: boolean } = {}): ResolvedState {
  const doc = scanMarkdown(md);
  const item = doc.listItems[0];
  if (!item) throw new Error('snippet contains no list item');
  const directives = parseDirectives(doc.comments);
  const directive = directives.find((d) => d.name === 'spec-item') ?? null;
  return resolveItemState({
    file: 'test.md',
    index: createLineIndex(doc.text),
    item,
    section: options.section ?? [],
    directive,
    inObligationSection: options.obligationSection ?? false,
  });
}

describe('checkbox signals', () => {
  it('reads the universal two', () => {
    expect(stateOf('- [ ] work').disposition).toBe('unresolved');
    expect(stateOf('- [x] work').disposition).toBe('satisfied');
  });

  it('reads the nuanced ones instead of flattening them', () => {
    expect(stateOf('- [~] work').disposition).toBe('narrowed');
    expect(stateOf('- [~] work').openness).toBe('partial');
    expect(stateOf('- [/] work').openness).toBe('partial');
    expect(stateOf('- [-] work').disposition).toBe('rejected');
    expect(stateOf('- [?] work').openness).toBe('open');
  });

  it('falls back to open for an item with no signal at all', () => {
    const state = stateOf('- just a bullet');
    expect(state.disposition).toBe('unresolved');
    expect(state.evidence.source).toBe('default');
  });
});

describe('prose markers', () => {
  it('finds a resolution written on a continuation line', () => {
    const md = ['- [ ] Should the write path shard before the migration?', '  **Resolved (2026-03):** no.'].join('\n');
    const state = stateOf(md);
    expect(state.disposition).toBe('satisfied');
    expect(state.openness).toBe('closed');
    expect(state.evidence.source).toBe('marker');
  });

  it('reports the checkbox it disagreed with instead of hiding it', () => {
    const md = ['- [ ] Should we shard?', '  **Resolved:** no.'].join('\n');
    const state = stateOf(md);
    expect(state.conflicts.map((c) => c.source)).toEqual(['checkbox']);
  });

  it('does not report a conflict when the signals agree', () => {
    const md = ['- [x] Should we shard?', '  **Resolved:** no.'].join('\n');
    expect(stateOf(md).conflicts).toEqual([]);
  });

  it('distinguishes accepted debt from a resolution', () => {
    const md = '- [ ] Add retry budgets. **Accepted debt:** ships next quarter.';
    const state = stateOf(md);
    expect(state.disposition).toBe('accepted-debt');
    expect(state.openness).toBe('closed');
  });

  it('distinguishes a narrowing from a closure', () => {
    const md = ['- [ ] Replace the whole gateway.', '  **Narrowed:** only the payment path, the rest stays.'].join(
      '\n',
    );
    const state = stateOf(md);
    expect(state.disposition).toBe('narrowed');
    expect(state.openness).toBe('partial');
  });

  it('reads an obviated item, which is what makes a premise stale', () => {
    const md = '- [ ] Work around the 4 KB row limit. **Moot** - the limit was removed in v9.';
    const state = stateOf(md);
    expect(state.disposition).toBe('obviated');
    expect(state.openness).toBe('closed');
  });

  it('prefers the longer phrase over the shorter one it contains', () => {
    const md = '- [ ] Ship the API. **Partially resolved:** read paths only.';
    expect(stateOf(md).disposition).toBe('narrowed');
  });

  it('accepts SHOUTED markers without a colon', () => {
    expect(stateOf('- [ ] Ship it.\n  RESOLVED - done in #412').disposition).toBe('satisfied');
  });

  it('accepts an emphasised marker without a colon', () => {
    expect(stateOf('- [ ] Ship it. **Moot** now.').disposition).toBe('obviated');
  });
});

describe('marker false positives', () => {
  // These are the cases that make teams abandon regex-based spec linters.
  it('ignores a marker word used as ordinary prose', () => {
    const state = stateOf('- [ ] We resolved to keep the queue, so decide the retention window.');
    expect(state.disposition).toBe('unresolved');
  });

  it('ignores a marker word in the middle of a sentence', () => {
    const state = stateOf('- [ ] Check whether the done flag is still written by the worker.');
    expect(state.disposition).toBe('unresolved');
  });

  it('ignores a marker inside an inline code span', () => {
    // The scanner masks code, so `**Resolved:**` in a sample never closes an item.
    const md = '- [ ] Document the `**Resolved:**` convention for item bodies.';
    expect(stateOf(md).disposition).toBe('unresolved');
  });

  it('ignores markers inside a fenced block nested under the item', () => {
    const md = ['- [ ] Document the convention.', '', '  ```md', '  **Resolved:** example', '  ```'].join('\n');
    expect(stateOf(md).disposition).toBe('unresolved');
  });

  it('reads no marker in a statement that is only its punctuation', () => {
    // A marker is a word from the table. A line under the item that opens on a
    // colon, a dash or emphasis has the shape of a qualified marker and no word.
    for (const line of [': see #412.', '— see #412.', '** ** see #412.']) {
      const state = stateOf(`- [ ] Ship the export\n  ${line}`);
      expect([line, state.disposition, state.evidence.source]).toEqual([line, 'unresolved', 'checkbox']);
    }
  });
});

describe('strikethrough', () => {
  it('treats a fully struck item as closed', () => {
    expect(stateOf('- ~~Migrate the legacy tables~~').disposition).toBe('satisfied');
  });

  it('leaves a partially struck item open', () => {
    expect(stateOf('- Migrate ~~all~~ the hot tables').disposition).toBe('unresolved');
  });
});

describe('directives', () => {
  it('override every inferred signal', () => {
    const md = ['<!-- @spec-item state="accepted-debt" -->', '- [x] Rework the scheduler'].join('\n');
    const state = stateOf(md);
    expect(state.disposition).toBe('accepted-debt');
    expect(state.evidence.source).toBe('directive');
  });

  it('accept friendly synonyms', () => {
    const md = ['- [ ] Rework the scheduler', '  <!-- @spec-item state="moot" -->'].join('\n');
    expect(stateOf(md).disposition).toBe('obviated');
  });

  it('are ignored when the state word is not recognised', () => {
    const md = ['<!-- @spec-item state="banana" -->', '- [x] Rework the scheduler'].join('\n');
    expect(stateOf(md).disposition).toBe('satisfied');
  });
});

describe('precedence', () => {
  it('lets the last of two equally specific markers win', () => {
    const md = ['- [ ] Ship it.', '  **Resolved:** yes.', '  **Reopened:** the benchmark regressed.'].join('\n');
    expect(stateOf(md).disposition).toBe('unresolved');
  });

  it('names an earlier marker that disagrees with the last one', () => {
    const state = stateOf('- TBD: who owns it. Done: the owner is named.');
    expect([state.disposition, state.evidence.raw]).toEqual(['satisfied', 'Done']);
    expect(state.conflicts.map((signal) => [signal.source, signal.raw])).toEqual([['marker', 'TBD']]);
  });

  it('lets a section signal decide only when nothing else speaks', () => {
    const state = stateOf('- Should we shard?', { section: ['Open Questions'], obligationSection: true });
    expect(state.evidence.source).toBe('section');
    expect(state.openness).toBe('open');
  });

  it('lets strikethrough outrank the checkbox, and names the checkbox it overrode', () => {
    const state = stateOf('- [ ] ~~Migrate the legacy tables~~');
    expect(state.disposition).toBe('satisfied');
    expect(state.evidence.source).toBe('strikethrough');
    expect(state.conflicts.map((signal) => signal.source)).toEqual(['checkbox']);
  });
});

/* -------------------------------------------------------------------------- */

/**
 * The obligations reference's table of every checkbox, marker and `state=`
 * word, row by row.
 * The table is what a writer reads to learn what closes an item, so it is what
 * these hold the resolver to.
 */
function documentedSignals(): { checkbox: [Disposition, string][]; marker: [Disposition, string][]; state: [Disposition, string][] } {
  const reference = readFileSync('docs/reference/obligations.md', 'utf8');
  const start = reference.indexOf('<summary>Every checkbox, marker');
  const block = reference.slice(start, reference.indexOf('</details>', start));
  const ticked = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);
  const out = { checkbox: [] as [Disposition, string][], marker: [] as [Disposition, string][], state: [] as [Disposition, string][] };
  for (const match of block.matchAll(/^\| `([a-z-]+)` \|(.*)\|(.*)\|(.*)\|$/gm)) {
    const disposition = match[1] as Disposition;
    for (const box of ticked(match[2] as string)) out.checkbox.push([disposition, box]);
    for (const marker of ticked(match[3] as string)) out.marker.push([disposition, marker]);
    for (const word of ticked(match[4] as string)) out.state.push([disposition, word]);
  }
  return out;
}

/** The text a signal points at. */
const spoken = (md: string, signal: StateSignal): string => md.slice(signal.at.span.start.offset, signal.at.span.end.offset);

const capitalised = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

describe('the documented checkboxes, markers and state words', () => {
  it('are read from the reference, every disposition of them', () => {
    const { checkbox, marker, state } = documentedSignals();
    expect(new Set(marker.map(([disposition]) => disposition)).size).toBe(7);
    expect(checkbox.length).toBe(10);
    expect(marker.length).toBeGreaterThan(70);
    expect(state.length).toBeGreaterThan(15);
  });

  it('each checkbox is a signal for its row', () => {
    for (const [disposition, box] of documentedSignals().checkbox) {
      const state = stateOf(`- ${box} Ship the export`);
      expect([box, state.disposition, state.evidence.source]).toEqual([box, disposition, 'checkbox']);
    }
  });

  it('each marker, punctuated on the line under the item, decides its row', () => {
    for (const [disposition, marker] of documentedSignals().marker) {
      const state = stateOf(`- [ ] Ship the export\n  ${capitalised(marker)}: see #412.`);
      expect([marker, state.disposition, state.evidence.source]).toEqual([marker, disposition, 'marker']);
    }
  });

  // "A marker of more than one word may be spaced, hyphenated or joined by an
  // underscore, whichever the table has ... An apostrophe may be straight or
  // curly."
  it('each marker of more than one word, joined by underscores, decides its row', () => {
    const joined = documentedSignals().marker.filter(([, marker]) => /[ -]/.test(marker));
    expect(joined.length).toBeGreaterThan(40);
    for (const [disposition, marker] of joined) {
      const written = marker.replace(/[ -]/g, '_');
      const state = stateOf(`- [ ] Ship the export\n  ${capitalised(written)}: see #412.`);
      expect([written, state.disposition, state.evidence.source]).toEqual([written, disposition, 'marker']);
    }
  });

  it('each marker with an apostrophe, typed curly, decides its row', () => {
    const quoted = documentedSignals().marker.filter(([, marker]) => marker.includes("'"));
    expect(quoted.length).toBeGreaterThan(0);
    for (const [disposition, marker] of quoted) {
      const written = marker.replace(/'/g, '’');
      const state = stateOf(`- [ ] Ship the export\n  **${capitalised(written)}:** see #412.`);
      expect([written, state.disposition, state.evidence.source]).toEqual([written, disposition, 'marker']);
    }
  });

  it('each stop the reference lists makes a marker punctuated', () => {
    const reference = readFileSync('docs/reference/obligations.md', 'utf8');
    const at = reference.indexOf('Punctuated means followed by');
    const stops = [...reference.slice(at, reference.indexOf(', so `Done.`', at)).matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);
    expect(stops).toHaveLength(6);
    for (const stop of stops) {
      const line = `Resolved${stop} one node.`;
      expect([line, stateOf(`- [ ] Shard the write path\n  ${line}`).disposition]).toEqual([line, 'satisfied']);
    }
  });

  it('document every state word the code exports', () => {
    const documented = documentedSignals().state.map(([, word]) => word);
    expect([...KNOWN_STATE_WORDS].sort()).toEqual(documented.sort());
  });

  it('each state word, in a directive, decides its row over a ticked box', () => {
    for (const [disposition, word] of documentedSignals().state) {
      const state = stateOf(`<!-- @spec-item state="${word}" -->\n- [x] Ship the export`);
      expect([word, state.disposition, state.evidence.source]).toEqual([word, disposition, 'directive']);
    }
  });
});

describe('where a marker counts', () => {
  it('at the start of a line under an item whose first line ends without a stop', () => {
    expect(stateOf('- [ ] Pick a shard key\n  **Decided:** tenant id.').disposition).toBe('satisfied');
  });

  it('on the continuation of an item inside a block quote', () => {
    expect(stateOf('> - [ ] Pick a shard key\n> **Decided:** tenant id.').disposition).toBe('satisfied');
  });

  it('under the example the reference gives, however far the answer is indented', () => {
    const md = [
      '- [ ] Should the write path shard before the migration?',
      '      **Resolved (2026-03):** no — one node holds three years of growth.',
    ].join('\n');
    const state = stateOf(md);
    expect(state.disposition).toBe('satisfied');
    expect(state.conflicts.map((signal) => signal.source)).toEqual(['checkbox']);
  });

  it('after an opening bracket', () => {
    expect(stateOf('- [ ] Ship the export (done: #412)').disposition).toBe('satisfied');
  });

  it('not in the middle of a sentence, punctuated or not', () => {
    expect(stateOf('- [ ] Decide what counts as resolved: the ticket or the deploy.').disposition).toBe('unresolved');
    expect(stateOf('- [ ] Agree when the export is **done** with the data team.').disposition).toBe('unresolved');
  });
});

describe('what qualifies a marker', () => {
  it('any of the four stops after it', () => {
    for (const line of ['Resolved: one node.', 'Resolved： one node.', 'Resolved - one node.', 'Done. Landed in #412.']) {
      expect([line, stateOf(`- [ ] Shard the write path\n  ${line}`).disposition]).toEqual([line, 'satisfied']);
    }
  });

  it('not a dash that runs into the next word, whichever dash it is', () => {
    for (const line of ['Resolved-partly by #412', 'Resolved–partly by #412', 'Resolved—partly by #412']) {
      expect([line, stateOf(`- [ ] Shard the write path\n  ${line}`).disposition]).toEqual([line, 'unresolved']);
    }
  });

  it('not an underscored marker in the middle of a sentence', () => {
    expect(stateOf('- [ ] Clear the in_progress flag before the deploy.').disposition).toBe('unresolved');
    expect(stateOf('- [ ] Ship it.\n  IN_PROGRESS in #412').disposition).toBe('narrowed');
  });

  it('shouting it, with nothing after', () => {
    expect(stateOf('- [ ] Shard the write path\n  RESOLVED in #412').disposition).toBe('satisfied');
  });

  it('not a capital letter alone', () => {
    expect(stateOf('- [ ] Shard the write path\n  Resolved in #412 for the read path only').disposition).toBe(
      'unresolved',
    );
  });

  it('emphasis only when it closes on the marker', () => {
    expect(stateOf('- [ ] Pick the cohort. **Closed beta** starts in May.').disposition).toBe('unresolved');
    expect(stateOf('- [ ] Pick the cohort. **Closed** in #412.').disposition).toBe('satisfied');
  });

  it('spaced or hyphenated, whichever the table has', () => {
    expect(stateOf('- [ ] Retry budgets. **Tech-debt:** next quarter.').disposition).toBe('accepted-debt');
    expect(stateOf("- [ ] Retry budgets. **Won't-fix:** next quarter.").disposition).toBe('accepted-debt');
    expect(stateOf('- [ ] Retry budgets. **Follow up in:** ADR-0011.').disposition).toBe('delegated');
  });

  it('the whole marker, where a shorter one begins it', () => {
    // `complete` begins `completed`; read first, it would leave `d:` behind and
    // the marker would not qualify at all.
    expect(stateOf('- [ ] Ship the export. **Completed:** in #412.').disposition).toBe('satisfied');
  });
});

describe('strikethrough', () => {
  it('only when one strike runs the whole line', () => {
    expect(stateOf('- ~~Migrate~~ the hot tables and ~~the cold ones~~').disposition).toBe('unresolved');
    expect(stateOf('- ~~A~~').disposition).toBe('satisfied');
  });

  it('not when the tildes never close', () => {
    // Markdown renders an unpaired `~~` as the characters themselves.
    expect(stateOf('- ~~Migrate the legacy tables').disposition).toBe('unresolved');
    expect(stateOf('- Migrate the legacy tables~~').disposition).toBe('unresolved');
  });

  it('not when the line is the fence of a code block', () => {
    for (const fence of ['~~~', '~~~~', '~~~~~', '~~~~~~']) {
      const state = stateOf(`- ${fence}\n  migrate --all\n  ${fence}`);
      expect([fence, state.disposition, state.evidence.source]).toEqual([fence, 'unresolved', 'default']);
    }
  });
});

describe('what a signal carries', () => {
  it('the checkbox as written, at the checkbox', () => {
    const md = '- [ ] Ship the export';
    const { evidence } = stateOf(md);
    expect([evidence.raw, spoken(md, evidence)]).toEqual(['[ ]', '[ ]']);
  });

  it('the marker as written, at the marker', () => {
    const md = '- [x] Ship the export\n  **Resolved:** in #412.';
    const { evidence } = stateOf(md);
    expect([evidence.source, evidence.raw, spoken(md, evidence)]).toEqual(['marker', 'Resolved', 'Resolved']);
  });

  it('the struck line, at the line', () => {
    const md = '- ~~Ship the export~~';
    const { evidence } = stateOf(md);
    expect([evidence.raw, spoken(md, evidence)]).toEqual(['~~Ship the export~~', '~~Ship the export~~']);
  });

  it('the state word, at the word', () => {
    const md = '<!-- @spec-item state="debt" -->\n- [x] Rework the scheduler';
    const { evidence } = stateOf(md);
    expect([evidence.disposition, evidence.raw, spoken(md, evidence)]).toEqual(['accepted-debt', 'debt', 'debt']);
  });

  it('the heading an item sits under, for a section', () => {
    const { evidence } = stateOf('- Should we shard?', { section: ['Design', 'Open Questions'], obligationSection: true });
    expect([evidence.source, evidence.disposition, evidence.raw]).toEqual(['section', 'unresolved', 'Open Questions']);
  });

  it('nothing, for the default, which is open and in conflict with nothing', () => {
    const state = stateOf('- just a bullet');
    expect(state.openness).toBe('open');
    expect(state.conflicts).toEqual([]);
    expect([state.evidence.source, state.evidence.disposition, state.evidence.raw]).toEqual([
      'default',
      'unresolved',
      '',
    ]);
  });
});

/**
 * The markers of a body, each as written with where it starts. The bodies are
 * given to the reader itself: these are its rules at their edges, some with
 * characters the scanner would have changed. tests/marker-oracle.test.ts runs
 * every short body over a few pieces; what those pieces do not hold is here.
 */
describe('the marker reader', () => {
  const markers = (body: string): string[] => findMarkers(body).map(({ raw, start, end }) => `${start}-${end} ${raw}`);
  const holds = (cases: readonly (readonly [body: string, ...found: string[]])[]): void => {
    for (const [body, ...found] of cases) expect([body, ...markers(body)]).toEqual([body, ...found]);
  };
  const NBSP = '\u00a0';

  it('reads a body by its length, by charAt and by an expression, and in no other way', () => {
    // These are what tests/growth.test.ts counts. An index into a string, or
    // a loop over a copy of it, cannot be counted, so here each throws.
    const body = 'x. Done (a): y\n\n  - **moot** x\n1) TBD - z';
    const guarded = new Proxy({}, {
      get: (_, key) => {
        if (key === 'length') return body.length;
        if (key === 'charAt') return (at: number) => body.charAt(at);
        if (key === Symbol.toPrimitive) return () => body;
        throw new Error(`the body was read by ${String(key)}`);
      },
    }) as string;
    expect(markers(body)).toEqual(['3-7 Done', '22-26 moot', '34-37 TBD']);
    expect(findMarkers(guarded)).toEqual(findMarkers(body));
  });

  it('starts a statement at each kind of line end', () => {
    holds([
      ['x\ndone: y', '2-6 done'],
      ['x\rdone: y', '2-6 done'],
      ['x\u2028done: y', '2-6 done'],
      ['x\u2029done: y', '2-6 done'],
      // Any other blank ends no line.
      ['x\tdone: y'],
      ['x\fdone: y'],
      ['x\u0085done: y'],
    ]);
  });

  it('starts one after each stop and in each bracket', () => {
    holds([
      ['x. done: y', '3-7 done'],
      ['x? done: y', '3-7 done'],
      ['x! done: y', '3-7 done'],
      ['x (done: y)', '3-7 done'],
      ['x [done: y]', '3-7 done'],
      // A stop with no blank after it ends no sentence, nor does another mark.
      ['x.done: y'],
      ['x?done: y'],
      ['x!done: y'],
      ['x, done: y'],
      ['x) done: y'],
    ]);
  });

  it('starts one where the stop that qualified the last one ends', () => {
    holds([
      ['Done. Done. x', '0-4 Done', '6-10 Done'],
      ['done: done: x', '0-4 done'],
    ]);
  });

  it('reads past quote and list marks, each before a blank where it needs one', () => {
    holds([
      ['> done: y', '2-6 done'],
      ['>done: y', '1-5 done'],
      ['• done: y', '2-6 done'],
      ['•done: y', '1-5 done'],
      ['- done: y', '2-6 done'],
      ['* done: y', '2-6 done'],
      ['+ done: y', '2-6 done'],
      ['-\tdone: y', '2-6 done'],
      ['+done: y'],
      ['-done: y'],
      ['1) done: y', '3-7 done'],
      ['1)done: y'],
      ['> - + 1)  done: y', '10-14 done'],
    ]);
  });

  it('takes a number of nine digits for a list marker and none of ten', () => {
    holds([
      ['123456789) done: y', '11-15 done'],
      ['1234567890) done: y'],
      // A stop after a number ends a sentence, however long the number is.
      ['1234567890. done: y', '12-16 done'],
    ]);
  });

  it('carries an open emphasis over blanks and line ends, and over nothing else', () => {
    holds([
      ['**done** x', '2-6 done'],
      ['** done** x', '3-7 done'],
      ['**\ndone** x', '3-7 done'],
      ['**\n- done** x'],
      ['**\n> done** x'],
      ['**done\ndone** x'],
      ['**x\ndone** x'],
      ['**x. done** x'],
      ['**(done** x'],
      ['**. done** x'],
      // One emphasis opens a statement, and no list mark follows it.
      ['***done*** x'],
      ['**- done: x'],
    ]);
  });

  it('takes no mark after a blank that is no space, tab or line end', () => {
    holds([
      [`${NBSP}done: y`, '1-5 done'],
      [`${NBSP}- done: y`],
      [`${NBSP}**done** y`],
      // The blanks right after a stop belong to it.
      [`x.${NBSP}- done: y`, '5-9 done'],
      [`x. ${NBSP}**done** y`, '6-10 done'],
      [`x. - ${NBSP}- done: y`],
      // Those after a bracket do not.
      [`(${NBSP}- done: y`],
      [`[${NBSP}done: y`, '2-6 done'],
      // A line end opens the next line whatever stood before it.
      [`${NBSP}\n- done: y`, '4-8 done'],
    ]);
  });

  it('qualifies a marker by each stop after it', () => {
    holds([
      ['done: y', '0-4 done'],
      ['done：y', '0-4 done'],
      ['done. y', '0-4 done'],
      ['done - y', '0-4 done'],
      ['done – y', '0-4 done'],
      ['done — y', '0-4 done'],
      ['done\n\n : y', '0-4 done'],
      ['done -y'],
      ['done –y'],
      ['done —'],
      ['done, y'],
      ['done? y'],
      ['done'],
      ['DONE', '0-4 DONE'],
    ]);
  });

  it('reads one parenthetical before the stop, on one line, in either bracket', () => {
    holds([
      ['done (a): x', '0-4 done'],
      ['done (a) : x', '0-4 done'],
      ['done(a): x', '0-4 done'],
      ['done [2026-03]: x', '0-4 done'],
      ['done (): x', '0-4 done'],
      ['done (a\nb): x'],
      ['done (a\rb): x', '0-4 done'],
      ['done (a) (b): x'],
      ['done (a: x'],
      ['**done** (a) x', '2-6 done'],
    ]);
  });

  it('reads a parenthetical of sixty characters and none of sixty-one', () => {
    holds([
      [`done (${'y'.repeat(60)}): x`, '0-4 done'],
      [`done (${'y'.repeat(61)}): x`],
    ]);
  });

  it('passes over the blanks and the parenthetical after a word of prose', () => {
    holds([
      // What stands in the parenthetical of a word that is no marker is not read.
      ['done (moot: a) x'],
      ['done (moot: a\nb) x', '6-10 moot'],
      ['done\n  **moot** x'],
      ['done x\n  **moot** x', '11-15 moot'],
      // In that of a marker it is.
      ['DONE (moot: a) x', '0-4 DONE', '6-10 moot'],
    ]);
  });
});
