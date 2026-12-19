/**
 * Pattern matching and directory walking.
 *
 * The patterns are the `path` dialect every spec-* tool reads, from spec-core:
 * `**`, `*`, `?`, `{a,b}`, `[abc]` and `[!a-z]`, matched against whole
 * repository-relative POSIX paths by an automaton that cannot backtrack, with
 * case respected on every host (ADR-0022). What stays here is spec-graph's own:
 * how a list with `!` entries in it reads, which directories a walk never
 * enters, and how a reference target - which is not a path - is matched.
 */

import { readdirSync, type Dirent } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';

import { isAbsolutePath, joinPosix, toPosix } from './paths.js';
import {
  compileGlob as compileFamilyGlob,
  GlobError,
  globWitness,
  isGlobSyntax,
  parseGlob,
  parseGlobList,
  rebaseGlob,
  type Glob,
  type GlobList,
  type GlobOptions as FamilyGlobOptions,
  type RegexMatcher,
} from './vendor/spec-core/pattern/index.js';

/** Directories skipped unless a pattern explicitly names them. */
export const DEFAULT_IGNORED_DIRECTORIES: readonly string[] = Object.freeze([
  '.git',
  '.hg',
  '.svn',
  '.cache',
  '.next',
  '.nuxt',
  '.turbo',
  '.venv',
  'node_modules',
  'bower_components',
  'vendor',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  '__pycache__',
]);

/**
 * Files larger than this are skipped: a specification is not a binary.
 *
 * The family's limit, spec-guard's, which spec-core's ADR-0005 records: one
 * file over 4 MiB was read by one tool and passed over by the other, and the
 * pipeline is linear in what it reads, so the smaller limit spared nothing.
 */
export const MAX_FILE_SIZE = 20 * 1024 * 1024;

export interface WalkedFile {
  /** Repository-relative POSIX path. */
  readonly path: string;
  /** Absolute host path, for reading. */
  readonly absolute: string;
  readonly size: number;
}

export interface WalkOptions {
  readonly root: string;
  readonly patterns: readonly string[];
  readonly ignore?: readonly string[] | undefined;
  readonly maxFileSize?: number | undefined;
  /**
   * Told of each file the patterns match and the walk does not hand back for
   * its size, so a run can say it read less than the patterns name.
   */
  readonly onOversized?: ((file: WalkedFile) => void) | undefined;
  /**
   * Follow links. Off by default: a link can lead out of the repository. A
   * link back into a directory the walk is inside is never followed.
   */
  readonly followSymlinks?: boolean | undefined;
  /**
   * Told of each directory the walk meets and cannot list, by its
   * repository-relative path, so a run that must account for what is there
   * can say it could not look (ADR-0035).
   */
  readonly onUnlistable?: ((relative: string, error: unknown) => void) | undefined;
}

/**
 * How a path pattern is read everywhere in spec-graph.
 *
 * A literal names a file or a directory and everything beneath it, which is
 * what `--ignore docs/drafts` has always meant. A `\` is a separator, because a
 * pattern typed on a Windows shell arrives with them and spec-graph has always
 * read them that way; it cannot also be an escape.
 */
const PATH: FamilyGlobOptions = { dialect: 'path', caseSensitive: true, literal: 'either', backslash: 'separator' };

/** True when the string contains glob syntax rather than being a literal path. */
export function isGlob(pattern: string): boolean {
  return isGlobSyntax(pattern);
}

/**
 * Compiles a glob to an anchored regular expression, in the dialect spec-graph
 * read before it adopted spec-core's.
 *
 * @deprecated Nothing matches with this. It stays for callers who want a
 * `RegExp`, and as the record of the old reading that `tests/glob.test.ts`
 * holds every difference against, each one named in ADR-0022. It no longer
 * folds case on Windows alone: an answer must not depend on the host.
 */
export function globToRegExp(pattern: string): RegExp {
  return new RegExp(`^${globSource(pattern)}$`);
}

export interface GlobOptions {
  /** Fold case. Off unless asked for, on every host. */
  readonly ignoreCase?: boolean | undefined;
}

