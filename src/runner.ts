/**
 * Orchestration: files in, graph and findings out.
 *
 * The only part of spec-graph that touches the filesystem. Everything below it
 * is a pure function of text, which is why the test suite can build pathological
 * corpora in memory and why a build script can feed spec-graph documents that
 * never existed on disk.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

import { MANIFESTS, namesIn, type CommandKind } from './commands.js';
import { extractSpecifications, type ExtractedDocument } from './extract.js';
import {
  byPath,
  createGlobMatcher,
  createReferenceFilter,
  createWalkMatcher,
  DEFAULT_IGNORED_DIRECTORIES,
  MAX_FILE_SIZE,
  mayHoldBeneath,
  pathsByName,
  walkFiles,
  type WalkedFile,
} from './glob.js';
import { buildGraph, type SpecGraph } from './graph.js';
import { isFamilyDirectory, isFamilyName } from './identity.js';
import { CONFIG_FILES, isNegation, negationRefusal } from './config.js';
import { dirnamePosix, joinPosix, normalisePosix, toPosix } from './paths.js';
import { resolveCorpus, type ResolvedCorpus } from './resolve.js';
import type { ProjectRule } from './project-rules.js';
import { createRegisterCheck, formatVersion, summariseRegisters, type RegisterCheck, type RegisterSummary, type Version } from './registers.js';
import { holdsToCommits, runRules, type Manifest, type OrientationCheck, type ProtocolCheck, type RuleOptions } from './rules.js';
import { readHistory } from './git.js';
import { releaseAccount } from './release-account.js';
import { dispositionOfStateWord, KNOWN_STATE_WORDS } from './state.js';
import type {
  AnalysisSummary,
  AnyRuleId,
  ClaimsConfig,
  CommitCitation,
  Diagnostic,
  Disposition,
  OrientationConfig,
  ParseProblem,
  ProtocolsConfig,
  RegistersConfig,
  ReleaseAccount,
  RuleId,
  Severity,
  SkippedFile,
  UnreadRegister,
} from './types.js';

/** Patterns used when the caller names none. */
export const DEFAULT_PATTERNS: readonly string[] = Object.freeze([
  'docs/**/*.md',
  'doc/**/*.md',
  'adr/**/*.md',
  'rfcs/**/*.md',
  'specs/**/*.md',
  // The layouts spec-driven-development tools write (ADR-0031).
  '.specify/memory/*.md',
  'openspec/**/*.md',
  '.kiro/specs/**/*.md',
  '*.md',
]);

/** How many files are read at once. */
export const DEFAULT_CONCURRENCY = 16;

export interface AnalyseOptions {
  /** Absolute or relative directory the patterns are resolved against. */
  readonly root: string;
  readonly patterns?: readonly string[] | undefined;
  readonly ignore?: readonly string[] | undefined;
  /**
   * Reference targets to leave unreported when they do not resolve.
   *
   * For repositories where `[[...]]` tags concepts rather than naming files.
   * Suppresses findings only; a reference that resolves is still an edge.
   */
  readonly ignoreReferences?: readonly string[] | undefined;
  /** Families a bare identifier may name. Unset means any family in the corpus. */
  readonly families?: readonly string[] | undefined;
  /** Families that are never citations, whatever the corpus contains. */
  readonly ignoreFamilies?: readonly string[] | undefined;
  /**
   * Files that are logs of what was decided rather than decisions.
   *
   * Journals, changelogs, meeting minutes, sprint summaries. Their references
   * are still checked; their obligations and lifecycle are not. See ADR-0011.
   */
  readonly historyPatterns?: readonly string[] | undefined;
  /**
   * Documents whose own status is not read: `true` for every one, or the
   * patterns of those it is not read for. Each reads as a document that
   * declares no status, for a format whose status nobody maintains (ADR-0002).
   */
  readonly ignoreStatus?: boolean | readonly string[] | undefined;
  /** Whose an id is that is no family's number: the repository's, or its file's directory's (ADR-0033). */
  readonly idScope?: 'repository' | 'directory' | undefined;
  /** What an `#anchor` binds to: everything, or only what a forge renders (ADR-0034). */
  readonly anchors?: 'any' | 'rendered' | undefined;
  readonly severities?: Partial<Record<AnyRuleId, Severity>> | undefined;
  /** Conventions the repository wrote for itself. See ADR-0016. */
  readonly projectRules?: readonly ProjectRule[] | undefined;
  /** Which documents hold claims, and what each label means for work. See ADR-0024. */
  readonly claims?: ClaimsConfig | undefined;
  /** Documents whose done items must cite a claim or a commit. See ADR-0026. */
  readonly checklists?: readonly string[] | undefined;
  /** Documents whose done rows and items may not cite a claim left open. See ADR-0026. */
  readonly ledgers?: readonly string[] | undefined;
  /** The ref whose history a checked document's commits are looked for in; `HEAD` unless set. See ADR-0025. */
  readonly gitRef?: string | undefined;
  /** Registers held to a status vocabulary. See ADR-0027. */
  readonly registers?: RegistersConfig | undefined;
  /** The release `check --release` gates the registers' open rows on (ADR-0032). */
  readonly release?: Version | null | undefined;
  /**
   * The account's rules a `--rule` typed for a release run lowered, which
   * waive their legs (ADR-0035). The configuration waives none.
   */
  readonly waived?: readonly RuleId[] | undefined;
  /**
   * What the configuration alone would have the run read, where the run was
   * given other patterns, as `check docs/one.md` is: `patterns` and
   * `ignore` unless set. Outside a release, a register this scope reaches
   * and the run did not is one the run was not asked about, and the account
   * says nothing of it (ADR-0035).
   */
  readonly scope?: { readonly patterns: readonly string[]; readonly ignore: readonly string[] } | undefined;
  /**
   * The file the configuration was read from, where a finding about a pattern
   * it names is placed; the first name the CLI looks for unless set.
   */
  readonly configFile?: string | undefined;
  /** Where measurement protocols are written, and what each must say. See ADR-0028. */
  readonly protocols?: ProtocolsConfig | undefined;
  /** The documents that orient a reader, held to the paths they name. See ADR-0029. */
  readonly orientation?: OrientationConfig | undefined;
  readonly concurrency?: number | undefined;
  readonly maxRelated?: number | undefined;
  readonly followSymlinks?: boolean | undefined;
  /** The size in bytes above which a file is not read; `MAX_FILE_SIZE`, 20 MiB, unless set. */
  readonly maxFileSize?: number | undefined;
}

