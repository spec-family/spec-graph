/**
 * The built-in diagnostics.
 *
 * Two of them - the two the whole project exists for - are written as selector
 * queries rather than as bespoke traversals. That is not a stunt: it is the
 * proof that the query language is expressive enough to be worth exposing. A
 * team whose convention spec-graph never anticipated can write the equivalent
 * of a built-in rule on the command line.
 *
 * ```text
 * ghost-handover  *[openness!=closed][phase!=retired] -delegates-to,blocked-by-> *[receptivity=sealed]
 * stale-premise   *[phase!=retired] -depends-on,assumes,amends,blocked-by-> document[phase=retired]
 * ```
 *
 * The rest are not path queries and are not pretended to be: dangling
 * references never became edges, and a cycle is not a fixed-length path.
 *
 * Every rule here obeys one discipline - **report the place a human can fix**.
 * For a supersession that the superseded document never acknowledged, that is
 * the superseded document, not the one that declared the relation.
 */

import { buildGraph, OBLIGATION_EDGES, type SpecGraph } from './graph.js';
import { isSetAside, receptivityOf } from './lifecycle.js';
import { dirnamePosix, joinPosix, normalisePosix, resolveFrom } from './paths.js';
import { renderTemplate, type ProjectRule } from './project-rules.js';
import { execute, parseQuery, type QuerySpec } from './select.js';
import { IMPLICIT_SOURCES, type CommandKind } from './commands.js';
import type { ResolvedCorpus } from './resolve.js';
import type {
  AnyRuleId,
  DanglingRef,
  Diagnostic,
  DocumentNode,
  Edge,
  FormReason,
  ItemNode,
  PathMention,
  RelatedLocation,
  RuleId,
  Severity,
  SourceRef,
  SpecNode,
  UncountedCause,
  UncountedLine,
  UnformedLine,
  UnreadRegister,
} from './types.js';
import { EDGE_TRAITS, LISTED_AT_MOST } from './types.js';
import { formatRef } from './source.js';
import { holdsCommit, type CommitHistory } from './history.js';
import {
  blocksRelease,
  formatVersion,
  missingOf,
  registerRows,
  RELEASE_RULES,
  releaseTargetOf,
  statusWord,
  type RegisterCheck,
  type RegisterNeed,
  type Version,
} from './registers.js';

/* -------------------------------------------------------------------------- */
/* Configuration                                                              */
/* -------------------------------------------------------------------------- */

export const DEFAULT_SEVERITIES: Readonly<Record<RuleId, Severity>> = Object.freeze({
  'ghost-handover': 'error',
  'stale-premise': 'error',
  'broken-reference': 'error',
  'reference-outside-corpus': 'warn',
  'ambiguous-reference': 'warn',
  'duplicate-id': 'warn',
  'slug-read-as-number': 'warn',
  'circular-delegation': 'error',
  'orphaned-obligation': 'error',
  'live-supersession': 'error',
  'unreciprocated-supersession': 'warn',
  'state-conflict': 'warn',
  'self-reference': 'info',
  'unknown-relation-key': 'warn',
  'unevidenced-completion': 'error',
  'premature-completion': 'error',
  'unknown-commit': 'error',
  'duplicate-key': 'error',
  'unknown-register-status': 'error',
  'incomplete-register-row': 'error',
  'mismatched-row-anchor': 'warn',
  'malformed-release-target': 'warn',
  'unmet-release-target': 'error',
  'unread-register': 'warn',
  'uncounted-register-row': 'warn',
  'malformed-register-line': 'warn',
  'incomplete-protocol': 'error',
  'undated-result': 'error',
  'target-without-protocol': 'error',
  'unrecorded-figure': 'error',
  'missing-path': 'error',
  'missing-import': 'warn',
  'missing-command': 'error',
});

export const RULE_IDS = Object.keys(DEFAULT_SEVERITIES) as readonly RuleId[];

/** One-line descriptions, printed by `spec-graph rules`. */
export const RULE_DESCRIPTIONS: Readonly<Record<RuleId, string>> = Object.freeze({
  'ghost-handover': 'an open obligation is handed to a document that can no longer absorb it',
  'stale-premise': 'a live document rests on a decision that has been retired or obviated',
  'broken-reference': 'a citation names a document or anchor that does not exist',
  'reference-outside-corpus': 'a citation names a real document the include patterns did not reach',
  'ambiguous-reference': 'a citation matches more than one document',
  'duplicate-id': 'a specification is left out for an id another has, or two ids differ only in case or separators',
  'slug-read-as-number': 'a file named by a whole slug is read as a number of no known family of documents',
  'circular-delegation': 'obligations form a cycle, so none of them can ever land, or supersessions do',
  'orphaned-obligation': 'a retired or frozen document still holds open obligations',
  'live-supersession': 'a document has been superseded but still presents itself as current',
  'unreciprocated-supersession': 'a retired or archived document does not say what replaced it',
  'state-conflict': 'an item declares two states that disagree about whether work remains',
  'self-reference': 'a document delegates to or depends on itself',
  'unknown-relation-key': 'a front-matter key reads as a relation but declares none',
  'unevidenced-completion': 'an item a checklist marks done cites no claim and names no commit',
  'premature-completion': 'an item marked done cites a claim whose label leaves work open',
  'unknown-commit': 'a checked document names a commit the history of its ref does not hold',
  'duplicate-key': 'a configured register gives a key to a second row, which the graph leaves out',
  'unknown-register-status': 'a row of a configured register has a status the configuration does not know',
  'incomplete-register-row': 'a row of a configured register lacks what its status asks for',
  'mismatched-row-anchor': 'a row of a configured register opens its key cell with an anchor that is not its key',
  'malformed-release-target': 'a row of a configured register opens a release target that does not read as (before vX.Y.Z)',
  'unmet-release-target': 'under check --release, an open row of a configured register must be closed before that release',
  'unread-register': 'a file registers.files matches is one the run reads a register table in, and each pattern there matches a file',
  'uncounted-register-row': 'each table line of a configured register is a register table\'s header or delimiter row, or a row the graph counts',
  'malformed-register-line': 'each line of a register held to the strict form is one GitHub renders as spec-graph reads it',
  'incomplete-protocol': 'a measurement protocol lacks a field the configuration asks of it',
  'undated-result': 'a measurement protocol gives a result that names no date and does not say none yet',
  'target-without-protocol': 'a claim whose label asks for a measurement cites no protocol',
  'unrecorded-figure': 'a marked figure names no record, or one with no dated result',
  'missing-path': 'an orientation document names a path the repository does not hold',
  'missing-import': 'an orientation document imports a file the repository does not hold',
  'missing-command': 'an orientation document names a script, target or recipe no manifest declares',
});

/**
 * The decision behind each rule.
 *
 * A rule that fires is a claim about somebody's repository, and the reasoning
 * for the claim is written down - in the ADR that decided it, not in a string
 * table. So the table holds a pointer rather than a paraphrase: a second copy
 * of the reasoning would drift from the first, and the first is the one
 * `npm run selfcheck` keeps honest.
 *
 * Printed by `spec-graph rules --explain`, which is how somebody who has just
 * been told their document is inconsistent finds out why anybody decided that.
 */
export const RULE_DECISIONS: Readonly<Record<RuleId, string>> = Object.freeze({
  'ghost-handover': 'docs/adr/0002-lifecycle-lattice.md',
  'stale-premise': 'docs/adr/0002-lifecycle-lattice.md',
  'broken-reference': 'docs/adr/0004-reference-resolution.md',
  'reference-outside-corpus': 'docs/adr/0004-reference-resolution.md',
  'ambiguous-reference': 'docs/adr/0004-reference-resolution.md',
  'duplicate-id': 'docs/adr/0004-reference-resolution.md',
  'slug-read-as-number': 'docs/adr/0004-reference-resolution.md',
  'circular-delegation': 'docs/adr/0005-rules-are-queries.md',
  'orphaned-obligation': 'docs/adr/0003-item-state-signals.md',
  'live-supersession': 'docs/adr/0002-lifecycle-lattice.md',
  'unreciprocated-supersession': 'docs/adr/0006-false-positives-cost-more.md',
  'state-conflict': 'docs/adr/0003-item-state-signals.md',
  'self-reference': 'docs/adr/0006-false-positives-cost-more.md',
  'unknown-relation-key': 'docs/adr/0014-a-relation-is-spelled-both-ways.md',
  'unevidenced-completion': 'docs/adr/0026-a-completion-cites-its-evidence.md',
  'premature-completion': 'docs/adr/0026-a-completion-cites-its-evidence.md',
  'unknown-commit': 'docs/adr/0025-commits-are-read-from-git.md',
  'duplicate-key': 'docs/adr/0027-a-register-row-is-held-to-its-status.md',
  'unknown-register-status': 'docs/adr/0027-a-register-row-is-held-to-its-status.md',
  'incomplete-register-row': 'docs/adr/0027-a-register-row-is-held-to-its-status.md',
  'mismatched-row-anchor': 'docs/adr/0027-a-register-row-is-held-to-its-status.md',
  'malformed-release-target': 'docs/adr/0032-a-row-can-name-the-release-it-blocks.md',
  'unmet-release-target': 'docs/adr/0032-a-row-can-name-the-release-it-blocks.md',
  'unread-register': 'docs/adr/0035-a-release-is-an-account-of-its-registers.md',
  'uncounted-register-row': 'docs/adr/0035-a-release-is-an-account-of-its-registers.md',
  'malformed-register-line': 'docs/adr/0036-a-register-can-be-held-to-a-form-github-renders-as-it-is-read.md',
  'incomplete-protocol': 'docs/adr/0028-a-figure-rests-on-a-record.md',
  'undated-result': 'docs/adr/0028-a-figure-rests-on-a-record.md',
  'target-without-protocol': 'docs/adr/0028-a-figure-rests-on-a-record.md',
  'unrecorded-figure': 'docs/adr/0028-a-figure-rests-on-a-record.md',
  'missing-path': 'docs/adr/0029-an-orientation-document-names-what-exists.md',
  'missing-import': 'docs/adr/0029-an-orientation-document-names-what-exists.md',
  'missing-command': 'docs/adr/0029-an-orientation-document-names-what-exists.md',
});

/**
 * Where a reader opens the ADR a rule's decision is written in. The paths in
 * `RULE_DECISIONS` are the repository's - selfcheck reads them, and a rename
 * breaks the pointer in the same run - but no package ships `docs/`, so a path
 * printed to somebody who installed spec-graph named nothing they had. The tag
 * of the release they run is the ADR as it stood for the rules they got.
 */
export function decisionUrl(path: string, version: string): string {
  return `https://github.com/spec-family/spec-graph/blob/v${version}/${path}`;
}


/**
 * The severity map `--strict` implies, and which rules it actually moved.
 *
 * Strict raises `warn` to `error` and leaves `info` alone. That asymmetry is
 * deliberate: the `info` rules are advisory by nature - a self-link in a table
 * of contents is a formatting quirk - and promoting them would resurrect
 * precisely the false-positive problem ADR-0006 exists to prevent.
 *
 * An explicit `--rule` always wins over strict, so `--strict --rule x=warn`
 * keeps `x` at warn. That is what makes strict usable: a team can turn it on
 * and exempt the one rule their repository disagrees with, rather than choosing
 * between all of it and none of it.
 */
