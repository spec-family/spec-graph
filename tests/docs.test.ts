import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';

import { HELP } from '../src/cli.js';
import { scanMarkdown } from '../src/markdown.js';
import { DEFAULT_SEVERITIES, RULE_DECISIONS, RULE_IDS } from '../src/rules.js';
import { attributesOf, SELECTOR_KEYS } from '../src/select.js';
import { DISPOSITIONS, EDGE_KINDS, OPENNESS_OF, type Disposition, type DocumentNode, type ItemNode } from '../src/types.js';
import { githubSlug } from '../src/vendor/spec-core/markdown/index.js';
import { isSlug, parseRecordName } from '../src/vendor/spec-core/records/index.js';

/**
 * The documentation is held to the same standard as the graph.
 *
 * A tool whose whole premise is that prose drifts away from the thing it
 * describes has no business shipping a README, or a reference, that has
 * drifted away from its own code. These tests are the vertical check spec-graph cannot perform on
 * itself: they compare what the documents claim against what the code exports.
 */

const README = readFileSync('README.md', 'utf8');

/** A page of the reference, which the package ships beside the README. */
const reference = (page: string): string => readFileSync(`docs/reference/${page}`, 'utf8');

/** Every page of the reference. */
const REFERENCE = readdirSync('docs/reference')
  .filter((name) => name.endsWith('.md'))
  .map((name) => `docs/reference/${name}`)
  .sort();

describe('the source tree', () => {
  function* walk(directory: string): Generator<string> {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      // Anything named `.tmp` is what other tests write and delete while this
      // one runs - in this process, or in a mutation worker beside it - so it
      // can be gone before it is read. None of it is committed, and committed
      // files are what these checks are about.
      if (entry.name.startsWith('.tmp')) continue;
      if (entry.isDirectory()) yield* walk(path);
      else if (/\.(ts|js|mjs|json|md)$/.test(entry.name)) yield path;
    }
  }

  const files = [
    ...walk('src'),
    ...walk('tests'),
    ...walk('bin'),
    ...walk('scripts'),
    'stryker.config.mjs',
    'mutation-baseline.json',
    'README.md',
    ...walk('docs/reference'),
    'CONTRIBUTING.md',
    'SECURITY.md',
  ];

  it('contains no NUL bytes', () => {
    // A stray NUL makes a file "binary" to grep, diff and review tooling, and
    // hides in plain sight because editors render it as nothing at all. This
    // has happened twice, so it is now an invariant rather than a habit.
    // Spelled without an escape sequence, because an escape is exactly the
    // kind of thing that gets mangled on its way into a file.
    const NUL = String.fromCharCode(0);
    const offenders = files.filter((file) => readFileSync(file, 'utf8').includes(NUL));
    expect(offenders).toEqual([]);
  });

  it('contains no other control characters, in the prose as well as the code', () => {
    // A backspace reached the 0.5.0 changelog where a shell had collapsed the
    // escape for a word boundary, and it shipped: an empty code span, in the
    // repository and in the published package. The check above looks for one
    // character, and never at the changelog or the ADRs.
    const prose = [...walk('docs'), 'CHANGELOG.md', 'AGENTS.md', 'CLAUDE.md'];
    const control = (code: number): boolean => (code < 32 && code !== 9 && code !== 10) || code === 127;
    const offenders = [...files, ...prose].filter((file) => {
      const text = readFileSync(file, 'utf8');
      for (let i = 0; i < text.length; i += 1) if (control(text.charCodeAt(i))) return true;
      return false;
    });
    expect(offenders).toEqual([]);
  });

  it('keeps I/O at the edges, as AGENTS.md claims', () => {
    // The claim is load-bearing: it is why `analyseSources()` can be a
    // first-class entry point and why the tests can build pathological corpora
    // in memory. A governance document that misstates it is the drift this
    // project exists to catch, so the statement is checked rather than trusted.
    const EDGES = ['src/glob.ts', 'src/runner.ts', 'src/config.ts', 'src/cli.ts'];
    // Static and dynamic forms both count: `cli.ts` reaches for its own version
    // through `await import('node:fs/promises')`.
    const imports = /(?:from|import\()\s*'(?:node:)?fs(?:\/promises)?'/;
    const touchesDisk = [...walk('src')].filter((file) => imports.test(readFileSync(file, 'utf8')));
    expect(touchesDisk.sort()).toEqual(EDGES.sort());
    for (const edge of EDGES) expect(readFileSync('AGENTS.md', 'utf8')).toContain(edge.replace('src/', ''));
  });

  it('is committed with LF line endings', () => {
    // bin/spec-graph.js starts with a shebang: a CRLF there makes Linux look
    // for an interpreter named "node\r".
    const offenders = files.filter((file) => readFileSync(file, 'utf8').includes('\r\n'));
    expect(offenders).toEqual([]);
  });
});

