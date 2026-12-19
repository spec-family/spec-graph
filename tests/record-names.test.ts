import { readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type { IdentityInput } from '../src/identity.js';
import { readStem } from '../src/vendor/spec-core/records/index.js';
import { RECORD_VECTOR, type VectorStem } from '../src/vendor/spec-core/records/vector.js';
import * as frozen from './reference/graph-0.29.0-stem.js';

/**
 * A file's name is read as spec-core's `records` reads it, and a name that is
 * a whole slug is no number (docs/records/2026-12-13-a-slug-name-is-no-number.md,
 * ADR-0004 amended 2026-12-13).
 *
 * `2026-11-11-x.md` in `docs/decisions/` was ADR-2026, and every dated record
 * of a year one document. `## oauth2-login` under a status line was a region
 * named OAUTH-2, and a second rule heading beside it left the graph. Two ids
 * that fold to one key were one entry of the index, so an exact citation of
 * one reached the other. `Superseded by 2026-12-01-cache-and-queue` was cut
 * at `-and-`, and the supersession was neither an edge nor a finding.
 *
 * `tests/reference/graph-0.29.0-stem.ts` is spec-core's frozen copy of how
 * 0.29.0 read a stem, copied from spec-core b15c462 as it is there.
 *
 * The pipeline is imported inside each test: a module that throws while it
 * loads fails no test, and a sweep reads that as a survived mutant.
 */

const file = (path: string, rest: Partial<IdentityInput> = {}): IdentityInput => ({
  path,
  declaredId: null,
  declaredAliases: [],
  heading: null,
  ...rest,
});

async function identify(input: IdentityInput) {
  const { identify: read } = await import('../src/identity.js');
  return read(input);
}

/** The identity the extractor gives a file, front matter and directives read. */
async function extracted(path: string, text: string) {
  const { extractDocument } = await import('../src/extract.js');
  return extractDocument({ path, text })!;
}

async function analyse(files: Record<string, string>) {
  const { analyseSources } = await import('../src/runner.js');
  return analyseSources(Object.entries(files).map(([path, text]) => ({ path, text })));
}

const findings = async (files: Record<string, string>, rule: string): Promise<string[]> =>
  (await analyse(files)).diagnostics.filter((d) => d.rule === rule).map((d) => `${d.at.file}:${d.at.span.start.line} ${d.message}`);

const stemOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.'));

/* -------------------------------------------------------------------------- */
/* Identity                                                                   */
/* -------------------------------------------------------------------------- */

describe('a dated name', () => {
  it('is its own id, and no number, in a family directory, in records and at the root', async () => {
    for (const path of ['docs/decisions/2026-11-11-x.md', 'docs/adr/2026-11-11-x.md', 'docs/records/2026-11-11-x.md', '2026-11-11-x.md']) {
      const identity = await identify(file(path));
      expect([path, identity.id, identity.number, identity.slugNumber, identity.unrealDate]).toEqual([path, '2026-11-11-x', null, null, null]);
      // D1: it was ADR-2026 in `decisions/`, and the bare 2026 elsewhere.
      expect(identity.aliases.filter((alias) => /^(adr)?0*2026$/.test(alias))).toEqual([]);
    }
  });

  it('is never renamed by its title (D2)', async () => {
    for (const heading of ['Node 22 is the floor', 'ADR-0007: Sharding', 'RFC 12 cache']) {
      const identity = await identify(file('docs/decisions/2026-11-11-node-floor.md', { heading }));
      expect([heading, identity.id, identity.number]).toEqual([heading, '2026-11-11-node-floor', null]);
    }
  });

  it('still yields to an id it declares', async () => {
    expect((await identify(file('docs/decisions/2026-11-11-x.md', { declaredId: 'ADR-0009' }))).id).toBe('ADR-0009');
    expect((await identify(file('docs/decisions/2026-11-11-x.md', { declaredId: 'ADR-0009' }))).number).toBe(9);
    expect((await extracted('docs/records/2026-11-11-x.md', '---\nid: renamed-record\n---\n\n# X\n')).identity.id).toBe('renamed-record');
  });

  it('that names no day of the calendar is a parse problem, and still its own id and no number', async () => {
    const { identity, problems } = await extracted('docs/decisions/2026-02-30-x.md', '# Node 22 is the floor\n\nBody.\n');
    expect([identity.id, identity.number]).toEqual(['2026-02-30-x', null]);
    // At the first line, where the title stands, as a file's other problems are.
    expect(problems.map((p) => [p.message, p.at.span.start.offset, p.at.span.end.offset])).toEqual([['"2026-02-30-x" opens with 2026-02-30, which is no date', 0, 22]]);
    // A real day says nothing.
    expect((await extracted('docs/decisions/2024-02-29-x.md', '# X\n')).problems).toEqual([]);
    // A name no date opens says nothing, however it is numbered.
    expect((await extracted('docs/decisions/0230-x.md', '# X\n')).problems).toEqual([]);
  });

  it('that names no day reaches the report as a problem', async () => {
    const { corpus } = await analyse({ 'docs/records/2026-13-01-x.md': '# X\n' });
    expect(corpus.problems.map((p) => `${p.at.file} ${p.message}`)).toEqual(['docs/records/2026-13-01-x.md "2026-13-01-x" opens with 2026-13-01, which is no date']);
  });
});

describe('a numbered name', () => {
  it('is read as before in a family directory, in records and at the root', async () => {
    const cases: [string, string, number][] = [
      ['docs/decisions/0007-sharding.md', 'ADR-0007', 7],
      ['docs/adr/adr-0001-use-postgres.md', 'ADR-0001', 1],
      ['docs/records/0014-a.md', '0014-a', 14],
      ['0007-sharding.md', '0007-sharding', 7],
      // A known family's number is its family's in any directory, the root too (F1).
      ['adr-0003-root.md', 'ADR-0003', 3],
      ['docs/adr-001-use-x.md', 'ADR-001', 1],
      ['docs/architecture/adr-0002-x.md', 'ADR-0002', 2],
      ['docs/rfcs/rfc-2119-notes.md', 'RFC-2119', 2119],
    ];
    for (const [path, id, number] of cases) {
      const identity = await identify(file(path));
      expect([path, identity.id, identity.number, identity.slugNumber]).toEqual([path, id, number, null]);
    }
  });

  it('yields to a number it declares, a bare one its directory\'s', async () => {
    const bare = await identify(file('docs/adr/use-postgres.md', { declaredId: '#0007', heading: 'RFC-0012: Cache' }));
    expect([bare.id, bare.number, bare.slugNumber]).toEqual(['ADR-0007', 7, null]);
    // With no family to put it in, the number is the declaration's as written.
    const loose = await identify(file('docs/notes/use-postgres.md', { declaredId: '7' }));
    expect([loose.id, loose.number]).toEqual(['7', 7]);
    expect((await identify(file('docs/notes/use-postgres.md', { declaredId: 'RFC 12' }))).id).toBe('RFC-12');
  });

  it('keeps its number where the id it declares only repeats it (V2)', async () => {
    // Docusaurus writes the file's name as its id. Its number is its directory's.
    const docusaurus = await extracted('docs/adr/adr-0001-use-postgres.md', '---\nid: adr-0001-use-postgres\n---\n\n# Use Postgres\n');
    expect([docusaurus.identity.id, docusaurus.identity.number]).toEqual(['ADR-0001', 1]);
    const bare = await extracted('docs/adr/0007-sharding.md', '---\nid: 0007-sharding\n---\n\n# Sharding\n');
    expect([bare.identity.id, bare.identity.number]).toEqual(['ADR-0007', 7]);
    // Docusaurus keeps them in docs/architecture/ too, and a known family's number is never foreign (F1).
    const elsewhere = await extracted('docs/architecture/adr-0001-use-postgres.md', '---\nid: adr-0001-use-postgres\n---\n\n# Use Postgres\n');
    expect([elsewhere.identity.id, elsewhere.identity.number, elsewhere.identity.slugNumber]).toEqual(['ADR-0001', 1, null]);
    const titled = await extracted('docs/architecture/use-postgres.md', '---\nid: use-postgres\n---\n\n# ADR-0007: Use Postgres\n');
    expect([titled.identity.id, titled.identity.number, titled.identity.slugNumber]).toEqual(['ADR-0007', 7, null]);
  });

  it('is named by itself where it declares itself its id and its number is no family its directory names (the escape)', async () => {
    for (const name of ['node-22-floor', 'oauth2-login']) {
      const declared = await extracted(`docs/records/${name}.md`, `---\nid: ${name}\n---\n\n# A rule\n`);
      expect([name, declared.identity.id, declared.identity.number, declared.identity.slugNumber]).toEqual([name, name, null, null]);
      // Nor does a title then name it.
      const titled = await extracted(`docs/records/${name}.md`, `---\nid: ${name}\n---\n\n# OAuth2 sessions\n`);
      expect([name, titled.identity.id, titled.identity.number]).toEqual([name, name, null]);
    }
    const directive = await extracted('docs/records/http2-push.md', '<!-- @spec-node id="http2-push" -->\n\n# Push\n');
    expect([directive.identity.id, directive.identity.number]).toEqual(['http2-push', null]);
  });

  it('is not named by itself where something other than an id declares it', async () => {
    // `slug:` is a URL segment: it names no file, and the number stands.
    const slug = await extracted('docs/records/oauth2-login.md', '---\nslug: oauth2-login\n---\n\n# Login\n');
    expect([slug.identity.id, slug.identity.number]).toEqual(['OAUTH-2', 2]);
    // An id that is not the name names it by that id, which holds no number.
    const other = await extracted('docs/records/oauth2-login.md', '---\nid: login-rule\n---\n\n# Login\n');
    expect([other.identity.id, other.identity.number]).toEqual(['OAUTH-2', 2]);
    // And with no declaration it is the number it was.
    const plain = await extracted('docs/records/oauth2-login.md', '# Login\n');
    expect([plain.identity.id, plain.identity.number]).toEqual(['OAUTH-2', 2]);
  });

  it('is named by itself through `identify` only where the caller says the id was an `id`', async () => {
    expect((await identify(file('docs/records/oauth2-login.md', { declaredId: 'oauth2-login' }))).id).toBe('OAUTH-2');
    expect((await identify(file('docs/records/oauth2-login.md', { declaredId: 'oauth2-login', declaresName: true }))).id).toBe('oauth2-login');
    expect((await identify(file('docs/records/oauth2-login.md', { declaredId: 'oauth2-login', declaresName: false }))).id).toBe('OAUTH-2');
    // A region names no file, whatever it declares: its id is its own declaration, a number here.
    const region = await identify(file('docs/records/wasmtime-50.md', { declaredId: 'wasmtime-50', declaresName: true, includePathAliases: false }));
    expect([region.id, region.number]).toEqual(['WASMTIME-50', 50]);
  });

  it('named by itself reads no title, even one of its directory\'s family', async () => {
    const { identity } = await extracted('docs/adr/oauth2-login.md', '---\nid: oauth2-login\n---\n\n# ADR-0007: Login\n');
    expect([identity.id, identity.number]).toEqual(['oauth2-login', null]);
  });

  it('is not named by a slug beside a directive that declares no id', async () => {
    const { identity } = await extracted('docs/records/oauth2-login.md', '---\nslug: oauth2-login\n---\n\n<!-- @spec-node title="Login" -->\n\n# Login\n');
    expect([identity.id, identity.number]).toEqual(['OAUTH-2', 2]);
  });
});

describe('a slug name', () => {
  it('is its own id, and no number, in a family directory, in records and at the root', async () => {
    for (const path of ['docs/decisions/use-postgres.md', 'docs/adr/use-postgres.md', 'docs/records/use-postgres.md', 'use-postgres.md']) {
      const identity = await identify(file(path));
      expect([path, identity.id, identity.number]).toEqual([path, 'use-postgres', null]);
    }
  });

  it('takes a number its title opens with, and one of its directory keeps it whatever the file declares (ADR-0004)', async () => {
    const titled = await extracted('docs/adr/use-postgres.md', '# ADR-0007: Use Postgres\n');
    expect([titled.identity.id, titled.identity.number]).toEqual(['ADR-0007', 7]);
    const declared = await extracted('docs/adr/use-postgres.md', '---\nid: use-postgres\n---\n\n# ADR-0007: Use Postgres\n');
    expect([declared.identity.id, declared.identity.number]).toEqual(['ADR-0007', 7]);
    expect((await identify(file('docs/adr/sharding.md', { heading: 'ADR-0007: Sharding' }))).id).toBe('ADR-0007');
  });

  it('takes no number from a title that is a whole slug (T4)', async () => {
    const identity = await identify(file('docs/adr/sharding.md', { heading: 'adr-0007' }));
    expect([identity.id, identity.number]).toEqual(['sharding', null]);
    // Not a whole slug: read as before.
    expect((await identify(file('docs/adr/sharding.md', { heading: 'ADR-0007' }))).id).toBe('ADR-0007');
    expect((await identify(file('docs/adr/sharding.md', { heading: 'adr-0007 sharding' }))).id).toBe('ADR-0007');
  });

  it('gives up a foreign number its title opens with where it declares itself its id', async () => {
    const declared = await extracted('docs/notes/auth-sessions.md', '---\nid: auth-sessions\n---\n\n# OAuth2 sessions\n');
    expect([declared.identity.id, declared.identity.number, declared.identity.slugNumber]).toEqual(['auth-sessions', null, null]);
    const plain = await extracted('docs/notes/auth-sessions.md', '# OAuth2 sessions\n');
    expect([plain.identity.id, plain.identity.number, plain.identity.slugNumber]).toEqual(['OAUTH-2', 2, { name: 'auth-sessions', from: 'title' }]);
  });

  it('declared as its own id keeps the number the declaration spells, where its name took no foreign one (F3)', async () => {
    // The escape is only where the name, read without the declaration, takes
    // a foreign number. `sprint-12` takes none, and its `id` is read as 0.29.0 read it.
    for (const [path, id, number] of [
      ['docs/sprints/sprint-12.md', 'SPRINT-12', 12],
      ['docs/releases/v1-2.md', 'V1-2', 2],
      ['docs/phases/phase2-3.md', 'PHASE2-3', 3],
    ] as const) {
      const stem = path.slice(path.lastIndexOf('/') + 1, -3);
      const declared = await extracted(path, `---\nid: ${stem}\n---\n\n# Plan\n`);
      expect([path, declared.identity.id, declared.identity.number, declared.identity.slugNumber]).toEqual([path, id, number, null]);
    }
    // Under a title that takes a foreign number, the same `id` takes it back, and names the file by it.
    const titled = await extracted('docs/sprints/sprint-12.md', '---\nid: sprint-12\n---\n\n# OAuth2 sessions\n');
    expect([titled.identity.id, titled.identity.number, titled.identity.slugNumber]).toEqual(['sprint-12', null, null]);
    // A template's title is never read, so it takes nothing for the `id` to take back.
    const template = await extracted('specs/001-x/checklists/sprint-12.md', '---\nid: sprint-12\n---\n\n# OAuth2 sessions\n');
    expect([template.identity.id, template.identity.number]).toEqual(['SPRINT-12', 12]);
    // A slug with no number in it is its own id either way.
    const plain = await extracted('docs/notes/use-postgres.md', '---\nid: use-postgres\n---\n\n# Plan\n');
    expect([plain.identity.id, plain.identity.number]).toEqual(['use-postgres', null]);
  });
});

describe('a name that is no slug', () => {
  it('is read as before', async () => {
    expect((await identify(file('docs/records/Use_Postgres.md'))).id).toBe('Use_Postgres');
    expect((await identify(file('docs/records/Use_Postgres.md', { heading: 'RFC-0012: Cache' }))).id).toBe('RFC-0012');
    const identity = await identify(file('docs/notes/Auth_Sessions.md', { heading: 'OAuth2 sessions' }));
    expect([identity.id, identity.slugNumber]).toEqual(['OAUTH-2', null]);
  });
});

/* -------------------------------------------------------------------------- */
/* slug-read-as-number                                                         */
/* -------------------------------------------------------------------------- */

describe('slug-read-as-number', () => {
  it('names a whole-slug file read as a number of no known family, from its name or its title', async () => {
    const { diagnostics } = await analyse({ 'docs/notes/auth-sessions.md': '# OAuth2 sessions\n' });
    expect(diagnostics.map((d) => [d.at.file, d.severity, d.message, d.hint, d.nodes])).toEqual([
      [
        'docs/notes/auth-sessions.md',
        'warn',
        'named "auth-sessions", it is read as OAUTH-2 from its title, a number of no known family of documents',
        'if "auth-sessions" is a name, write "id: auth-sessions" in its front matter to name it by its file and start no family; only if the file is OAUTH-2 itself, write "id: OAUTH-2" to keep the number',
        ['OAUTH-2'],
      ],
    ]);
    expect(await findings({ 'docs/rules/oauth2-login.md': '# Login\n' }, 'slug-read-as-number')).toEqual([
      'docs/rules/oauth2-login.md:1 named "oauth2-login", it is read as OAUTH-2 from its name, a number of no known family of documents',
    ]);
  });

  it('is reported where a `slug:` only repeats the name: a URL segment declares no number', async () => {
    expect(await findings({ 'peps/pep-0008.md': '---\nslug: pep-0008\n---\n\n# Style\n' }, 'slug-read-as-number')).toEqual([
      'peps/pep-0008.md:1 named "pep-0008", it is read as PEP-0008 from its name, a number of no known family of documents',
    ]);
  });

  it('is reported for the file the graph keeps, and a second read as the same number is left out for it', async () => {
    const { diagnostics } = await analyse({ 'docs/rules/oauth2-login.md': '# Login\n', 'docs/notes/auth-sessions.md': '# OAuth2 sessions\n' });
    expect(diagnostics.map((d) => `${d.rule} ${d.at.file}`)).toEqual(['duplicate-id docs/notes/auth-sessions.md', 'slug-read-as-number docs/rules/oauth2-login.md']);
  });

  it('is silent where the number is its directory\'s, declared, or taken back', async () => {
    const quiet: Record<string, string>[] = [
      { 'docs/adr/adr-0001-x.md': '# X\n' },
      { 'docs/adr/sharding.md': '# ADR-0007: Sharding\n' },
      // A whole slug whose title gives its directory's number.
      { 'docs/adr/use-postgres.md': '# ADR-0007: Use Postgres\n' },
      { 'docs/rfcs/rfc-2119-notes.md': '# Notes\n' },
      { 'docs/records/0014-a.md': '# A\n' },
      // A known family's number in any directory, the root too, declared as itself or not (F1).
      { 'adr-0003-root.md': '# Root\n' },
      { 'docs/architecture/adr-0001-use-postgres.md': '---\nid: adr-0001-use-postgres\n---\n\n# Use Postgres\n' },
      { 'docs/records/adr-0007.md': '# Sharding\n' },
      { 'docs/notes/design-0004-cache.md': '# Cache\n' },
      { 'docs/notes/use-postgres.md': '# ADR-0007: Use Postgres\n' },
      // A family's number the file declares is meant.
      { 'peps/pep-0008.md': '---\nid: PEP-0008\n---\n\n# Style\n' },
      // And a `slug:` that is not the name gives the graph its own number.
      { 'docs/rules/oauth2-login.md': '---\nslug: pep-0008\n---\n\n# Login\n' },
      // A family's key states a number, the name's spelling or not, and so
      // does a `slug:` beside it.
      { 'peps/pep-0008.md': '---\nnumber: pep-0008\n---\n\n# Style\n' },
      { 'peps/pep-0008.md': '---\nnumber: pep-0008\nslug: pep-0008\n---\n\n# Style\n' },
      // Where the number is the title's, a `slug:` that repeats the stem
      // gives the graph PHASE-1, which neither the name nor the title gave.
      { 'docs/notes/phase-1.md': '---\nslug: phase-1\n---\n\n# OAuth2 sessions\n' },
      // And one that repeats a name with no number at all, as a static site writes it.
      { 'docs/guide/getting-started.md': '---\nslug: getting-started\n---\n\n# Getting started\n' },
      { 'docs/rules/oauth2-login.md': '---\nid: oauth2-login\n---\n\n# Login\n' },
      { 'docs/rules/oauth2-login.md': '---\nid: OAUTH-2\n---\n\n# Login\n' },
      { 'docs/notes/auth-sessions.md': '---\nid: auth-sessions\n---\n\n# OAuth2 sessions\n' },
      // No whole slug, so no `id:` could take its number back.
      { 'docs/rules/OAuth2-Login.md': '# Login\n' },
      { 'docs/notes/Auth_Sessions.md': '# OAuth2 sessions\n' },
      // A part's number is no number, and a dated name none either.
      { 'docs/notes/phase-1-x.md': '# Phase 1\n' },
      { 'docs/notes/2026-11-11-oauth2-login.md': '# OAuth2 sessions\n' },
      // A region's number is its heading's, and a heading names no file.
      { 'docs/notes/auth-notes.md': '# Notes\n\n## OAuth2 sessions\n\n**Status:** accepted\n' },
    ];
    for (const files of quiet) expect(await findings(files, 'slug-read-as-number'), Object.keys(files)[0]).toEqual([]);
  });

  it('is reported in a history log too: every citation of it lands on its name', async () => {
    expect(await findings({ 'docs/rules/oauth2-login.md': '<!-- @spec-history -->\n\n# Login\n' }, 'slug-read-as-number')).toHaveLength(1);
  });

  it('is the reason "OAuth1" in prose was a broken reference, and the escape ends both (D6)', async () => {
    const prose = '# Notes\n\nOAuth1 is never used.\n';
    const before = await analyse({ 'docs/notes/auth-sessions.md': '# OAuth2 sessions\n', 'docs/notes/notes.md': prose });
    expect(before.diagnostics.map((d) => d.rule).sort()).toEqual(['broken-reference', 'slug-read-as-number']);
    const after = await analyse({ 'docs/notes/auth-sessions.md': '---\nid: auth-sessions\n---\n\n# OAuth2 sessions\n', 'docs/notes/notes.md': prose });
    expect(after.diagnostics).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Heading regions                                                             */
/* -------------------------------------------------------------------------- */

describe('a heading that is a whole slug', () => {
  const documents = async (text: string): Promise<string[]> =>
    (await analyse({ 'docs/rules/naming-rules.md': text })).corpus.documents.map((d) => d.id).sort();

  it('is no region, however its status reads (D3)', async () => {
    const rules = ['# Rules', '', '## oauth2-login', '', '**Status:** active', '', '## sha256-pins', '', '**Status:** active', '', '## http2-push', '', '**Status:** active', ''].join('\n');
    expect(await documents(rules)).toEqual(['naming-rules']);
    expect((await analyse({ 'docs/rules/naming-rules.md': rules })).diagnostics).toEqual([]);
  });

  it('is a region where its id opens a heading that is no slug', async () => {
    const register = ['# Register', '', '## ADR-0007: x', '', '**Status:** accepted', '', '## RFC 12 cache', '', '**Status:** accepted', ''].join('\n');
    expect(await documents(register)).toEqual(['ADR-0007', 'RFC-12', 'naming-rules']);
  });

  it('is read by the one reader a title is', async () => {
    const { headingId } = await import('../src/identity.js');
    expect(['oauth2-login', ' oauth2-login ', 'ADR-0007: x', 'adr-0007', 'Node 22 is the floor', '', 'Rules'].map(headingId)).toEqual([
      null,
      null,
      'ADR-0007',
      null,
      'Node 22',
      null,
      null,
    ]);
    expect(headingId(null)).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Lookup                                                                     */
/* -------------------------------------------------------------------------- */

describe('ids that fold to one key', () => {
  const pairs: [string, string][] = [
    ['set-up-ci', 'setup-ci'],
    ['2026-11-11-a-bc', '2026-11-11-ab-c'],
  ];

  it('are each reached by a citation spelled as it is written (fx2, fx3; D4)', async () => {
    for (const [first, second] of pairs) {
      const { corpus } = await analyse({
        [`docs/records/${first}.md`]: '# First\n',
        [`docs/records/${second}.md`]: '# Second\n',
        'docs/notes/index-page.md': `# Index\n\nSee [[${first}]] and [[${second}]].\n`,
        'docs/notes/by-path.md': `# By path\n\nSee [the second](../records/${second}.md).\n`,
      });
      expect(corpus.edges.filter((edge) => edge.from === 'index-page').map((edge) => edge.to)).toEqual([first, second]);
      expect(corpus.edges.filter((edge) => edge.from === 'by-path').map((edge) => edge.to)).toEqual([second]);
    }
  });

  it('are each reached as written where a directory holds them, and cited as a path', async () => {
    const { analyseSources } = await import('../src/runner.js');
    const files = {
      'docs/auth/intro.md': '---\nid: Provider\n---\n\n# Intro\n',
      'docs/auth/setup.md': '---\nid: provider\n---\n\n# Setup\n',
      'docs/index-page.md': '# Index\n\nSee [the intro](auth/Provider) and [the setup](auth/provider).\n',
    };
    const { corpus } = analyseSources(
      Object.entries(files).map(([path, text]) => ({ path, text })),
      { idScope: 'directory' },
    );
    expect(corpus.edges.filter((edge) => edge.from === 'docs/index-page').map((edge) => edge.to)).toEqual(['docs/auth/Provider', 'docs/auth/provider']);
  });

  it('are ambiguous to a citation spelled as neither, which names both', async () => {
    for (const [first, second] of pairs) {
      const { diagnostics, corpus } = await analyse({
        [`docs/records/${first}.md`]: '# First\n',
        [`docs/records/${second}.md`]: '# Second\n',
        'docs/notes/index-page.md': `# Index\n\nSee [[${first.toUpperCase()}]].\n`,
      });
      expect(corpus.edges.filter((edge) => edge.from === 'index-page')).toEqual([]);
      expect(diagnostics.filter((d) => d.rule === 'ambiguous-reference').map((d) => [d.message, d.hint])).toEqual([
        [`"${first.toUpperCase()}" matches 2 documents`, `disambiguate it - candidates: ${first}, ${second}`],
      ]);
    }
  });

  it('are one finding, at the later id, naming the first (duplicate-id)', async () => {
    const { diagnostics } = await analyse({ 'docs/records/set-up-ci.md': '# Set up CI\n', 'docs/notes/setup-ci.md': '# Setup CI\n' });
    expect(diagnostics.map((d) => [d.rule, d.at.file, d.message, d.hint, d.nodes, d.target, d.related.map((r) => `${r.at.file} ${r.note}`)])).toEqual([
      [
        'duplicate-id',
        'docs/notes/setup-ci.md',
        '"setup-ci" differs from "set-up-ci" only in case or separators, so a citation spelled as neither matches both',
        'rename one of them, or declare an id for one that a citation can tell apart from the other',
        ['setup-ci', 'set-up-ci'],
        'set-up-ci',
        ['docs/records/set-up-ci.md "set-up-ci" folds to the same key'],
      ],
    ]);
  });

  it('relate each finding to the first id alone, so K ids give K - 1 places and not K squared', async () => {
    // `abcdefghijklm` and each spelling with one hyphen in it: 13 ids, one key.
    const word = 'abcdefghijklm';
    const ids = [word, ...Array.from({ length: word.length - 1 }, (_, i) => `${word.slice(0, i + 1)}-${word.slice(i + 1)}`)];
    const files = Object.fromEntries(ids.map((id) => [`docs/records/${id}.md`, '# X\n']));
    const found = (await analyse(files)).diagnostics.filter((d) => d.rule === 'duplicate-id');
    expect(found).toHaveLength(ids.length - 1);
    const first = found[0]!.target!;
    expect(found.flatMap((d) => d.related.map((r) => `${r.at.file} ${r.note}`))).toEqual(
      found.map(() => `docs/records/${first}.md "${first}" folds to the same key`),
    );
  });

  it('are the corpus\'s folded ids, and an id no other folds with is none', async () => {
    const { corpus } = await analyse({ 'docs/records/set-up-ci.md': '# A\n', 'docs/notes/setup-ci.md': '# B\n', 'docs/notes/use-postgres.md': '# C\n' });
    expect(corpus.foldedIds).toEqual([['set-up-ci', 'setup-ci']]);
    expect(corpus.slugNumbers).toEqual([]);
  });

  it('are reported in a history log too', async () => {
    const log = '<!-- @spec-history -->\n\n# Log\n';
    expect(await findings({ 'docs/records/set-up-ci.md': log, 'docs/notes/setup-ci.md': log }, 'duplicate-id')).toHaveLength(1);
    expect(await findings({ 'docs/a/notes.md': log, 'docs/b/notes.md': log }, 'duplicate-id')).toHaveLength(1);
  });

  it('are one finding an id after the first, where three fold to one key', async () => {
    const { diagnostics } = await analyse({
      'docs/a/set-up-ci.md': '# A\n',
      'docs/b/setup-ci.md': '# B\n',
      'docs/c/Setup_CI.md': '# C\n',
    });
    expect(diagnostics.filter((d) => d.rule === 'duplicate-id').map((d) => [d.nodes, d.related.length])).toEqual([
      [['setup-ci', 'set-up-ci'], 1],
      [['Setup_CI', 'set-up-ci'], 1],
    ]);
  });

  it('name a document by its id before another answers to the key as an alias', async () => {
    // `docs/adr/use-postgres.md` is ADR-0007, and answers to `use-postgres` by its name.
    const { diagnostics, corpus } = await analyse({
      'docs/notes/use-postgres.md': '# Postgres notes\n',
      'docs/adr/use-postgres.md': '# ADR-0007: Use Postgres\n',
      'docs/notes/index-page.md': '# Index\n\nSee [[Use-Postgres]].\n',
    });
    expect(diagnostics.filter((d) => d.rule === 'ambiguous-reference')).toEqual([]);
    expect(corpus.edges.filter((edge) => edge.from === 'index-page').map((edge) => edge.to)).toEqual(['use-postgres']);
  });

  it('do not include an id that folds to a key of its own, which a folded spelling still reaches', async () => {
    const { diagnostics, corpus } = await analyse({
      'docs/records/use-postgres.md': '# Postgres\n',
      'docs/records/use-sqlite.md': '# SQLite\n',
      'docs/notes/index-page.md': '# Index\n\nSee [[Use-Postgres]].\n',
    });
    expect(diagnostics).toEqual([]);
    expect(corpus.edges.filter((edge) => edge.from === 'index-page').map((edge) => edge.to)).toEqual(['use-postgres']);
  });
});

describe('a specification left out for its id (D5)', () => {
  it('is a finding at the file left out, beside the count', async () => {
    const { diagnostics, corpus } = await analyse({ 'a/notes.md': '# A\n', 'b/notes.md': '# B\n' });
    expect(diagnostics.map((d) => [d.rule, d.at.file, d.message, d.hint, d.nodes, d.target, d.related.map((r) => `${r.at.file} ${r.note}`)])).toEqual([
      [
        'duplicate-id',
        'b/notes.md',
        '"notes" is already the id of a/notes.md:1:1, so this file is left out of the graph: nothing in it is checked',
        'rename one of the two, or declare an id of its own for this file',
        ['notes'],
        'b/notes.md:1',
        ['a/notes.md the specification that keeps the id'],
      ],
    ]);
    // The notice the report counts stays.
    expect(corpus.problems.filter((p) => p.message.startsWith('duplicate document id')).map((p) => p.at.file)).toEqual(['b/notes.md']);
  });

  it('is a finding at a region left out, named as one', async () => {
    const register = ['# Register', '', '## REQ-1: First', '', '**Status:** accepted', '', '## REQ-1: Again', '', '**Status:** accepted', ''].join('\n');
    const { diagnostics, corpus } = await analyse({ 'docs/register.md': register });
    expect(diagnostics.map((d) => [d.rule, d.at.span.start.line, d.message, d.hint, d.target])).toEqual([
      [
        'duplicate-id',
        7,
        '"REQ-1" is already the id of docs/register.md:3:1, so this region is left out of the graph: nothing in it is checked',
        'rename one of the two, or declare an id of its own for this region',
        'docs/register.md:7',
      ],
    ]);
    // And the notice that names it where the rule is off says so too.
    expect(corpus.problems.filter((p) => p.leftOut === true).map((p) => `${p.at.span.start.line} ${p.message}`)).toEqual([
      '7 duplicate document id "REQ-1", already declared by docs/register.md, so this region is left out of the graph: nothing in it is checked',
    ]);
  });

  it('is left to duplicate-key in a register the configuration names, which says how to fix a row', async () => {
    const { createRegisterCheck } = await import('../src/registers.js');
    const { analyseSources } = await import('../src/runner.js');
    const review = ['# Review', '', '| Key | Problem | Status |', '| :--- | :--- | :--- |', '| `refund-limit` | First. | open |', '| `refund-limit` | Second. | open |', ''].join('\n');
    const rules = (configured: boolean): string[] =>
      analyseSources([{ path: 'review.md', text: review }], configured ? { registers: createRegisterCheck({ files: ['review.md'], statuses: { open: {} } }) } : {})
        .diagnostics.map((d) => d.rule)
        .filter((rule) => rule.startsWith('duplicate-'));
    expect(rules(true)).toEqual(['duplicate-key']);
    expect(rules(false)).toEqual(['duplicate-id']);
  });
});

describe('--strict', () => {
  const WRITTEN: Record<string, Record<string, string>> = {
    'slug-read-as-number': { 'docs/rules/oauth2-login.md': '# Login\n' },
    'duplicate-id (a file)': { 'docs/a/notes.md': '# A\n', 'docs/b/notes.md': '# B\n' },
    'duplicate-id (a region)': { 'docs/register.md': '# Register\n\n## REQ-1: A\n\n**Status:** accepted\n\n## REQ-1: B\n\n**Status:** accepted\n' },
    'duplicate-id (a folded pair)': { 'docs/a/set-up-ci.md': '# A\n', 'docs/b/setup-ci.md': '# B\n' },
  };

  it('fails a run on each new finding that passes without it', async () => {
    const { mkdir, rm, writeFile } = await import('node:fs/promises');
    const { EXIT_FAILED, EXIT_OK, main } = await import('../src/cli.js');
    const root = `tests/fixtures/.tmp/record-names-${process.pid}`;
    const exits: string[] = [];
    try {
      for (const [name, files] of Object.entries(WRITTEN)) {
        await rm(root, { recursive: true, force: true });
        for (const [path, text] of Object.entries(files)) {
          await mkdir(`${root}/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true });
          await writeFile(`${root}/${path}`, text);
        }
        const run = async (...extra: string[]): Promise<number> =>
          main({ argv: ['check', 'docs/**/*.md', '--root', root, '--no-config', ...extra], cwd: process.cwd(), stdout: () => {}, stderr: () => {}, env: { NO_COLOR: '1' }, isTTY: false });
        exits.push(`${name}: ${await run()} ${await run('--strict')}`);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    expect(exits).toEqual(Object.keys(WRITTEN).map((name) => `${name}: ${EXIT_OK} ${EXIT_FAILED}`));
  });
});

/* -------------------------------------------------------------------------- */
/* The supersession tail                                                       */
/* -------------------------------------------------------------------------- */

describe('a successor a status names', () => {
  const successors = async (status: string, files: Record<string, string> = {}) => {
    const { corpus, diagnostics } = await analyse({ 'docs/records/2026-11-11-old.md': `# Old\n\n**Status:** ${status}\n`, ...files });
    return {
      edges: corpus.edges.filter((edge) => edge.kind === 'supersedes').map((edge) => `${edge.from} -> ${edge.to}`),
      broken: diagnostics.filter((d) => d.rule === 'broken-reference').map((d) => d.message),
    };
  };

  it('is a record named whole, `-and-` and all (fx4; D7)', async () => {
    expect(await successors('Superseded by 2026-12-01-cache-and-queue', { 'docs/records/2026-12-01-cache-and-queue.md': '# New\n' })).toEqual({
      edges: ['2026-12-01-cache-and-queue -> 2026-11-11-old'],
      broken: [],
    });
  });

  it('is a broken reference where a record it names is not there, and prose where no record is named', async () => {
    expect(await successors('Superseded by 2026-12-01-cache-and-queue')).toEqual({
      edges: [],
      broken: ['"2026-12-01-cache-and-queue" does not resolve to any document'],
    });
    expect(await successors('Superseded by use-postgres')).toEqual({ edges: [], broken: ['"use-postgres" does not resolve to any document'] });
    // Not a record's name: read as prose is, and silent where it names nothing.
    expect(await successors('Superseded by the new design')).toEqual({ edges: [], broken: [] });
    expect(await successors('Superseded by Postgres')).toEqual({ edges: [], broken: [] });
  });

  it('is each of a list, split at a standalone and, at a comma, and unwrapped from _', async () => {
    const files = { 'docs/records/x-y.md': '# X\n', 'docs/records/y-z.md': '# Y\n' };
    const both = { edges: ['x-y -> 2026-11-11-old', 'y-z -> 2026-11-11-old'], broken: [] };
    expect(await successors('Superseded by x-y and y-z', files)).toEqual(both);
    expect(await successors('Superseded by x-y, y-z', files)).toEqual(both);
    expect(await successors('Superseded by _x-y_ and *y-z*', files)).toEqual(both);
  });

  it('is a link\'s destination where that is a record or a rule\'s heading, and an external link\'s label', async () => {
    const files = {
      'docs/records/2026-12-01-new.md': '# New\n',
      'docs/rules/naming-rules.md': '# Naming\n\n## oauth2-login\n\nThe rule.\n',
      'docs/records/x-y.md': '# X\n',
    };
    expect(await successors('Superseded by [the new record](2026-12-01-new.md)', files)).toEqual({ edges: ['2026-12-01-new -> 2026-11-11-old'], broken: [] });
    expect(await successors('Superseded by [the rule](../rules/naming-rules.md#oauth2-login)', files)).toEqual({ edges: ['naming-rules -> 2026-11-11-old'], broken: [] });
    expect(await successors('Superseded by [x-y](https://example.com/rules)', files)).toEqual({ edges: ['x-y -> 2026-11-11-old'], broken: [] });
  });
});

/* -------------------------------------------------------------------------- */
/* spec-core's conformance vector                                             */
/* -------------------------------------------------------------------------- */

type Disagreement = { readonly table: string; readonly key: string; readonly aspect: string };

/** The exceptions the vector lists for graph in these tables, as the key a disagreement is matched by. */
const listed = (tables: readonly string[]): Disagreement[] =>
  RECORD_VECTOR.exception.filter((e) => e.tool === 'spec-graph' && tables.includes(e.table)).map(({ table, key, aspect }) => ({ table, key, aspect }));

/**
 * Each disagreement once, in one order, so that neither the order graph
 * meets them in nor the order the vector lists them in is a contract.
 */
const sorted = (found: readonly Disagreement[]): Disagreement[] =>
  [...new Map(found.map((d) => [JSON.stringify(d), d])).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, d]) => d);

/** A file as the vector describes it: its stem declared as its `id` where it should be, and its title where it has one. */
function textOf(row: VectorStem, declared: boolean, titled: boolean): string {
  const stem = stemOf(row.path);
  const head = !declared ? '' : row.declaredBy === 'front matter' ? `---\nid: ${stem}\n---\n\n` : `<!-- @spec-node id="${stem}" -->\n\n`;
  return `${head}# ${titled ? row.title! : 'A record'}\n`;
}

describe("spec-core's conformance vector", () => {
  it('names and numbers each file as spec-core does, apart from the exceptions it lists', async () => {
    const disagree: Disagreement[] = [];
    for (const row of RECORD_VECTOR.stem) {
      const stem = stemOf(row.path);
      for (const titled of row.title === undefined ? [false] : [false, true]) {
        for (const column of ['named', 'declared'] as const) {
          const { identity } = await extracted(row.path, textOf(row, column === 'declared', titled));
          const name = row[column];
          let agrees: boolean;
          if (name !== null) {
            // A name is the id, and no number.
            agrees = identity.id === name && identity.number === null;
          } else if (row.number !== null) {
            // A number stands, as the directory's family or the prefix spells it.
            const family = row.number.prefix?.toUpperCase() ?? frozen.familyFromPath(row.path);
            agrees = identity.number === Number.parseInt(row.number.digits, 10) && identity.id === (family === null ? stem : `${family}-${row.number.digits}`);
          } else {
            // Neither: graph's id is the stem or the declaration as written,
            // an id and no record's name, and nothing to compare. What can
            // differ is a number read from the stem, and that is the named
            // column's.
            agrees = column === 'declared' || identity.number === null;
          }
          // The untitled named run has no aspect in the vector: graph's own label, never excused.
          if (!agrees) disagree.push({ table: 'stem', key: row.path, aspect: titled ? 'title' : column === 'declared' ? 'declared-id' : 'named-id' });
          // `slug-read-as-number` reads core's `slugNumber`: with the row's
          // title, the title's or the stem's, and without it the stem's alone.
          // The stem declared takes it back wherever it is present.
          const read = row.slugNumber;
          const expected = column === 'declared' || read === undefined || (!titled && read.from !== 'stem') ? null : { from: read.from, id: `${read.prefix.toUpperCase()}-${read.digits}` };
          const actual = identity.slugNumber === null ? null : { from: identity.slugNumber.from, id: identity.id };
          if (JSON.stringify(actual) !== JSON.stringify(expected)) disagree.push({ table: 'stem', key: row.path, aspect: 'slug-number' });
        }
      }
    }
    const { headingId } = await import('../src/identity.js');
    for (const row of RECORD_VECTOR.heading) {
      // A heading that is a whole slug opens with no number; any other is read as 0.29.0 read it.
      const before = /^\s*([A-Za-z]{1,15}[\s._-]?\d{1,6})\b/.exec(row.text)?.[1] ?? null;
      if (headingId(row.text) !== (row.slug ? null : before)) disagree.push({ table: 'heading', key: row.text, aspect: 'title' });
    }
    const excused = sorted(listed(['stem', 'heading']));
    expect(sorted(disagree)).toEqual(excused);
    // The exception is met, not only listed.
    expect(excused.length).toBeGreaterThan(0);
  });

  it('runs a heading the vector holds through the regions as through a title', async () => {
    for (const row of RECORD_VECTOR.heading.filter((h) => h.slug)) {
      const { corpus } = await analyse({ 'docs/rules/naming-rules.md': `# Rules\n\n## ${row.text}\n\n**Status:** active\n` });
      expect([row.text, corpus.documents.map((d) => d.id)]).toEqual([row.text, ['naming-rules']]);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* P3: numbered exactly where 0.29.0 read a number                            */
/* -------------------------------------------------------------------------- */

/** mulberry32: small, seeded, the same on every host. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rand: () => number, items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;

/** Stems near the readings' edges, as spec-core's P3 generates them. */
function generateStem(rand: () => number): string {
  const pieces = ['adr', 'ADR', 'rfc', 'Kep', 'oauth', 'node', 'phase', 'sprint', 'v', 'V', 'part', 'x', 'use', 'postgres', 'a_b', 'abcdefghijklmnop'];
  const numbers = ['0', '7', '0007', '22', '2119', '123456', '1234567', '2026', '20200925'];
  const separators = ['-', '-', '_', '.', ' ', '', '#', '--'];
  const dates = ['2026-12-13', '2026-02-29', '2024-02-29', '2026-13-01', '0999-01-01'];
  let out = rand() < 0.15 ? pick(rand, dates) : '';
  const count = 1 + Math.floor(rand() * 4);
  for (let i = 0; i < count; i += 1) {
    if (out !== '' || rand() < 0.3) out += pick(rand, separators);
    out += rand() < 0.5 ? pick(rand, pieces) : pick(rand, numbers);
  }
  if (rand() < 0.1) out = ` ${out}`;
  if (rand() < 0.1) out += pick(rand, ['x', ' ', '-']);
  return out;
}

/** The stems of graph's own fixtures, read from disk where the tests keep them. */
function fixtureStems(directory = 'tests/fixtures'): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.tmp')) return [];
    if (entry.isDirectory()) return fixtureStems(`${directory}/${entry.name}`);
    return entry.name.endsWith('.md') ? [stemOf(entry.name)] : [];
  });
}

describe('P3: a name is numbered exactly where 0.29.0 read a number from it', () => {
  /** Why `identify` reads a stem otherwise than 0.29.0 did, or null. A name a date opens is the change itself. */
  const differs = async (stem: string): Promise<string | null> => {
    if (/^[1-9]\d{3}-\d{2}-\d{2}(?!\d)/.test(stem)) return null;
    const identity = await identify(file(`docs/notes/${stem}.md`));
    const before = frozen.stemCandidate(stem);
    const now = identity.number === null ? null : { id: identity.id, number: identity.number };
    const then = before === null ? null : { id: before.family === null ? stem : `${before.family}-${before.digits}`, number: Number.parseInt(before.digits, 10) };
    return JSON.stringify(now) === JSON.stringify(then) ? null : `${JSON.stringify(stem)}: ${JSON.stringify(now)} against ${JSON.stringify(then)}`;
  };

  it('on generated stems', async () => {
    const rand = random(31);
    const found: string[] = [];
    let numbered = 0;
    for (let i = 0; i < 4_000; i += 1) {
      const stem = generateStem(rand);
      const why = await differs(stem);
      if (why !== null) found.push(why);
      if (frozen.stemCandidate(stem) !== null) numbered += 1;
    }
    expect(found).toEqual([]);
    expect(numbered).toBeGreaterThan(400);
  });

  it("on the vector's stems and graph's fixtures", async () => {
    const stems = [...RECORD_VECTOR.stem.map((row) => stemOf(row.path)), ...fixtureStems()];
    expect(stems.length).toBeGreaterThan(60);
    const found: string[] = [];
    for (const stem of stems) {
      const why = await differs(stem);
      if (why !== null) found.push(why);
    }
    expect(found).toEqual([]);
  });

  it('and a name a date opens, which 0.29.0 read as a number, is none now', async () => {
    expect(frozen.stemCandidate('2026-11-11-vendor-the-checks')).toEqual({ family: null, digits: '2026' });
    expect((await identify(file('docs/decisions/2026-11-11-vendor-the-checks.md'))).number).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Positions against non-positions                                            */
/* -------------------------------------------------------------------------- */

const WORDS = ['cache', 'queue', 'login', 'pins', 'floor', 'push', 'notes', 'grammar', 'record', 'names', 'vendor', 'checks', 'split', 'write', 'path', 'and'];

/** A record's name: dated, or a slug of words, either of which may hold `-and-`. */
function generateName(rand: () => number): string {
  const words = Array.from({ length: 2 + Math.floor(rand() * 3) }, () => pick(rand, WORDS));
  if (words[0] === 'and') words[0] = 'cache';
  const day = 1 + Math.floor(rand() * 28);
  const month = 1 + Math.floor(rand() * 12);
  const dated = rand() < 0.5 ? `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}-` : '';
  return `${dated}${words.join('-')}`;
}

/** Where graph reads a citation, each writing the names placed there. */
type Piece = { readonly front?: string; readonly status?: string; readonly body?: string };

const POSITIONS: Record<string, (names: readonly string[]) => Piece> = {
  'link destination': (names) => ({ body: names.map((name) => `See [the record](../records/${name}.md).`).join('\n\n') }),
  'wiki target': (names) => ({ body: names.map((name) => `See [[${name}]].`).join('\n\n') }),
  'relation value': (names) => ({ front: `depends-on:\n${names.map((name) => `  - ${name}`).join('\n')}` }),
  'supersession tail': (names) => ({ status: `Superseded by ${names.join(', ')}` }),
  'directive attribute': (names) => ({ body: names.map((name) => `<!-- @spec-edge kind="depends-on" to="${name}" -->`).join('\n\n') }),
};

/** Where graph reads none. */
const NON_POSITIONS: Record<string, (names: readonly string[]) => Piece> = {
  'bare prose': (names) => ({ body: names.map((name) => `The ${name} was weighed.`).join('\n\n') }),
  'code span': (names) => ({ body: names.map((name) => `Run \`${name}\` first.`).join('\n\n') }),
  fence: (names) => ({ body: ['```text', ...names, '```'].join('\n') }),
  'HTML comment': (names) => ({ body: names.map((name) => `<!-- ${name} -->`).join('\n\n') }),
  URL: (names) => ({ body: names.map((name) => `Read https://example.com/${name} later.`).join('\n\n') }),
  'heading text': (names) => ({ body: names.map((name) => `## ${name}`).join('\n\n') }),
  'link label': (names) => ({ body: names.map((name) => `Read [${name}](https://example.com/page).`).join('\n\n') }),
  'front-matter key that is no relation': (names) => ({ front: `title: ${names.join(' ')}` }),
  'table cell that is no key': (names) => ({ body: ['| Column | Other |', '| --- | --- |', ...names.map((name) => `| a | ${name} |`)].join('\n') }),
};

describe('a record name is a citation in each position graph reads, and in no other place', () => {
  it('on generated names, apart from the prose reading the vector lists', async () => {
    // A slug whose leading token is numbered starts its family where no `id:`
    // takes it back, and the prose reader then reads it as that number (T3).
    const unescaped = ['oauth2-login', 'http2-push'];
    const escaped = ['node-22-floor', 'wasmtime-50'];
    for (const seed of [7, 31, 2026]) {
      const rand = random(seed);
      const names = new Set<string>();
      while (names.size < 40) names.add(generateName(rand));
      const pool = [...names];
      const placed = new Map<string, string[]>();
      const place = (where: string, name: string): void => {
        placed.set(where, [...(placed.get(where) ?? []), name]);
      };
      // Every place gets a name, and the T3 class one in bare prose.
      const everywhere = [...Object.keys(POSITIONS), ...Object.keys(NON_POSITIONS)];
      everywhere.forEach((where, i) => place(where, pool[i]!));
      for (const name of pool.slice(everywhere.length)) place(pick(rand, everywhere), name);
      place('bare prose', unescaped[seed % 2]!);
      place('wiki target', unescaped[(seed + 1) % 2]!);
      place('bare prose', escaped[seed % 2]!);
      place('link destination', escaped[(seed + 1) % 2]!);
      // Some placed names have no file: a citation of one is still found, as a broken reference.
      const missing = new Set(pool.filter((_, i) => i % 7 === 3));

      const front: string[] = [];
      let status = '';
      const body: string[] = [];
      for (const [where, written] of placed) {
        const piece = (POSITIONS[where] ?? NON_POSITIONS[where])!(written);
        if (piece.front !== undefined) front.push(piece.front);
        if (piece.status !== undefined) status = piece.status;
        if (piece.body !== undefined) body.push(piece.body);
      }
      const citing = ['---', ...front, '---', '', '# Citing note', '', `**Status:** ${status}`, '', ...body, ''].join('\n');
      const files: Record<string, string> = { 'docs/notes/citing-note.md': citing };
      for (const name of [...pool, ...unescaped, ...escaped].filter((name) => !missing.has(name))) {
        files[`docs/records/${name}.md`] = escaped.includes(name) ? `---\nid: ${name}\n---\n\n# A record\n` : '# A record\n';
      }

      const { corpus } = await analyse(files);
      const pathOf = (id: string): string => corpus.nodes.get(id)!.at.file;
      const found = new Map<string, string>();
      for (const edge of corpus.edges) {
        if (edge.origin === 'structural' || (edge.from !== 'citing-note' && edge.to !== 'citing-note')) continue;
        found.set(stemOf(pathOf(edge.from === 'citing-note' ? edge.to : edge.from)), edge.origin);
      }
      // A citation of no document, as written: a name, or a path to its file.
      for (const ref of corpus.dangling.filter((d) => d.from === 'citing-note')) found.set(ref.target.slice(ref.target.lastIndexOf('/') + 1).replace(/\.md$/, ''), ref.origin);

      const inPositions = new Set(Object.keys(POSITIONS).flatMap((where) => placed.get(where) ?? []));
      const disagree: Disagreement[] = [];
      const unexcused: string[] = [];
      for (const name of new Set([...inPositions, ...found.keys()])) {
        if (inPositions.has(name) === found.has(name)) continue;
        // The prose reader, on a slug it reads a number from: the class the
        // vector lists. Where the family exists the number lands on whichever
        // document it names; where an `id:` took it back, a name that is its
        // number alone, `wasmtime-50`, still reaches its record by its alias.
        if (found.get(name) === 'text' && readStem(name).kind === 'numbered') disagree.push({ table: 'class', key: 'prose-slug-read-as-number', aspect: 'prose' });
        else unexcused.push(`${seed} ${name}: ${inPositions.has(name) ? 'placed in a position and not found' : `found by ${found.get(name)} outside every position`}`);
      }
      expect(unexcused).toEqual([]);
      expect(sorted(disagree)).toEqual(sorted(listed(['class'])));
    }
  });
});