export function resolveStrict(
  overrides: Partial<Record<AnyRuleId, Severity>> = {},
  strict = false,
  projectRules: readonly ProjectRule[] = [],
): { severities: Partial<Record<AnyRuleId, Severity>>; escalated: ReadonlySet<AnyRuleId> } {
  const severities: Partial<Record<AnyRuleId, Severity>> = { ...overrides };
  const escalated = new Set<AnyRuleId>();
  if (!strict) return { severities, escalated };

  // A project rule is escalated on the same terms as a built-in, reading its
  // declared severity as the default. Anything else would mean a team could
  // adopt --strict and quietly keep their own conventions advisory. (A default
  // list seeded with something that is not a rule is an equivalent mutant: with
  // no severity, it is never a warning to raise.)
  const defaults: [AnyRuleId, Severity][] = [
    ...RULE_IDS.map((id): [AnyRuleId, Severity] => [id, DEFAULT_SEVERITIES[id]]),
    ...projectRules.map((rule): [AnyRuleId, Severity] => [rule.id, rule.severity]),
  ];

  for (const [id, level] of defaults) {
    if (overrides[id] !== undefined) continue;
    if (level !== 'warn') continue;
    severities[id] = 'error';
    escalated.add(id);
  }
  return { severities, escalated };
}