export interface AnalysisResult {
  readonly graph: SpecGraph;
  readonly corpus: ResolvedCorpus;
  readonly diagnostics: readonly Diagnostic[];
  readonly problems: readonly ParseProblem[];
  readonly files: readonly string[];
  readonly summary: AnalysisSummary;
  /** True when nothing at error severity was found and, under `--release`, the account passed (ADR-0035). */
  readonly ok: boolean;
  /** Each configured register's rows by status, and the open ones; absent where none is configured (ADR-0027). */
  readonly registers?: readonly RegisterSummary[] | undefined;
  /** The release a `check --release` run gated, as `1.2.0` (ADR-0032). */
  readonly release?: string | undefined;
  /**
   * The account of the configured registers, on every run that configures
   * them; under `--release` it decides the verdict with the findings
   * (ADR-0035).
   */
  readonly account?: ReleaseAccount | undefined;
  /** Each file the patterns name that was not read, with why: over `maxFileSize`. A run reading from disk always gives it. */
  readonly skipped?: readonly SkippedFile[] | undefined;
  /** The size in bytes above which a file is not read. A run reading from disk always gives it. */
  readonly maxFileSize?: number | undefined;
}

/** Reads, extracts, resolves, and checks a corpus of specifications. */
export async function analyse(options: AnalyseOptions): Promise<AnalysisResult> {
  const started = performance.now();
  // The walk strips the root again, and past it the root only prefixes an
  // existence check, where `docs//x.md` names what `docs/x.md` does - so a
  // mutant that strips one separator rather than all of them is equivalent.
  const root = toPosix(options.root).replace(/\/+$/, '');
  const patterns = options.patterns && options.patterns.length > 0 ? options.patterns : DEFAULT_PATTERNS;

  const oversized = new Map<string, WalkedFile>();
  const maxFileSize = options.maxFileSize ?? MAX_FILE_SIZE;
  const walk = (reach: readonly string[]): Promise<WalkedFile[]> =>
    walkFiles({
      root,
      patterns: reach,
      ignore: options.ignore,
      followSymlinks: options.followSymlinks,
      maxFileSize,
      onOversized: (file) => oversized.set(file.path, file),
    });
  // A document orientation names is read where the patterns do not reach it:
  // an agent's instructions live in .github/ and .cursor/rules/, where no
  // documentation pattern looks, and naming one there checked nothing
  // (ADR-0029). Walked apart, so a `!` in either list takes back only its own.
  const walked = joinWalks(await walk(patterns), options.orientation === undefined ? [] : await walk(options.orientation.files));

  const sources = await readAll(walked, options.concurrency ?? DEFAULT_CONCURRENCY);
  const present = new Set(walked.map((file) => file.path.toLowerCase()));
  const tooLarge = new Set([...oversized.keys()].map((path) => path.toLowerCase()));

  const checks = {
    claimsIn: createClaimReader(options.claims),
    isChecklist: createPathMatcher(options.checklists),
    isLedger: createPathMatcher(options.ledgers),
    registers: createRegisterCheck(options.registers, options.release ?? null),
    protocols: createProtocolCheck(options.protocols),
    orientation: createOrientationCheck(options.orientation),
  };
  const extracted = extractSources(sources, {
    ...checks,
    isRecord: createHistoryMatcher(options.historyPatterns),
    isStatusUnread: createStatusFilter(options.ignoreStatus),
    idScope: options.idScope,
  });
  // git is run only where a checked document names a commit (ADR-0025).
  const history = commitsToCheck(extracted, checks).length > 0 ? await readHistory(root, options.gitRef ?? 'HEAD') : undefined;

  const registers = options.registers;
  const unlisted: string[] = [];
  // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: a bare name in an ignore prunes directories of that name, which no repository has, as the walk's own default says.
  const ignore = options.ignore ?? [];
  const reach = [patterns, ...(options.orientation === undefined ? [] : [options.orientation.files])];
  const unreadRegisters =
    registers === undefined
      ? undefined
      : findUnreadRegisters(
          registers.files,
          await walkFiles({
            root,
            patterns: registers.files,
            ignore: GIVEN_BACK,
            maxFileSize: Infinity,
            // A name a pattern gives may be a file's, which a walk reads as a
            // directory and cannot list, and a directory may be gone, or the
            // root never there: none of them holds a register, and a pattern
            // that matches nothing for it says so as `no-file`.
            onUnlistable: (directory, error) => {
              const code = (error as NodeJS.ErrnoException).code;
              if (code !== 'ENOTDIR' && code !== 'ENOENT') unlisted.push(directory);
            },
          }),
          {
            walked: new Set(walked.map((file) => file.path)),
            oversized,
            read: new Set(sources.map((source) => source.path)),
            extracted: new Set(extracted.map((entry) => entry.document.path)),
            isRegister: checks.registers!.isRegister,
            config: options.configFile ?? CONFIG_FILES[0]!,
            limit: maxFileSize,
            readsWith: (path, directories) => {
              const given = [...ignore, ...directories.map((name) => `!${name}`)];
              return reach.some((list) => createWalkMatcher(list, given)(path));
            },
          },
        )
          .concat(unlistedRegisters(registers.files, unlisted))
          .filter(inScope(options, reach, ignore));

  return finish(
    analyseExtracted(extracted, {
      ...checks,
      unreadRegisters,
      waived: options.waived,
      history,
      // Consulted only for references that failed to resolve, so the cost is
      // bounded by the number of findings - and it buys the difference between
      // "that document does not exist" and "that document exists but your
      // include patterns did not reach it", which are different fixes.
      fileExists: (path) => present.has(path.toLowerCase()) || existsSync(`${root}/${path}`),
      isDirectory: (path) => statSync(`${root}/${path}`, { throwIfNoEntry: false })?.isDirectory() === true,
      isOversized: (path) => tooLarge.has(path.toLowerCase()),
      // A stray entry in the empty fallback changes a run only for a reference
      // whose target it matches, so the mutant that plants one survives every
      // corpus but one written for it.
      isIgnoredReference: createReferenceFilter(options.ignoreReferences ?? []),
      isIgnoredFamily: createFamilyFilter(options.families, options.ignoreFamilies),
      manifestFor: createManifestReader(root),
      isGitIgnored: createGitIgnoreCheck(root),
      pathsNamed: createNameIndex(root),
      severities: options.severities,
      projectRules: options.projectRules,
      maxRelated: options.maxRelated,
      anchors: options.anchors,
    }),
    walked.map((file) => file.path),
    started,
    checks.registers,
    [...oversized.values()].sort(byPath),
    maxFileSize,
  );
}