/**
 * Compiles one glob to a matcher over whole repository-relative paths.
 *
 * A pattern with no glob syntax names that path and nothing beneath it; a bare
 * directory meaning its contents is a reading of {@link createGlobMatcher}'s.
 * Throws a `GlobError` that names the glob as it was written.
 *
 * Matching is linear in the path whatever the pattern. It was not always: a
 * glob's stars are not nested, but each is a `[^/]*` to `RegExp`, and a subject
 * that fails is divided between them every way there is - `*-*-*-x` took two
 * minutes over a 10,000-character reference target (ADR-0017).
 */
export function compileGlob(pattern: string, options: GlobOptions = {}): RegexMatcher {
  // `literal: 'file'` is the dialect's reading of any value but `directory`
  // and `either`, so a mutant that blanks it reads the same. It is spelled out
  // because what an unknown value means is spec-core's to change.
  const glob = compileFamilyGlob(pattern, { ...PATH, literal: 'file', caseSensitive: options.ignoreCase !== true });
  return { test: (path) => glob.match(path), size: glob.automaton.kinds.length };
}

/** The expression a glob stood for before 0.9.0, before anchors and flags. */
function globSource(pattern: string): string {
  let source = '';
  let i = 0;
  const braces: number[] = [];

  while (i < pattern.length) {
    const ch = pattern[i] as string;

    if (ch === '*') {
      const doubled = pattern[i + 1] === '*';
      if (doubled) {
        const slashAfter = pattern[i + 2] === '/';
        // `a/**/b` must also match `a/b`, so the separator is folded in.
        source += slashAfter ? '(?:.*/)?' : '.*';
        i += slashAfter ? 3 : 2;
      } else {
        source += '[^/]*';
        i += 1;
      }
      continue;
    }

    if (ch === '?') {
      source += '[^/]';
      i += 1;
      continue;
    }

    if (ch === '[') {
      const close = pattern.indexOf(']', i + 1);
      if (close === -1) {
        source += '\\[';
        i += 1;
        continue;
      }
      const body = pattern.slice(i + 1, close);
      source += `[${body.startsWith('!') ? `^${escapeClass(body.slice(1))}` : escapeClass(body)}]`;
      i = close + 1;
      continue;
    }

    if (ch === '{') {
      braces.push(source.length);
      source += '(?:';
      i += 1;
      continue;
    }
    if (ch === '}' && braces.length > 0) {
      braces.pop();
      source += ')';
      i += 1;
      continue;
    }
    if (ch === ',' && braces.length > 0) {
      source += '|';
      i += 1;
      continue;
    }

    source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    i += 1;
  }

  // Otherwise reported as an unmatched parenthesis, in a glob that has none.
  if (braces.length > 0) throw new Error(`invalid glob "${pattern}": unclosed "{"`);
  return source;
}

function escapeClass(body: string): string {
  return body.replace(/[\\^\]]/g, '\\$&');
}

export interface GlobMatcher {
  (path: string): boolean;
}

/** Compiles a list of path patterns, or throws naming the one that is not a glob. */
function pathList(patterns: readonly string[]): GlobList {
  const parsed = parseGlobList(patterns, PATH);
  if (!parsed.ok) throw new Error(`invalid glob ${parsed.error}`);
  return parsed.list;
}

/**
 * Builds a matcher from include patterns, honouring `!` negations.
 *
 * Later patterns win, so `docs/**\/*.md` followed by `!docs/drafts/**` reads the
 * way a `.gitignore` does. A pattern with no glob syntax in it names a file, or
 * a directory and everything beneath it; `docs/` names only what is beneath.
 */
export function createGlobMatcher(patterns: readonly string[]): GlobMatcher {
  const list = pathList(patterns);
  return (path: string): boolean => list.match(path);
}

/**
 * A list entry typed in `directory`, below the root, rewritten to read from the
 * root, or refused naming the entry as it was typed (ADR-0018).
 *
 * Each brace alternative is rebased as that text written alone would be, so
 * `{/docs,x}` typed in `sub` is `{/docs,sub/x}`: a leading `/` roots it
 * wherever it was typed. A leading `..` climbs out of `directory`, and one past
 * the root is refused, as is a directory whose name a pattern would read as
 * syntax.
 */
export function rebasePattern(entry: string, directory: string): string {
  const rebased = rebaseGlob(entry, directory, PATH);
  if (!rebased.ok) throw new GlobError(entry, rebased.error);
  return rebased.pattern;
}

