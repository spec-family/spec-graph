import { mkdir, rm, writeFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { EXIT_OK, main } from '../src/cli.js';
import { parseConfig } from '../src/config.js';
import { analyseSources } from '../src/runner.js';

/**
 * An id that is no family's number can be its directory's, as a
 * documentation site reads a page's id (ADR-0033). Every page is made up for
 * the test.
 */

const page = (id: string | null, title: string, ...body: string[]): string =>
  [...(id === null ? [] : ['---', `id: ${id}`, '---']), `# ${title}`, '', ...body, ''].join('\n');

const SITE = {
  'docs/auth/auth-provider.md': page('provider', 'Auth provider'),
  'docs/catalog/catalog-provider.md': page('provider', 'Catalog provider', '[gone](./missing.md)'),
  'docs/auth/intro.md': page(null, 'Auth'),
  'docs/catalog/intro.md': page(null, 'Catalog'),
  'docs/auth/solo.md': page('solo', 'Solo'),
};

function analysed(files: Record<string, string>, idScope?: 'repository' | 'directory') {
  return analyseSources(
    Object.entries(files).map(([path, text]) => ({ path, text })),
    { fileExists: () => false, ...(idScope === undefined ? {} : { idScope }) },
  );
}

const ids = (result: ReturnType<typeof analysed>): string[] => result.graph.documents.map((document) => document.id);

describe('"idScope": "directory"', () => {
  it('reads an id from front matter or a file name as its directory\'s, so no page is left out', () => {
    const result = analysed(SITE, 'directory');
    expect(ids(result)).toEqual(['docs/auth/provider', 'docs/catalog/provider', 'docs/auth/intro', 'docs/catalog/intro', 'docs/auth/solo']);
    expect(result.corpus.duplicates).toEqual([]);
    // What a page left out hid is checked now.
    expect(result.diagnostics.map((d) => `${d.rule} ${d.at.file}`)).toEqual(['broken-reference docs/catalog/catalog-provider.md']);
  });

  it('leaves every id the repository\'s by default, and under "repository"', () => {
    for (const scope of [undefined, 'repository'] as const) {
      const result = analysed(SITE, scope);
      expect(ids(result)).toEqual(['provider', 'intro', 'solo']);
      expect(result.corpus.duplicates.map((duplicate) => duplicate.at.file)).toEqual(['docs/catalog/catalog-provider.md', 'docs/catalog/intro.md']);
    }
  });

  it('reaches a document by an id with a slash, written as a path, under the default too (amended 2026-12-06)', () => {
    const files = { 'README.md': page(null, 'Readme', 'See [setup](guides/setup).'), 'docs/x.md': page('guides/setup', 'Setup') };
    const result = analysed(files);
    expect(result.graph.edges.map((edge) => `${edge.from}->${edge.to}`)).toEqual(['README->guides/setup']);
    expect(result.diagnostics).toEqual([]);
  });

  it('leaves a family\'s number, a directive\'s id, a template\'s path and a file at the root as they were', () => {
    const files = {
      'docs/adr/0007-seven.md': page(null, '7. Seven'),
      'docs/notes/twelve.md': page('ADR-0012', 'Twelve'),
      'docs/notes/node.md': ['# Node', '<!-- @spec-node id="checkout" -->', ''].join('\n'),
      'docs/notes/front.md': ['---', 'id: front', '---', '# Front', '<!-- @spec-node status="accepted" -->', ''].join('\n'),
      'specs/001-login/spec.md': page(null, 'Login'),
      'overview.md': page('overview', 'Overview'),
      'text/0001-first.md': page(null, 'First'),
      // A family's directory, and no number: the id is the directory's.
      'docs/adr/notes.md': page(null, 'Notes'),
      'docs/notes/review.md': ['# Review', '', '| Key | Problem | Status |', '| :--- | :--- | :--- |', '| `refund-limit` | Over. | open |', ''].join('\n'),
    };
    expect(ids(analysed(files, 'directory'))).toEqual(['ADR-0007', 'ADR-0012', 'checkout', 'docs/notes/front', 'specs/001-login/spec', 'overview', 'text/0001-first', 'docs/adr/notes', 'docs/notes/review', 'refund-limit']);
  });

  it('keeps the id a page had as an alias, which resolves where one page has it, and reaches a page by its new id', () => {
    const files = { ...SITE, 'overview.md': page(null, 'Overview', 'Depends on [s](solo), [p](provider), [c](docs/catalog/provider) and [a](./docs/auth/provider).') };
    const result = analysed(files, 'directory');
    expect(result.corpus.edges.filter((edge) => edge.from === 'overview').map((edge) => edge.to)).toEqual(['docs/auth/solo', 'docs/catalog/provider', 'docs/auth/provider']);
    expect(result.diagnostics.filter((d) => d.rule === 'ambiguous-reference').map((d) => d.message)).toEqual(['"provider" matches 2 documents']);
  });

  it('is "repository" or "directory" and nothing else', () => {
    const read = (idScope: unknown) => parseConfig(JSON.stringify({ idScope }), '.spec-graph.json');
    expect(read('directory').config.idScope).toBe('directory');
    expect(read('repository').config.idScope).toBe('repository');
    expect(read('directory').problems).toEqual([]);
    for (const value of ['folder', true, ['directory']]) {
      expect(read(value).problems).toEqual([
        '.spec-graph.json: "idScope" must be "repository", every id the repository\'s, or "directory", an id that is no family\'s number its directory\'s',
      ]);
    }
  });

  it('is read from the configuration by the command line', async () => {
    const root = `tests/fixtures/.tmp/id-scope-${process.pid}`;
    await rm(root, { recursive: true, force: true });
    try {
      for (const [path, text] of Object.entries(SITE)) {
        await mkdir(`${root}/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true });
        await writeFile(`${root}/${path}`, text);
      }
      await writeFile(`${root}/.spec-graph.json`, JSON.stringify({ patterns: ['docs/**/*.md'], idScope: 'directory' }));
      let out = '';
      const code = await main({ argv: ['check', '--format', 'json'], cwd: `${process.cwd()}/${root}`, stdout: (text) => (out += text), stderr: () => {}, env: { NO_COLOR: '1' }, isTTY: false });
      const json = JSON.parse(out);
      expect(json.summary.duplicateIdFiles ?? 0).toBe(0);
      expect(json.summary.documents).toBe(5);
      expect(code).not.toBe(EXIT_OK);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
