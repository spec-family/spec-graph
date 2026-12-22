/**
 * A register kept as a table, held to its status vocabulary (ADR-0027).
 *
 * spec-graph reads every such row as a specification named by its key
 * (ADR-0009). A register the configuration names is held further: each row's
 * status is a word the configuration knows, a row has what its status asks
 * for, and the rows still open are listed. Pure: the rules and the report
 * read what this answers.
 */

import { createGlobMatcher } from './glob.js';
import type { ResolvedCorpus } from './resolve.js';
import { isEmptyCell } from './sections.js';
import { LISTED_AT_MOST, type AnyRuleId, type DocumentNode, type RegisterNeed, type RegistersConfig, type RuleId, type Severity } from './types.js';

export type { RegisterNeed } from './types.js';

export const REGISTER_NEEDS: readonly RegisterNeed[] = ['resolution', 'citation', 'commit'];

export interface RegisterStatus {
  /** The status closes the row: it is no obligation and is not listed as open. */
  readonly closes: boolean;
  readonly needs: readonly RegisterNeed[];
}

/** A configured register check, ready to ask. */
export interface RegisterCheck {
  readonly isRegister: (path: string) => boolean;
  /** The header of the column a resolution is written in, in lower case, or `null` where none is named. */
  readonly resolution: string | null;
  /** Each status word in lower case. */
  readonly statuses: ReadonlyMap<string, RegisterStatus>;
  /** Whether an open row with no release target blocks the next major release (ADR-0032). */
  readonly untargeted: boolean;
  /** The release a `check --release` run gates, or `null` on an ordinary run. */
  readonly release: Version | null;
  /** Whether each register is held to the form GitHub renders as it is read (ADR-0036). */
  readonly strict: boolean;
  /** Each status word as the configuration writes it, which is how a strict register must write it. */
  readonly words: readonly string[];
}

/** Builds the check from the configuration, or nothing where no register is configured. */
export function createRegisterCheck(config: RegistersConfig | undefined, release: Version | null = null): RegisterCheck | undefined {
  if (config === undefined) return undefined;
  const statuses = new Map<string, RegisterStatus>();
  for (const [word, status] of Object.entries(config.statuses)) {
    statuses.set(word.toLowerCase(), { closes: status.closes === true, needs: status.needs ?? [] });
  }
  return {
    isRegister: createGlobMatcher(config.files),
    resolution: config.resolution?.toLowerCase() ?? null,
    statuses,
    untargeted: config.untargeted === 'major',
    release,
    strict: config.form === 'strict',
    words: Object.keys(config.statuses),
  };
}

/* -------------------------------------------------------------------------- */
/* Release targets (ADR-0032)                                                 */
/* -------------------------------------------------------------------------- */

/** A release, as semver numbers it: three numbers and nothing after them. */
export interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

const NUMBER = '(0|[1-9][0-9]*)';

/** The version `--release` gates: `1.2.0` or `v1.2.0`, and no prerelease or build. */
const RELEASE = new RegExp(`^v?${NUMBER}[.]${NUMBER}[.]${NUMBER}$`, 'i');

/**
 * The inside of a target's parenthesis: `before v1.2.0`, in any case, with
 * any spaces. Only a parenthesis `TARGET_OPENS` found is read, where no
 * letter follows `before`, so a mutant that lets the space before the `v` go
 * is equivalent.
 */
const TARGET = new RegExp(`^[ \\t]*before[ \\t]+v${NUMBER}[.]${NUMBER}[.]${NUMBER}[ \\t]*$`, 'i');

/**
 * Where a target opens: a parenthesis whose first word is `before`. The word
 * is the trigger, so everything written after it is a target or a finding,
 * and no spelling of one reads as no target at all.
 */