/**
 * Each dot in a reference pattern that may begin a segment, which is escaped:
 * a `.` or `..` segment then reads as the name it is, one or two dots, where
 * the dialect would drop the one and refuse the other.
 *
 * Braces expand before segments are read, so a dot written beside a brace or a
 * comma may begin a segment of an alternative: `docs/{.,x}` is `docs/.` or
 * `docs/x`, `.{/gone.md,x}` is `./gone.md` or `.x`, and `{docs/,x/}.` ends in a
 * segment `.` either way. An escaped dot is the same character as a dot in a
 * name, so escaping one that begins `.x`, or the braces leave inside a name as
 * in `a{.,b}`, reads the same, and nothing needs to tell those apart:
 * escaping each whole `.` or `..` segment instead reads each of 43,069
 * generated patterns the same, refusals included (ADR-0022).
 */
const SEGMENT_DOT = /(?<=^|[/{,}])\./g;

/**
 * How a reference target is matched. Every option is spelled out, though the
 * dialect reads `{}` the same way today: its defaults are spec-core's to
 * change, and this reading is spec-graph's to keep.
 */
// mutation-equivalent next-line ObjectLiteral `{ dialect: 'path', caseSensitive: false, literal: 'file' }` -> `{}`: with no dialect the dialect reads a literal as a file, as `literal: 'file'` has it, and an unset case is ignored, as `caseSensitive: false` has it, until spec-core changes either.
// mutation-equivalent next-line StringLiteral `'path'` -> `""`: a dialect that is none of the three reads a literal as a file, as `literal: 'file'` has the path dialect read it, and nothing that reads a target asks the dialect anything else.
// mutation-equivalent next-line StringLiteral `'file'` -> `""`: the path dialect reads a literal as a directory or as either only when told so, and as a file otherwise.
const TARGET: FamilyGlobOptions = { dialect: 'path', caseSensitive: false, literal: 'file' };

/**
 * A refusal of a reference pattern in the words it was typed in.
 *
 * The dialect writes its advice for a `**` inside a name from the text it was
 * given, and that text held a `\` before each dot {@link SEGMENT_DOT} escaped:
 * `../notes/**.md` was told `\.\./notes/**\/*.md`. Given the pattern again with
 * a character it does not hold in place of each of those dots, the dialect
 * refuses it for the same reason, since both are one literal character and
 * neither is a direction, and each stand-in is read back as the dot it was.
 * Counting down from U+E000 would find a stand-in as well, among the
 * surrogates, so that mutant is equivalent.
 */
function asTyped(typed: string, reason: string): string {
  let point = 0xe000;
  while (typed.includes(String.fromCodePoint(point))) point += 1;
  const stand = String.fromCodePoint(point);
  const again = parseGlob(typed.replace(SEGMENT_DOT, stand), TARGET);
  // Stand-ins and escaped dots compile or fail alike, so `again` never
  // compiles here, and a mutant that reads it as compiled is equivalent.
  return again.ok ? reason : again.error.replaceAll(stand, '.');
}

/**
 * Builds a predicate over reference *targets*, not paths.
 *
 * Separate from {@link createGlobMatcher} on purpose. That one is
 * path-oriented: a bare name there is a directory and everything under it. A
 * reference target has no such structure - `trap 55` is a name, not a location
 * - so a bare pattern matches it literally and nothing else.
 *
 * Case is ignored, on every platform, because a citation's spelling is the
 * author's and not the filesystem's. The fold is simple case mapping, one code
 * point at a time and without a locale, so every host gives the same answer:
 * U+00B5 (micro sign) and U+03BC (mu) stay two targets, as they have been since
 * a Windows-only `i` flag made them one there (ADR-0017).
 *
 * A target is text a document holds rather than a path on this host, and two
 * things follow. A `\` escapes the character after it: there is no Windows
 * separator to allow for. And a `.` or `..` segment is text, in a brace
 * alternative as anywhere else: in a path the dialect drops the one and
 * refuses the other as climbing out of the root, but `../../notes/gone.md` is
 * a link somebody wrote and may want left alone. A pattern that is refused is
 * named, and advised, as it was typed.
 */
export function createReferenceFilter(patterns: readonly string[]): (target: string) => boolean {
  // A blank pattern reaches the dialect, which refuses it, as every pattern
  // spec-graph reads is refused when it names nothing. It used to be dropped,
  // so an unset variable in `--ignore-ref "$TAGS"` went unnoticed.
  const globs: Glob[] = patterns.map((pattern) => {
    const typed = pattern.trim();
    const parsed = parseGlob(typed.replace(SEGMENT_DOT, '\\.'), TARGET);
    if (!parsed.ok) throw new GlobError(pattern, asTyped(typed, parsed.error));
    return parsed.glob;
  });
  return (target: string): boolean => {
    const value = target.trim();
    return globs.some((glob) => glob.match(value));
  };
}