/**
 * What the walk for the registers a release gates leaves out: no directory
 * but a version-control store, which holds history and not the tree. The run
 * skips the rest of the default list, `build` and `vendor` among them, and a
 * register under one is a register the run left out, not one that is not
 * there (ADR-0032, amended 2026-12-19). A `!` before a name gives it back.
 */
const GIVEN_BACK: readonly string[] = DEFAULT_IGNORED_DIRECTORIES.filter((name) => !['.git', '.hg', '.svn'].includes(name)).map((name) => `!${name}`);

/**
 * The registers a release run gates and made no document of (ADR-0032,
 * amended 2026-12-19): the files there less the documents made. There is
 * what `registers.files` matches with nothing the run's reach leaves out - no
 * ignore, no size limit, no directory skipped by default but a
 * version-control store - and every register the run read, whether or not it
 * made a document of it. Joined with the documents alone, a register the run
 * read where the walk cannot reach - under a store the run's patterns name, or
 * behind a link a caller follows - and made no document of would be neither
 * there nor made, and pass. That walk follows no link, as the CLI's never
 * does: a register reached only through one is there where the run read it,
 * and otherwise a pattern that names it alone matches no register, and a glob
 * that matches another register as well passes over it. The reason each file
 * was made no document is told afterwards, and one the run walked and read is
 * `no-document`, which `@spec-ignore` makes. The walk gives its files in path
 * order, and the findings keep it.
 */
function findUnreadRegisters(
  files: readonly string[],
  onDisk: readonly WalkedFile[],
  run: {
    walked: ReadonlySet<string>;
    oversized: ReadonlyMap<string, WalkedFile>;
    read: ReadonlySet<string>;
    extracted: ReadonlySet<string>;
    isRegister: (path: string) => boolean;
    config: string;
    limit: number;
    /** Whether the walk reads a file once these directories are given back to it. */
    readsWith: (path: string, directories: readonly string[]) => boolean;
  },
): UnreadRegister[] {
  const there = new Set([...onDisk.map((file) => file.path), ...[...run.read].filter(run.isRegister)]);
  const unmatched = files
    .filter((pattern) => !isNegation(pattern))
    .filter((pattern) => {
      const matches = createGlobMatcher([pattern]);
      return ![...there].some(matches);
    })
    .map((pattern): UnreadRegister => ({ reason: 'no-file', pattern, config: run.config }));
  const unread = [...there]
    .filter((path) => !run.extracted.has(path))
    .map((path): UnreadRegister => {
      if (run.oversized.has(path)) return { reason: 'size', path, limit: run.limit };
      if (!run.walked.has(path)) return { reason: 'left-out', path, directories: skippedDirectories(path, run.readsWith) };
      if (!run.read.has(path)) return { reason: 'unreadable', path };
      return { reason: 'no-document', path };
    });
  return [...unmatched, ...unread];
}

