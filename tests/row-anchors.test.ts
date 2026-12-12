import { describe, expect, it } from 'vitest';

import { diffExports, parseGraphExport, type GraphExport } from '../src/diff.js';
import { leadingAnchor } from '../src/markdown.js';
import { createRegisterCheck } from '../src/registers.js';
import { formatGraph } from '../src/report.js';
import { analyseSources } from '../src/runner.js';
import type { RegistersConfig } from '../src/types.js';

/**
 * A register row that carries its key as an explicit anchor, which GitHub and
 * Forgejo render where they give a table row none (ADR-0027, amended
 * 2026-12-12). The anchor is markup: the row keeps its key, and a link to the
 * anchor reaches the row rather than the file the anchor is also written in.
 *
 * Every corpus is analysed inside the test that reads it (ADR-0007).
 */

const doc = (...lines: string[]): string => `${lines.join('\n')}\n`;
const CONFIG: RegistersConfig = { files: ['review.md'], resolution: 'Resolution', statuses: { open: {}, decided: { needs: ['resolution'] } } };
const register = (...rows: string[]): string => doc('# Review', '', '| Key | Problem | Resolution | Status |', '| --- | --- | --- | --- |', ...rows);

function analysed(files: Readonly<Record<string, string>>, config: RegistersConfig | undefined = CONFIG) {
  return analyseSources(
    Object.entries(files).map(([path, text]) => ({ path, text })),
    config === undefined ? {} : { registers: createRegisterCheck(config) },
  );
}

/** Where each citation from `from` landed, by its target as written. */
const landed = (files: Readonly<Record<string, string>>, from = 'brief'): string[] =>
  analysed(files)
    .corpus.edges.filter((edge) => edge.from === from && edge.kind !== 'contains')
    .map((edge) => `${edge.raw} -> ${edge.to}`);

/** The rows a register file holds, by id. */
const rows = (files: Readonly<Record<string, string>>): string[] =>
  analysed(files)
    .corpus.edges.filter((edge) => edge.kind === 'contains')
    .map((edge) => edge.to);

describe('the anchor a key cell opens with', () => {
  it('is an empty element carrying an id, or a name on an <a>, with the rest of the cell after it', () => {
    expect(leadingAnchor('<a id="refund-limit"></a>`refund-limit`')).toEqual({ id: 'refund-limit', rest: '`refund-limit`' });
    expect(leadingAnchor("<span id='S-1'></span>S-1")).toEqual({ id: 'S-1', rest: 'S-1' });
    expect(leadingAnchor('<a id=S-1></a> S-1')).toEqual({ id: 'S-1', rest: ' S-1' });
    expect(leadingAnchor('<A name="S-1"></A>S-1')).toEqual({ id: 'S-1', rest: 'S-1' });
    // An end tag is named in any case, as HTML reads it.
    expect(leadingAnchor('<A id="S-1"></a>S-1')).toEqual({ id: 'S-1', rest: 'S-1' });
    // `NAME` is a name however it is spelled, and passed over on a <span>.
    expect(leadingAnchor('<span NAME="x" id="S-1"></span>S-1')).toEqual({ id: 'S-1', rest: 'S-1' });
    expect(leadingAnchor('<a class="x" name="S-1" id="S-2"></a>S-1')).toEqual({ id: 'S-1', rest: 'S-1' });
  });

  it('is nothing in any other form', () => {
    for (const cell of [
      '`refund-limit`',
      '`refund-limit`<a id="refund-limit"></a>',
      'x<a id="refund-limit"></a>',
      '<a id="refund-limit">refund-limit</a>',
      '<a id="refund-limit"/>refund-limit',
      '<a id="refund-limit"></span>refund-limit',
      '<span name="refund-limit"></span>refund-limit',
      '<span class="refund-limit"></span>refund-limit',
      '<1 id="refund-limit"></1>refund-limit',
      '<a\tid="refund-limit"<></a>refund-limit',
    ]) {
      expect(leadingAnchor(cell), cell).toBeNull();
    }
  });
});