/**
 * The literal directory a pattern's matches all sit under, or `''` for the root.
 *
 * `{docs,specs}/**` has two, and this is the directory they share; the walk
 * itself starts at each.
 */
export function globBase(pattern: string): string {
  const { glob } = pathList([pattern]).entries[0]!;
  const bases = glob.bases.map((base) => base.split('/'));
  const shared = bases[0] as string[];
  let length = shared.length;
  for (const base of bases) {
    let same = 0;
    // `<=` would read one past the end, where both sides are undefined and
    // equal, and slice the same prefix: an equivalent mutant, left untested.
    while (same < length && base[same] === shared[same]) same += 1;
    length = same;
  }
  return shared.slice(0, length).join('/');
}

/**
 * Whether a base names directories the walk from the root would reach, each
 * with exactly that spelling and none a link it would not follow.
 *
 * A walk starts where a pattern's literal prefix points rather than at the
 * root, and on a filesystem that ignores case, `readdir('Docs')` lists `docs`.
 * Every file under it would come back spelled `Docs/...` - a node id, a
 * baseline key - and `Docs/**` would find it on Windows and macOS and nothing
 * on Linux. Asking each parent for the name gives git's answer on every host. A
 * base with an empty segment is rooted at `/`, which is never inside the root.
 *
 * Reading a directory by its path follows every link in the path, so
 * `docs/linked/*.md` was read through the link `docs/linked`, which the walk
 * from the root passes over. Asking each parent for the entry says which it
 * is, and a base beyond a link is left as silently as the walk leaves the link.
 *
 * Where links are followed, the answer is the real path of each directory
 * above the base, the root included, for the walk to tell a cycle by; a base
 * beyond a link back into one of them is one the walk from the root never
 * reaches, and is left the same way. Where they are not, it is empty and never
 * read, so a mutant that fills it anyway is equivalent. `null` is a base the
 * walk does not start at.
 */
async function reachable(root: string, base: string, followSymlinks: boolean | undefined): Promise<Set<string> | null> {
  const above = new Set<string>();
  if (base.length === 0) return above;
  let directory = root;
  for (const segment of base.split('/')) {
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      // Answering a set here would change nothing a test can see: the walk
      // would then read a directory beneath this one, fail the same way, and
      // find nothing.
      return null;
    }
    const entry = entries.find((candidate) => candidate.name === segment);
    if (entry === undefined || (entry.isSymbolicLink() && !followSymlinks)) return null;
    if (followSymlinks) {
      // The directory was just listed, so asking for its real path fails only
      // where it went in between, and the walk would find nothing there: a
      // mutant that answers otherwise is equivalent.
      const real = await realpath(directory).catch(() => null);
      if (real === null || above.has(real)) return null;
      above.add(real);
    }
    directory = `${directory}/${segment}`;
  }
  return above;
}

/**
 * Every file and directory under the root by its name, each with its
 * repository-relative paths in the order the walk met them: past the
 * directories a walk skips by default, and past links, which can lead out
 * of the repository. A directory that cannot be read holds nothing here.
 */
export function pathsByName(root: string): Map<string, string[]> {
  // Only ever joined to the path of a directory, the root's being empty: a
  // separator doubled, or left at the end, names the same directory.
  const base = toPosix(root);
  const byName = new Map<string, string[]>();
  const pending = [''];
  for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
    let entries: Dirent[];
    try {
      entries = readdirSync(`${base}/${directory}`, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = directory === '' ? entry.name : `${directory}/${entry.name}`;
      const directoryHere = entry.isDirectory();
      if (directoryHere && DEFAULT_IGNORED_DIRECTORIES.includes(entry.name)) continue;
      if (!directoryHere && !entry.isFile()) continue;
      // Only saves a listing: a file read as a directory fails to list, and
      // is passed over as an unreadable directory is.
      if (directoryHere) pending.push(path);
      const paths = byName.get(entry.name);
      if (paths === undefined) byName.set(entry.name, [path]);
      else paths.push(path);
    }
  }
  return byName;
}