/**
 * The directories the registers walk could not list that a pattern of
 * `registers.files` reaches beneath: each may hold a register the release
 * gates none of the rows of, so each is unread. The root is named `.`.
 */
export function unlistedRegisters(files: readonly string[], unlisted: readonly string[]): UnreadRegister[] {
  return unlisted.filter((directory) => mayHoldBeneath(files, directory)).map((path) => ({ reason: 'unreadable', path: path.length === 0 ? '.' : path, listing: true }));
}

/**
 * The directories to give back to the walk so that it reads a file,
 * outermost first, each name once: every one on its path that the walk skips
 * by default and the run has not given back already. None where giving them
 * all back is not enough: the run's patterns miss the file, or an ignore of
 * the run's own takes it out (ADR-0035). A file called `target` goes with
 * the names given back already: the walk reads it with that name or without.
 */
function skippedDirectories(path: string, readsWith: (path: string, directories: readonly string[]) => boolean): string[] {
  const skipped = [...new Set(path.split('/'))].filter((name) => DEFAULT_IGNORED_DIRECTORIES.includes(name));
  if (!readsWith(path, skipped)) return [];
  return skipped.filter((name) => !readsWith(path, skipped.filter((other) => other !== name)));
}

/**
 * Which unread registers a run answers for (ADR-0035). A release run answers
 * for every one: the paths typed for it are a narrowing the release step
 * chose, and a register they leave out is one it did not read. A plain check
 * answers only for what the configuration alone leaves out: a register its
 * own scope would read, which the paths typed for the run left out, is one
 * that run was not asked about, so `check docs/one.md` does not warn of
 * every other register.
 */
function inScope(options: AnalyseOptions, reach: readonly (readonly string[])[], ignore: readonly string[]): (entry: UnreadRegister) => boolean {
  if (options.release) return () => true;
  const scope = options.scope;
  const reaches =
    scope === undefined
      ? reach.map((list) => createWalkMatcher(list, ignore))
      : [scope.patterns, ...reach.slice(1)].map((list) => createWalkMatcher(list, scope.ignore));
  return (entry) => entry.reason !== 'left-out' || !reaches.some((reaches) => reaches(entry.path));
}

export interface Source {
  /** Repository-relative POSIX path. */
  readonly path: string;
  readonly text: string;
}

export interface AnalyseSourcesOptions extends RuleOptions {
  readonly fileExists?: ((path: string) => boolean) | undefined;
  readonly isDirectory?: ((path: string) => boolean) | undefined;
  /** Whether a path is a file the run did not read for its size: a link to one is no finding. */
  readonly isOversized?: ((path: string) => boolean) | undefined;
  readonly isIgnoredReference?: ((target: string) => boolean) | undefined;
  readonly isIgnoredFamily?: ((family: string) => boolean) | undefined;
  /** Whether a path holds a historical record rather than a specification. */
  readonly isRecord?: ((path: string) => boolean) | undefined;
  /** Whether a path's own status is not read, by `ignoreStatus` (ADR-0002). */
  readonly isStatusUnread?: ((path: string) => boolean) | undefined;
  /** Whose an id is that is no family's number: the repository's, or its file's directory's (ADR-0033). */
  readonly idScope?: 'repository' | 'directory' | undefined;
  /** What an `#anchor` binds to: everything, or only what a forge renders (ADR-0034). */
  readonly anchors?: 'any' | 'rendered' | undefined;
  /** The labels of the claims a path holds, with what each means, or nothing where it holds none. */
  readonly claimsIn?: ((path: string) => ReadonlyMap<string, Disposition> | undefined) | undefined;
  /** The account's rules a `--rule` typed for a release run lowered, which waive their legs (ADR-0035). */
  readonly waived?: readonly RuleId[] | undefined;
}

/**
 * Builds the protocol check from the configuration, or nothing where none is
 * configured: which files hold protocols, under which heading, what each
 * must write, and which labels must cite one (ADR-0028).
 */
export function createOrientationCheck(config: OrientationConfig | undefined): OrientationCheck | undefined {
  if (config === undefined) return undefined;
  return { isOrientation: createGlobMatcher(config.files), extensions: config.extensions ?? [], roots: config.roots ?? [], fences: config.fences === true };
}

/**
 * Builds the protocol check from the configuration, or nothing where none is
 * configured: which files hold protocols, under which heading, what each
 * must write, and which labels must cite one (ADR-0028).
 */
export function createProtocolCheck(config: ProtocolsConfig | undefined): ProtocolCheck | undefined {
  if (config === undefined) return undefined;
  return {
    holds: createGlobMatcher(config.files),
    heading: config.heading.trim().toLowerCase(),
    result: config.result.trim().toLowerCase(),
    resultName: config.result.trim(),
    fields: new Map(Object.entries(config.fields ?? {}).map(([anchor, names]) => [anchor.toLowerCase(), names])),
    claims: new Set(config.claims ?? []),
  };
}

