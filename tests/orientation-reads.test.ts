import { mkdir, rm, writeFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { parseConfig } from '../src/config.js';
import { namesIn, targetsOf, type CommandKind } from '../src/commands.js';
import type { Manifest } from '../src/rules.js';
import { analyseSources, createManifestReader, createOrientationCheck } from '../src/runner.js';

/**
 * What an orientation document imports, what a Makefile includes, and, where
 * asked, the commands of its fenced shell blocks (ADR-0029, amended
 * 2026-12-05). Every repository here is made up for the test.
 */

const doc = (...lines: string[]): string => [...lines, ''].join('\n');

function analysed(documents: Record<string, string>, present: readonly string[], options: { fences?: boolean; ignored?: readonly string[]; files?: Record<string, string> } = {}) {
  const files = options.files ?? {};
  const manifestFor = (directory: string, kind: CommandKind): Manifest | undefined => {
    const names: Record<CommandKind, string> = { script: 'package.json', target: 'Makefile', recipe: 'justfile' };
    for (let at = directory; ; at = at.includes('/') ? at.slice(0, at.lastIndexOf('/')) : '') {
      const file = at === '' ? names[kind] : `${at}/${names[kind]}`;
      if (files[file] !== undefined) return { file, names: namesIn(kind, files[file]!, (name) => files[name] ?? null) };
      if (at === '') return undefined;
    }
  };
  return analyseSources(
    Object.entries(documents).map(([path, text]) => ({ path, text })),
    {
      orientation: createOrientationCheck({ files: ['CLAUDE.md', 'docs/*.md'], extensions: ['.md'], ...(options.fences === undefined ? {} : { fences: options.fences }) }),
      fileExists: (path) => present.includes(path),
      isGitIgnored: (path) => options.ignored?.includes(path) === true,
      manifestFor,
    },
  ).diagnostics;
}

const shown = (diagnostics: ReturnType<typeof analysed>, rule: string): string[] =>
  diagnostics.filter((d) => d.rule === rule).map((d) => `${d.at.file}:${d.at.span.start.line}:${d.at.span.start.column} ${d.message}`);

describe('an import an orientation document writes', () => {
  it('is a line that is @ and a path, alone or as a list item, held to a file from the document\'s directory', () => {
    const text = doc('# Switchboard', '', '@AGENTS.md', '@docs/gone.md', '- @docs/here.md', '   @docs/three.md', '* @./local.md', '@../outside.md', '@docs/gone');
    const found = analysed({ 'CLAUDE.md': text, 'docs/guide.md': doc('# Guide', '', '@here.md', '@gone.md') }, ['AGENTS.md', 'docs/here.md']);
    expect(shown(found, 'missing-import')).toEqual([
      'CLAUDE.md:4:1 `@docs/gone.md` imports docs/gone.md, which the repository does not hold, and an agent reads it as nothing',
      'CLAUDE.md:6:4 `@docs/three.md` imports docs/three.md, which the repository does not hold, and an agent reads it as nothing',
      'CLAUDE.md:7:3 `@./local.md` imports local.md, which the repository does not hold, and an agent reads it as nothing',
      'CLAUDE.md:9:1 `@docs/gone` imports docs/gone, which the repository does not hold, and an agent reads it as nothing',
      'docs/guide.md:4:1 `@gone.md` imports docs/gone.md, which the repository does not hold, and an agent reads it as nothing',
    ]);
    const first = found.find((d) => d.rule === 'missing-import')!;
    expect(first).toMatchObject({
      severity: 'warn',
      nodes: ['CLAUDE'],
      related: [],
      target: 'docs/gone.md',
      hint: 'correct the path, written from the document\'s directory, or mark it in the document: <!-- @spec-path created="docs/gone.md" --> for one this work creates, external="docs/gone.md" for one in another repository',
    });
    expect(first.at.span.end.column - first.at.span.start.column).toBe('@docs/gone.md'.length);
    // An import is held to its own directory alone, not to the root a code span's path is looked for under.
    expect(shown(analysed({ 'docs/guide.md': doc('# Guide', '', '@AGENTS.md') }, ['AGENTS.md']), 'missing-import')).toHaveLength(1);
    expect(shown(found, 'missing-path')).toEqual([]);
    // Spaces after a bullet or after the path, and an extension that holds a digit.
    const spaced = doc('# S', '', '-   @docs/spaced.md', '@docs/trailing.md  ', '@track.mp3', '@notes.md-old');
    expect(shown(analysed({ 'CLAUDE.md': spaced }, []), 'missing-import').map((line) => line.split(' ').slice(0, 2).join(' '))).toEqual([
      'CLAUDE.md:3:5 `@docs/spaced.md`',
      'CLAUDE.md:4:1 `@docs/trailing.md`',
      'CLAUDE.md:5:1 `@track.mp3`',
    ]);
  });

  it('is looked for by no rule given no way to look, and held to the repository alone given no git', async () => {
    const { buildGraph } = await import('../src/graph.js');
    const { runRules } = await import('../src/rules.js');
    const { corpus } = analyseSources([{ path: 'CLAUDE.md', text: doc('# S', '', '@docs/gone.md') }], {
      orientation: createOrientationCheck({ files: ['CLAUDE.md'], extensions: ['.md'] }),
      fileExists: () => false,
    });
    const graph = buildGraph({ nodes: corpus.nodes, edges: corpus.edges });
    expect(runRules(graph, corpus, {}).filter((d) => d.rule === 'missing-import')).toEqual([]);
    expect(runRules(graph, corpus, { pathExists: () => false }).map((d) => d.rule)).toEqual(['missing-import']);
  });

  it('is no import inside a sentence, indented four spaces, in code or a comment, nor @ and a word, a home or a root', () => {
    const text = doc(
      '# Switchboard',
      '',
      'See @docs/gone.md for more, or ask @octocat.',
      '    @docs/four.md',
      '@octocat',
      '@team-name',
      '@~/personal.md',
      '@/etc/agents.md',
      '@',
      '@docs/two words.md',
      '@docs/call(x).md',
      '@1/2',
      '@.md',
      '@a/../..',
      '1. @docs/ordered.md',
      '<!-- @docs/comment.md -->',
      '<!--',
      '@docs/inside-comment.md',
      '-->',
      '',
      '```text',
      '@docs/fenced.md',
      '```',
      '',
      '@docs/trailing.md and more',
    );
    expect(shown(analysed({ 'CLAUDE.md': text }, []), 'missing-import')).toEqual([]);
  });

  it('is not looked for where the document marks it, where git ignores it, or outside an orientation document', () => {
    const marked = doc('# S', '', '<!-- @spec-path created="docs/plan.md" external="docs/theirs.md" -->', '@docs/plan.md', '@docs/theirs.md', '@CLAUDE.local.md');
    expect(shown(analysed({ 'CLAUDE.md': marked }, [], { ignored: ['CLAUDE.local.md'] }), 'missing-import')).toEqual([]);
    expect(shown(analysed({ 'README.md': doc('# R', '', '@docs/gone.md') }, []), 'missing-import')).toEqual([]);
  });

  it('is a warning by default, and a path the document imports is no path it names', async () => {
    const { DEFAULT_SEVERITIES } = await import('../src/rules.js');
    expect(DEFAULT_SEVERITIES['missing-import']).toBe('warn');
    const both = analysed({ 'CLAUDE.md': doc('# S', '', '@docs/gone.md', '', 'Read `docs/gone.md`.') }, []);
    expect(shown(both, 'missing-import').map((line) => line.split(' ')[0])).toEqual(['CLAUDE.md:3:1']);
    expect(shown(both, 'missing-path')).toEqual([
      'CLAUDE.md:5:6 `docs/gone.md` names no file or directory the repository holds',
    ]);
  });
});

describe('the targets of a Makefile that includes another', () => {
  const read = (files: Record<string, string>) => (name: string): string | null => files[name] ?? null;

  it('are its own and each included file\'s, through include, -include and sinclude, each file once', () => {
    const files = { 'a.mk': 'include b.mk\nalpha:\n', 'b.mk': 'sinclude a.mk\nbeta:\n', 'c.mk': 'gamma:\n' };
    expect([...targetsOf('include a.mk c.mk\nbuild:\n-include c.mk\n', read(files))!].sort()).toEqual(['alpha', 'beta', 'build', 'gamma']);
    // `include` with no name after it, or only a comment, includes nothing.
    expect([...targetsOf('include\ninclude   # none\nbuild:\n', read({}))!]).toEqual(['build']);
  });

  it('are unknown where an include names a pattern or a variable, or a file that cannot be read', () => {
    for (const text of ['include $(DIR)/x.mk\n', 'include *.mk\n', 'include x?.mk\n', 'include [ab].mk\n', 'include %.mk\n', 'include gone.mk\nbuild:\n']) {
      expect(targetsOf(text, read({})), text).toBeNull();
    }
    expect(targetsOf('include a.mk\n', read({ 'a.mk': '%.o: %.c\n' }))).toBeNull();
    // A name that is a pattern or a variable is not read, even where a file of that name could be.
    expect(targetsOf('include a.mk $(V).mk\n', () => 'alpha:\n')).toBeNull();
    // An include line is no rule, whatever its names hold.
    expect([...targetsOf('include a:b.mk\n', () => 'alpha:\n')!]).toEqual(['alpha']);
    // With nothing to read an include, any include may declare more.
    expect(targetsOf('include a.mk\nbuild:\n')).toBeNull();
  });

  it('hold a make command an orientation document runs', () => {
    const files = { Makefile: 'include mk/common.mk\nbuild:\n', 'mk/common.mk': 'lint:\n' };
    expect(shown(analysed({ 'CLAUDE.md': doc('# S', '', '`make build lint` and `make deploy`') }, [], { files }), 'missing-command')).toEqual([
      'CLAUDE.md:3:23 `make deploy` runs the target "deploy", which Makefile does not declare',
    ]);
  });

  it('are read from disk from the Makefile\'s directory, inside the repository only', async () => {
    const root = `tests/fixtures/.tmp/orientation-reads-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      await mkdir(`${root}/ops/mk`, { recursive: true });
      await writeFile(`${root}/ops/Makefile`, 'include mk/common.mk\nbuild:\n');
      await writeFile(`${root}/ops/mk/common.mk`, '-include ../shared.mk\nlint:\n');
      await writeFile(`${root}/shared.mk`, 'deploy:\n');
      await mkdir(`${root}/etc`, { recursive: true });
      await writeFile(`${root}/etc/make.mk`, 'etc:\n');
      await writeFile(`${root}-outside.mk`, 'outside:\n');
      await writeFile(`${root}/Makefile`, `include ../${root.split('/').pop()!}-outside.mk\nroot:\n`);
      const find = createManifestReader(root);
      expect(find('ops', 'target')).toEqual({ file: 'ops/Makefile', names: new Set(['build', 'lint', 'deploy']) });
      expect(find('', 'target')).toEqual({ file: 'Makefile', names: null });
      await writeFile(`${root}/Makefile`, 'include /etc/make.mk\nroot:\n');
      expect(createManifestReader(root)('', 'target')).toEqual({ file: 'Makefile', names: null });
      await writeFile(`${root}/Makefile`, 'include ops\nroot:\n');
      expect(createManifestReader(root)('', 'target')).toEqual({ file: 'Makefile', names: null });
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(`${root}-outside.mk`, { force: true });
    }
  });
});

describe('the commands of a fenced shell block', () => {
  const PACKAGE = JSON.stringify({ scripts: { lint: 'tsc', test: 'vitest' } });
  const text = doc(
    '# Switchboard',
    '',
    '```bash',
    '# npm run commented',
    'npm run test',
    'npm run gone',
    'npm run long \\',
    '  --flag',
    'npm run wrapped \\',
    '  npm run continued',
    '$ npm run prompted',
    'npm run spaced \\  ',
    'npm run hidden',
    '```',
    '',
    '```console',
    '$ npm run lint',
    '$ npm run absent',
    'npm run output',
    '  $ npm run indented',
    '```',
    '',
    '```text',
    'npm run plain',
    '```',
    '',
    '```Shell title="setup"',
    'npm run shell',
    '```',
    '',
    '~~~zsh',
    'npm run zsh',
    '~~~',
    '',
    '```sh',
    'npm run open',
  );

  it('are read line by line where orientation.fences asks, as a code span is', () => {
    expect(shown(analysed({ 'CLAUDE.md': text }, [], { fences: true, files: { 'package.json': PACKAGE } }), 'missing-command')).toEqual([
      'CLAUDE.md:6:1 `npm run gone` runs the script "gone", which package.json does not declare',
      'CLAUDE.md:11:3 `npm run prompted` runs the script "prompted", which package.json does not declare',
      'CLAUDE.md:18:3 `npm run absent` runs the script "absent", which package.json does not declare',
      'CLAUDE.md:20:5 `npm run indented` runs the script "indented", which package.json does not declare',
      'CLAUDE.md:28:1 `npm run shell` runs the script "shell", which package.json does not declare',
      'CLAUDE.md:32:1 `npm run zsh` runs the script "zsh", which package.json does not declare',
      'CLAUDE.md:36:1 `npm run open` runs the script "open", which package.json does not declare',
    ]);
    const found = analysed({ 'CLAUDE.md': text }, [], { fences: true, files: { 'package.json': PACKAGE } }).find((d) => d.rule === 'missing-command')!;
    expect(found.at.span.end.column - found.at.span.start.column).toBe('npm run gone'.length);
  });

  it('are not read by default, nor where orientation.fences is false', () => {
    for (const fences of [undefined, false]) {
      expect(shown(analysed({ 'CLAUDE.md': text }, [], { ...(fences === undefined ? {} : { fences }), files: { 'package.json': PACKAGE } }), 'missing-command')).toEqual([]);
    }
  });
});

describe('"orientation.fences"', () => {
  const problems = (orientation: unknown): readonly string[] => parseConfig(JSON.stringify({ orientation }), '.spec-graph.json').problems;

  it('is true or false and nothing else', () => {
    expect(problems({ files: ['CLAUDE.md'], fences: true })).toEqual([]);
    expect(problems({ files: ['CLAUDE.md'], fences: false })).toEqual([]);
    expect(parseConfig(JSON.stringify({ orientation: { files: ['CLAUDE.md'], fences: true } }), '.spec-graph.json').config.orientation?.fences).toBe(true);
    expect(parseConfig(JSON.stringify({ orientation: { files: ['CLAUDE.md'] } }), '.spec-graph.json').config.orientation).toEqual({ files: ['CLAUDE.md'] });
    expect(problems({ files: ['CLAUDE.md'], fences: 'yes' })).toEqual([
      '.spec-graph.json: "orientation.fences" must be true, to read the commands of fenced shell blocks, or false',
    ]);
  });
});