/**
 * What a walk over the patterns reads, asked without reading anything: the
 * ignore entries that take a path out, the directories it starts at, whether
 * it starts at one, and whether it leaves a directory it meets. `walkFiles`
 * walks by it and `createWalkMatcher` answers by it, so a path the matcher
 * says a walk reads is one the walk reads.
 */
function walkScope(
  patterns: GlobList,
  ignores: readonly string[],
): { excluded: (path: string) => boolean; bases: Set<string>; startable: (base: string) => boolean; pruned: (name: string, path: string) => boolean } {
  // The empty pattern is no directory's name, so it goes to the dialect, which
  // refuses it as it refuses an empty include: a pattern that names nothing is
  // a typo or an unset variable, and was an ignore that ignored nothing. So
  // does a blank one, which was read as a directory called " ".
  const plainName = (pattern: string): boolean =>
    pattern.trim().length > 0 && !isGlob(pattern) && !pattern.includes('/') && !pattern.startsWith('!');
  // A `!` before a name gives the name back, as a `.gitignore` line does, and
  // the last bare entry to name a directory decides whether it is pruned. It
  // was read as a directory called `!docs`, so `--ignore docs --ignore "!docs"`
  // pruned `docs` and said nothing. The default list is a list of names too,
  // and gives way to one: `--ignore "!vendor"` reads every `vendor`. A `!` alone
  // or before another is no name, and goes to the dialect, which refuses both.
  const bare = (pattern: string): boolean => plainName(pattern) || (pattern.startsWith('!') && plainName(pattern.slice(1)));
  const named = new Map<string, boolean>();
  for (const pattern of ignores.filter(bare)) {
    const negated = pattern.startsWith('!');
    named.set(negated ? pattern.slice(1) : pattern, !negated);
  }
  const skippedByDefault = new Set(DEFAULT_IGNORED_DIRECTORIES);
  const ignoreList = pathList(ignores.filter((pattern) => !bare(pattern)));
  const excluded = (path: string): boolean => ignoreList.match(path);

  // Only walk the directories the patterns can possibly reach: each pattern's
  // literal prefix, one per brace alternative. A negated pattern adds none: it
  // takes files back, and starting a walk at its prefix would enter what the
  // walk skips - `!node_modules/**/*.txt` beside `**/*.md` would read every
  // Markdown file in `node_modules`. No positive pattern at all walks nothing,
  // which is the answer.
  const bases = new Set<string>();
  // The paths a positive pattern names outright: `docs/vendor`, or each literal
  // a brace expands to. Such a name may be a file, so its walk starts in the
  // directory above, which pruned `vendor` on its way in: `docs/vendor` found
  // nothing where `docs/vendor/` read the directory. The default list gives way
  // to the directory a pattern names as it gives way to one a pattern starts
  // inside. A negated name adds none, for the reason it adds no base.
  const literals = new Set<string>();
  for (const entry of patterns.entries) {
    if (entry.negated) continue;
    for (const base of entry.glob.bases) bases.add(base);
    // The dialect is what knows a literal when it reads one, so each pattern
    // is compiled a second time to be told of them. That glob is thrown away:
    // the reading answered here decides nothing, and a mutant that changes it
    // is equivalent.
    parseGlob(entry.glob.source, {
      ...PATH,
      literal: (path) => {
        literals.add(path);
        // mutation-equivalent next-line StringLiteral `'either'` -> `""`: the glob is thrown away, so the reading it is told decides nothing
        return 'either';
      },
    });
  }
  // Every base is walked, even one inside another, because the outer walk
  // prunes `vendor` and the rest of the default list on its way down, and a
  // pattern that starts inside one of those is read from there. Dropping the
  // inner base as already covered meant `docs/**/*.md` beside
  // `docs/vendor/specs/*.md` found less than the second pattern alone. An
  // `--ignore` is not overruled that way: it is the user's. A walk that starts
  // at a base never passed through the directories above it, so each of them,
  // and the base, is asked what the walk from the root would have asked on its
  // way down. A bare name prunes at any depth - `--ignore adr` still takes out
  // `adr/`, which the default `adr/**/*.md` starts inside - and a path takes
  // out what it matches, so under `--ignore "docs/*"` `docs/drafts/**/*.md`
  // finds what `docs/**/*.md` finds, which is nothing there. The root is not
  // asked, as the walk from it never asks: `*` matches the empty path, and
  // `**/*.md` under `--ignore "*" --ignore "!{docs,specs}"` would read nothing
  // where it reads those two.
  const startable = (base: string): boolean => {
    if (base.length === 0) return true;
    const segments = base.split('/');
    return !segments.some((segment, i) => named.get(segment) === true || excluded(segments.slice(0, i + 1).join('/')));
  };
  // Whether the walk leaves a directory it meets, asked of a followed link to
  // one as well: a link called `node_modules`, which pnpm writes, or one an
  // `--ignore` names, is the directory it leads to under that name and path,
  // and was entered whatever they were. Pruning a whole subtree is an
  // optimisation; a pattern that only matches the files inside it is still
  // honoured when they are filtered. A bare `--ignore` name prunes a directory
  // a pattern names as well: only the default list gives way, to a pattern and
  // to a `!` before its name.
  const pruned = (name: string, path: string): boolean =>
    (named.get(name) ?? (skippedByDefault.has(name) && !literals.has(path))) || excluded(path);
  return { excluded, bases, startable, pruned };
}