/**
 * A predicate for a list of patterns, or nothing for none, as the history
 * matcher is: a check nobody configured costs no call per file.
 */
export function createPathMatcher(patterns: readonly string[] | undefined): ((path: string) => boolean) | undefined {
  if (patterns === undefined || patterns.length === 0) return undefined;
  return createGlobMatcher(patterns);
}

/**
 * Builds the reader of which documents hold claims, or nothing when none do.
 *
 * Throws for a label given a word that names no state, as a family filter
 * throws for a name no family has: the label would mean nothing, and its
 * claims would read as open or closed by a guess (ADR-0024).
 */
export function createClaimReader(
  claims: ClaimsConfig | undefined,
): ((path: string) => ReadonlyMap<string, Disposition> | undefined) | undefined {
  if (claims === undefined) return undefined;
  const labels = new Map<string, Disposition>();
  for (const [label, word] of Object.entries(claims.labels)) {
    const disposition = dispositionOfStateWord(word);
    if (disposition === undefined) throw new Error(`claims: "${label}" is given "${word}", which names no state: give one of ${KNOWN_STATE_WORDS.join(', ')}`);
    labels.set(label, disposition);
  }
  const holds = createGlobMatcher(claims.files);
  return (path) => (holds(path) ? labels : undefined);
}

/**
 * Builds the record predicate, or nothing when no patterns were given.
 *
 * Returning `undefined` rather than a predicate that always says no keeps the
 * common case free of a call per file, and makes "no history patterns" visible
 * as an absent option rather than as a function nobody can read.
 */
export function createHistoryMatcher(patterns: readonly string[] | undefined): ((path: string) => boolean) | undefined {
  if (patterns === undefined || patterns.length === 0) return undefined;
  return createGlobMatcher(patterns);
}

/**
 * Builds the predicate of whose status is not read, from `ignoreStatus`: every
 * path for `true`, the paths a list matches, or nothing for `false`, an
 * empty list or no key, as the history matcher is nothing for no patterns.
 * Throws for a pattern that starts with a `!`, as the configuration refuses
 * one: neither spec-graph nor spec-guard takes one in this key.
 */
export function createStatusFilter(ignoreStatus: boolean | readonly string[] | undefined): ((path: string) => boolean) | undefined {
  if (ignoreStatus === true) return () => true;
  if (ignoreStatus === false || ignoreStatus === undefined) return undefined;
  const negation = ignoreStatus.find(isNegation);
  if (negation !== undefined) throw new Error(negationRefusal(negation));
  return createPathMatcher(ignoreStatus);
}

/**
 * Builds the family predicate from an allowlist and a denylist.
 *
 * An allowlist is the stronger statement - "these are the families this
 * repository has" - and turns every other noun-number construct back into
 * prose. A denylist handles the narrower case where the corpus genuinely owns a
 * family but some of its numbers belong to somebody else, which is exactly
 * `RFC 2119` in a repository of local RFCs.
 *
 * Throws for a name no family has, as a pattern that is no glob throws: an
 * allowlist holding only `''` or `'ADR,RFC'` allowed nothing, and every
 * dangling citation went unreported.
 */
export function createFamilyFilter(
  families: readonly string[] | undefined,
  ignoreFamilies: readonly string[] | undefined,
): ((family: string) => boolean) | undefined {
  for (const name of [...(families ?? []), ...(ignoreFamilies ?? [])]) {
    if (!isFamilyName(name)) throw new Error(`"${name}" is not a family's name, such as ADR`);
  }
  const allowed = families && families.length > 0 ? new Set(families.map((f) => f.trim().toUpperCase())) : null;
  const denied = new Set((ignoreFamilies ?? []).map((f) => f.trim().toUpperCase()));
  if (allowed === null && denied.size === 0) return undefined;
  return (family: string): boolean => {
    const key = family.toUpperCase();
    if (denied.has(key)) return true;
    return allowed !== null && !allowed.has(key);
  };
}

interface Analysed {
  readonly graph: SpecGraph;
  readonly corpus: ResolvedCorpus;
  readonly diagnostics: readonly Diagnostic[];
  /** The account of the configured registers; absent where none is configured (ADR-0035). */
  readonly account?: ReleaseAccount | undefined;
}

/**
 * The whole engine, without a filesystem.
 *
 * Exported because it is the honest unit of composition: a monorepo tool that
 * already has the file contents in memory should not have to write them out to
 * a temporary directory to use spec-graph.
 */
export function analyseSources(sources: readonly Source[], options: AnalyseSourcesOptions = {}): Analysed {
  const extracted = extractSources(sources, options);
  return analyseExtracted(extracted, { ...options, unreadRegisters: withUnmade(sources, extracted, options) });
}

/**
 * The unread registers a caller gave, and each register source the run made
 * no document of, which `@spec-ignore` in it does. The CLI's walk names such
 * a register `no-document`; no walk runs here, and a register left out of
 * the account passes every row in it (ADR-0035). One the caller already
 * names is not named twice: one defect is one finding.
 */