export const TARGET_OPENS = /[(][ \t]*before(?!\p{L})/giu;

/** Each place a target opens and each closing parenthesis, in the order they stand. */
const TARGET_BOUNDS = new RegExp(`${TARGET_OPENS.source}|[)]`, TARGET_OPENS.flags);

const versionOf = (found: RegExpExecArray): Version => ({ major: Number(found[1]), minor: Number(found[2]), patch: Number(found[3]) });

/** Reads the version a `check --release` run is given, or `null` where it is not one. */
export function parseRelease(text: string): Version | null {
  const found = RELEASE.exec(text);
  return found === null ? null : versionOf(found);
}

/** `1.2.0`, as a version is written in a report and in JSON. */
export const formatVersion = (version: Version): string => `${version.major}.${version.minor}.${version.patch}`;

/** Orders two versions by semver: negative where `a` comes first. */
export function compareVersions(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/**
 * Whether each rule names a leg of a release's account (ADR-0035): `true`
 * for the five rules whose findings are what the account holds - a register
 * not read, a table line no counted row explains, a target that does not
 * read, an open row the release reaches, and a line of a strict register
 * outside its form (ADR-0036). The account decides the exit
 * whatever is reported, and these findings say why, so the configuration
 * cannot lower one there, no baseline holds it and no log is exempt from it.
 * Every rule is named, so a new one cannot be added without saying which it
 * is: `RELEASE_RULES` and `RELEASE_SEVERITIES` are read from here.
 */
export const RELEASE_GATE: Readonly<Record<RuleId, boolean>> = Object.freeze({
  'ghost-handover': false,
  'stale-premise': false,
  'broken-reference': false,
  'reference-outside-corpus': false,
  'ambiguous-reference': false,
  // A register's own file left out for its id keeps its rows, and a row left
  // out for its key is a line the account counts as uncounted.
  'duplicate-id': false,
  'slug-read-as-number': false,
  'circular-delegation': false,
  'orphaned-obligation': false,
  'live-supersession': false,
  'unreciprocated-supersession': false,
  'state-conflict': false,
  'self-reference': false,
  'unknown-relation-key': false,
  'unevidenced-completion': false,
  'premature-completion': false,
  'unknown-commit': false,
  // The second row given a key is left out of the graph, and its line is
  // `uncounted-register-row`'s in the account whoever holds the key first, so
  // the release fails where the row is missing, not where this rule reaches
  // (ADR-0035, which reverses ADR-0032's forcing of 2026-12-19).
  'duplicate-key': false,
  // A status no word names is open, and its row is held to its target.
  'unknown-register-status': false,
  // What a closed row lacks: whether a row is closed is its status word's,
  // which the configuration states (ADR-0027).
  'incomplete-register-row': false,
  'mismatched-row-anchor': false,
  // A target that does not read is no target: its row is held to no release,
  // or to the first target that reads.
  'malformed-release-target': true,
  // The open rows the release waits on.
  'unmet-release-target': true,
  // A register the run did not read, whose rows the release passed unread,
  // as a gate over no register passes every release.
  'unread-register': true,
  // A table line of a read register that no counted row explains: a row the
  // release would pass without reading.
  'uncounted-register-row': true,
  // A line of a strict register GitHub may render otherwise than the release
  // reads it: the release cannot vouch for what it read there.
  'malformed-register-line': true,
  'incomplete-protocol': false,
  'undated-result': false,
  'target-without-protocol': false,
  'unrecorded-figure': false,
  'missing-path': false,
  'missing-import': false,
  'missing-command': false,
});

const GATE_RULES = (Object.keys(RELEASE_GATE) as RuleId[]).filter((rule) => RELEASE_GATE[rule]);

/**
 * The findings that say why a `check --release` run fails, which no
 * baseline holds there: a warning a plain check recorded must not let a tag
 * pass (ADR-0032, amended 2026-12-05; ADR-0035).
 */
export const RELEASE_RULES: ReadonlySet<AnyRuleId> = new Set<AnyRuleId>(GATE_RULES);

/**
 * The severities a `check --release` run sets over strict and the
 * configuration: each finding of a leg of the account is an error there,
 * whatever that file says, since the gate is the one step it must not loosen.
 * Only a `--rule` typed for that run says otherwise, and it waives the leg
 * (ADR-0032, amended 2026-12-05; ADR-0035).
 */
export const RELEASE_SEVERITIES: Readonly<Partial<Record<RuleId, Severity>>> = Object.freeze(
  Object.fromEntries(GATE_RULES.map((rule): [RuleId, Severity] => [rule, 'error'])),
);

/** A release that is a major one: `X.0.0` with `X` at least 1. A 0.x release never is. */
export const isMajor = (version: Version): boolean => version.major >= 1 && version.minor === 0 && version.patch === 0;

/** What a status cell says of a row's release: its target, and the parentheses that open as one and are not. */
export interface ReleaseTarget {
  readonly target: Version | null;
  /** The first of them, `LISTED_AT_MOST` at the most, each as it is written. */
  readonly malformed: readonly { readonly text: string; readonly second: boolean }[];
  /** How many more there are. */
  readonly more: number;
}

/**
 * Where each target of a status opens, and the parenthesis that closes it,
 * the first one after it, or -1 where none does. One pass settles each
 * opening by the first `)` it meets: a search from each opening read a cell
 * whose openings nothing closes to its end once for every one of them.
 */
function targetSpans(text: string): { readonly open: number; close: number }[] {
  const spans: { readonly open: number; close: number }[] = [];
  let settled = 0;
  for (const token of text.matchAll(TARGET_BOUNDS)) {
    if (token[0] !== ')') spans.push({ open: token.index, close: -1 });
    else for (; settled < spans.length; settled += 1) spans[settled]!.close = token.index;
  }
  return spans;
}

/**
 * The release a row's status cell says it must be closed before:
 * `decided (before v0.6.0)`. A parenthesis that opens with `before` and does
 * not read as one, or a second target, is malformed.
 *
 * The malformed ones past `LISTED_AT_MOST` are counted and not kept. Each is
 * a finding that repeats the row's key, and one that nothing closes runs to
 * the end of the cell, so a finding for every one said more than a string can
 * hold about a row of 100 KB (ADR-0032, amended 2026-12-22). The target is
 * looked for to the end of the cell all the same: a release waits on it.
 */
export function releaseTargetOf(rawStatus: string | null): ReleaseTarget {
  // A row with no status opens no target, and so does any text without a
  // `(before`: a mutant that puts other text here is equivalent.
  const text = rawStatus ?? '';
  let target: Version | null = null;
  const malformed: { text: string; second: boolean }[] = [];
  let more = 0;
  for (const { open, close } of targetSpans(text)) {
    const found = close === -1 ? null : TARGET.exec(text.slice(open + 1, close));
    if (found !== null && target === null) target = versionOf(found);
    else if (malformed.length === LISTED_AT_MOST) more += 1;
    else malformed.push({ text: (close === -1 ? text.slice(open) : text.slice(open, close + 1)).trimEnd(), second: found !== null });
  }
  return { target, malformed, more };
}

/**
 * Whether an open row blocks the release a run gates: its target is that
 * release or an earlier one, or it has none, the configuration says an
 * untargeted row blocks the next major, and the release is one.
 */
export function blocksRelease(target: Version | null, check: RegisterCheck, release: Version): boolean {
  return target === null ? check.untargeted && isMajor(release) : compareVersions(target, release) <= 0;
}

/**
 * The word a row's status opens with, in lower case: `done` of
 * `done: the refund rules (commit "...")`, of `done, as two types` and of
 * `Done`. Empty for a row with no status.
 */
export function statusWord(rawStatus: string | null): string {
  return (rawStatus ?? '').trim().split(/[\s:;,(]/)[0]!.toLowerCase();
}

/** A register's rows by status, and the ones still open, for the report and JSON. */
export interface RegisterSummary {
  readonly file: string;
  /** How many rows of the register the run counted: the rows of it the graph holds (ADR-0035). */
  readonly rows: number;
  /** How many rows hold each status word, in the configuration's order, unknown words after. */
  readonly statuses: Readonly<Record<string, number>>;
  /** Each row whose status leaves it open, in the order the register writes them, with the release it must close before. */
  readonly open: readonly OpenRow[];
  /** Each release an open row must close before, in version order, with those rows' keys (ADR-0032). */
  readonly targets: readonly { readonly version: string; readonly open: readonly string[] }[];
  /** The keys of the open rows with no target, where an untargeted row blocks the next major. */
  readonly untargeted?: readonly string[] | undefined;
  /** `"strict"` where the register is held to the form GitHub renders as it is read (ADR-0036); absent otherwise. */
  readonly form?: 'strict' | undefined;
}

export interface OpenRow {
  readonly key: string;
  readonly status: string;
  readonly line: number;
  readonly target?: string | undefined;
}

/** The rows of the configured registers a run read: a table's rows, each a specification. */
export function registerRows(corpus: ResolvedCorpus, check: RegisterCheck): DocumentNode[] {
  return corpus.documents.filter((document) => corpus.rows.has(document.id) && check.isRegister(document.at.file));
}

/**
 * Each configured register the run read, with its rows by status and the
 * open ones listed. A row whose status no configured word names is open:
 * nothing says it was settled, and \`unknown-register-status\` says why.
 */
export function summariseRegisters(corpus: ResolvedCorpus, check: RegisterCheck): RegisterSummary[] {
  const byFile = new Map<string, { rows: number; statuses: Record<string, number>; open: { row: OpenRow; target: Version | null }[] }>();
  for (const row of registerRows(corpus, check)) {
    const file = row.at.file;
    const entry = byFile.get(file) ?? { rows: 0, statuses: Object.fromEntries([...check.statuses.keys()].map((word) => [word, 0])), open: [] };
    byFile.set(file, entry);
    entry.rows += 1;
    const word = statusWord(row.rawStatus);
    entry.statuses[word] = (entry.statuses[word] ?? 0) + 1;
    if (check.statuses.get(word)?.closes === true) continue;
    const { target } = releaseTargetOf(row.rawStatus);
    const open: OpenRow = { key: row.id, status: word, line: row.at.span.start.line, ...(target === null ? {} : { target: formatVersion(target) }) };
    entry.open.push({ row: open, target });
  }
  return [...byFile].map(([file, entry]) => {
    const targets = new Map<string, { version: Version; open: string[] }>();
    for (const { row, target } of entry.open) {
      if (target === null) continue;
      const listed = targets.get(row.target!) ?? { version: target, open: [] };
      targets.set(row.target!, listed);
      listed.open.push(row.key);
    }
    return {
      file,
      rows: entry.rows,
      statuses: entry.statuses,
      open: entry.open.map(({ row }) => row),
      targets: [...targets.values()]
        .sort((a, b) => compareVersions(a.version, b.version))
        .map((listed) => ({ version: formatVersion(listed.version), open: listed.open })),
      ...(check.untargeted ? { untargeted: entry.open.filter(({ target }) => target === null).map(({ row }) => row.key) } : {}),
      ...(check.strict ? STRICT : {}),
    };
  });
}

const STRICT: { readonly form: 'strict' } = { form: 'strict' };

/** What a row is missing of what its status asks for, in the order the needs are listed. */
export function missingOf(row: DocumentNode, corpus: ResolvedCorpus, check: RegisterCheck, status: RegisterStatus): RegisterNeed[] {
  const missing: RegisterNeed[] = [];
  const cells = corpus.rows.get(row.id)!.cells;
  for (const need of status.needs) {
    if (need === 'resolution') {
      const cell = cells.find((candidate) => candidate.header.toLowerCase() === check.resolution);
      if (cell === undefined || isEmptyCell(cell.text)) missing.push(need);
    } else if (need === 'citation') {
      if (!citesInStatus(row, corpus)) missing.push(need);
    } else if (!corpus.commits.some((citation) => citation.owner === row.id)) {
      missing.push(need);
    }
  }
  return missing;
}

/**
 * Whether the row's status cell cites something: a reference that resolved,
 * or one that did not, which \`broken-reference\` reports, so that a row whose
 * one citation is mistyped is one finding and not two.
 */
function citesInStatus(row: DocumentNode, corpus: ResolvedCorpus): boolean {
  // A row with no status asks for nothing, so every row asked about has one.
  const status = row.statusAt!.span;
  // A citation is declared at its target, inside the cell and at neither of
  // its edges, so `>` for the `>=` and `<=` for the `<` answer alike. A row
  // contains nothing, so every edge from one is a citation.
  const inside = (at: { readonly span: { readonly start: { readonly offset: number } } }): boolean =>
    at.span.start.offset >= status.start.offset && at.span.start.offset < status.end.offset;
  return (
    corpus.edges.some((edge) => edge.from === row.id && inside(edge.declaredAt)) ||
    corpus.dangling.some((ref) => ref.from === row.id && inside(ref.declaredAt))
  );
}