/**
 * Whether a walk over the patterns, with these ignores, reads a file at a
 * path, answered from the path alone (ADR-0035). A file the walk reads is one
 * the patterns match and no ignore takes out, under a directory it starts at
 * that it may start at, with no directory below that one it leaves. A link
 * is read as the directory or file it stands in for: the answer is about
 * names, and the walk that follows none is the CLI's.
 */
export function createWalkMatcher(patterns: readonly string[], ignore: readonly string[]): GlobMatcher {
  const list = pathList(patterns);
  const { excluded, bases, startable, pruned } = walkScope(list, ignore);
  const starts = [...bases].filter(startable);
  return (path: string): boolean => {
    if (!list.match(path) || excluded(path)) return false;
    const directories = path.split('/').slice(0, -1);
    return starts.some((base) => {
      const depth = base.length === 0 ? 0 : base.split('/').length;
      if (directories.slice(0, depth).join('/') !== base) return false;
      return directories.every((name, i) => i < depth || !pruned(name, directories.slice(0, i + 1).join('/')));
    });
  };
}

/**
 * Whether some path beneath a directory is one the patterns hold: matched by
 * a pattern and taken back by no `!` after it. Undecided is a yes, so a
 * directory the walk could not list is held to what it may hold (ADR-0035).
 */
export function mayHoldBeneath(patterns: readonly string[], directory: string): boolean {
  // Everything is beneath the root, and a name with glob syntax in it would be
  // read as a pattern: either is asked as held.
  if (directory.length === 0 || isGlob(directory)) return true;
  const { entries } = pathList(patterns);
  // A literal names the directory and everything beneath it.
  const beneath = compileFamilyGlob(directory, PATH);
  return entries.some(
    (entry, i) =>
      !entry.negated &&
      globWitness(
        [entry.glob, beneath],
        // mutation-equivalent next-line MethodExpression `entries.slice(i + 1).filter((later) => later.negated)` -> `entries.slice(i + 1)`: a path a later pattern holds is one that pattern holds in turn, unless a negation after it takes it back, so a held path is found either way.
        entries.slice(i + 1).filter((later) => later.negated).map((later) => later.glob),
      ).kind !== 'none',
  );
}

/**
 * Walks the tree and returns every file matching the patterns.
 *
 * Directories are pruned as early as possible: a repository with a 2 GB
 * `node_modules` should cost nothing to scan.
 */
