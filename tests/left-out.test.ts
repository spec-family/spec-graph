import { mkdir, rm, writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * A file a run read nothing in is said, whether or not anything lists it.
 *
 * backstage's `docs/**` is 761 files, and 425 of them never reached the
 * graph: 302 release notes read as V-1, and Docusaurus ids such as `index`
 * given in many folders. Each was left out with a warning among the parse
 * problems, printed under `--verbose` alone, and its broken links with it. A
 * Markdown file over 4 MiB was not read, with no word anywhere, and a link
 * to it was told to widen a pattern that already reached it. The limit is
 * the family's now, spec-guard's 20 MiB; the tests below set a small one.
 *
 * The pipeline is imported inside each test: a module that throws while it
 * loads fails no test, and a sweep reads that as a survived mutant.
 */

// Named for the process: Stryker runs a test file in several workers at once,
// in one sandbox, and a fixed path is one they write and delete under each other.
const ROOT = `tests/fixtures/.tmp/left-out-${process.pid}`;
/** The limit the tests set, so no file of megabytes is written for them. */
const LIMIT = 1024;
const BIG = `# Log\n\n${'x'.repeat(LIMIT)}\n`;

const files: Record<string, string> = {
  'dup/docs/a/notes.md': '# Notes\n\nSee [missing](gone.md).\n',
  'dup/docs/b/notes.md': '# Notes\n\nSee [missing](gone.md).\n',
  'dup/docs/c/notes.md': '# Notes\n',
  'dup/docs/kept.md': '# Kept\n',
  // A problem that is no file left out, in a file the graph keeps.
  'noise/docs/a/notes.md': '# Notes\n',
  'noise/docs/b/notes.md': '# Notes\n',
  'noise/docs/kept.md': '# Kept\n\n<!-- never closed\n',
  // Two ids that fold to one key, each a date the calendar has none of: the
  // later's finding and its own problem share its first line.
  'place/docs/a/2026-02-30-x-y.md': '# A\n',
  'place/docs/b/2026-02-30-xy.md': '# B\n',
  'regions/docs/register.md': '# Register\n\n## REQ-1: One\n\nStatus: open\n\n## REQ-1: Again\n\nStatus: open\n',
  'big/docs/a.md': '# A\n\nThe history is in [the log](log.md).\n',
  'big/docs/log.md': BIG,
  'clean/docs/a.md': '# A\n',
  'two/docs/a.md': '# A\n',
  'two/docs/log.md': BIG,
  'two/CLAUDE.md': BIG,
};

beforeAll(async () => {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(`${ROOT}/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true });
    await writeFile(`${ROOT}/${path}`, text);
  }
});

afterAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
});

async function check(corpus: string, severities?: Record<string, 'off'>) {
  const { analyse } = await import('../src/runner.js');
  return analyse({ root: `${ROOT}/${corpus}`, patterns: ['docs/**/*.md'], maxFileSize: LIMIT, severities });
}

/** A place as the reports print it. */
function formatRefOf(at: { file: string; span: { start: { line: number; column: number } } }): string {
  return `${at.file}:${at.span.start.line}:${at.span.start.column}`;
}

async function human(corpus: string, verbose = false, severities?: Record<string, 'off'>): Promise<string[]> {
  const { formatReport } = await import('../src/report.js');
  return formatReport(await check(corpus, severities), { verbose, ascii: true })
    .split('\n')
    // The notices, which open a line; a finding's message is indented under it.
    .filter((line) => /^\S.*( left out | not read: )/.test(line));
}

describe('files left out for a duplicate id', () => {
  it('are counted in every report, each named by its duplicate-id finding and not again', async () => {
    expect(await human('dup')).toEqual(['! 2 files left out for a duplicate id']);
    expect(await human('dup', true)).toEqual(['! 2 files left out for a duplicate id']);
    const { formatReport } = await import('../src/report.js');
    const result = await check('dup');
    expect(result.diagnostics.filter((d) => d.rule === 'duplicate-id').map((d) => d.at.file)).toEqual(['docs/b/notes.md', 'docs/c/notes.md']);
    // Nothing is left to list, so no list and no blank line for one.
    expect(formatReport(result, { verbose: true, ascii: true })).not.toContain('\n\n\n');
  });

  it('are named under --verbose alone where the rule is off, and the count says so', async () => {
    const off = { 'duplicate-id': 'off' } as const;
    expect(await human('dup', false, off)).toEqual(['! 2 files left out for a duplicate id (--verbose names them)']);
    const verbose = await human('dup', true, off);
    expect(verbose[verbose.length - 1]).toBe('! 2 files left out for a duplicate id');
    expect(verbose.filter((line) => line.includes('duplicate document id')).map((line) => line.split(' ')[1])).toEqual([
      'docs/b/notes.md:1:1',
      'docs/c/notes.md:1:1',
    ]);
  });

  it('leave every other problem listed under --verbose, and out of the count\'s word', async () => {
    expect(await human('noise')).toEqual(['! 1 file left out for a duplicate id']);
    const { formatMarkdown, formatReport } = await import('../src/report.js');
    const noise = await check('noise');
    expect(formatReport(noise, { verbose: true, ascii: true })).toContain('! docs/kept.md:3:1  a comment opened here is never closed');
    // A problem at the place of a finding is listed where it is no file left out.
    const place = await check('place');
    expect(place.diagnostics.map((d) => [d.rule, formatRefOf(d.at)])).toEqual([['duplicate-id', 'docs/b/2026-02-30-xy.md:1:1']]);
    expect(
      formatReport(place, { verbose: true, ascii: true })
        .split('\n')
        .filter((line) => line.includes('which is no date')),
    ).toEqual([
      '! docs/a/2026-02-30-x-y.md:1:1  "2026-02-30-x-y" opens with 2026-02-30, which is no date',
      '! docs/b/2026-02-30-xy.md:1:1  "2026-02-30-xy" opens with 2026-02-30, which is no date',
    ]);
    expect(formatMarkdown(place, { verbose: true })).toContain('<details><summary>Problems with the input</summary>');
  });

  it('are counted in the JSON summary, as files and not as the sections of one', async () => {
    const { formatJson } = await import('../src/report.js');
    const summary = (corpus: string) => check(corpus).then((result) => JSON.parse(formatJson(result)).summary);
    expect(await summary('dup')).toMatchObject({ duplicateIdFiles: 2 });
    // A section whose id was taken leaves only itself out, and its file stays.
    expect(await summary('regions')).toMatchObject({ duplicateIdFiles: 0 });
  });

  it('say nothing where every file reached the graph', async () => {
    expect(await human('clean')).toEqual([]);
    expect(await human('regions')).toEqual([]);
    const { formatReport } = await import('../src/report.js');
    expect(formatReport(await check('clean'), { ascii: true }).split('\n').filter((line) => line.startsWith('!'))).toEqual([]);
  });

  it('are counted and named alike in the Markdown report, each notice a paragraph of its own', async () => {
    const { formatMarkdown, formatReport } = await import('../src/report.js');
    const result = await check('dup');
    expect(formatMarkdown(result).endsWith('\n\n2 files left out for a duplicate id.\n')).toBe(true);
    // Under --verbose, no list of problems follows: the findings named each file.
    expect(formatMarkdown(result, { verbose: true }).endsWith('\n\n2 files left out for a duplicate id.\n')).toBe(true);
    expect(formatReport(result, { ascii: true })).toContain('\n! 2 files left out for a duplicate id\n\n');
    const off = await check('dup', { 'duplicate-id': 'off' });
    expect(formatMarkdown(off).endsWith('\n\n2 files left out for a duplicate id (--verbose names them).\n')).toBe(true);
    const verboseOff = formatMarkdown(off, { verbose: true });
    expect(verboseOff).toContain('- `docs/b/notes.md:1:1` duplicate document id');
    // The list names them, so the count no longer points at --verbose.
    expect(verboseOff).toContain('\n\n2 files left out for a duplicate id.\n');
    expect(verboseOff).not.toContain('--verbose names them');
  });

  it('are each still a problem in the JSON, as its count promises', async () => {
    const { formatJson } = await import('../src/report.js');
    const problems = JSON.parse(formatJson(await check('dup'))).problems as { message: string; file: string }[];
    expect(problems.filter((problem) => problem.message.startsWith('duplicate document id')).map((problem) => problem.file)).toEqual([
      'docs/b/notes.md',
      'docs/c/notes.md',
    ]);
  });
});

describe('a file over the size a run reads', () => {
  it('is named in every report, and skipped in the JSON with why and its size, as spec-guard names one', async () => {
    expect(await human('big')).toEqual(['! 1 file over 1024 bytes not read: docs/log.md']);
    const { formatJson, formatMarkdown } = await import('../src/report.js');
    const result = await check('big');
    const json = JSON.parse(formatJson(result));
    expect([json.skipped, json.files]).toEqual([[{ path: 'docs/log.md', reason: 'size', bytes: Buffer.byteLength(BIG) }], ['docs/a.md']]);
    expect(formatMarkdown(result)).toContain('1 file over 1024 bytes not read: docs/log.md.');
    // Present where nothing was skipped, as `suppressed` is, from a result
    // that carries no list as well.
    expect(JSON.parse(formatJson(await check('clean'))).skipped).toEqual([]);
    const { skipped, ...carried } = await check('clean');
    expect([skipped, JSON.parse(formatJson(carried)).skipped]).toEqual([[], []]);
  });

  it('is over 20 MiB unless a run says otherwise, the limit spec-guard has', async () => {
    const { MAX_FILE_SIZE } = await import('../src/glob.js');
    const { analyse } = await import('../src/runner.js');
    const { formatReport } = await import('../src/report.js');
    expect(MAX_FILE_SIZE).toBe(20 * 1024 * 1024);
    const result = await analyse({ root: `${ROOT}/big`, patterns: ['docs/**/*.md'] });
    expect([result.maxFileSize, result.skipped, result.files]).toEqual([MAX_FILE_SIZE, [], ['docs/a.md', 'docs/log.md']]);
    const said = formatReport({ ...result, skipped: [{ path: 'docs/huge.md', reason: 'size', bytes: MAX_FILE_SIZE + 1 }] }, { ascii: true });
    expect(said).toContain('! 1 file over 20 MiB not read: docs/huge.md');
  });

  it('is named in the order of the paths, whichever walk met it', async () => {
    const { analyse } = await import('../src/runner.js');
    const { formatReport } = await import('../src/report.js');
    // The patterns are walked first, and the orientation files after them.
    const result = await analyse({ root: `${ROOT}/two`, patterns: ['docs/**/*.md'], orientation: { files: ['CLAUDE.md'] }, maxFileSize: LIMIT });
    expect(result.skipped?.map((file) => file.path)).toEqual(['CLAUDE.md', 'docs/log.md']);
    expect(formatReport(result, { ascii: true })).toContain('! 2 files over 1024 bytes not read: CLAUDE.md, docs/log.md\n');
  });

  it('is no finding where a link names it, which no pattern would bring into reach', async () => {
    expect((await check('big')).diagnostics.map((d) => `${d.rule} ${d.message}`)).toEqual([]);
  });
});

describe('the walk', () => {
  it('tells of each file it does not hand back for its size, once, however often it reaches it', async () => {
    const { walkFiles } = await import('../src/glob.js');
    const told: string[] = [];
    const walked = await walkFiles({
      root: `${ROOT}/dup`,
      patterns: ['docs/**/*.md', 'docs/a/*.md'],
      maxFileSize: 10,
      onOversized: (file) => told.push(`${file.path} ${file.size}`),
    });
    expect(walked.map((file) => file.path)).toEqual(['docs/c/notes.md', 'docs/kept.md']);
    expect(told.sort()).toEqual(['docs/a/notes.md 33', 'docs/b/notes.md 33']);
  });

  it('leaves such a file out where nobody asked to be told of it', async () => {
    const { walkFiles } = await import('../src/glob.js');
    const walked = await walkFiles({ root: `${ROOT}/dup`, patterns: ['docs/**/*.md'], maxFileSize: 10 });
    expect(walked.map((file) => file.path)).toEqual(['docs/c/notes.md', 'docs/kept.md']);
  });
});