function withUnmade(sources: readonly Source[], extracted: readonly ExtractedDocument[], options: AnalyseSourcesOptions): readonly UnreadRegister[] | undefined {
  const check = options.registers;
  const given = options.unreadRegisters;
  if (check === undefined) return given;
  const made = new Set(extracted.map((entry) => entry.document.path));
  const unmade = new Set(
    sources
      .map((source) => source.path)
      .filter((path) => check.isRegister(path) && !made.has(path) && !(given ?? []).some((entry) => 'path' in entry && entry.path === path)),
  );
  return [...(given ?? []), ...[...unmade].map((path): UnreadRegister => ({ reason: 'no-document', path }))];
}

/** Reads each source into the specifications it holds, as the options say to read it. */
function extractSources(sources: readonly Source[], options: AnalyseSourcesOptions): ExtractedDocument[] {
  const extracted: ExtractedDocument[] = [];
  for (const source of sources) {
    extracted.push(
      ...extractSpecifications({
        path: source.path,
        text: source.text,
        record: options.isRecord?.(source.path) === true,
        statusUnread: options.isStatusUnread?.(source.path) === true,
        directoryIds: options.idScope === 'directory',
        claims: options.claimsIn?.(source.path),
        ledger: options.isLedger?.(source.path) === true,
        protocols: options.protocols?.holds(source.path) === true ? { heading: options.protocols.heading, result: options.protocols.result } : undefined,
        orientation: options.orientation?.isOrientation(source.path) === true ? { extensions: options.orientation.extensions, fences: options.orientation.fences } : undefined,
      }),
    );
  }
  return extracted;
}

/** The commits a checklist or a ledger names, which a history is needed to look for. */
function commitsToCheck(extracted: readonly ExtractedDocument[], options: AnalyseSourcesOptions): CommitCitation[] {
  return extracted.flatMap((entry) => entry.commits).filter((citation) => holdsToCommits(options, citation.at.file));
}

/**
 * The rest of a run, from what extraction read. Refuses to run without a
 * history where a checked document names a commit: what was not looked for
 * was not found, and passing it over would read as found (ADR-0025).
 */
function analyseExtracted(extracted: readonly ExtractedDocument[], options: AnalyseSourcesOptions): Analysed {
  if (options.history === undefined && commitsToCheck(extracted, options).length > 0) {
    throw new Error('a checklist, a ledger or a register names a commit, and no history was given to look for it in: pass "history"');
  }
  // What was not looked for was not found, and passing it over would read as found (ADR-0029).
  if (options.fileExists === undefined && extracted.some((entry) => entry.paths.length > 0)) {
    throw new Error('an orientation document names a path, and no fileExists was given to look for it: pass "fileExists"');
  }
  // Asked only of a path an orientation document names, which the refusal above holds a fileExists for.
  const pathExists = (path: string): boolean => options.fileExists!(path) || options.isDirectory?.(path) === true;
  const corpus = resolveCorpus(extracted, {
    fileExists: options.fileExists,
    isDirectory: options.isDirectory,
    isOversized: options.isOversized,
    isIgnoredReference: options.isIgnoredReference,
    isIgnoredFamily: options.isIgnoredFamily,
    anchors: options.anchors,
  });
  const graph = buildGraph({ nodes: corpus.nodes, edges: corpus.edges });
  const check = options.registers;
  if (check === undefined) return { graph, corpus, diagnostics: runRules(graph, corpus, { ...options, pathExists }) };
  // A register file is read where the run made a document of the file itself:
  // its own entry is the one no region contains.
  const registers = extracted
    .filter((entry) => entry.containerId === null && check.isRegister(entry.document.path))
    .map((entry) => ({ path: entry.document.path, scanned: entry.scanned }));
  const account = releaseAccount({
    registers,
    corpus,
    check,
    // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: a caller that gives a register check gives the unread registers with it, analyseSources through withUnmade and the CLI from its walk.
    unread: options.unreadRegisters ?? [],
    waived: options.waived ?? [],
  });
  const diagnostics = runRules(graph, corpus, { ...options, pathExists, unreadRegisters: account.unread, uncountedRows: account.uncounted, unformedLines: account.unformed });
  return { graph, corpus, diagnostics, account };
}

function finish(
  analysed: Analysed,
  files: readonly string[],
  started: number,
  registers: RegisterCheck | undefined,
  oversized: readonly WalkedFile[],
  maxFileSize: number,
): AnalysisResult {
  const { graph, corpus, diagnostics, account } = analysed;
  const counts = { error: 0, warn: 0, info: 0 };
  for (const diagnostic of diagnostics) counts[diagnostic.severity] += 1;
  const records = new Set(corpus.documents.filter((node) => node.phase === 'record').map((node) => node.id));

  const summary: AnalysisSummary = {
    documents: corpus.documents.length,
    items: corpus.items.length,
    edges: graph.edges.length,
    // A record's unchecked boxes are minutes, not work. Counting them would
    // make the headline number the one thing in the report nobody can act on.
    openObligations: corpus.items.filter((item) => item.openness !== 'closed' && !records.has(item.document)).length,
    errors: counts.error,
    warnings: counts.warn,
    infos: counts.info,
    durationMs: Math.round((performance.now() - started) * 100) / 100,
    // A region whose id was taken leaves only itself out, and its file stays.
    duplicateIdFiles: corpus.duplicates.filter((duplicate) => duplicate.file).length,
  };

  return {
    graph,
    corpus,
    diagnostics,
    problems: corpus.problems,
    files,
    summary,
    ok: verdict(counts.error, registers?.release ?? null, account),
    ...(registers === undefined ? {} : { registers: summariseRegisters(corpus, registers) }),
    ...(registers?.release ? { release: formatVersion(registers.release) } : {}),
    ...(account === undefined ? {} : { account }),
    skipped: oversized.map((file): SkippedFile => ({ path: file.path, reason: 'size', bytes: file.size })),
    maxFileSize,
  };
}