describe('the documents the package ships', () => {
  const REPOSITORY = 'https://github.com/spec-family/spec-graph/blob/main/';
  const { files } = JSON.parse(readFileSync('package.json', 'utf8')) as { files: string[] };
  // npm reads an entry with no slash in it as a name at any depth, so a bare
  // `README.md` packed spec-core's vendored README beside the licence it is
  // told to ship. `/README.md` is the root's alone.
  const entries = files.map((entry) => entry.replace(/^\//, ''));
  const ships = (path: string): boolean => entries.some((entry) => path === entry || path.startsWith(`${entry}/`));
  const documents = ['README.md', 'CHANGELOG.md', ...REFERENCE];
  // Read as a renderer reads them: a link written out in a code span, as the
  // changelog does to show one, is text there and never followed.
  const linksOf = (document: string) => scanMarkdown(readFileSync(document, 'utf8')).links;

  it('are every Markdown file package.json names', () => {
    expect(entries.filter((entry) => entry.endsWith('.md')).filter((entry) => !documents.includes(entry))).toEqual([]);
    expect(files).toContain('/README.md');
    expect(ships('src/vendor/spec-core/README.md')).toBe(false);
  });

  it('include the reference, every page of it linked from its index and from the README', () => {
    // The reference left the README to ship beside it (round 27, D11), so a
    // page nothing links is a page no reader of the package finds.
    expect(files).toContain('docs/reference');
    expect(REFERENCE.length).toBeGreaterThan(10);
    expect(REFERENCE.filter((page) => !ships(page))).toEqual([]);
    const reached = (document: string): string[] =>
      linksOf(document).map(({ target }) => posix.join(posix.dirname(document), target.split('#')[0] as string));
    const pages = REFERENCE.filter((page) => page !== 'docs/reference/README.md');
    expect(pages.filter((page) => !reached('docs/reference/README.md').includes(page))).toEqual([]);
    expect([...pages, 'docs/reference/README.md'].filter((page) => !reached('README.md').includes(page))).toEqual([]);
  });

  it('link only to files it ships, or by absolute URL, so that a link works in node_modules and on npmjs.com', () => {
    const dead: string[] = [];
    for (const document of documents) {
      for (const { target, line } of linksOf(document)) {
        if (/^(?:[a-z][a-z+.-]*:|#)/i.test(target)) continue;
        const path = posix.join(posix.dirname(document), target.split('#')[0] as string);
        if (!ships(path) || !existsSync(path)) dead.push(`${document}:${line}: ${target}`);
      }
    }
    expect(dead).toEqual([]);
  });

  it('link into this repository only at files it holds', () => {
    // The selfcheck read the README's links to the ADRs while they were
    // relative, and a renamed ADR broke it. It follows no URL, so this does.
    const missing: string[] = [];
    let checked = 0;
    for (const document of documents) {
      for (const { target, line } of linksOf(document)) {
        if (!target.startsWith(REPOSITORY)) continue;
        checked += 1;
        if (!existsSync(decodeURIComponent(target.slice(REPOSITORY.length).split('#')[0] as string))) {
          missing.push(`${document}:${line}: ${target}`);
        }
      }
    }
    expect(missing).toEqual([]);
    expect(checked).toBeGreaterThan(0);
  });
});

describe.each(['README.md', 'docs/reference/rules.md'])('the rule table of %s', (document) => {
  const rows = [...readFileSync(document, 'utf8').matchAll(/^\|\s*`([a-z-]+)`\s*\|\s*(error|warn|info)\s*\|/gm)].map((row) => ({
    id: row[1] as string,
    severity: row[2] as string,
  }));

  it('documents every rule', () => {
    expect(rows.map((row) => row.id).sort()).toEqual([...RULE_IDS].sort());
  });

  it('documents each default severity correctly', () => {
    for (const row of rows) {
      expect(row.severity, row.id).toBe(DEFAULT_SEVERITIES[row.id as keyof typeof DEFAULT_SEVERITIES]);
    }
  });

  it('documents no rule that does not exist', () => {
    for (const row of rows) expect(RULE_IDS, row.id).toContain(row.id);
  });
});

/**
 * Why a rule's decision is not where a reader can open it, or null. A
 * decision may name a heading, `docs/rules/x.md#rule-slug`, and the heading
 * has to be there: GitHub opens the file at the top otherwise, and the reader
 * concludes the reasoning is lost.
 */
function decisionMissing(decision: string): string | null {
  const hash = decision.indexOf('#');
  const path = hash === -1 ? decision : decision.slice(0, hash);
  if (!existsSync(path)) return `${path} does not exist`;
  if (hash === -1) return null;
  const anchor = decision.slice(hash + 1);
  return scanMarkdown(readFileSync(path, 'utf8')).headings.some((heading) => githubSlug(heading.text) === anchor) ? null : `${path} has no heading #${anchor}`;
}

/**
 * Whether a decision has a shape this corpus checks: a numbered ADR, a dated
 * or named record, or a rule's heading in `docs/rules/`, each a name
 * spec-core's `records` reads (docs/records/2026-12-13-a-slug-name-is-no-number.md).
 */
function isDecisionPath(decision: string): boolean {
  const record = /^docs\/records\/([^/#]+)\.md$/.exec(decision);
  const rule = /^docs\/rules\/([^/#]+)\.md#(.+)$/.exec(decision);
  return (
    /^docs\/adr\/\d{4}-[a-z-]+\.md$/.test(decision) ||
    (record !== null && parseRecordName(record[1]!) !== null) ||
    (rule !== null && isSlug(rule[1]!) && isSlug(rule[2]!))
  );
}

describe('the decision of a rule', () => {
  it('may name a heading of its file, which has to be there', () => {
    expect(decisionMissing('docs/adr/0004-reference-resolution.md')).toBeNull();
    expect(decisionMissing('docs/adr/0004-reference-resolution.md#decision')).toBeNull();
    expect(decisionMissing('docs/adr/0004-reference-resolution.md#open-questions')).toBeNull();
    expect(decisionMissing('docs/adr/0004-reference-resolution.md#no-such-heading')).toBe('docs/adr/0004-reference-resolution.md has no heading #no-such-heading');
    // GitHub's anchor, in its case: `#Decision` opens nothing.
    expect(decisionMissing('docs/adr/0004-reference-resolution.md#Decision')).not.toBeNull();
    expect(decisionMissing('docs/rules/no-such-file.md#x-y')).toBe('docs/rules/no-such-file.md does not exist');
  });

  it('is an ADR, a record or a rule\'s heading, each by a name spec-core reads', () => {
    for (const shape of [
      'docs/adr/0004-reference-resolution.md',
      'docs/records/2026-12-13-a-slug-name-is-no-number.md',
      'docs/records/use-postgres.md',
      'docs/rules/naming-rules.md#oauth2-login',
    ]) {
      expect(isDecisionPath(shape), shape).toBe(true);
    }
    for (const shape of [
      'docs/adr/4-reference-resolution.md',
      'docs/adr/0004-reference-resolution.md#decision',
      'docs/records/2026-02-30-misdated.md',
      'docs/records/Use_Postgres.md',
      'docs/records/postgres.md',
      'docs/records/use-postgres.md#why',
      'docs/rules/naming-rules.md',
      'docs/rules/naming-rules.md#Oauth2-Login',
      'docs/rules/Naming.md#oauth2-login',
      'docs/rules/a/naming-rules.md#oauth2-login',
      'docs/decisions/use-postgres.md',
    ]) {
      expect(isDecisionPath(shape), shape).toBe(false);
    }
  });
});

describe('the ADR behind each rule', () => {
  it('is the one the rules reference links beside the rule', () => {
    // The reference's table gives each rule its decision, as `rules --explain`
    // does, so the two are one list.
    const rows = [...reference('rules.md').matchAll(/^\| `([a-z-]+)` \|.* \[ADR-(\d{4})\]\(([^)]+)\) \|$/gm)];
    expect(rows.map((row) => row[1]).sort()).toEqual([...RULE_IDS].sort());
    for (const [, id, number, link] of rows) {
      const decision = RULE_DECISIONS[id as (typeof RULE_IDS)[number]];
      expect([number, link], id).toEqual([decision.slice('docs/adr/'.length, 'docs/adr/'.length + 4), `https://github.com/spec-family/spec-graph/blob/main/${decision}`]);
    }
  });

  it('names a document that exists', () => {
    // `rules --explain` prints these, and a pointer into nothing is worse than
    // no pointer: the reader goes looking and concludes the reasoning is lost.
    const missing = RULE_IDS.flatMap((id) => decisionMissing(RULE_DECISIONS[id]) ?? []);
    expect(missing).toEqual([]);
  });

  it('names a document this corpus checks', () => {
    // Which is what keeps the pointer honest. Every path here is an ADR, a
    // record or a rule's heading, and `npm run selfcheck` reads every one of
    // them - so a renamed file breaks the link in the same run that breaks the
    // reference.
    for (const id of RULE_IDS) expect(isDecisionPath(RULE_DECISIONS[id]), RULE_DECISIONS[id]).toBe(true);
  });
});

describe('the disposition table of the obligations reference', () => {
  const rows = [...reference('obligations.md').matchAll(/^\|\s*`([a-z-]+)`\s*\|\s*(open|partial|closed)\s*\|/gm)].map((row) => ({
    disposition: row[1] as Disposition,
    openness: row[2] as string,
  }));

  it('lists every disposition', () => {
    expect(rows.map((row) => row.disposition).sort()).toEqual(Object.keys(OPENNESS_OF).sort());
  });

  it('lists them as the package names them, in its order', () => {
    // `DISPOSITIONS` is the list a program that imports the package reads,
    // and nothing under src/ reads it: this table is what it is held to.
    expect(rows.map((row) => row.disposition)).toEqual([...DISPOSITIONS]);
    expect(DISPOSITIONS).toHaveLength(7);
  });

  it('states the right openness for each', () => {
    for (const row of rows) expect(row.openness, row.disposition).toBe(OPENNESS_OF[row.disposition]);
  });
});

describe('the documented selector vocabulary', () => {
  /** Every attribute key the engine answers to, checked against both nodes. */
  // The engine's own list, so the three assertions below cannot be satisfied
  // by a copy of it that has quietly fallen behind.
  const SUPPORTED = SELECTOR_KEYS;

  const documentNode: DocumentNode = {
    id: 'ADR-0001',
    kind: 'document',
    title: 'T',
    at: { file: 'a.md', span: { start: { offset: 0, line: 1, column: 1 }, end: { offset: 0, line: 1, column: 1 } } },
    path: 'a.md',
    aliases: ['adr0001'],
    phase: 'active',
    history: false,
    rawStatus: 'accepted',
    statusAt: null,
    frontMatter: { owner: 'platform' },
  };

  const itemNode: ItemNode = {
    id: 'ADR-0001#q.1',
    kind: 'item',
    declared: false,
    title: 'Q',
    at: { file: 'a.md', span: { start: { offset: 0, line: 5, column: 1 }, end: { offset: 0, line: 5, column: 1 } } },
    document: 'ADR-0001',
    section: ['Open Questions'],
    text: 'Q',
    body: 'Q',
    disposition: 'unresolved',
    openness: 'open',
    evidence: {
      source: 'checkbox',
      disposition: 'unresolved',
      raw: '[ ]',
      at: { file: 'a.md', span: { start: { offset: 0, line: 5, column: 1 }, end: { offset: 0, line: 5, column: 1 } } },
    },
    conflicts: [],
    label: 'Specified',
  };

  it('is listed in the CLI help', () => {
    for (const key of SUPPORTED) expect(HELP, key).toContain(key);
    expect(HELP).toContain('fm.<front-matter-key>');
  });

  it('is listed in the query language reference', () => {
    const listed = reference('query-language.md');
    for (const key of SUPPORTED) expect(listed, key).toContain(key);
  });

  it('is answered by the engine on one node kind or the other', () => {
    for (const key of SUPPORTED) {
      const answered =
        attributesOf(documentNode, key).length > 0 || attributesOf(itemNode, key).length > 0;
      expect(answered, `no node answers to "${key}"`).toBe(true);
    }
  });

  it('answers front-matter keys', () => {
    expect(attributesOf(documentNode, 'fm.owner')).toEqual(['platform']);
  });

  it('is published without duplicates and in one order', () => {
    // `SELECTOR_KEYS` is published so a message template can be strict about an
    // attribute nobody answers to (ADR-0016), and it is printed in the problem
    // that rejects one. Sorted and unique is what makes that message readable
    // and what keeps two runs producing the same bytes.
    expect([...new Set(SELECTOR_KEYS)]).toEqual([...SELECTOR_KEYS]);
    expect([...SELECTOR_KEYS].sort()).toEqual([...SELECTOR_KEYS]);
  });

  it('answers a template placeholder for every key it publishes', () => {
    // The direction that matters. A published key the engine does not answer
    // to would pass validation and then render as the placeholder itself, in a
    // diagnostic somebody has to act on. The reverse - a key the engine knows
    // and the list omits - only ever rejects something that would have worked,
    // which is a worse error message and not a wrong report.
    //
    // Checked through behaviour rather than by reading `select.ts`, which was
    // the first attempt: Stryker rewrites every source file it copies, so a
    // test that greps its own source cannot run under the mutation gate, and a
    // gate that has to be skipped is not a gate.
    for (const key of SELECTOR_KEYS) {
      const rendered = attributesOf(documentNode, key)[0] ?? attributesOf(itemNode, key)[0];
      expect(rendered, `"{0.${key}}" would render as itself`).toBeDefined();
    }
  });
});

describe('the documented relation vocabulary', () => {
  it('names every edge kind in the CLI help or the relations reference', () => {
    for (const kind of EDGE_KINDS) {
      expect(`${HELP}\n${reference('relations.md')}`, kind).toContain(kind);
    }
  });
});

describe('the CLI help and the CLI reference agree on the interface', () => {
  const CLI = reference('cli.md');
  const flags = [
    '--root',
    '--ignore',
    '--ignore-ref',
    '--family',
    '--ignore-family',
    '--history',
    '--baseline',
    '--record-baseline',
    '--no-config',
    '--format',
    '--graph-format',
    '--documents-only',
    '--rule',
    '--strict',
    '--max',
    '--max-warnings',
    '--no-color',
    '--ascii',
    '--no-ascii',
    '--verbose',
  ];

  it('documents the same flags in both places', () => {
    for (const flag of flags) {
      expect(HELP, flag).toContain(flag);
      expect(CLI, flag).toContain(flag);
    }
  });

  it('names the variable that asks for ASCII beside the flag, in both places', () => {
    // It was read and written down nowhere, so nobody could know that setting
    // it to 0 turned it on.
    for (const text of [HELP, CLI]) expect(text).toMatch(/--ascii[^\n]*SPEC_GRAPH_ASCII/);
  });

  it('documents the same commands in both places', () => {
    // `check` is the default, so both texts write it as `spec-graph [check]`.
    for (const command of ['check', 'query', 'graph', 'rules']) {
      const usage = new RegExp(`spec-graph \\[?${command}\\]?\\b`);
      expect(HELP, command).toMatch(usage);
      expect(CLI, command).toMatch(usage);
    }
  });

  it('documents the same exit codes', () => {
    expect(HELP).toContain('0  clean');
    // And the README's CI section, where a pipeline's author reads them.
    for (const text of [CLI, README]) expect(text).toContain('`0` clean, `1` findings, `2` the tool could not');
  });
});