describe('a register row whose key cell opens with an anchor', () => {
  it('keeps its key, written as a code span, bare, after a space or with an anchor that is not the key', () => {
    const files = {
      'review.md': register(
        '| <a id="refund-limit"></a>`refund-limit` | Over the capture. | | open |',
        '| <a id="refund-fee"></a>refund-fee | Fees. | | open |',
        '| <a id="refund-reason"></a> `refund-reason` | No reason. | | open |',
        '| <a id="elsewhere"></a>`refund-window` | No window. | | open |',
        '| `refund-plain` | Plain. | | open |',
      ),
    };
    expect(rows(files)).toEqual(['refund-limit', 'refund-fee', 'refund-reason', 'refund-window', 'refund-plain']);
  });

  it('names no row when the anchor is all the cell holds', () => {
    expect(rows({ 'review.md': register('| <a id="refund-limit"></a> | Over the capture. | | open |', '| `refund-fee` | Fees. | | open |') })).toEqual(['refund-fee']);
  });

  it('is reached by a link to the anchor, though the file holds the anchor too', () => {
    const files = {
      'review.md': register('| <a id="refund-limit"></a>`refund-limit` | Over the capture. | | open |'),
      'brief.md': doc('# Brief', '', '[limit](review.md#refund-limit)'),
    };
    expect(landed(files)).toEqual(['[limit](review.md#refund-limit) -> refund-limit']);
  });

  it('is reached by an anchor in any case, percent-encoded, and from inside the register', () => {
    const files = {
      'review.md': register('| <a id="Refund-Limit"></a>`Refund-Limit` | Over the capture. | | open |', '', 'See [the limit](#refund-limit).'),
      'brief.md': doc('# Brief', '', '[upper](review.md#REFUND-LIMIT)'),
      'notes.md': doc('# Notes', '', '[encoded](review.md#Refund%2DLimit)'),
    };
    expect(landed(files)).toEqual(['[upper](review.md#REFUND-LIMIT) -> Refund-Limit']);
    expect(landed(files, 'notes')).toEqual(['[encoded](review.md#Refund%2DLimit) -> Refund-Limit']);
    expect(landed(files, 'review')).toEqual(['[the limit](#refund-limit) -> Refund-Limit']);
  });

  it('is reached by an anchor that keeps a `_` the key loses', () => {
    const files = {
      'review.md': register('| <a id="refund_limit"></a>`refund_limit` | Over the capture. | | open |'),
      'brief.md': doc('# Brief', '', '[limit](review.md#refund_limit)'),
    };
    expect(landed(files)).toEqual(['[limit](review.md#refund_limit) -> refundlimit']);
  });

  it('gives its anchor to the first of two rows that give it', () => {
    const files = {
      'review.md': register('| <a id="Refund-Limit"></a>`Refund-Limit` | First. | | open |', '| <a id="refund-limit"></a>`refund-limit` | Second. | | open |'),
      'brief.md': doc('# Brief', '', '[limit](review.md#refund-limit)'),
    };
    expect(landed(files)).toEqual(['[limit](review.md#refund-limit) -> Refund-Limit']);
  });

  it('leaves an anchor that is not the key, or differs from it in case, to the file, and the key to the row', () => {
    const files = {
      'review.md': register('| <a id="elsewhere"></a>`refund-window` | No window. | | open |', '| <a id="refund-fee"></a>`Refund-Fee` | Fees. | | open |'),
      'brief.md': doc('# Brief', '', '[anchor](review.md#elsewhere) [key](review.md#refund-window)'),
      'notes.md': doc('# Notes', '', '[fee](review.md#refund-fee) [key](review.md#Refund-Fee)'),
    };
    expect(landed(files)).toEqual(['[anchor](review.md#elsewhere) -> review', '[key](review.md#refund-window) -> refund-window']);
    // In case alone, `Refund-Fee` and `refund-fee` are one anchor in this
    // mode, and the key, asked after the file's anchors, is not reached.
    expect(landed(files, 'notes')).toEqual(['[fee](review.md#refund-fee) -> review']);
  });
});