/**
 * Whether git ignores a repository-relative path, as the `.gitignore` of the
 * root and of each directory above the path say, the nearer file's later
 * line deciding (ADR-0029, amended 2026-11-12).
 *
 * Asked only of a path an orientation document names that the repository
 * does not hold: `.claude/settings.local.json` is in no clone but its
 * writer's, and was a finding in every other. A line is read as git reads it
 * - `!` gives a path back, a trailing `/` names a directory, a `/` before the
 * end anchors it to the file's directory, and a name without one matches at
 * any depth - and a line the path dialect refuses is passed over. A file
 * inside a directory git ignores cannot be given back by git; given back
 * here, it is looked for, which only reports more. Each file is read once.
 */
export function createGitIgnoreCheck(root: string): (path: string) => boolean {
  // Keyed by the directory's path with a `/` after it, the root's being empty.
  // The cache saves reading a file again and never changes what it says, so
  // a mutant that never keeps an entry, or never finds one, is equivalent.
  const read = new Map<string, { readonly negated: boolean; readonly matches: (path: string) => boolean }[]>();
  const linesIn = (directory: string) => {
    const known = read.get(directory);
    if (known !== undefined) return known;
    const rules: { readonly negated: boolean; readonly matches: (path: string) => boolean }[] = [];
    read.set(directory, rules);
    let text: string;
    try {
      text = readFileSync(`${root}/${directory}.gitignore`, 'utf8');
    } catch {
      // No .gitignore here, or none that can be read: it ignores nothing.
      return rules;
    }
    for (const raw of text.split(/\r?\n/)) {
      // A blank line reaches the test below, empty, as a lone `/` does.
      let line = raw.trimEnd();
      if (line.startsWith('#')) continue;
      const negated = line.startsWith('!');
      if (negated) line = line.slice(1);
      // git reads a backslash as escaping the character after it; the path
      // dialect reads one as a separator. Before `#` or `!`, the two escapes
      // a .gitignore needs, it is taken out wherever it stands: `\#notes` is
      // the name `#notes`, and `a\#notes` the name `a#notes`.
      line = line.replace(/\\(?=[#!])/g, '');
      // git takes one trailing `/` as saying the line names a directory, and a
      // line still ending in one names nothing.
      if (line.endsWith('/')) line = line.slice(0, -1);
      if (line === '' || line.endsWith('/')) continue;
      const anchored = line.includes('/');
      // git roots a line at the `/` it opens with, and one that opens with two
      // names nothing, as the dialect reads a pattern still opening with one.
      const glob = anchored ? line.replace(/^\//, '') : `**/${line}`;
      try {
        // A directory is ignored with what is beneath it. A trailing `/` is
        // passed over: a path that is not there cannot say it is no directory.
        rules.push({ negated, matches: createGlobMatcher([glob, `${glob}/**`]) });
      } catch {
        // A line the path dialect refuses ignores nothing here.
      }
    }
    return rules;
  };
  return (path) => {
    const segments = path.split('/');
    let ignored = false;
    let directory = '';
    for (let depth = 0; depth < segments.length; depth += 1) {
      const below = segments.slice(depth).join('/');
      for (const rule of linesIn(directory)) if (rule.matches(below)) ignored = !rule.negated;
      directory += `${segments[depth]}/`;
    }
    return ignored;
  };
}

/**
 * The repository-relative paths of the files and directories each name is,
 * read the first time one is asked for, past the directories a walk skips.
 * Asked only for a bare name an orientation document names that the
 * repository does not hold where the document said: `release.yml` is most
 * likely the one `.github/workflows/` holds, if it holds the only one.
 */
export function createNameIndex(root: string): (name: string) => readonly string[] {
  let byName: ReadonlyMap<string, readonly string[]> | null = null;
  return (name) => {
    byName ??= pathsByName(root);
    return byName.get(name) ?? [];
  };
}

/**
 * The directories at the root named as a family's documents are, `adrs` or
 * `decisions`, that hold Markdown of which a run read none, sorted. The
 * default patterns read `adr/`, `rfcs/` and `specs/` and none of the
 * others, and said nothing of what they left.
 */
export async function unreadFamilyDirectories(root: string, read: readonly string[]): Promise<string[]> {
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isFamilyDirectory(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  const unread: string[] = [];
  // Node lists a directory sorted by byte on every host but Windows, where
  // NTFS lists it without regard to case. So a mutant that drops the sort
  // survives the sweep, which runs on Linux, and fails tests/unread-notes on
  // the Windows legs of the suite.
  for (const name of names.sort()) {
    if (read.some((path) => path.startsWith(`${name}/`))) continue;
    if ((await walkFiles({ root, patterns: [`${name}/**/*.md`] })).length > 0) unread.push(name);
  }
  return unread;
}

/** The agents' instructions at the root that `orientation` would hold to what they name. */
export function orientationDocumentsAt(root: string): string[] {
  return ['AGENTS.md', 'CLAUDE.md'].filter((name) => existsSync(`${root}/${name}`));
}

/**
 * The manifest nearest a directory of the repository that declares a kind of
 * name: the first of the kind's file names there, then in each directory
 * above, up to the root (ADR-0029). A name is matched as the directory lists
 * it, so `makefile` is not `Makefile` on a host whose disk folds case, and a
 * run reports the same file everywhere. Asked only of the directories that
 * hold an orientation document naming a command, and those above them.
 *
 * A Makefile's includes are read from its directory, as make reads them,
 * and only inside the repository: one outside it, or one that cannot be
 * read, leaves the Makefile alone (ADR-0029, amended 2026-12-05).
 */
export function createManifestReader(root: string): (directory: string, kind: CommandKind) => Manifest | undefined {
  const listed = (directory: string): ReadonlySet<string> => {
    try {
      return new Set(readdirSync(`${root}/${directory}`, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name));
    } catch {
      return new Set();
    }
  };
  const find = (directory: string, kind: CommandKind): Manifest | undefined => {
    const names = listed(directory);
    const name = MANIFESTS[kind].find((candidate) => names.has(candidate));
    if (name !== undefined) {
      const file = directory === '' ? name : `${directory}/${name}`;
      const include = (name: string): string | null => {
        const path = normalisePosix(joinPosix(directory, name));
        if (name.startsWith('/') || path.startsWith('../')) return null;
        try {
          return readFileSync(`${root}/${path}`, 'utf8');
        } catch {
          return null;
        }
      };
      return { file, names: namesIn(kind, readFileSync(`${root}/${file}`, 'utf8'), include) };
    }
    return directory === '' ? undefined : find(dirnamePosix(directory), kind);
  };
  return find;
}

/**
 * Two walks as one, each file once and in the order a walk gives: a file read
 * twice is a second document under the same id.
 */
function joinWalks(first: readonly WalkedFile[], second: readonly WalkedFile[]): WalkedFile[] {
  const files = new Map([...first, ...second].map((file) => [file.path, file]));
  // Sorted as strings are, by code unit, which is the order a walk gives.
  return [...files.keys()].sort().map((path) => files.get(path)!);
}

/** Reads files with bounded concurrency, skipping ones that cannot be read. */
async function readAll(files: readonly WalkedFile[], concurrency: number): Promise<Source[]> {
  // Pre-sized for throughput only: the length is set to what was read below,
  // so an array that starts empty ends the same. That mutant is equivalent.
  const out: Source[] = new Array(files.length);
  let cursor = 0;
  let written = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      // `>` for `>=` lets one worker take the index past the end, whose read
      // throws inside the `try` below and is skipped like any unreadable file:
      // an equivalent mutant.
      if (index >= files.length) return;
      const file = files[index] as WalkedFile;
      try {
        const text = await readFile(file.absolute, 'utf8');
        out[written] = { path: file.path, text };
        written += 1;
      } catch {
        // A file that vanished or cannot be decoded is skipped, not fatal.
      }
    }
  };

  // How many workers there are, once there is one, changes throughput and
  // nothing a caller sees: one reads every file, and each worker past the last
  // file returns at once. The mutants that only move the count are equivalent,
  // and no test counts workers.
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, files.length || 1)) }, worker);
  await Promise.all(workers);
  out.length = written;
  // Deterministic order regardless of which worker finished first. The walk
  // hands over each path once, and the sort acts only on whether a comparison
  // is negative, so the mutants that change its answer for two equal paths, or
  // give 0 rather than 1 for a later one, sort the same.
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Rebuilds a result around a narrower set of findings.
 *
 * The corpus, the graph and the counts of what is in them are unchanged - a
 * baseline suppresses findings, never facts. Only the tallies that describe the
 * findings, and the verdict that follows from them, move.
 */
export function withDiagnostics(result: AnalysisResult, diagnostics: readonly Diagnostic[]): AnalysisResult {
  const counts = { error: 0, warn: 0, info: 0 };
  for (const diagnostic of diagnostics) counts[diagnostic.severity] += 1;
  return {
    ...result,
    diagnostics,
    summary: { ...result.summary, errors: counts.error, warnings: counts.warn, infos: counts.info },
    ok: verdict(counts.error, result.release ?? null, result.account),
  };
}

/**
 * A run's verdict: nothing at error and, where it gates a release, an
 * account that passed. The second half reads no finding, so what lowers or
 * hides one moves the report and not the release (ADR-0035).
 */
function verdict(errors: number, release: unknown, account: ReleaseAccount | undefined): boolean {
  // mutation-equivalent next-line OptionalChaining `account?.passed` -> `account.passed`: a run is told a release only where it configures registers, and there it always makes an account.
  return errors === 0 && (release === null || account?.passed !== false);
}