export interface RuleOptions {
  readonly severities?: Partial<Record<AnyRuleId, Severity>> | undefined;
  /** Whether a path is a checklist, whose done items must cite their evidence (ADR-0026). */
  readonly isChecklist?: ((path: string) => boolean) | undefined;
  /** Whether a path is a status ledger, whose done rows may not cite open claims (ADR-0026). */
  readonly isLedger?: ((path: string) => boolean) | undefined;
  /** The history the commits a checked document names are looked for in (ADR-0025). */
  readonly history?: CommitHistory | undefined;
  /** The registers held to a status vocabulary (ADR-0027). */
  readonly registers?: RegisterCheck | undefined;
  /**
   * The account's `unread` leg: each configured register the run did not
   * read, and each pattern of `registers.files` that matches no file
   * (ADR-0035). A run handed its sources rather than walking for them has
   * only the registers among them it made no document of or that hold no
   * register table.
   */
  readonly unreadRegisters?: readonly UnreadRegister[] | undefined;
  /** The account's `uncounted` leg: each table line of a read register no counted row explains (ADR-0035). */
  readonly uncountedRows?: readonly UncountedLine[] | undefined;
  /** The account's `unformed` leg: the first line of each strict register outside its form (ADR-0036). */
  readonly unformedLines?: readonly UnformedLine[] | undefined;
  /** The measurement protocols and the claims and figures held to them (ADR-0028). */
  readonly protocols?: ProtocolCheck | undefined;
  /** The documents that orient a reader, and where a bare file name is looked for (ADR-0029). */
  readonly orientation?: OrientationCheck | undefined;
  /** Whether the repository holds a path, a file or a directory (ADR-0029). */
  readonly pathExists?: ((path: string) => boolean) | undefined;
  /**
   * Whether git ignores a repository-relative path: a local file a
   * switchboard names is in no clone but its writer's, and is not looked for
   * (ADR-0029, amended 2026-11-12).
   */
  readonly isGitIgnored?: ((path: string) => boolean) | undefined;
  /** The repository-relative paths of the files and directories a name is, which a hint names where there is one. */
  readonly pathsNamed?: ((name: string) => readonly string[]) | undefined;
  /**
   * The manifest nearest a directory that declares a kind of name - the
   * `package.json`, Makefile or justfile a command run there reads - or
   * nothing where none is there (ADR-0029). Without it no command is looked for.
   */
  readonly manifestFor?: ((directory: string, kind: CommandKind) => Manifest | undefined) | undefined;
  /** Cap on related locations attached to one finding. */
  readonly maxRelated?: number | undefined;
  /** Conventions the repository wrote for itself. See ADR-0016. */
  readonly projectRules?: readonly ProjectRule[] | undefined;
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

/** Runs every enabled rule and returns findings in report order. */
export function runRules(graph: SpecGraph, corpus: ResolvedCorpus, options: RuleOptions = {}): Diagnostic[] {
  const projectRules = options.projectRules ?? [];
  const severities: Partial<Record<AnyRuleId, Severity>> = { ...DEFAULT_SEVERITIES };
  // A project rule's declared severity is its default, and sits in the same
  // table the built-ins do - so `--rule`, `--strict` and `severities` reach it
  // by exactly the machinery they already had.
  for (const rule of projectRules) severities[rule.id] = rule.severity;
  Object.assign(severities, options.severities ?? {});
  const maxRelated = options.maxRelated ?? LISTED_AT_MOST;
  const out: Diagnostic[] = [];
  // A log is declared by `historyPatterns` or `@spec-history`, which is
  // configuration, and in a release run the configuration cannot loosen the
  // gate (ADR-0032, amended 2026-12-19). A finding that decides the release
  // is exempt from nothing there, though its subject is a log: the register
  // itself, or the first holder of a key a row was left out for.
  const releasing = options.registers !== undefined && options.registers.release !== null;

  const emit = (rule: AnyRuleId, build: () => Built): void => {
    const severity = severities[rule];
    // The `undefined` arm is the type system talking, not a case: the table is
    // seeded from every built-in and every project rule, and nothing emits an
    // id that is in neither. Deliberately untested - a mutant that drops it is
    // equivalent, and a test asserting otherwise would be asserting a fiction.
    if (severity === undefined || severity === 'off') return;
    const body = build();
    if (!(releasing && RELEASE_RULES.has(rule)) && exempt(graph, rule, body.nodes)) return;
    // `target` ahead of the spread: a rule that names one overrides the default,
    // and the eight that have nothing to name say nothing.
    out.push({ rule, severity, target: null, ...body, related: body.related.slice(0, maxRelated) });
  };

  // Ghost handovers are reported first and claim their edges, because
  // `blocked-by` is both obligation-transferring and load-bearing: without this,
  // one open question blocked by an archived decision would produce two
  // findings on the same line, for the same defect, with the same fix.
  const claimed = ghostHandovers(graph, emit);
  stalePremises(graph, emit, claimed);
  brokenReferences(corpus, emit);
  duplicateIds(corpus, options, emit);
  slugsReadAsNumbers(corpus, emit);
  circularDelegations(graph, emit);
  orphanedObligations(graph, emit);
  supersessions(graph, emit);
  stateConflicts(graph, emit);
  completions(graph, corpus, options, emit);
  unknownCommits(corpus, options, emit);
  registerFindings(corpus, options, emit);
  unreadRegisters(options, emit);
  uncountedRows(options, emit);
  unformedLines(options, emit);
  protocolFindings(graph, corpus, options, emit);
  missingPaths(corpus, options, emit);
  missingImports(corpus, options, emit);
  missingCommands(corpus, options, emit);
  misreadKeys(corpus, emit);
  selfReferences(graph, emit);
  projectFindings(graph, projectRules, emit);

  // One defect is one finding: a row left out for its key is said once, by
  // `duplicate-key` where that is an error, and by its line where the rule
  // was lowered; a line of a strict register the account already holds as
  // uncounted, or whose target does not read, is said by that finding alone,
  // unless a `--rule` lowered that finding and not the form's: an error
  // behind a warning would fail a run that shows no error.
  // What is shown alone: the exit reads the account.
  const keyed = new Set(out.filter((finding) => finding.rule === 'duplicate-key' && finding.severity === 'error').map(lineOf));
  const saying = out.filter((finding) => SAID_BEFORE_FORM.has(finding.rule));
  const said = new Set(saying.map(lineOf));
  const saidAsError = new Set(saying.filter((finding) => finding.severity === 'error').map(lineOf));
  return sortDiagnostics(
    out.filter((finding) => {
      if (finding.rule === 'uncounted-register-row') return !keyed.has(lineOf(finding));
      if (finding.rule !== 'malformed-register-line') return true;
      return !(finding.severity === 'error' ? saidAsError : said).has(lineOf(finding));
    }),
  );
}

/** The findings that say what a line outside the strict form would say again. */
const SAID_BEFORE_FORM: ReadonlySet<AnyRuleId> = new Set<AnyRuleId>(['uncounted-register-row', 'malformed-release-target']);

/** A finding's file and line, as one key. */
const lineOf = (finding: Diagnostic): string => `${finding.at.file}:${finding.at.span.start.line}`;

/** What a rule returns: the finding, minus what `emit` knows better. */
type Built = Omit<Diagnostic, 'rule' | 'severity' | 'target'> & { readonly target?: string };

type Emit = (rule: AnyRuleId, build: () => Built) => void;

/**
 * Rules about what a document cites, rather than about what it owes.
 *
 * These are the ones a historical record still answers for. A link that goes
 * nowhere is broken whoever wrote it and whenever they wrote it.
 */
const REFERENCE_RULES: ReadonlySet<AnyRuleId> = new Set<AnyRuleId>([
  'broken-reference',
  'reference-outside-corpus',
  'ambiguous-reference',
  // A key that declares no relation is a citation that did not happen, which a
  // journal answers for as squarely as a link that goes nowhere. ADR-0011 keeps
  // a record's obligations out of the report, not its references.
  'unknown-relation-key',
  // A name every citation of a document lands on, or misses it by, is the
  // record's to answer for as its links are.
  'duplicate-id',
  'slug-read-as-number',
]);

/**
 * Whether a finding is about history rather than about work.
 *
 * A record reports that something was decided; it does not decide anything. Its
 * open checkboxes are minutes, its delegations are things that were said, and
 * its lifecycle is not a lifecycle. So a record is never the *subject* of a
 * finding about obligations or lifecycle - though it is still a legitimate
 * target of one, because delegating live work into a log is exactly the ghost
 * handover this tool exists to find.
 *
 * Stated once, here, rather than as a guard repeated in eight rules: the
 * exemption is a property of what counts as a finding, not of any one rule, and
 * a rule added later inherits it without having to remember. See ADR-0011.
 *
 * All of that is a log's, declared by `historyPatterns` or `@spec-history`. A
 * document that is a record because it says `archived` is a closed round of
 * work, and nothing about it makes its claims history: a supersession it
 * declares, a cycle it closes and a link to itself are still somebody's to
 * correct. What it owes and what it rests on are history, as they were when
 * `archived` read as retired, and that is all it is exempt from.
 */
function exempt(graph: SpecGraph, rule: AnyRuleId, nodes: readonly string[]): boolean {
  if (REFERENCE_RULES.has(rule)) return false;
  // Every other rule names its subject first, and names a node of the graph,
  // which has an owning document: the two guards below narrow types, and their
  // mutants are equivalent.
  const subject = nodes[0];
  if (subject === undefined) return false;
  const owner = graph.owningDocument(subject);
  if (owner?.phase !== 'record') return false;
  return owner.history || CLOSED_ROUND_RULES.has(rule);
}

/**
 * The rules an archived document is exempt from as their subject: work it
 * hands on and premises it rests on. Their queries left a retired source out,
 * and `archived` was retired until it became a record.
 */
const CLOSED_ROUND_RULES: ReadonlySet<AnyRuleId> = new Set<AnyRuleId>(['ghost-handover', 'stale-premise']);

/* -------------------------------------------------------------------------- */
/* Ghost handovers                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The flagship failure mode: an obligation handed into a closed ledger.
 *
 * The source must still be open and must not itself be retired - a retired
 * document delegating to another retired document is history, not a defect,
 * and reporting it would bury the live findings underneath the archive.
 */
const GHOST_HANDOVER: QuerySpec = parseQuery(
  '*[openness!=closed][phase!=retired] -delegates-to,blocked-by-> *[receptivity=sealed]',
);

/** Emits ghost-handover findings and returns the edges they account for. */
function ghostHandovers(graph: SpecGraph, emit: Emit): Set<string> {
  const claimed = new Set<string>();
  for (const match of execute(graph, GHOST_HANDOVER)) {
    const source = match.nodes[0] as SpecNode;
    const target = match.nodes[1] as SpecNode;
    const edge = match.edges[0] as Edge;
    // A node always has an owning document; the guard narrows the type, and its
    // mutant is equivalent.
    const targetDocument = graph.owningDocument(target.id);
    if (!targetDocument) continue;

    const seal = sealOf(targetDocument);
    const sealed = SEALED_WORD[seal] ?? 'frozen';
    const what = source.kind === 'item' ? 'open obligation' : 'obligation';
    const verb = EDGE_TRAITS[edge.kind].phrase;
    claimed.add(edgeKey(edge));

    emit('ghost-handover', () => ({
      message: `${what} ${verb} ${describe(target)}, which is ${sealed}`,
      at: edge.declaredAt,
      nodes: [source.id, target.id],
      related: [
        related(targetDocument.statusAt ?? targetDocument.at, `${targetDocument.id} is ${sealed}${statusSuffix(targetDocument)}`),
        ...(source.kind === 'item' ? [related(source.at, `the obligation: ${source.text}`)] : []),
      ],
      hint: HANDOVER_HINT[seal]?.(targetDocument.id) ?? FROZEN_HINT(targetDocument.id),
    }));
  }
  return claimed;
}

/** Which kind of sealed document this is: its phase, or `archived` for a closed round. */
function sealOf(document: DocumentNode): string {
  return document.phase === 'record' && !document.history ? 'archived' : document.phase;
}

/** How a sealed target is described in a ghost-handover message. */
const SEALED_WORD: Readonly<Partial<Record<string, string>>> = {
  retired: 'retired',
  record: 'a historical record',
  archived: 'archived',
};

const FROZEN_HINT = (id: string): string =>
  `${id} is frozen and cannot take on new work - open an amendment, or close this here`;

/** What to do about work handed into each kind of sealed document. */
const HANDOVER_HINT: Readonly<Partial<Record<string, (id: string) => string>>> = {
  retired: (id) => `nothing will be read from ${id} again - re-home this in a live document, or close it here`,
  record: (id) => `${id} is a log of what happened and will never act - re-home this in a live document`,
  archived: (id) => `${id} is a closed round of work and will never act - re-home this in a live document`,
};

/** Identity of a relation, for the hand-off between overlapping rules. */
function edgeKey(edge: Edge): string {
  return `${edge.kind} ${edge.from} ${edge.to}`;
}

/* -------------------------------------------------------------------------- */
/* Stale premises                                                             */
/* -------------------------------------------------------------------------- */

/**
 * A live document resting on something that stopped being true.
 *
 * Only load-bearing relations count. A "See also" pointing at a superseded ADR
 * is ordinary cross-referencing; `assumes` pointing at the same document means
 * somebody is designing around a constraint that was abolished.
 */
const STALE_PREMISE_DOCUMENT: QuerySpec = parseQuery(
  '*[phase!=retired] -depends-on,assumes,amends,blocked-by-> document[phase=retired]',
);
const STALE_PREMISE_ITEM: QuerySpec = parseQuery(
  '*[phase!=retired] -depends-on,assumes,amends,blocked-by-> item[state=obviated]',
);

function stalePremises(graph: SpecGraph, emit: Emit, claimed: ReadonlySet<string>): void {
  const seen = new Set<string>();
  for (const spec of [STALE_PREMISE_DOCUMENT, STALE_PREMISE_ITEM]) {
    for (const match of execute(graph, spec)) {
      const source = match.nodes[0] as SpecNode;
      const target = match.nodes[1] as SpecNode;
      const edge = match.edges[0] as Edge;
      // Already reported as a ghost handover, which says the same thing in the
      // terms the reader needs.
      if (claimed.has(edgeKey(edge))) continue;
      // `execute` already returns one path per pair of nodes, and the two
      // selectors reach different kinds of node, so this never skips today and
      // its mutants are equivalent. It keeps one finding per premise if either
      // of those stops being true.
      const key = `${source.id}>${target.id}>${edge.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const targetDocument = graph.owningDocument(target.id);
      const because =
        target.kind === 'item'
          ? 'that question was obviated - its premise no longer holds'
          : `${target.id} is retired${statusSuffix(targetDocument)}`;

      emit('stale-premise', () => ({
        message: `${describe(source)} ${EDGE_TRAITS[edge.kind].phrase} ${describe(target)}, which no longer holds`,
        at: edge.declaredAt,
        nodes: [source.id, target.id],
        // Point at the status line when there is one: that is the sentence that
        // makes the premise stale, and repeating the document's first line
        // underneath it adds nothing. A document target owns itself, so the
        // optional chain is never taken.
        related: [related(target.kind === 'document' ? (targetDocument?.statusAt ?? target.at) : target.at, because)],
        hint: `re-check this dependency: the constraint it assumes may have been lifted when ${target.kind === 'item' ? 'the question closed' : `${target.id} was retired`}`,
      }));
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Reference integrity                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Keys that read as relations and declared none.
 *
 * The only rule here that is about the text rather than about the graph, and it
 * earns the place by what its absence costs: the finding is that an edge the
 * author wrote down is *not* in the graph, and a missing edge is invisible in a
 * report that says everything is consistent. Nothing else would ever mention it.
 */
function misreadKeys(corpus: ResolvedCorpus, emit: Emit): void {
  for (const misread of corpus.misreadKeys) {
    emit('unknown-relation-key', () => ({
      message: `"${misread.key}" declares no relation`,
      at: misread.at,
      nodes: [misread.from],
      // The key, so two misspellings in one document are two findings rather
      // than one with a count of two - `nodes` names the document and nothing
      // else here names which key.
      target: misread.key,
      related: [],
      hint: `spell it ${misread.suggestion}, or move it out of front matter if it is not a relation`,
    }));
  }
}

function brokenReferences(corpus: ResolvedCorpus, emit: Emit): void {
  for (const ref of corpus.dangling) {
    if (ref.reason === 'ambiguous') {
      emit('ambiguous-reference', () => ({
        message: `"${ref.target}" matches ${ref.candidates.length} documents`,
        at: ref.declaredAt,
        nodes: [ref.from],
        target: ref.target,
        related: [],
        hint: `disambiguate it - candidates: ${ref.candidates.join(', ')}`,
      }));
      continue;
    }

    // A link to a file that exists but was not included is a configuration
    // problem: the graph is not broken, the corpus is just incomplete. Reporting
    // it as an error means a repository whose specifications live somewhere the
    // default patterns miss fails on its first run, for something the user has
    // not done wrong.
    const rule: RuleId = ref.reason === 'not-a-spec' ? 'reference-outside-corpus' : 'broken-reference';

    emit(rule, () => ({
      message: brokenMessage(ref),
      at: ref.declaredAt,
      nodes: [ref.from],
      target: ref.target,
      related: [],
      hint: brokenHint(ref),
    }));
  }
}

/**
 * Specifications a citation cannot tell apart by their ids (ADR-0004,
 * amended 2026-12-13): each left out of the graph for an id another already
 * has, and each kept whose id folds to the key of one kept before it, as
 * `setup-ci` does to `set-up-ci`. A row a configured register leaves out for
 * its key is `duplicate-key`'s, which names the register's fix: one defect,
 * one finding. The register's own file, or a heading's region in it, is this
 * rule's: it hides no row (ADR-0035).
 */
function duplicateIds(corpus: ResolvedCorpus, options: RuleOptions, emit: Emit): void {
  for (const duplicate of corpus.duplicates) {
    const register = options.registers?.isRegister(duplicate.at.file) === true;
    if (duplicate.row === true && register) continue;
    const what = duplicate.file === true ? 'file' : 'region';
    // A register's rows are kept when the file's own id is lost (ADR-0035),
    // and the release counts them, so the file is not one nothing is read in.
    const lost = register && duplicate.file === true ? 'only the rows of its register are checked' : 'nothing in it is checked';
    emit('duplicate-id', () => ({
      message: `"${duplicate.id}" is already the id of ${formatRef(duplicate.first)}, so this ${what} is left out of the graph: ${lost}`,
      at: duplicate.at,
      nodes: [duplicate.id],
      target: `${duplicate.at.file}:${duplicate.at.span.start.line}`,
      related: [related(duplicate.first, 'the specification that keeps the id')],
      hint: `rename one of the two, or declare an id of its own for this ${what}`,
    }));
  }
  for (const ids of corpus.foldedIds) {
    // Each id after the first collides with every one before it, and renaming
    // it settles all of them: one finding an id, at the id, naming the first.
    // The first alone is related, as the message names it: listing every
    // other id made K findings of K places, a million for a thousand ids.
    const [first, ...later] = ids;
    const firstAt = related(corpus.nodes.get(first!)!.at, `"${first!}" folds to the same key`);
    for (const id of later) {
      emit('duplicate-id', () => ({
        message: `"${id}" differs from "${first!}" only in case or separators, so a citation spelled as neither matches both`,
        at: corpus.nodes.get(id)!.at,
        nodes: [id, first!],
        target: first!,
        related: [firstAt],
        hint: 'rename one of them, or declare an id for one that a citation can tell apart from the other',
      }));
    }
  }
}

/**
 * A file named by a whole slug and read as a number of no known family,
 * in any directory (ADR-0004, amended 2026-12-13). The number started that
 * family, and prose spelling another of its numbers, "OAuth1", became a
 * citation of a document nobody wrote. An `id:` that is the stem takes the
 * number back, and one that is the number keeps it on purpose.
 */
function slugsReadAsNumbers(corpus: ResolvedCorpus, emit: Emit): void {
  for (const read of corpus.slugNumbers) {
    emit('slug-read-as-number', () => ({
      message: `named "${read.name}", it is read as ${read.id} from its ${read.from === 'stem' ? 'name' : 'title'}, a number of no known family of documents`,
      at: read.at,
      nodes: [read.id],
      related: [],
      // A known family's number is never foreign, but `pep-0008.md` is
      // PEP-0008 still, and `oauth2-login.md` no OAUTH-2: only the file can
      // say which it is, and the number kept for a slug silences this rule
      // over the prose citations it started.
      hint: `if "${read.name}" is a name, write "id: ${read.name}" in its front matter to name it by its file and start no family; only if the file is ${read.id} itself, write "id: ${read.id}" to keep the number`,
    }));
  }
}

function brokenMessage(ref: DanglingRef): string {
  switch (ref.reason) {
    case 'unknown-anchor':
      return `"${ref.target}" points at an anchor that does not exist`;
    case 'not-a-spec':
      return `"${ref.target}" resolves to a file that is not a specification`;
    default:
      return `"${ref.target}" does not resolve to any document`;
  }
}

function brokenHint(ref: DanglingRef): string {
  // Asked before the near misses: under the rendered mode they are the ids
  // the forges render no anchor for.
  if (ref.unrendered !== undefined) return unrenderedHint(ref.unrendered, ref.rowAnchor);
  if (ref.candidates.length > 0) return `did you mean ${ref.candidates.slice(0, 3).join(', ')}?`;
  // A wiki link carries no path, only a name, so whether it means a document at
  // all is a repository convention. Naming the flag here is what keeps that a
  // one-run discovery rather than a support question.
  if (ref.raw.startsWith('[[') && ref.reason === 'unknown-target') {
    return `fix the identifier, or - if [[...]] tags a concept here - exclude it: --ignore-ref "${suggestReferenceGlob(ref.target)}"`;
  }
  switch (ref.reason) {
    case 'unknown-anchor':
      return 'check the heading or item id it is meant to address';
    case 'not-a-spec':
      // Name the pattern that would include it: "widen your patterns" is advice
      // the reader then has to translate, and this is the translation.
      return `include it, for example: spec-graph "${suggestPattern(ref)}"`;
    default:
      // A word and a number in prose is a citation only in a family some
      // document belongs to, so where it is a phrase the family is the
      // mistake: the flag that passes it over, and the file that made it one.
      return ref.family === undefined
        ? 'fix the identifier, or add the document it names'
        : `fix the identifier, or add the document it names - or, if it is not a citation, --ignore-family ${ref.family.name} passes over the family ${ref.family.startedBy} started`;
  }
}

/**
 * A glob covering the family of concept tags a target belongs to.
 *
 * `trap 55` suggests `trap *` rather than `trap 55`, because these tags come in
 * numbered series and excluding them one at a time is not a fix anybody would
 * accept. The separator stays in the glob - `trap-55` suggests `trap-*` - or
 * the flag the hint names would not silence the finding it is attached to. A
 * target with no trailing number, or nothing before it, is suggested verbatim.
 */
function suggestReferenceGlob(target: string): string {
  // The scanner hands over a wiki link's target trimmed already, so the trim's
  // mutant is equivalent; and unanchored at the start the pattern would match
  // the same, because the lazy stem can always begin at the first character.
  const trimmed = target.trim();
  const stem = /^(.*?[\s._-]*)\d+$/.exec(trimmed)?.[1];
  return stem !== undefined && /[^\s._-]/.test(stem) ? `${stem}*` : trimmed;
}

/**
 * The narrowest include pattern that would reach a target the corpus missed.
 *
 * Built from the *resolved* repository-relative path, not the link as written:
 * `../notes.md` cited from `docs/adr/` needs `docs/**\/*.md`, and suggesting
 * `../**\/*.md` would be worse than saying nothing. The extension is the
 * file's own, as written: `**\/*.md` never reaches `NOTES.txt`. Resolution
 * hands over only a file whose name ends in a document's extension, so the
 * last dot is where it starts.
 */
function suggestPattern(ref: DanglingRef): string {
  const withoutAnchor = (ref.target.split('#')[0] ?? ref.target).trim();
  const resolved = resolveFrom(ref.declaredAt.file, withoutAnchor);
  const directory = dirnamePosix(resolved);
  const files = `**/*${resolved.slice(resolved.lastIndexOf('.'))}`;
  return directory.length > 0 ? `${directory}/${files}` : files;
}

/* -------------------------------------------------------------------------- */
/* Cycles                                                                     */
/* -------------------------------------------------------------------------- */

function circularDelegations(graph: SpecGraph, emit: Emit): void {
  // Obligations and supersessions are searched apart. A loop that needs a
  // supersession to close carries a question only as far as the document at
  // the head of that supersession, which passes it no further: the question
  // lands, and the loop is a cycle of neither kind (ADR-0005).
  cycles(graph, withoutHandOffs(graph), OBLIGATION_EDGES, emit, (count) => `delegation cycle across ${count} documents: nothing in it can ever land`);
  cycles(graph, graph, ['supersedes'], emit, (count) => `supersession cycle across ${count} documents`);
}

/** Reports each loop `searched` holds over relations of `kinds`. */
function cycles(
  graph: SpecGraph,
  searched: SpecGraph,
  kinds: readonly Edge['kind'][],
  emit: Emit,
  message: (count: number) => string,
): void {
  // Projected onto documents, so a question handed back and forth between two
  // of them is found even though each delegation runs item -> document and the
  // raw graph therefore contains no cycle at all.
  for (const component of searched.cycles(kinds, { byDocument: true })) {
    // A projected component is two documents or more, each with the edge that
    // holds it in: the filter, the length guard and the empty-edges cases below
    // never decide, and their mutants are equivalent. They keep the rule true
    // if `cycles` ever returns less.
    const members = component
      .map((id) => graph.document(id))
      .filter((node): node is DocumentNode => node !== undefined);
    if (members.length < 2) continue;
    // A cycle is a set, not a subject, so the exemption at `emit` cannot see it.
    // One log in the loop means the loop is partly a report of what was once
    // said, and nothing in it is owed by anybody. An archived document in it
    // is not a log: its half of the loop is a claim it still makes.
    if (members.some((member) => member.history)) continue;

    const edges = cycleEdges(searched, component, kinds);
    const head = members[0] as DocumentNode;

    emit('circular-delegation', () => ({
      message: message(members.length),
      at: edges[0]?.declaredAt ?? head.at,
      nodes: component,
      related: edges.map((edge) => related(edge.declaredAt, `${edge.from} ${EDGE_TRAITS[edge.kind].phrase} ${edge.to}`)),
      hint: 'break the loop: one of these must own the work outright, or be closed',
    }));
  }
}

/**
 * The graph without the questions a superseded document handed to its successor.
 *
 * `ADR-0002 supersedes ADR-0001`, and ADR-0001 defers its open question to
 * ADR-0002: the question went to the decision that replaced the one asking it,
 * which is the hand-off a supersession is for (ADR-0006). It closes no loop of
 * obligations: a successor that hands a question back into the document it
 * replaced is a ghost handover, reported as that. Two documents passing a
 * question back and forth still close a cycle, and so does a question handed
 * to any document other than one that replaced the document handing it.
 */
function withoutHandOffs(graph: SpecGraph): SpecGraph {
  // Both ends of an edge are nodes, so the fallback is never taken.
  const owner = (id: string): string => graph.owningDocument(id)?.id ?? id;
  const successors = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (edge.kind !== 'supersedes') continue;
    const replaced = owner(edge.to);
    const set = successors.get(replaced) ?? new Set<string>();
    set.add(owner(edge.from));
    successors.set(replaced, set);
  }
  const kept = graph.edges.filter(
    (edge) => !(OBLIGATION_EDGES.includes(edge.kind) && successors.get(owner(edge.from))?.has(owner(edge.to))),
  );
  // Rebuilding a graph with every edge kept gives back the same graph, so the
  // comparison only saves the work: its mutants are equivalent.
  return kept.length === graph.edges.length ? graph : buildGraph({ nodes: graph.nodes, edges: kept });
}

/**
 * The relations that keep a component strongly connected.
 *
 * Membership is by owning document, because the component is a projection: the
 * edge that closes the loop is usually written on an item, and that is the line
 * the report has to point at.
 */
function cycleEdges(graph: SpecGraph, component: readonly string[], kinds: readonly Edge['kind'][]): Edge[] {
  const inside = new Set(component);
  // Both ends of an edge are nodes, so the fallback is never taken.
  const owner = (id: string): string => graph.owningDocument(id)?.id ?? id;
  const out: Edge[] = [];
  for (const edge of graph.edges) {
    if (!kinds.includes(edge.kind)) continue;
    const from = owner(edge.from);
    const to = owner(edge.to);
    if (from !== to && inside.has(from) && inside.has(to)) out.push(edge);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Orphaned obligations                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The black hole itself: a document nobody reads any more, still holding work.
 *
 * Reported once per document rather than once per item. Five findings that all
 * say "this archived ADR has open questions" is five times the noise and none
 * of the extra information.
 */
function orphanedObligations(graph: SpecGraph, emit: Emit): void {
  for (const document of graph.documents) {
    if (document.phase !== 'retired' && document.phase !== 'frozen') continue;
    // Set aside, `deferred` or `postponed`, its work is paused rather than
    // dropped, and waits in it to be taken up (ADR-0003, amended 2026-12-06).
    // A status read as set aside is read as retired, so a frozen document
    // never says one; only the status is asked, not the directory.
    if (isSetAside(document.rawStatus)) continue;
    const open = graph.itemsOf(document.id).filter((item) => item.openness !== 'closed' && !handedOn(graph, item.id));
    if (open.length === 0) continue;

    const sealed = document.phase === 'retired' ? 'retired' : 'frozen';
    emit('orphaned-obligation', () => ({
      message: `${sealed} document still holds ${open.length} open ${open.length === 1 ? 'obligation' : 'obligations'}`,
      at: document.statusAt ?? document.at,
      nodes: [document.id, ...open.map((item) => item.id)],
      // Every item, where `emit` applies the cap on related locations.
      related: open.map((item) => related(item.at, `${item.disposition}: ${item.text}`)),
      hint: `move each one to a live document or close it - as it stands, ${open.length === 1 ? 'it disappears' : 'they disappear'} with ${document.id}`,
    }));
  }
}

/**
 * Whether an item's question went on to a document that can still take it.
 *
 * ADR-0001 was superseded, and its open question is delegated to ADR-0002: the
 * question lives on in ADR-0002, which is what the finding would ask for.
 * Delegated into another sealed document, it disappears all the same - and no
 * ghost handover says so, since that rule leaves a retired source out.
 */
function handedOn(graph: SpecGraph, itemId: string): boolean {
  return graph.out(itemId, ['delegates-to']).some((edge) => {
    // Both ends of an edge are nodes, and every node has a document.
    const target = graph.owningDocument(edge.to) as DocumentNode;
    return receptivityOf(target.phase) !== 'sealed';
  });
}

/* -------------------------------------------------------------------------- */
/* Supersession consistency                                                   */
/* -------------------------------------------------------------------------- */

function supersessions(graph: SpecGraph, emit: Emit): void {
  for (const edge of graph.edges) {
    if (edge.kind !== 'supersedes' || edge.reflexive) continue;
    const superseded = graph.document(edge.to);
    const superseding = graph.document(edge.from);
    if (!superseded || !superseding) continue;
    // A log narrating "ADR-0005 replaced ADR-0001" is reporting a
    // supersession, not declaring one. Both hints below ask somebody to edit
    // the document that made the claim, and a log is the one document nobody
    // can edit - it says what was true when it was written. The exemption at
    // `emit` cannot see this: the subject here is the *other* document. An
    // archived brief that says it supersedes another is declaring it.
    if (superseding.history) continue;

    // Closed either way: an archived document is not live, and like a retired
    // one it can fail to say what replaced it. A log in its place is the
    // subject, and exempt at `emit`.
    const archived = superseded.phase === 'record';
    if (superseded.phase !== 'retired' && !archived && superseded.phase !== 'unknown') {
      emit('live-supersession', () => ({
        // The fix belongs in the superseded document, so that is where the
        // finding points - not at the document that made the claim.
        message: `${superseded.id} is superseded by ${superseding.id} but still reads as ${superseded.phase}`,
        at: superseded.statusAt ?? superseded.at,
        nodes: [superseded.id, superseding.id],
        related: [related(edge.declaredAt, `the supersession is declared here`)],
        hint: `mark ${superseded.id} as superseded, or drop the claim in ${superseding.id}`,
      }));
      continue;
    }

    if ((superseded.phase === 'retired' || archived) && !edge.declaredIn.includes(superseded.path)) {
      emit('unreciprocated-supersession', () => ({
        message: `${superseded.id} is ${archived ? 'archived' : 'retired'} but never says that ${superseding.id} replaced it`,
        at: superseded.statusAt ?? superseded.at,
        nodes: [superseded.id, superseding.id],
        related: [related(edge.declaredAt, `only ${superseding.id} records the relationship`)],
        // Archived and superseded is retired, so that status also tells what
        // rests on the document that it no longer holds, which a
        // `superseded-by` key beside `archived` would not.
        hint: archived
          ? `make the status of ${superseded.path} "archived, superseded by ${superseding.id}" so a reader who lands there is redirected`
          : `add "superseded-by: ${superseding.id}" to ${superseded.path} so a reader who lands there is redirected`,
      }));
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Item state                                                                 */
/* -------------------------------------------------------------------------- */

function stateConflicts(graph: SpecGraph, emit: Emit): void {
  for (const item of graph.items) {
    if (item.conflicts.length === 0) continue;
    emit('state-conflict', () => ({
      message: `item reads as ${item.disposition} but also carries ${describeSignals(item)}`,
      at: item.evidence.at,
      nodes: [item.id],
      // A conflicting signal always has text: only a section's and the default
      // can be empty, and neither is ever in conflict.
      related: item.conflicts.map((signal) => related(signal.at, `${signal.source} says ${signal.disposition}: ${signal.raw}`)),
      hint: `make the two agree - spec-graph is treating it as ${item.openness}`,
    }));
  }
}

/* -------------------------------------------------------------------------- */
/* Completions                                                                */
/* -------------------------------------------------------------------------- */

/**
 * A ticked checklist item, or a ledger's row or item that says it is done,
 * held to what it cites (ADR-0026).
 *
 * Done is `satisfied`: an item rejected, obviated or accepted as debt is
 * closed without claiming anything was built. A claim is its own evidence's
 * to answer for, by spec-guard, so one in a checklist is passed over here,
 * and so is a measurement protocol, closed by its dated result and held to
 * it by `undated-result` (ADR-0028), where a roadmap writes both. An
 * item that cites a claim still open is premature, and that is its one
 * finding; a checklist's item that cites no claim and names no commit is
 * unevidenced. A commit it names that the history does not hold is
 * `unknown-commit`'s, and still counts as named here: one defect, one finding.
 */
function completions(graph: SpecGraph, corpus: ResolvedCorpus, options: RuleOptions, emit: Emit): void {
  const named = new Set(corpus.commits.map((citation) => citation.owner));
  for (const item of graph.items) {
    if (item.disposition !== 'satisfied' || item.label !== null || corpus.protocols.has(item.id)) continue;
    const checklist = options.isChecklist?.(item.at.file) === true;
    if (!checklist && options.isLedger?.(item.at.file) !== true) continue;
    const claims = citedClaims(graph, item.id);
    const open = claims.filter((claim) => claim.disposition !== 'satisfied');
    if (open.length > 0) {
      emit('premature-completion', () => ({
        message:
          open.length === 1
            ? `"${truncate(item.text, 60)}" is done, and the claim it cites is \`${open[0]!.label!}\`, which leaves work open`
            : `"${truncate(item.text, 60)}" is done, and ${open.length} claims it cites leave work open`,
        at: item.at,
        nodes: [item.id, ...open.map((claim) => claim.id)],
        related: open.map((claim) => related(claim.evidence.at, `${claim.id} is ${claim.label!}`)),
        hint: 'raise the claim\'s label once its evidence holds, or reopen the item until it does',
      }));
      continue;
    }
    if (!checklist || claims.length > 0 || named.has(item.id)) continue;
    emit('unevidenced-completion', () => ({
      message: `"${truncate(item.text, 60)}" is done and cites no claim or commit`,
      at: item.at,
      nodes: [item.id],
      related: [],
      hint: 'cite the claim that shows it, as [name](spec/file.md#claim-id), or name the commit that did it, as commit "Subject"',
    }));
  }
}

/**
 * The claims an item cites, each once, in the order its citations come. An
 * item contains nothing, so every edge from one is a citation, and every edge
 * reaches a node of the graph.
 */
function citedClaims(graph: SpecGraph, id: string): ItemNode[] {
  const out: ItemNode[] = [];
  for (const edge of graph.out(id)) {
    const target = graph.node(edge.to)!;
    if (target.kind === 'item' && target.label !== null && !out.includes(target)) out.push(target);
  }
  return out;
}

/**
 * A commit a checklist or a ledger names that the history of its ref does
 * not hold: renamed, rewritten, never pushed, or misspelled (ADR-0025).
 */
function unknownCommits(corpus: ResolvedCorpus, options: RuleOptions, emit: Emit): void {
  const { history } = options;
  // `analyse` reads a history whenever a checked document names a commit,
  // and `analyseSources` refuses to run without one then; a caller of
  // `runRules` that gives none has had nothing looked for.
  if (history === undefined) return;
  for (const citation of corpus.commits) {
    if (!holdsToCommits(options, citation.at.file)) continue;
    if (holdsCommit(history, citation)) continue;
    const named = citation.kind === 'subject' ? `commit "${citation.value}"` : `commit ${citation.value}`;
    emit('unknown-commit', () => ({
      message: `${named} is not in the history of ${history.ref}`,
      at: citation.at,
      nodes: [citation.owner],
      target: `${citation.kind}:${citation.value}`,
      related: [],
      hint: `name a commit ${history.ref} reaches, by its subject as written or by the start of its hash`,
    }));
  }
}

/** Whether a document is one a check holds to the commits it names: a checklist, a ledger or a register. */
export function holdsToCommits(options: RuleOptions, path: string): boolean {
  return (
    options.isChecklist?.(path) === true ||
    options.isLedger?.(path) === true ||
    options.registers?.isRegister(path) === true ||
    options.orientation?.isOrientation(path) === true
  );
}

/* -------------------------------------------------------------------------- */
/* Registers                                                                  */
/* -------------------------------------------------------------------------- */

const NEED_WORDS: Readonly<Record<RegisterNeed, string>> = {
  resolution: 'a resolution',
  citation: 'a link to what it changed',
  commit: 'the commit that changed it',
};

/**
 * What to do with an anchor the default mode binds and the rendered one does
 * not (ADR-0034): one a reader clicking the link on GitHub or Forgejo would
 * not land on. A function and not a table, for the reason `readersOf` is one
 * in `cli.ts`.
 */
function unrenderedHint(kind: NonNullable<DanglingRef['unrendered']>, rowAnchor: string | undefined): string {
  switch (kind) {
    case 'item':
      return 'it names an item, and GitHub and Forgejo render no anchor for one: link the heading the item is under, or mark the place with <a id="..."></a>';
    case 'region':
      return 'it names a register row or a section by its id, and GitHub and Forgejo render no anchor for one: give the row its key as an anchor, <a id="..."></a> at the start of its key cell (ADR-0027), or link the section\'s heading';
    case 'row-anchor':
      return `the row's own anchor is written "${rowAnchor!}", and GitHub and Forgejo match an anchor in its case: link #${rowAnchor!}`;
    case 'anchor':
      return 'it matches a heading or an anchor only as spec-graph spells it: GitHub and Forgejo match an anchor as they render it, exactly and in its case, and render no {#id}';
  }
}

/**
 * A configured register's rows held to its status vocabulary (ADR-0027): a
 * key given twice, a status no configured word names, and a row that lacks
 * what its status asks for.
 */
function registerFindings(corpus: ResolvedCorpus, options: RuleOptions, emit: Emit): void {
  const check = options.registers;
  if (check === undefined) return;
  for (const duplicate of corpus.duplicates) {
    if (duplicate.row !== true || !check.isRegister(duplicate.at.file)) continue;
    emit('duplicate-key', () => ({
      message: `"${duplicate.id}" is a key already, given at ${formatRef(duplicate.first)}`,
      at: duplicate.at,
      nodes: [duplicate.id],
      target: `${duplicate.at.file}:${duplicate.at.span.start.line}`,
      related: [related(duplicate.first, 'the row that keeps the key')],
      hint: 'give the row a key of its own: a citation of this one reaches the first',
    }));
  }
  for (const row of registerRows(corpus, check)) {
    const anchor = corpus.rows.get(row.id)!.anchor;
    if (anchor !== null && !anchor.names) {
      emit('mismatched-row-anchor', () => ({
        message: `"${row.id}" opens its key cell with the anchor "${anchor.id}", which is not its key, so a link to #${anchor.id} reaches the file and not the row`,
        at: anchor.at,
        nodes: [row.id],
        target: anchor.id,
        related: [],
        hint: `write the key as the anchor, <a id="${anchor.key}"></a>: a link to #${anchor.key} then reaches the row, on GitHub and Forgejo too`,
      }));
    }
    const word = statusWord(row.rawStatus);
    const status = check.statuses.get(word);
    releaseFindings(row, word, status?.closes === true, check, emit);
    if (status === undefined) {
      emit('unknown-register-status', () => ({
        message: word.length === 0 ? `"${row.id}" has no status` : `"${row.id}" has the status "${word}", which the configuration does not know`,
        at: row.statusAt ?? row.at,
        nodes: [row.id],
        related: [],
        hint: `give it one of ${[...check.statuses.keys()].join(', ')}, or add the word to "registers.statuses"`,
      }));
      continue;
    }
    const missing = missingOf(row, corpus, check, status);
    if (missing.length === 0) continue;
    emit('incomplete-register-row', () => ({
      message: `"${row.id}" is ${word} and lacks ${listed(missing.map((need) => NEED_WORDS[need]))}`,
      at: row.statusAt!,
      nodes: [row.id],
      related: [],
      hint: `a row that is ${word} has ${listed(status.needs.map((need) => NEED_WORDS[need]))}: write what it lacks, or give it the status it has`,
    }));
  }
}

/**
 * A row's release target held to its syntax, and under `check --release` an
 * open row held to the release it must close before (ADR-0032). An unknown
 * status is open, as the register's count reads it.
 */
function releaseFindings(row: DocumentNode, word: string, closes: boolean, check: RegisterCheck, emit: Emit): void {
  // A row with no status has no cell to point at and no target, and is held
  // only as an untargeted row, at the row.
  const at = row.statusAt ?? row.at;
  const { target, malformed, more } = releaseTargetOf(row.rawStatus);
  for (const entry of malformed) {
    emit('malformed-release-target', () => ({
      message: entry.second
        ? `"${row.id}" names a second release target, "${entry.text}"`
        : `"${row.id}" opens a release target that does not read as (before vX.Y.Z): "${entry.text}"`,
      at,
      nodes: [row.id],
      related: [],
      hint: entry.second
        ? 'a row is closed before one release: keep the earliest target and remove the other'
        : 'write it as (before vX.Y.Z), a v and three numbers, such as (before v1.2.0)',
    }));
  }
  if (more > 0) {
    emit('malformed-release-target', () => ({
      // "opens more" sorts after what the findings above say, so a report
      // counts the rest under the ones it lists.
      message: `"${row.id}" opens more release targets that are malformed, ${more} past the ${malformed.length} listed`,
      at,
      nodes: [row.id],
      related: [],
      hint: 'a row is closed before one release: keep one target, written as (before vX.Y.Z), and remove the others',
    }));
  }
  const release = check.release;
  if (release === null || closes || !blocksRelease(target, check, release)) return;
  const status = word.length === 0 ? 'has no status' : `is ${word}`;
  emit('unmet-release-target', () => ({
    message: target === null ? untargetedMessage(row.id, status, release) : `"${row.id}" ${status} and must be closed before v${formatVersion(target)}, which the release ${formatVersion(release)} reaches`,
    at,
    nodes: [row.id],
    related: [],
    hint:
      target === null
        ? `close the row, or give it a target past ${formatVersion(release)}, such as (before v${release.major + 1}.0.0)`
        : `close the row, or move its target past ${formatVersion(release)}`,
  }));
}

const untargetedMessage = (id: string, status: string, release: Version): string =>
  `"${id}" ${status} and names no release target, and "registers.untargeted" holds such a row to the major release ${formatVersion(release)}`;

/**
 * The registers a release run gates and made no document of (ADR-0032,
 * amended 2026-12-19). The gate answers from the rows the run read, so a
 * register it made no document of passed every row in it, as a gate over no
 * register passes every release. Each is a finding at its first line, and a
 * pattern that matches no file is one in the configuration that names it.
 */
function unreadRegisters(options: RuleOptions, emit: Emit): void {
  for (const entry of options.unreadRegisters ?? []) {
    if (entry.reason === 'no-file') {
      emit('unread-register', () => ({
        message: `"registers.files" names "${entry.pattern}", which matches no register, so the release gates no row in one`,
        at: firstLine(entry.config),
        nodes: [],
        target: entry.pattern,
        related: [],
        hint: 'write the register the pattern names, or take the pattern out of "registers.files"',
      }));
      continue;
    }
    const { path } = entry;
    const [why, hint] = unreadBecause(entry);
    emit('unread-register', () => ({
      message:
        // mutation-equivalent next-line ConditionalExpression `entry.reason === 'unreadable'` -> `true`: only an unreadable entry is ever a listing, and the type asks the reason before the flag.
        entry.reason === 'unreadable' && entry.listing === true
          ? `${path} is a directory a pattern of "registers.files" reaches into, and ${why}, so the release gates no register in it`
          : `${path} is a register "registers.files" names, and ${why}, so the release gates none of its rows`,
      at: firstLine(path),
      nodes: [],
      target: path,
      related: [],
      hint: `${hint}, or take it out of "registers.files"`,
    }));
  }
}

/** Why a register was made no document of, and what has the run read it. */
function unreadBecause(entry: Exclude<UnreadRegister, { reason: 'no-file' }>): readonly [string, string] {
  switch (entry.reason) {
    case 'left-out': {
      const [outermost] = entry.directories;
      if (outermost === undefined) return ["the run's patterns or an ignore leave it out", 'give the run a pattern that reaches it and no ignore over it'];
      // A register under a directory the walk skips is most often a
      // dependency's or a built copy of one of the project's own, and giving
      // the directory back reads every file in it as a document. The
      // pattern names the outermost directory skipped on this path, so it
      // takes this register out whichever directory that is. Giving back one
      // of several leaves the walk to skip the next, so the hint names each.
      const one = entry.directories.length === 1;
      const given = entry.directories.map((name) => `"!${name}"`);
      return [
        `the run leaves it out: it is under ${listed(entry.directories.map((name) => `${name}/`))}, ${one ? 'a directory' : 'directories'} the walk skips by default`,
        `add "!**/${outermost}/**" to "registers.files" where it is not a register of yours, or give the ${one ? 'directory' : 'directories'} back with ${given.map((name) => `--ignore ${name}`).join(' ')}, or ${listed(given)} in "ignore"`,
      ];
    }
    case 'size':
      return [`it is over ${size(entry.limit)}, the size a file is read up to`, `split it into registers under ${size(entry.limit)}`];
    case 'unreadable':
      return entry.listing === true ? ['the run could not list it', 'let the run list it'] : ['the run could not read it', 'let the run read it'];
    case 'no-document':
      return ['the run read it and made no document of it, as @spec-ignore in it does', 'remove @spec-ignore from it'];
    case 'no-table':
      return [
        'the run found no register table in it: none has a key column and a status or relation column beside it',
        'give its table the header of a register, with a delimiter row under it',
      ];
  }
}

/**
 * Each table line of a read register that no counted row explains, as the
 * account found it (ADR-0035). The cause words the finding; the line is one
 * for what explains it, not for what dropped it.
 */
function uncountedRows(options: RuleOptions, emit: Emit): void {
  for (const line of options.uncountedRows ?? []) {
    const [why, hint] = uncountedBecause(line);
    emit('uncounted-register-row', () => ({
      message: `this ${LINE_ROLES[line.role]} in a register is no row the run counted, so no release can gate it: ${why}`,
      at: { file: line.file, span: { start: { offset: 0, line: line.line, column: 1 }, end: { offset: 0, line: line.line, column: 1 } } },
      nodes: [],
      target: `${line.file}:${line.line}`,
      related: [],
      hint,
    }));
  }
}

/**
 * The first line of each register held to the strict form outside it
 * (ADR-0036), where the line is, with the reason the form refuses it.
 */
function unformedLines(options: RuleOptions, emit: Emit): void {
  for (const line of options.unformedLines ?? []) {
    const [why, hint] = FORM_BECAUSE[line.reason](line.detail);
    emit('malformed-register-line', () => ({
      message: `this line of a strict register is outside the form GitHub renders as spec-graph reads it: ${why}`,
      at: { file: line.file, span: { start: { offset: 0, line: line.line, column: 1 }, end: { offset: 0, line: line.line, column: 1 } } },
      nodes: [],
      target: `${line.file}:${line.line}`,
      related: [],
      hint,
    }));
  }
}

const FORM_BECAUSE: Readonly<Record<FormReason, (detail: string) => readonly [string, string]>> = {
  character: (detail) => [`it holds ${detail}, a character the form admits nowhere`, `remove ${detail}, or write what it stands for in words`],
  indented: () => [
    'it opens with a space or a tab, which GitHub reads as indented code or as part of the block above',
    'start the line at its first column',
  ],
  'trailing-space': () => ['it ends with a space, and two there make a line break', 'remove the spaces at the end of the line'],
  definition: () => ['it holds ]:, which GitHub can read as a link definition and hide', 'reword the line so that ]: is not in it'],
  'line-start': (detail) => [
    `it opens with ${detail}, which no line of the form opens with`,
    'open the line with a letter or a digit, or write it as a heading, a list item or a table row',
  ],
  'no-text': () => ['it holds no letter or digit, so GitHub can read it as a rule or an underline', 'write words on the line, or remove it'],
  heading: () => ['it opens with # and is no heading of one to six # and a space', 'write the heading as one to six #, a space and its text'],
  'list-item': () => [
    'it opens with a numbered marker the form reads no list item from',
    'write a numbered item as its number, a full stop, a space and its text',
  ],
  'front-matter': (detail) => [
    detail === '' ? 'its front matter is not the form\'s' : `its front matter gives ${detail} twice`,
    'write front matter as id, title, status or date, each once, a colon, a space and plain words, closed by ---',
  ],
  'front-matter-header': () => [
    "its front matter's keys read as a register's header, which GitHub shows as a table no row of which is counted",
    'keep id and status out of the same front matter',
  ],
  fence: () => [
    'it opens a code fence other than three backticks or tildes alone or with text, md, json, ts, js, sh or yaml',
    'write the fence as ``` or ~~~, with at most one of those words',
  ],
  'unclosed-fence': () => ['it opens a code fence no line closes', 'close the fence with a line of the three characters that opened it'],
  'fence-closer': () => [
    'GitHub can close the code fence at this line, and spec-graph does not',
    'close the fence with the three characters that opened it alone, or put words on this line',
  ],
  comment: () => [
    'it is an HTML comment other than a whole-line @spec-edge directive between blank lines',
    'remove the comment, or write it as a @spec-edge directive with a blank line on each side',
  ],
  'table-start': () => ['a table starts right under a line of text, which GitHub can take the header from', 'put a blank line above the table'],
  header: (detail) => [
    detail === ''
      ? "its table header is no register's header of the form, one key column and one status column"
      : `its table header's cell ${detail} holds markup, or names a key or a status column twice`,
    "write the header in plain words, each cell between | and padded by spaces, with one key column and one status column",
  ],
  delimiter: () => ["the line under a register's header is no delimiter row of as many cells", 'write the delimiter row as | --- | for each cell of the header'],
  'table-end': () => [
    "a register's table goes on at a line that is no row, which GitHub reads as a row and spec-graph does not",
    'put a blank line between the table and what follows it',
  ],
  row: () => [
    "the row is not as many cells as the header, each between | and padded by spaces, and a | in a code span splits a cell",
    'give the row one cell for each header cell, and write a | in a cell as \\|',
  ],
  key: (detail) => [
    `its key cell ${detail} is no key of the form`,
    'write the key as letters, digits, ., / and -, plain or in backticks, after <a id="KEY"></a> only where the anchor names the same key',
  ],
  'unknown-status': (detail) => [
    detail === ''
      ? 'its status cell opens with no word'
      : `its status cell opens with "${detail}", which is no configured status word as the configuration writes it`,
    'open the status cell with a word from registers.statuses, written as it is there',
  ],
  'open-status': (detail) => [
    `the open row's status "${detail}" holds more than its word and its target`,
    'write the status as its word alone, or its word, a space and (before vX.Y.Z)',
  ],
  'closed-status': (detail) => [
    `the closed row's status "${detail}" runs on from its word, or names its target otherwise than once as (before vX.Y.Z)`,
    'follow the word with a colon, a semicolon, a comma or a space, and write a target at most once, as (before vX.Y.Z)',
  ],
  'plain-text': (detail) => [`it holds ${detail}, which the form reads only in a code span`, `put ${detail} in a code span`],
  backslash: () => [
    'it holds a backslash before something other than ASCII punctuation or @, at its end, or as \\\\| in a table row',
    'escape only ASCII punctuation other than @, or put the text in a code span',
  ],
  'code-span': () => ['it opens a code span that no run of as many backticks closes on the line', 'close the code span with as many backticks as opened it'],
  link: () => [
    'it holds an image, a footnote, a nested link or a bracket with no (destination) right after it',
    'write a link as [label](destination), or escape the bracket as \\[',
  ],
  autolink: () => ['it holds :// or www. outside a code span, which GitHub can turn into a link', "put the address in a code span or a link's destination"],
  target: () => [
    'it opens a release target outside a status cell or a code span, or one that shows only once GitHub renders the line',
    'quote a target outside the status cell in a code span, and write it in the status cell as (before vX.Y.Z)',
  ],
  'row-unread': (detail) => [`spec-graph reads a row ${detail} here, and the form reads none`, "write the row as a row of a register's table"],
  'key-differs': (detail) => [`spec-graph reads this row's key as ${detail}, not as it is written`, `write the key as ${detail}`],
  'status-differs': (detail) => [`spec-graph reads this row's status word as ${detail}, not as it is written`, `write the status word as ${detail}`],
};

const LINE_ROLES: Readonly<Record<UncountedLine['role'], string>> = {
  header: 'table header',
  delimiter: "table's delimiter row",
  body: 'table row',
};

const UNCOUNTED_BECAUSE: Readonly<Record<UncountedCause, readonly [string, string]>> = {
  empty: ['its key cell is empty', 'give the row its key'],
  'anchor-only': ['its key cell holds an anchor and no key', 'write the key after the anchor, or as it'],
  placeholder: ['its key cell holds a placeholder, which names no row', 'give the row its key'],
  punctuation: ['its key cell holds no letter or digit', 'give the row a key with a letter or a digit in it'],
  'left-out': ['its key is already another\'s, so the row is left out', 'give the row a key of its own'],
  'not-a-register-table': ["its table's header is not a register's", "give the table a register's header, or move it out of the register"],
  'after-unclosed-comment': ['a comment above it never closes, so nothing after the comment is read', 'close the comment with -->'],
  'heading-or-fence': [
    'it opens a heading or a code fence, where GitHub ends the table',
    'put a blank line above it: GitHub ends the table at this line, but the release reads on to a blank line',
  ],
  // Block-quote markers alone; a line that holds a character is worded below.
  // Neither says whether GitHub ends the table there: that hangs on the line's
  // indent and on the quote the table is in, and the remedy does not.
  'looks-blank': [
    'it holds nothing but ">", so it is no blank line, and the release reads on past it',
    'delete it where the table goes on, or put an empty line in its place where the table ends',
  ],
  'not-counted': ['nothing read it as a register row', "write it as a row of the register's table, or move it out of the register"],
};

/**
 * Why a line is uncounted, and the hint. A line that looks blank names what
 * it holds, since nobody can see it. The hint takes the two cases apart: an
 * empty line between two rows ends the table there, and the rows under it
 * are no table's.
 */
function uncountedBecause(line: UncountedLine): readonly [string, string] {
  if (line.character === undefined) return UNCOUNTED_BECAUSE[line.cause];
  return [
    `it looks blank and holds ${line.character}, so it is no blank line, and the release reads on past it`,
    'delete it where the table goes on, or make it an empty line where the table ends',
  ];
}

/** A whole file, as a finding places it: at its first line. */
const firstLine = (file: string): SourceRef => ({ file, span: { start: START, end: START } });
const START = { offset: 0, line: 1, column: 1 };

/** A size as a person reads it: whole mebibytes as such, anything else in bytes. */
export function size(bytes: number): string {
  const mebibytes = bytes / (1024 * 1024);
  return Number.isInteger(mebibytes) ? `${mebibytes} MiB` : `${bytes} bytes`;
}

/* -------------------------------------------------------------------------- */
/* Protocols                                                                  */
/* -------------------------------------------------------------------------- */

/** A configured protocol check, ready to ask (ADR-0028). */
export interface ProtocolCheck {
  readonly holds: (path: string) => boolean;
  /** The heading the protocols are written under, in lower case. */
  readonly heading: string;
  /** The result field's name, in lower case, and as configured. */
  readonly result: string;
  readonly resultName: string;
  /** The fields each protocol must write: `*` for every one, else by its anchor in lower case. */
  readonly fields: ReadonlyMap<string, readonly string[]>;
  /** Labels of the claims that must cite a protocol. */
  readonly claims: ReadonlySet<string>;
}

/**
 * Measurement protocols held to what the configuration asks of them, and the
 * claims and figures that rest on one (ADR-0028): a protocol that lacks a
 * field, a result with no date that does not say none yet, a claim whose
 * label asks for a measurement and cites no protocol, and a marked figure
 * whose record is no protocol or has no dated result.
 */
function protocolFindings(graph: SpecGraph, corpus: ResolvedCorpus, options: RuleOptions, emit: Emit): void {
  // A figure is held wherever it is marked, protocols configured or not: one
  // marked where none are has no record to rest on.
  for (const figure of corpus.figures) {
    // Only the directive declares an edge where its record is written.
    const edge = corpus.edges.find((candidate) => sameStart(candidate.declaredAt, figure.recordAt));
    // A record that does not resolve is a broken reference already, and one
    // defect is one finding.
    if (figure.record.length > 0 && edge === undefined) continue;
    const protocol = edge === undefined ? undefined : corpus.protocols.get(edge.to);
    if (protocol?.result?.dated === true) continue;
    emit('unrecorded-figure', () => ({
      message:
        protocol !== undefined
          ? `the figure rests on "${protocol.title}", which has no dated result`
          : figure.record.length === 0
            ? 'the figure names no record'
            : `the figure's record, ${figure.record}, is no measurement protocol`,
      at: figure.at,
      nodes: [figure.owner],
      target: figure.record,
      related: protocol === undefined ? [] : [related(protocol.at, `${protocol.id} is the protocol`)],
      hint: 'mark a figure with the record that measured it, record="ROADMAP.md#protocol-anchor", once the protocol has a dated result',
    }));
  }
  const check = options.protocols;
  if (check === undefined) return;
  for (const protocol of corpus.protocols.values()) {
    // An anchor is a slug, in lower case already, as each key of `fields` is made.
    const asked = [check.resultName, ...(check.fields.get('*') ?? []), ...(check.fields.get(protocol.anchor) ?? [])];
    const written = new Set(protocol.fields.map((field) => field.name.toLowerCase()));
    const missing = asked.filter((name, at) => !written.has(name.toLowerCase()) && asked.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === at);
    if (missing.length > 0) {
      emit('incomplete-protocol', () => ({
        message: `"${protocol.title}" lacks ${listed(missing.map((name) => `"${name}"`))}`,
        at: protocol.at,
        nodes: [protocol.id],
        related: [],
        hint: 'write each under the protocol, as **Name**: what it is',
      }));
    }
    const { result } = protocol;
    if (result !== null && !result.dated && !result.none) {
      emit('undated-result', () => ({
        message: `"${protocol.title}" gives a result that names no date and does not say none yet`,
        at: result.at,
        nodes: [protocol.id],
        related: [],
        hint: `date the ${check.resultName}, as 2026-11-05, or say "none yet" until there is one`,
      }));
    }
  }
  for (const item of graph.items) {
    // An item that is no claim has a label of null, which no set of labels
    // holds: the first test is for the type, and its mutant is equivalent.
    if (item.label === null || !check.claims.has(item.label)) continue;
    // An item contains nothing, so every edge from one is a citation.
    if (graph.out(item.id).some((edge) => corpus.protocols.has(edge.to))) continue;
    emit('target-without-protocol', () => ({
      message: `"${truncate(item.text, 60)}" is \`${item.label!}\` and cites no measurement protocol`,
      at: item.at,
      nodes: [item.id],
      related: [],
      hint: 'link the protocol that measures it, as [the protocol](ROADMAP.md#its-anchor)',
    }));
  }
}

/* -------------------------------------------------------------------------- */
/* Orientation                                                                */
/* -------------------------------------------------------------------------- */

/** A configured orientation check, ready to ask (ADR-0029). */
export interface OrientationCheck {
  readonly isOrientation: (path: string) => boolean;
  /** The extensions that make a token a path. */
  readonly extensions: readonly string[];
  /** Where a bare file name is looked for, repository-relative. */
  readonly roots: readonly string[];
  /** Whether a fenced block of shell commands is read for the commands it runs. */
  readonly fences: boolean;
}

/**
 * Whether a path that holds no extension and does not end in `/` opens with a
 * name the repository does not hold, from the document or the root. Then it
 * may be two words, `TCP/IP`, or a ref, `origin/main`, as well as a
 * directory, and is not looked for: a false finding costs more than a missed
 * one (ADR-0029, amended 2026-11-08).
 */
function readsAsWords(mention: PathMention, bare: string, pathExists: (path: string) => boolean): boolean {
  const absolute = bare.startsWith('/');
  // An extension is a dot after a name's first character: `.config` is a name.
  // An absolute path is held to its first directory whatever it ends in:
  // `/etc/nginx/nginx.conf` is the host's, and the repository holds no `etc`.
  if (!absolute && (mention.path.endsWith('/') || bare.slice(bare.lastIndexOf('/') + 1).lastIndexOf('.') > 0)) return false;
  const first = bare.split('/').filter((part) => part !== '')[0]!;
  if (first === '.' || first === '..') return false;
  const places = absolute ? [first] : [normalisePosix(joinPosix(dirnamePosix(mention.at.file), first)), first];
  return !places.some((place) => pathExists(place));
}

/**
 * A path an orientation document names that the repository does not hold:
 * as written from the root, from the document's directory, or, for a bare
 * file name, from each configured root (ADR-0029). A path the document's
 * `@spec-path` marks created or external is not looked for, and a path that
 * leaves the repository is held by none.
 */
function missingPaths(corpus: ResolvedCorpus, options: RuleOptions, emit: Emit): void {
  const { orientation, pathExists } = options;
  // `analyseSources` refuses to run without a way to look where an
  // orientation document names a path; a caller of `runRules` that gives
  // none has had nothing looked for.
  if (orientation === undefined || pathExists === undefined) return;
  for (const mention of corpus.paths) {
    if (mention.imported === true) continue;
    const bare = mention.path.replace(/\/+$/, '');
    // Every document read has its set, empty where it marks nothing.
    const allowed = corpus.pathsAllowed.get(mention.at.file)!;
    if (allowed.has(mention.path) || allowed.has(bare)) continue;
    const absolute = bare.startsWith('/');
    const candidates = absolute ? [bare.slice(1)] : [normalisePosix(joinPosix(dirnamePosix(mention.at.file), bare)), normalisePosix(bare)];
    // Looked for under each root as well, a path of several segments too:
    // `src/client.ts` in a switchboard about one package of a monorepo is
    // that package's. A path written from the document, `./x` or `../x`, is
    // where it says, and so is an absolute one.
    if (!absolute && !/^\.\.?\//.test(bare)) candidates.push(...orientation.roots.map((root) => normalisePosix(joinPosix(root, bare))));
    const inside = candidates.filter((candidate) => candidate !== '..' && !candidate.startsWith('../'));
    if (inside.some((candidate) => pathExists(candidate))) continue;
    if (readsAsWords(mention, bare, pathExists)) continue;
    if (inside.some((candidate) => options.isGitIgnored?.(candidate) === true)) continue;
    emit('missing-path', () => ({
      message: `\`${mention.path}\` names no file or directory the repository holds`,
      at: mention.at,
      nodes: [mention.owner],
      target: mention.path,
      related: [],
      hint: missingPathHint(mention.path, bare, options),
    }));
  }
}

/**
 * A file an orientation document imports, `@docs/testing.md` alone on a
 * line, that the repository does not hold (ADR-0029, amended 2026-12-05). An
 * agent reads an import of a missing file as nothing, without a word. The
 * file is the path from the document's directory, and only there: an import
 * is not looked for under the root or `roots`. The `@spec-path` marks hold
 * for it as for any path, a file git ignores is its writer's own, and one
 * outside the repository is no file of it.
 */
function missingImports(corpus: ResolvedCorpus, options: RuleOptions, emit: Emit): void {
  const { pathExists } = options;
  // Imports are read only from an orientation document, whose paths the
  // runner refuses to leave without a way to look.
  if (pathExists === undefined) return;
  for (const mention of corpus.paths) {
    if (mention.imported !== true) continue;
    if (corpus.pathsAllowed.get(mention.at.file)!.has(mention.path)) continue;
    const file = normalisePosix(joinPosix(dirnamePosix(mention.at.file), mention.path));
    if (file === '..' || file.startsWith('../')) continue;
    if (pathExists(file) || options.isGitIgnored?.(file) === true) continue;
    emit('missing-import', () => ({
      message: `\`@${mention.path}\` imports ${file}, which the repository does not hold, and an agent reads it as nothing`,
      at: mention.at,
      nodes: [mention.owner],
      target: mention.path,
      related: [],
      hint: `correct the path, written from the document's directory, or mark it in the document: <!-- @spec-path created="${mention.path}" --> for one this work creates, external="${mention.path}" for one in another repository`,
    }));
  }
}

/**
 * What to do about a path the repository does not hold. A bare name that one
 * file elsewhere has is most likely that file, written as switchboards write
 * them, and `roots` is the setting that finds it there: `release.yml` for
 * `.github/workflows/release.yml`. Two or more, and which is meant is a guess.
 */
function missingPathHint(path: string, bare: string, options: RuleOptions): string {
  const found = bare.includes('/') ? [] : (options.pathsNamed?.(bare) ?? []);
  if (found.length === 1) {
    const directory = dirnamePosix(found[0]!);
    return `it is ${found[0]!}: write that path, or add "${directory}" to "orientation.roots"`;
  }
  return `correct it, or mark it in the document: <!-- @spec-path created="${path}" --> for one this work creates, external="${path}" for one in another repository`;
}

/** A manifest's path, and the names it declares, or `null` where it may declare more than it says. */
export interface Manifest {
  readonly file: string;
  readonly names: ReadonlySet<string> | null;
}

/**
 * A script, target or recipe an orientation document names in a command that
 * the manifest nearest the document does not declare (ADR-0029, amended
 * 2026-11-08). Nothing is said where no manifest is there, where one may
 * declare more than it says, where `@spec-command` marks the name as one the
 * work creates or one the document names as not there, or, for make, where a file of the target's name, or one its
 * built-in rules make it from, is beside the Makefile.
 */
function missingCommands(corpus: ResolvedCorpus, options: RuleOptions, emit: Emit): void {
  const { manifestFor, pathExists } = options;
  if (manifestFor === undefined) return;
  for (const mention of corpus.commands) {
    // Every document read has its set, empty where it marks nothing.
    if (corpus.commandsAllowed.get(mention.at.file)!.has(mention.name)) continue;
    const manifest = manifestFor(dirnamePosix(mention.at.file), mention.kind);
    if (manifest === undefined || manifest.names === null || manifest.names.has(mention.name)) continue;
    if (mention.kind === 'target' && madeWithoutRule(mention.name, dirnamePosix(manifest.file), pathExists)) continue;
    const declared = [...manifest.names].sort();
    const mark = `or mark it in the document: <!-- @spec-command created="${mention.name}" --> for one this work creates, absent="${mention.name}" for one it names as not there`;
    const shown = listed(declared.length > 8 ? [...declared.slice(0, 8), `${declared.length - 8} more`] : declared);
    emit('missing-command', () => ({
      message: `\`${mention.command}\` runs the ${mention.kind} "${mention.name}", which ${manifest.file} does not declare`,
      at: mention.at,
      nodes: [mention.owner],
      target: mention.name,
      related: [],
      hint: declared.length === 0 ? `add it to ${manifest.file}, which declares none, ${mark}` : `run one ${manifest.file} declares, ${shown}, ${mark}`,
    }));
  }
}

/** Whether make has the target with no rule for it: a file of its name, or one a built-in rule makes it from, beside the Makefile. */
function madeWithoutRule(target: string, directory: string, pathExists: ((path: string) => boolean) | undefined): boolean {
  return pathExists !== undefined && IMPLICIT_SOURCES.some((extension) => pathExists(normalisePosix(joinPosix(directory, `${target}${extension}`))));
}

function sameStart(a: SourceRef, b: SourceRef): boolean {
  return a.file === b.file && a.span.start.offset === b.span.start.offset;
}

function listed(parts: readonly string[]): string {
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`;
}

function describeSignals(item: ItemNode): string {
  const parts = item.conflicts.map((signal) => `a ${signal.source} saying ${signal.disposition}`);
  return parts.length === 1 ? (parts[0] as string) : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/* -------------------------------------------------------------------------- */
/* Self references                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A document that delegates to, or depends on, itself.
 *
 * Almost always a copied link that was never repointed. Informational, because
 * a self-link in a table of contents is harmless - but a *delegation* to self
 * means an obligation that looks handed off and was not.
 */
function selfReferences(graph: SpecGraph, emit: Emit): void {
  for (const edge of graph.edges) {
    if (!edge.reflexive) continue;
    // `contains`, from a document to its own item, is reflexive and neither.
    const traits = EDGE_TRAITS[edge.kind];
    if (!traits.transfersObligation && !traits.loadBearing) continue;
    // The graph keeps no edge whose ends are not nodes; the guard narrows the
    // type, and its mutant is equivalent.
    const node = graph.node(edge.from);
    if (!node) continue;

    emit('self-reference', () => ({
      message: `${describe(node)} ${traits.phrase} itself`,
      at: edge.declaredAt,
      nodes: [edge.from],
      related: [],
      hint: traits.transfersObligation
        ? 'this obligation looks delegated but never left - point it at another document, or own it here'
        : 'a document cannot depend on itself - repoint or remove the reference',
    }));
  }
}

/* -------------------------------------------------------------------------- */
/* Project rules                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The conventions a repository wrote for itself.
 *
 * Run last, and through the same `emit` as everything else, which is the whole
 * point: a project rule inherits the record exemption, the severity table,
 * `--strict`, the related-location cap, the sort order and the baseline without
 * any of them being taught about it. See ADR-0016.
 */
function projectFindings(graph: SpecGraph, rules: readonly ProjectRule[], emit: Emit): void {
  for (const rule of rules) {
    const seen = new Set<string>();
    for (const spec of rule.queries) {
      for (const match of execute(graph, spec)) {
        const nodes = match.nodes.map((node) => node.id);
        // Two selectors in one rule are a union, so a path both of them find is
        // one finding. The alternative is a repository being told twice about a
        // convention it broke once.
        const key = nodes.join('>');
        if (seen.has(key)) continue;
        seen.add(key);

        const head = match.nodes[0] as SpecNode;
        emit(rule.id, () => ({
          message: renderTemplate(rule.message, match, graph),
          // The line that declares the relation, not the document it points at:
          // that is where a human goes to change the answer. A rule with no
          // steps has no relation, so it points at the node it selected.
          at: match.edges[0]?.declaredAt ?? head.at,
          nodes,
          related: match.edges
            .slice(1)
            .map((edge) => related(edge.declaredAt, `${edge.from} ${EDGE_TRAITS[edge.kind].phrase} ${edge.to}`)),
          hint: renderTemplate(rule.hint, match, graph),
        }));
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function describe(node: SpecNode): string {
  return node.kind === 'document' ? node.id : `${node.document} "${truncate(node.text, 48)}"`;
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 3)}...`;
}

/** Every caller has the document in hand, so the optional chain is never taken. */
function statusSuffix(document: DocumentNode | undefined): string {
  return document?.rawStatus ? ` ("${document.rawStatus}")` : '';
}

function related(at: SourceRef, note: string): RelatedLocation {
  return { at, note };
}

const SEVERITY_ORDER: Readonly<Record<Exclude<Severity, 'off'>, number>> = { error: 0, warn: 1, info: 2 };

/**
 * Total ordering, so two runs on the same corpus produce byte-identical output.
 *
 * CI output that reorders between runs cannot be diffed, and output that cannot
 * be diffed stops being read.
 */
export function sortDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort((a, b) => {
    const bySeverity = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (bySeverity !== 0) return bySeverity;
    // A string comparison is reached only when the two differ, where `<` and
    // `<=` agree: those mutants are equivalent.
    if (a.at.file !== b.at.file) return a.at.file < b.at.file ? -1 : 1;
    if (a.at.span.start.line !== b.at.span.start.line) return a.at.span.start.line - b.at.span.start.line;
    if (a.at.span.start.column !== b.at.span.start.column) return a.at.span.start.column - b.at.span.start.column;
    if (a.rule !== b.rule) return a.rule < b.rule ? -1 : 1;
    return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
  });
}

/** The selector equivalent of a rule, for `spec-graph rules --explain`. */
export const RULE_QUERIES: Readonly<Partial<Record<RuleId, string>>> = Object.freeze({
  'ghost-handover': '*[openness!=closed][phase!=retired] -delegates-to,blocked-by-> *[receptivity=sealed]',
  'stale-premise': '*[phase!=retired] -depends-on,assumes,amends,blocked-by-> document[phase=retired]',
  'orphaned-obligation':
    'document[receptivity=sealed] -contains-> item[openness!=closed], less an item delegated to a document that is not sealed',
  'self-reference': 'see --format json; reflexive edges are excluded from traversal by default',
});