export async function walkFiles(options: WalkOptions): Promise<WalkedFile[]> {
  const root = toPosix(options.root).replace(/\/+$/, '');
  const patterns = pathList(options.patterns);
  const maxSize = options.maxFileSize ?? MAX_FILE_SIZE;

  // Ignores come in two shapes and both are documented. A bare name prunes any
  // directory called that, at any depth, the way a `.gitignore` line does.
  // Anything carrying a separator or glob syntax is matched against the
  // repository-relative path, which is what `--ignore "docs/drafts/**"` means -
  // and treating that as a directory name silently excluded nothing at all.
  // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: a bare name in an ignore prunes directories of that name, which no repository has.
  const ignores = options.ignore ?? [];
  const { excluded, bases, startable, pruned } = walkScope(patterns, ignores);
  const out = new Map<string, WalkedFile>();
  // Where two walks overlap, whichever reaches a directory first reads it and
  // the other stops there. Reading it twice would find the same files under
  // the same keys, so the two mutants that drop this are equivalent.
  const visited = new Set<string>();
  // Where links are followed, the real path of each directory from the root to
  // the one being read. A link whose real path is among them leads back into a
  // directory the walk is inside, and following it read the same files again
  // under a longer path each time round, until the host refused the path: on
  // Windows, 64 copies of each. It is passed over as silently as a link is
  // when links are not followed. A link to anywhere else is followed, one to a
  // directory the walk has already read beside this one included, since only
  // a directory on the way here can make a cycle. The walks run one at a time,
  // so one set serves them all. Only a followed link can make a cycle, so with
  // links not followed no real path is asked for, and a mutant that asks finds
  // none: equivalent.
  let inside = new Set<string>();

  // No file is reached twice by one path: a directory is read once, above, and
  // a link reaches what it leads to under a path of its own. So each file over
  // the limit is told of once. Every call is made inside a `try` that passes a
  // file over when it throws, so a mutant that calls a callback nobody gave
  // leaves the file out as the walk does: equivalent.
  const take = (file: WalkedFile): void => {
    if (file.size <= maxSize) out.set(file.path, file);
    else options.onOversized?.(file);
  };
  const walk = async (relative: string): Promise<void> => {
    const absolute = relative.length === 0 ? root : `${root}/${relative}`;
    if (visited.has(absolute)) return;
    visited.add(absolute);
    if (!options.followSymlinks) return read(relative, absolute);
    // A directory with no real path is one that cannot be listed either, so
    // a mutant that reads it rather than returning reads nothing more.
    const real = await realpath(absolute).catch(() => null);
    if (real === null || inside.has(real)) return;
    inside.add(real);
    await read(relative, absolute);
    inside.delete(real);
  };

  const read = async (relative: string, absolute: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(absolute, { withFileTypes: true });
    } catch (error) {
      // An unreadable directory is not a reason to fail the whole run.
      options.onUnlistable?.(relative, error);
      return;
    }

    for (const entry of entries) {
      const child = relative.length === 0 ? entry.name : `${relative}/${entry.name}`;

      if (entry.isDirectory()) {
        if (!pruned(entry.name, child)) await walk(child);
        continue;
      }

      if (entry.isSymbolicLink()) {
        if (!options.followSymlinks) continue;
        try {
          const info = await stat(`${root}/${child}`);
          if (info.isDirectory()) {
            if (!pruned(entry.name, child)) await walk(child);
            continue;
          }
          if (!patterns.match(child) || excluded(child)) continue;
          take({ path: child, absolute: `${root}/${child}`, size: info.size });
        } catch {
          // A link to nothing has nothing to read.
        }
        continue;
      }

      if (!entry.isFile()) continue;
      if (!patterns.match(child) || excluded(child)) continue;

      try {
        const info = await stat(`${root}/${child}`);
        take({ path: child, absolute: `${root}/${child}`, size: info.size });
      } catch {
        // Gone between the listing and the look: there is nothing to read.
      }
    }
  };

  for (const base of bases) {
    const above = startable(base) ? await reachable(root, base, options.followSymlinks) : null;
    if (above === null) continue;
    inside = above;
    await walk(base);
  }

  return [...out.values()].sort(byPath);
}

/**
 * The order of files by path, for a list in which no two share one, as the
 * keys of a map do: the order then needs only `<`, and `<=` would read the
 * same.
 */
export function byPath(a: { readonly path: string }, b: { readonly path: string }): number {
  return a.path < b.path ? -1 : 1;
}

/**
 * Resolves a repository-relative path against the root, in POSIX form.
 *
 * An absolute path already names one place, and joining it under the root names
 * another: `--baseline /tmp/b.json` read `<root>/tmp/b.json`, found nothing
 * there, and accepted nothing without saying so.
 *
 * A `\` is a separator here as it is in an absolute path and in a pattern. Kept
 * as a character of the name, `sub\b.json` typed at the root read another file
 * on Linux than `..\sub\b.json` typed one directory down, which the command
 * line had already read as `sub/b.json`.
 */
export function underRoot(root: string, relative: string): string {
  if (isAbsolutePath(relative)) return toPosix(relative);
  return joinPosix(toPosix(root), toPosix(relative));
}
