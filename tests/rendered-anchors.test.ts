import { mkdir, rm, writeFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { EXIT_FAILED, EXIT_OK, main, parseArgs, UsageError } from '../src/cli.js';
import { parseConfig } from '../src/config.js';
import { renderedAnchorsOf, scanMarkdown } from '../src/markdown.js';
import { analyseSources } from '../src/runner.js';

/**
 * `"anchors": "rendered"`: an anchor binds only to what GitHub and Forgejo
 * render as one, exactly and in its case, and a register row's own anchor
 * binds the row in either mode (ADR-0034). Every corpus is analysed inside
 * the test that reads it (ADR-0007).
 */

const TARGET = [
  '# Target',
  '',
  '## Snake_case Name',
  '',
  '## Notes',
  '',
  '## Notes',
  '',
  '## Rationale {#why}',
  '',
  '## See [Spec][ref]',
  '',
  '## RFC-0007: Limits',
  '',
  '**Status:** Accepted',
  '',
  '## Open Questions',
  '',
  '<!-- @spec-item id="q.wait" -->',
  '- [ ] Should refunds wait?',
  '',
  '<a id="Place"></a> <span name="nope"></span> <span id="spot"></span>',
  '',
  '`<a id="in-code"></a>`',
  '',
  '| Key | Status |',
  '| --- | --- |',
  '| `refund-limit` | open |',
  '| <a id="refund-fee"></a>`refund-fee` | open |',
  '| <a id="Refund-Cap"></a>`Refund-Cap` | open |',
  '',
].join('\n');

type Mode = 'any' | 'rendered';

/**
 * Where a link to `target.md#<anchor>` lands, for each anchor: the node it
 * reaches, or `broken`, with what the default mode would have bound under
 * the rendered one. One citing file each, since a file's edges to one node
 * are one edge.
 */
function landings(anchors: readonly string[], mode?: Mode): Record<string, string> {
  const sources = [{ path: 'target.md', text: TARGET }, ...anchors.map((anchor, at) => ({ path: `l${at}.md`, text: `# Citing\n\n[x](target.md#${anchor})\n` }))];
  const { corpus } = analyseSources(sources, mode === undefined ? {} : { anchors: mode });
  return Object.fromEntries(
    anchors.map((anchor, at) => {
      const edge = corpus.edges.find((candidate) => candidate.declaredAt.file === `l${at}.md`);
      const dangling = corpus.dangling.find((candidate) => candidate.declaredAt.file === `l${at}.md`);
      return [anchor, edge?.to ?? `broken${dangling?.unrendered === undefined ? '' : ` ${dangling.unrendered}`}`];
    }),
  );
}

const ANCHORS = [
  'snake_case-name',
  'snakecase-name',
  'Snake_case-Name',
  'notes-1',
  'NOTES!',
  'why',
  'rationale',
  'rationale-why',
  'see-specref',
  'rfc-0007',
  'rfc-0007-limits',
  'q.wait',
  'Place',
  'place',
  'spot',
  'nope',
  'in-code',
  'refund-limit',
  'refund-fee',
  'refund-cap',
  'Refund-Cap',
  'Refund%2DCap',
  'refund%2Dcap',
  'snake_case%2Dname',
  '',
];

describe('an anchor', () => {
  it('binds by default to everything spec-graph knows to name a place by, as it did', () => {
    const any = {
      'snake_case-name': 'target',
      'snakecase-name': 'target',
      'Snake_case-Name': 'target',
      'notes-1': 'target',
      'NOTES!': 'target',
      why: 'target',
      rationale: 'target',
      'rationale-why': 'target',
      'see-specref': 'target',
      'rfc-0007': 'RFC-0007',
      'rfc-0007-limits': 'target',
      'q.wait': 'target#q.wait',
      Place: 'target',
      place: 'target',
      spot: 'target',
      nope: 'broken',
      'in-code': 'broken',
      'refund-limit': 'refund-limit',
      'refund-fee': 'refund-fee',
      'refund-cap': 'Refund-Cap',
      'Refund-Cap': 'Refund-Cap',
      'Refund%2DCap': 'Refund-Cap',
      'refund%2Dcap': 'Refund-Cap',
      'snake_case%2Dname': 'target',
      '': 'target',
    };
    expect(landings(ANCHORS)).toEqual(any);
    expect(landings(ANCHORS, 'any')).toEqual(any);
  });

  it('binds under "rendered" to what GitHub and Forgejo render, exactly, and a row to its own anchor', () => {
    expect(landings(ANCHORS, 'rendered')).toEqual({
      // GitHub's anchor, which keeps `_`, and its count of a repeat.
      'snake_case-name': 'target',
      'notes-1': 'target',
      // spec-graph's slug, a case slip and a loose spelling are not rendered.
      'snakecase-name': 'broken anchor',
      'Snake_case-Name': 'broken anchor',
      'NOTES!': 'broken anchor',
      // `{#why}` renders on Forgejo and not on GitHub, which shows it as text.
      why: 'broken anchor',
      rationale: 'broken anchor',
      'rationale-why': 'target',
      // A heading GitHub's anchor cannot be told for: its counted slug.
      'see-specref': 'target',
      'rfc-0007': 'broken region',
      'rfc-0007-limits': 'target',
      'q.wait': 'broken item',
      Place: 'target',
      place: 'broken anchor',
      spot: 'target',
      nope: 'broken',
      'in-code': 'broken',
      'refund-limit': 'broken region',
      'refund-fee': 'refund-fee',
      // The row has its own anchor, which the link differs from in case.
      'refund-cap': 'broken row-anchor',
      'Refund-Cap': 'Refund-Cap',
      'Refund%2DCap': 'Refund-Cap',
      'refund%2Dcap': 'broken row-anchor',
      'snake_case%2Dname': 'target',
      '': 'target',
    });
  });

  it('answers for a region to the anchors rendered inside it', () => {
    const sources = [
      { path: 'register.md', text: ['# Register', '', '## ADR-0009: Sharding', '', '**Status:** Accepted', '', '### Write Path', '', 'See [the path](#write-path) and [the case](#Write-Path).', ''].join('\n') },
    ];
    const { corpus } = analyseSources(sources, { anchors: 'rendered' });
    expect(corpus.edges.filter((edge) => edge.kind !== 'contains').map((edge) => `${edge.from} -> ${edge.to}`)).toEqual(['ADR-0009 -> ADR-0009']);
    expect(corpus.dangling.map((ref) => `${ref.target} ${ref.unrendered ?? ''}`)).toEqual(['#Write-Path anchor']);
  });

  it('is passed over under "rendered" where the configuration silences its target', () => {
    const sources = [
      { path: 'target.md', text: TARGET },
      { path: 'brief.md', text: '# Brief\n\n[wait](target.md#q.wait)\n' },
    ];
    const { corpus } = analyseSources(sources, { anchors: 'rendered', isIgnoredReference: (target) => target === 'target.md#q.wait' });
    expect(corpus.dangling).toEqual([]);
    expect(corpus.suppressed.map((ref) => ref.target)).toEqual(['target.md#q.wait']);
  });
});

describe('a broken anchor under "rendered"', () => {
  const hints = (anchors: readonly string[]): string[] => {
    const sources = [{ path: 'target.md', text: TARGET }, ...anchors.map((anchor, at) => ({ path: `l${at}.md`, text: `# Citing\n\n[x](target.md#${anchor})\n` }))];
    return analyseSources(sources, { anchors: 'rendered' })
      .diagnostics.filter((d) => d.rule === 'broken-reference')
      .map((d) => `${d.target}: ${d.hint}`);
  };

  it('says what the default mode would have bound it to, and what to write instead', () => {
    expect(hints(['q.wait', 'refund-limit', 'place', 'nope', 'REFUND-CAP'])).toEqual([
      'target.md#q.wait: it names an item, and GitHub and Forgejo render no anchor for one: link the heading the item is under, or mark the place with <a id="..."></a>',
      'target.md#refund-limit: it names a register row or a section by its id, and GitHub and Forgejo render no anchor for one: give the row its key as an anchor, <a id="..."></a> at the start of its key cell (ADR-0027), or link the section\'s heading',
      'target.md#place: it matches a heading or an anchor only as spec-graph spells it: GitHub and Forgejo match an anchor as they render it, exactly and in its case, and render no {#id}',
      'target.md#nope: check the heading or item id it is meant to address',
      'target.md#REFUND-CAP: the row\'s own anchor is written "Refund-Cap", and GitHub and Forgejo match an anchor in its case: link #Refund-Cap',
    ]);
  });
});

describe('the anchors a set of headings renders', () => {
  it('are each heading\'s GitHub anchor and each id and <a> name, as written', () => {
    const scanned = scanMarkdown('# A_b\n\n## A_b\n\n<A NAME=" Spaced "></A> <b id=Bold></b> <i name="no"></i>\n\n    <a id="code"></a>\n');
    expect([...renderedAnchorsOf(scanned.headings, scanned.masks.structure)]).toEqual(['a_b', 'a_b-1', ' Spaced ', 'Bold']);
  });
});

describe('the mode', () => {
  it('is "any" or "rendered" in the configuration, and nothing else', () => {
    const read = (anchors: unknown) => parseConfig(JSON.stringify({ anchors }), '.spec-graph.json');
    expect(read('rendered')).toMatchObject({ config: { anchors: 'rendered' }, problems: [] });
    expect(read('any')).toMatchObject({ config: { anchors: 'any' }, problems: [] });
    expect(read(undefined).problems).toEqual([]);
    for (const value of ['Rendered', 'github', true]) {
      const { config, problems } = read(value);
      expect(config.anchors, String(value)).toBeUndefined();
      expect(problems, String(value)).toEqual(['.spec-graph.json: "anchors" must be "any", every anchor spec-graph knows, or "rendered", only what GitHub and Forgejo render as one']);
    }
  });

  it('is "any" or "rendered" on the command line, once', () => {
    expect(parseArgs(['check', '--anchors', 'rendered'], '/repo').anchors).toBe('rendered');
    expect(parseArgs(['query', 'document', '--anchors=any'], '/repo').anchors).toBe('any');
    expect(parseArgs(['graph'], '/repo').anchors).toBeNull();
    const refused = (argv: string[]): string => {
      try {
        parseArgs(argv, '/repo');
      } catch (error) {
        if (error instanceof UsageError) return error.message;
      }
      return 'accepted';
    };
    expect(refused(['check', '--anchors', 'github'])).toBe('--anchors must be any or rendered, got "github"');
    expect(refused(['check', '--anchors', 'any', '--anchors', 'rendered'])).toBe('--anchors is given "any" and "rendered", and takes one value: give one of the two');
    expect(refused(['check', '--anchors', 'any', '--anchors', 'any'])).toBe('accepted');
  });

  it('is read from the configuration by the command line, and the option wins over it', async () => {
    const root = `tests/fixtures/.tmp/rendered-anchors-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      await mkdir(`${root}/docs`, { recursive: true });
      await writeFile(`${root}/docs/target.md`, '# Target\n\n<!-- @spec-item id="q.wait" -->\n- [ ] Should refunds wait?\n');
      await writeFile(`${root}/docs/brief.md`, '# Brief\n\nSee [the question](target.md#q.wait).\n');
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['docs/**/*.md'], anchors: 'rendered' }));
      const run = async (...argv: string[]): Promise<number> =>
        main({ argv, cwd: `${process.cwd()}/${root}`, stdout: () => {}, stderr: () => {}, env: { NO_COLOR: '1' }, isTTY: false });
      expect(await run('check')).toBe(EXIT_FAILED);
      expect(await run('check', '--anchors', 'any')).toBe(EXIT_OK);
      expect(await run('check', '--no-config', '--anchors', 'rendered', 'docs/**/*.md')).toBe(EXIT_FAILED);
      expect(await run('check', '--no-config', 'docs/**/*.md')).toBe(EXIT_OK);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