describe('mismatched-row-anchor', () => {
  const mismatches = (files: Readonly<Record<string, string>>, config?: RegistersConfig): string[] =>
    analysed(files, config)
      .diagnostics.filter((d) => d.rule === 'mismatched-row-anchor')
      .map((d) => `${d.severity} ${d.at.file}:${d.at.span.start.line}:${d.at.span.start.column} ${d.target} [${d.nodes.join(', ')}] (${d.related.length} related): ${d.message} | ${d.hint}`);

  it('warns at the key cell of a configured register whose anchor is not the key', () => {
    const files = {
      'review.md': register(
        '| <a id="refund-limit"></a>`refund-limit` | Over the capture. | | open |',
        '| <a id="elsewhere"></a>`refund_window` | No window. | | open |',
        '| `refund-plain` | Plain. | | open |',
        '| <a id="refund-fee"></a>refund-fee | Fees. | | open |',
        '| <a id="refund-reason"></a> `refund-reason` | No reason. | | open |',
        '| <a id="refund-note"></a>`refund-note` note | A note. | | open |',
        '| <a id="refund-memo"></a>memo `refund-memo` | A memo. | | open |',
      ),
    };
    const hint = (key: string): string => `write the key as the anchor, <a id="${key}"></a>: a link to #${key} then reaches the row, on GitHub and Forgejo too`;
    expect(mismatches(files)).toEqual([
      `warn review.md:6:3 elsewhere [refundwindow] (0 related): "refundwindow" opens its key cell with the anchor "elsewhere", which is not its key, so a link to #elsewhere reaches the file and not the row | ${hint('refund_window')}`,
      `warn review.md:10:3 refund-note [refund-note note] (0 related): "refund-note note" opens its key cell with the anchor "refund-note", which is not its key, so a link to #refund-note reaches the file and not the row | ${hint('`refund-note` note')}`,
      `warn review.md:11:3 refund-memo [memo refund-memo] (0 related): "memo refund-memo" opens its key cell with the anchor "refund-memo", which is not its key, so a link to #refund-memo reaches the file and not the row | ${hint('memo `refund-memo`')}`,
    ]);
  });

  it('says nothing of a register the configuration does not name', () => {
    const files = { 'review.md': register('| <a id="elsewhere"></a>`refund-window` | No window. | | open |') };
    expect(mismatches(files, { ...CONFIG, files: ['other.md'] })).toEqual([]);
  });
});

describe('a corpus with row anchors and without them', () => {
  const exported = (files: Readonly<Record<string, string>>): GraphExport =>
    parseGraphExport(
      formatGraph(analysed(files).graph, 'json', { generator: { name: 'spec-graph', version: '0.28.0' } }),
      'state.json',
    );

  it('holds the same documents and relations', () => {
    const plain = {
      'review.md': register(
        '| `refund-limit` | Over the capture. | Refuse them. | decided |',
        '| `refund-fee` | Fees. | | open |',
        '| `refund-reason` | No reason. | | open |',
      ),
      'spec/refunds.md': doc(
        '---',
        'depends-on: review.md#refund-limit',
        '---',
        '# Refunds',
        '',
        'The fee waits on [the fee](../review.md#refund-fee), and the reason on [the reason](../review.md#refund-reason).',
      ),
      'brief.md': doc('# Brief', '', 'See [the register](review.md) and [the limit](review.md#refund-limit).'),
    };
    const anchored = {
      ...plain,
      'review.md': register(
        '| <a id="refund-limit"></a>`refund-limit` | Over the capture. | Refuse them. | decided |',
        '| <a id="refund-fee"></a>`refund-fee` | Fees. | | open |',
        '| <a id="refund-reason"></a>`refund-reason` | No reason. | | open |',
      ),
    };
    const before = exported(plain);
    const after = exported(anchored);
    // The corpus reaches every row from another file, by a typed relation and
    // by a link, so the test is of the edges a row anchor moved.
    expect(after.edges.filter((edge) => edge.kind !== 'contains').map((edge) => `${edge.kind} ${edge.from} -> ${edge.to}`).sort()).toEqual([
      'depends-on refunds -> refund-limit',
      'references brief -> refund-limit',
      'references brief -> review',
      'references refunds -> refund-fee',
      'references refunds -> refund-reason',
    ]);
    const diff = diffExports(before, after);
    expect(diff.documents).toEqual({ added: [], removed: [], changed: [] });
    expect(diff.relations).toEqual({ added: [], removed: [] });
  });
});
