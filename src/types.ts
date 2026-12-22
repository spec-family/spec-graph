/**
 * The spec-graph data model.
 *
 * Three ideas carry the whole design:
 *
 * 1. **Documents have a lifecycle phase**, normalised from whatever vocabulary
 *    the repository already uses (MADR `accepted`, KEP `implementable`, RFC
 *    `final`, plain English `withdrawn`). The phase answers one question that
 *    matters more than any other: *can this document still absorb new work?*
 *
 * 2. **Items are obligations with nuanced state.** A checkbox is not a boolean.
 *    An item can be open, narrowed to a smaller scope, satisfied, consciously
 *    accepted as debt, or obviated because the premise it rested on evaporated.
 *    Collapsing those five into `[ ]` / `[x]` is what makes ad-hoc greps lie.
 *
 * 3. **Edges are typed and carry provenance.** Every relation records where it
 *    was *declared*, which is frequently not the node it points at. That is what
 *    lets a diagnostic say "ADR-0009 line 12 claims to supersede ADR-0003"
 *    instead of "something, somewhere, is inconsistent".
 */

/* -------------------------------------------------------------------------- */
/* Source positions                                                           */
/* -------------------------------------------------------------------------- */

/** A point in a source file. `offset` is a UTF-16 code-unit index. */
export interface Position {
  readonly offset: number;
  /** 1-based. */
  readonly line: number;
  /** 1-based, counted in UTF-16 code units. */
  readonly column: number;
}

/** A half-open `[start, end)` range of a source file. */
export interface Span {
  readonly start: Position;
  readonly end: Position;
}

/** A span plus the file it belongs to. Everything user-visible carries one. */
export interface SourceRef {
  /** Repository-relative POSIX path. */
  readonly file: string;
  readonly span: Span;
}

/* -------------------------------------------------------------------------- */
/* Lifecycle                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The normalised document lifecycle, as a four-state lattice.
 *
 * Ecosystem vocabularies are large and mutually incompatible; the *consequences*
 * of a status are not. These four phases are chosen so that every question
 * spec-graph asks can be answered from the phase alone.
 *
 * - `draft`   - not yet binding. Mutable. Absorbs new work.
 * - `active`  - binding and mutable. Absorbs new work.
 * - `frozen`  - binding and immutable. Changes require a new document.
 * - `retired` - no longer binding: superseded, rejected, withdrawn.
 *
 * `record` is outside the lattice: a log of what was decided, or a finished
 * round of work kept as it was left (`archived`). It absorbs nothing, owes
 * nothing, and is normal to depend on. See ADR-0011.
 *
 * `unknown` is a further, deliberately non-lattice value for documents that never
 * declared a status. Rules treat it permissively rather than guessing.
 */
export type Phase = 'draft' | 'active' | 'frozen' | 'retired' | 'record' | 'unknown';

/**
 * Can a document in this phase take on a *new* open obligation?
 *
 * This is the single predicate behind ghost-handover detection. Delegating an
 * open question into a `frozen` or `retired` document is a write to a closed
 * ledger: nobody will ever read it again.
 */
export type Receptivity = 'receptive' | 'sealed' | 'unknown';

/* -------------------------------------------------------------------------- */
/* Item state                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * How much of an obligation is left.
 *
 * Kept separate from {@link Disposition} because the two answer different
 * questions: `openness` is "does someone still owe work?", `disposition` is
 * "what happened to it?". Rules almost always want the former; humans reading a
 * report always want the latter.
 */
export type Openness = 'open' | 'partial' | 'closed';

/** Why an item is in the state it is in. */
export type Disposition =
  /** Nothing has happened yet. */
  | 'unresolved'
  /** Scope was cut down, but a remainder is still owed. */
  | 'narrowed'
  /** Ownership moved elsewhere. Still owed - by somebody else. */
  | 'delegated'
  /** Done, answered, decided. */
  | 'satisfied'
  /** Knowingly not done. A closed item with a scar. */
  | 'accepted-debt'
  /** Decided against. */
  | 'rejected'
  /**
   * The premise evaporated, so the question stopped being a question.
   * Load-bearing citations to an obviated item are stale premises.
   */
  | 'obviated';

export const DISPOSITIONS: readonly Disposition[] = Object.freeze([
  'unresolved',
  'narrowed',
  'delegated',
  'satisfied',
  'accepted-debt',
  'rejected',
  'obviated',
]);

/** The openness implied by each disposition. */
export const OPENNESS_OF: Readonly<Record<Disposition, Openness>> = Object.freeze({
  unresolved: 'open',
  narrowed: 'partial',
  delegated: 'open',
  satisfied: 'closed',
  'accepted-debt': 'closed',
  rejected: 'closed',
  obviated: 'closed',
});

/* -------------------------------------------------------------------------- */
/* Edges                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Relation kinds.
 *
 * The set is small on purpose. Two orthogonal properties - declared once in
 * {@link EDGE_TRAITS} - do the actual work, so adding a kind never means
 * touching a rule.
 */
export type EdgeKind =
  /** Structural: a document contains an item. Never inferred from prose. */
  | 'contains'
  /** A neutral citation. */
  | 'references'
  /** Explicitly *not* load-bearing: "See also", "History", "Prior art". */
  | 'relates-to'
  /** The source design depends on the target content. */
  | 'depends-on'
  /** The source rests on a claim made by the target. */
  | 'assumes'
  /** The source hands an obligation to the target. */
  | 'delegates-to'
  /** The source cannot proceed until the target does. */
  | 'blocked-by'
  /** The source replaces the target. */
  | 'supersedes'
  /** The source modifies the target without replacing it. */
  | 'amends';

export interface EdgeTraits {
  /**
   * Does the source continued validity depend on what the target says?
   *
   * Load-bearing edges into retired documents are stale premises. Non
   * load-bearing ones ("see also") are just history, and reporting them would
   * bury the real findings - which is exactly how ad-hoc linters lose trust.
   */
  readonly loadBearing: boolean;
  /** Does the edge move an obligation from source to target? */
  readonly transfersObligation: boolean;
  /** Does the edge assert something about the target lifecycle? */
  readonly lifecycle: boolean;
  /** Human-readable phrase used in diagnostics: "ADR-1 <phrase> ADR-2". */
  readonly phrase: string;
}

export const EDGE_TRAITS: Readonly<Record<EdgeKind, EdgeTraits>> = Object.freeze({
  contains: { loadBearing: false, transfersObligation: false, lifecycle: false, phrase: 'contains' },
  references: { loadBearing: false, transfersObligation: false, lifecycle: false, phrase: 'references' },
  'relates-to': { loadBearing: false, transfersObligation: false, lifecycle: false, phrase: 'relates to' },
  'depends-on': { loadBearing: true, transfersObligation: false, lifecycle: false, phrase: 'depends on' },
  assumes: { loadBearing: true, transfersObligation: false, lifecycle: false, phrase: 'assumes' },
  'delegates-to': { loadBearing: false, transfersObligation: true, lifecycle: false, phrase: 'delegates to' },
  'blocked-by': { loadBearing: true, transfersObligation: true, lifecycle: false, phrase: 'is blocked by' },
  supersedes: { loadBearing: false, transfersObligation: false, lifecycle: true, phrase: 'supersedes' },
  amends: { loadBearing: true, transfersObligation: false, lifecycle: true, phrase: 'amends' },
});

export const EDGE_KINDS = Object.keys(EDGE_TRAITS) as readonly EdgeKind[];

/** How an edge came to exist. Reported verbatim so findings are auditable. */
export type EdgeOrigin =
  /** A `<!-- @spec-edge -->` directive. */
  | 'directive'
  /** A front-matter field such as `supersedes:` or `superseded-by:`. */
  | 'front-matter'
  /** A Markdown link, classified by the section it sits in. */
  | 'link'
  /** A bare textual identifier such as `ADR-0007` in prose. */
  | 'text'
  /** Synthesised by the extractor (document -> item). */
  | 'structural';

export interface Edge {
  readonly kind: EdgeKind;
  /** Node id. */
  readonly from: string;
  /** Node id. */
  readonly to: string;
  readonly origin: EdgeOrigin;
  /**
   * Where the relation was written down. Not necessarily inside `from`: a
   * `superseded-by: ADR-9` field in ADR-3 declares `ADR-9 supersedes ADR-3`,
   * and the only place a human can go fix it is ADR-3.
   */
  readonly declaredAt: SourceRef;
  /** The raw text that produced the edge, for diagnostics. */
  readonly raw: string;
  /**
   * Every file that declares this relation.
   *
   * A supersession stated only in the superseding document leaves the
   * superseded one silently presenting itself as current, which is a finding in
   * its own right - so the set of declaration sites has to survive de-duplication.
   */
  readonly declaredIn: readonly string[];
  /** True when `from` and `to` are the same node. Kept, never traversed. */
  readonly reflexive: boolean;
}

/* -------------------------------------------------------------------------- */
/* Nodes                                                                      */
/* -------------------------------------------------------------------------- */

export type NodeKind = 'document' | 'item';

interface NodeBase {
  /** Canonical, graph-unique. Documents: `ADR-0007`. Items: `ADR-0007#q.1`. */
  readonly id: string;
  readonly kind: NodeKind;
  /** Short human label used in reports. */
  readonly title: string;
  readonly at: SourceRef;
}

export interface DocumentNode extends NodeBase {
  readonly kind: 'document';
  /** Repository-relative POSIX path. */
  readonly path: string;
  /** Every spelling that resolves to this document, lowercased. */
  readonly aliases: readonly string[];
  readonly phase: Phase;
  /**
   * Declared a historical record from outside the file, by `historyPatterns`
   * or `<!-- @spec-history -->`: a log, exempt from every finding about work.
   * A document that reaches `record` by the status word `archived` is a closed
   * round rather than a log, and answers for its supersessions, its cycles and
   * its self-references still (ADR-0011).
   */
  readonly history: boolean;
  /** The status string as written, before normalisation. `null` if absent. */
  readonly rawStatus: string | null;
  /** Where the status was declared, when it was declared anywhere. */
  readonly statusAt: SourceRef | null;
  /** Front-matter fields, flattened to strings and string arrays. */
  readonly frontMatter: Readonly<Record<string, string | readonly string[]>>;
}

export interface ItemNode extends NodeBase {
  readonly kind: 'item';
  /**
   * Whether the id was written by an author rather than numbered by position.
   *
   * A numbered id is the item's ordinal within its section, so inserting one
   * item renumbers every item after it. Only a declared id names the same item
   * in two states of a repository (ADR-0020).
   */
  readonly declared: boolean;
  /** Owning document id. */
  readonly document: string;
  /** Heading path the item sits under, outermost first. */
  readonly section: readonly string[];
  /** First line of the item, normalised to one line for reports. */
  readonly text: string;
  /** The full multi-line body, continuations included. */
  readonly body: string;
  readonly disposition: Disposition;
  readonly openness: Openness;
  /** Which signal decided the disposition. */
  readonly evidence: StateSignal;
  /** Conflicting signals found while resolving the state. */
  readonly conflicts: readonly StateSignal[];
  /**
   * The label the item opens with, where it is a claim: a list item in a
   * document `claims.files` names that opens with one of `claims.labels` as a
   * code span. `null` for every other item (ADR-0024).
   */
  readonly label: string | null;
}

export type SpecNode = DocumentNode | ItemNode;

/**
 * Which registers are held to a status vocabulary, and what each status asks
 * for: `{ "files": ["docs/review.md"], "resolution": "Proposed resolution",
 * "statuses": { "open": {}, "proposed": { "needs": ["resolution"] }, "done":
 * { "closes": true, "needs": ["citation", "commit"] } } }` (ADR-0027).
 */
export interface RegistersConfig {
  readonly files: readonly string[];
  /** The header of the column a resolution is written in. */
  readonly resolution?: string | undefined;
  readonly statuses: Readonly<Record<string, { readonly closes?: boolean | undefined; readonly needs?: readonly RegisterNeed[] | undefined }>>;
  /** `"major"`: an open row with no release target blocks the next major release (ADR-0032). */
  readonly untargeted?: 'major' | undefined;
  /** `"strict"`: each register is held to a form GitHub renders as spec-graph reads it (ADR-0036). */
  readonly form?: 'any' | 'strict' | undefined;
}

/**
 * Where measurement protocols are written and what each must say:
 * `{ "files": ["ROADMAP.md"], "heading": "Measurement protocols",
 * "result": "Last result", "fields": { "*": ["Method"] }, "claims": ["Target"] }`
 * (ADR-0028).
 */
export interface ProtocolsConfig {
  readonly files: readonly string[];
  /** The heading whose sections, one level down, are the protocols. */
  readonly heading: string;
  /** The field that holds a protocol's latest result: a date, or "none yet". */
  readonly result: string;
  /** The fields every protocol must have, under `*`, and those one must, under its anchor. */
  readonly fields?: Readonly<Record<string, readonly string[]>> | undefined;
  /** Labels of the claims that must cite a protocol. */
  readonly claims?: readonly string[] | undefined;
}

/** A measurement protocol: a section under the configured heading, and the fields it writes (ADR-0028). */
export interface Protocol {
  /** The item the protocol is, `ROADMAP#view-projection`. */
  readonly id: string;
  /** The anchor its heading has, which a citation names. */
  readonly anchor: string;
  readonly title: string;
  readonly at: SourceRef;
  /** Each field written as `**Name**: value`, in order. */
  readonly fields: readonly { readonly name: string; readonly value: string; readonly at: SourceRef }[];
  /**
   * The field the configuration names as the result, and what it says:
   * `dated` where it names an ISO date, `none` where it opens with "none
   * yet"; `null` where the protocol writes no such field.
   */
  readonly result: { readonly value: string; readonly at: SourceRef; readonly dated: boolean; readonly none: boolean } | null;
}

/** A figure a document marks with `@spec-figure`, and the record it names (ADR-0028). */
export interface Figure {
  readonly owner: string;
  /** The record as written. */
  readonly record: string;
  readonly at: SourceRef;
  /** Where the record is written, which the edge to it is declared at. */
  readonly recordAt: SourceRef;
}

/** What a register row's status can ask for: a resolution, a citation of what it changed, the commit that changed it. */
export type RegisterNeed = 'resolution' | 'citation' | 'commit';

/**
 * Which documents orient a reader, held to the paths they name:
 * `{ "files": ["CLAUDE.md"], "extensions": [".md", ".rs"], "roots": ["spec"] }`
 * (ADR-0029).
 */
export interface OrientationConfig {
  readonly files: readonly string[];
  /** A token ending in one of these is a path, as one holding a `/` is. */
  readonly extensions?: readonly string[] | undefined;
  /** Where a bare file name is looked for, beside the root and the document's directory. */
  readonly roots?: readonly string[] | undefined;
  /** Whether a fenced block of shell commands is read for the commands it runs (ADR-0029, amended 2026-12-05). */
  readonly fences?: boolean | undefined;
}

/** A path an orientation document names in a code span (ADR-0029). */
export interface PathMention {
  /** The node it is written in. */
  readonly owner: string;
  /** The path, less an `#anchor` or a `:line` after it. */
  readonly path: string;
  readonly at: SourceRef;
  /** Written as an import line, `@path`, whose file is the path from the document's directory (ADR-0029, amended 2026-12-05). */
  readonly imported?: true | undefined;
}

/** A command an orientation document names in a code span, by one name it runs (ADR-0029). */
export interface CommandMention {
  /** The node it is written in. */
  readonly owner: string;
  readonly tool: 'npm' | 'pnpm' | 'yarn' | 'make' | 'just';
  /** A script of `package.json`, a target of a Makefile or a recipe of a justfile. */
  readonly kind: 'script' | 'target' | 'recipe';
  readonly name: string;
  /** The code span as written, less its backticks. */
  readonly command: string;
  readonly at: SourceRef;
}

/** A register's row, by its cells, for a region a table's row declares (ADR-0027). */
export interface RegisterRow {
  readonly cells: readonly { readonly header: string; readonly text: string; readonly at: SourceRef }[];
  /**
   * The explicit anchor the row's key cell opens with, `<a id="refund-limit"></a>`,
   * or `null`. It names the row where its id is the key as written; any other
   * is the file's, and in a configured register `mismatched-row-anchor`
   * (ADR-0027, amended 2026-12-12). `at` is the key cell.
   */
  readonly anchor: { readonly id: string; readonly key: string; readonly names: boolean; readonly at: SourceRef } | null;
}

/** A specification whose id another in the corpus already had: the second is not in the graph. */
export interface DuplicateId {
  readonly id: string;
  readonly at: SourceRef;
  /** A whole file, rather than a region of one, was left out. */
  readonly file?: boolean | undefined;
  /**
   * A table's row was left out, rather than a file or a heading's region. In
   * a configured register `duplicate-key` names these alone, and every other
   * duplicate there is `duplicate-id`'s (ADR-0035).
   */
  readonly row?: boolean | undefined;
  /** Where the specification that kept the id was declared. */
  readonly first: SourceRef;
}

/**
 * A file whose name is a whole slug, read as a number of a family its
 * directory is not: `docs/rules/oauth2-login.md` as OAUTH-2
 * (`slug-read-as-number`).
 */
export interface SlugReadAsNumber {
  /** The id the number gave it. */
  readonly id: string;
  /** The stem, which `id:` declares to name the file by it. */
  readonly name: string;
  /** Whether the number came from the file's name or from its title. */
  readonly from: 'stem' | 'title';
  readonly at: SourceRef;
}

/**
 * A commit a document names, `commit "Subject"` or `commit 1a2b3c4`, and
 * the node that names it: the item or the row it is written in, or else the
 * specification (ADR-0025).
 */
export interface CommitCitation {
  readonly owner: string;
  readonly kind: 'subject' | 'hash';
  /** The subject as written between the quotes, or the hash in lower case. */
  readonly value: string;
  readonly at: SourceRef;
}

/**
 * Which documents hold claims, and what each label means for work, in the
 * words `@spec-item state=` takes: `{ "files": ["spec/*.md"], "labels": {
 * "Implemented": "done", "Specified": "open" } }` (ADR-0024).
 */
export interface ClaimsConfig {
  readonly files: readonly string[];
  readonly labels: Readonly<Record<string, string>>;
}

/** One observation about an item state. */
export interface StateSignal {
  /** Higher wins. See `SIGNAL_PRIORITY` in `state.ts`. */
  readonly source: 'directive' | 'label' | 'marker' | 'strikethrough' | 'checkbox' | 'section' | 'default';
  readonly disposition: Disposition;
  /** The literal text that produced the signal. */
  readonly raw: string;
  readonly at: SourceRef;
}

/* -------------------------------------------------------------------------- */
/* Unresolved references                                                      */
/* -------------------------------------------------------------------------- */

export type DanglingReason =
  /** Nothing in the corpus answers to this identifier. */
  | 'unknown-target'
  /** More than one document answers to it. */
  | 'ambiguous'
  /** The path exists on disk but is not a parsed specification. */
  | 'not-a-spec'
  /** The document resolved, but the `#anchor` did not. */
  | 'unknown-anchor';

/** A citation that failed foreign-key validation. */
export interface DanglingRef {
  readonly kind: EdgeKind;
  readonly from: string;
  /** The identifier as written. */
  readonly target: string;
  readonly reason: DanglingReason;
  readonly origin: EdgeOrigin;
  readonly declaredAt: SourceRef;
  readonly raw: string;
  /** Candidate ids when `reason` is `ambiguous`, or near-misses otherwise. */
  readonly candidates: readonly string[];
  /**
   * For an identifier read out of prose: its family, and the file whose
   * identifier made that a family here, the first in the order read. A
   * citation in prose is reported only in a family a document belongs to
   * (ADR-0004), so the file is what to look at when the family is the mistake.
   */
  readonly family?: { readonly name: string; readonly startedBy: string } | undefined;
  /**
   * Under `"anchors": "rendered"`, what an anchor that binds nothing would
   * have bound by default: a heading or declared anchor in a spelling the
   * forges do not render, an item, a register row or a section by its id, or
   * a row by its own anchor in another case (ADR-0034). What the hint tells its reader to do differs for each.
   */
  readonly unrendered?: 'anchor' | 'item' | 'region' | 'row-anchor' | undefined;
  /** With `unrendered` `row-anchor`: the row's own anchor as written, which the link differs from in case. */
  readonly rowAnchor?: string | undefined;
}

/**
 * A citation that failed to resolve and that configuration told us to ignore.
 *
 * Kept so a repository can audit its own silence. `ignoreReferences` and
 * `ignoreFamilies` are the two places a team can tell spec-graph to stop
 * reporting something, and a single over-broad glob can quietly turn the whole
 * check off - which looks exactly like a clean repository. The opportunistic
 * rule from [ADR-0004] is deliberately not counted here: reading `SHA-256` as
 * prose is spec-graph's own judgement, not a decision anybody wrote down, and
 * listing it would bury the handful of entries that are. See ADR-0008.
 */
export interface SuppressedRef {
  /** The identifier as written. */
  readonly target: string;
  /** The document that wrote it. */
  readonly from: string;
  readonly at: SourceRef;
  /** Which declaration silenced it. */
  readonly by: 'reference' | 'family';
}

/**
 * A front-matter key that reads as a relation and is not one.
 *
 * Front matter is an open vocabulary - `title`, `tags`, `sidebar_position` and
 * whatever else the site generator wants all live there - so an unrecognised key
 * is normally none of spec-graph's business. This is the exception: a key one
 * character away from a relation, carrying something shaped like a citation, is
 * a relation the author believes they declared. The edge does not exist, and
 * nothing else would ever say so.
 */
export interface MisreadKey {
  /** The key as written. */
  readonly key: string;
  /** The relation key it is a hair away from. */
  readonly suggestion: string;
  /** The document the key was written in. */
  readonly from: string;
  readonly at: SourceRef;
}

/* -------------------------------------------------------------------------- */
/* Diagnostics                                                                */
/* -------------------------------------------------------------------------- */

export type Severity = 'error' | 'warn' | 'info' | 'off';

/**
 * The severity a word names: `error`, `warn`, `info` or `off`, or `warning`
 * and `note`, the words spec-guard and spec-harness print for the middle two,
 * which each tool of the family takes for the other's (round 29's D8; spec-
 * core's ADR-0005). `null` for any other word, which is refused where it is
 * written. A report still prints `warn` and `info`: what a JSON field holds
 * does not change.
 */
export function severityNamed(word: unknown): Severity | null {
  switch (word) {
    case 'error':
    case 'warn':
    case 'info':
    case 'off':
      return word;
    case 'warning':
      return 'warn';
    case 'note':
      return 'info';
  }
  return null;
}

export type RuleId =
  | 'ghost-handover'
  | 'stale-premise'
  | 'broken-reference'
  | 'reference-outside-corpus'
  | 'ambiguous-reference'
  | 'duplicate-id'
  | 'slug-read-as-number'
  | 'circular-delegation'
  | 'orphaned-obligation'
  | 'unreciprocated-supersession'
  | 'live-supersession'
  | 'state-conflict'
  | 'self-reference'
  | 'unknown-relation-key'
  | 'unevidenced-completion'
  | 'premature-completion'
  | 'unknown-commit'
  | 'duplicate-key'
  | 'unknown-register-status'
  | 'incomplete-register-row'
  | 'mismatched-row-anchor'
  | 'malformed-release-target'
  | 'unmet-release-target'
  | 'unread-register'
  | 'uncounted-register-row'
  | 'malformed-register-line'
  | 'incomplete-protocol'
  | 'undated-result'
  | 'target-without-protocol'
  | 'unrecorded-figure'
  | 'missing-path'
  | 'missing-command'
  | 'missing-import';

/**
 * A rule a repository wrote for itself, as a selector plus a sentence.
 *
 * Namespaced, and the namespace is load-bearing rather than decorative. A
 * built-in id can never contain a colon, so a project rule can never collide
 * with one however it is named - which means `--rule`, the severity table, a
 * baseline entry and a SARIF `ruleId` all keep working without anyone having to
 * reserve a vocabulary. See ADR-0016.
 */
export type ProjectRuleId = `project:${string}`;

/** Any rule that can produce a finding: built in, or written by a repository. */
export type AnyRuleId = RuleId | ProjectRuleId;

/** True for an id in the project namespace, as opposed to a built-in. */
export function isProjectRule(rule: AnyRuleId): rule is ProjectRuleId {
  return rule.startsWith(PROJECT_RULE_PREFIX);
}

export const PROJECT_RULE_PREFIX = 'project:';

export interface RelatedLocation {
  readonly at: SourceRef;
  readonly note: string;
}

/**
 * How many of one kind a check lists where a document can hold any number of
 * them, before it counts the rest: the related places of a finding, unless
 * `maxRelated` says otherwise, and the malformed release targets of a row.
 */
export const LISTED_AT_MOST = 8;

export interface Diagnostic {
  readonly rule: AnyRuleId;
  readonly severity: Exclude<Severity, 'off'>;
  /** One line, no trailing period. The headline of the finding. */
  readonly message: string;
  /** Where a human should go to fix it. */
  readonly at: SourceRef;
  /** Node ids involved, most relevant first. */
  readonly nodes: readonly string[];
  /**
   * What within the document this finding is about, where that is not a node.
   *
   * `null` everywhere else, where `nodes` already names the subject. It exists
   * because a broken reference names something that is not a node - that is
   * what makes it broken - and a baseline still has to be able to tell one
   * broken reference from another. A misread front-matter key is the same
   * shape: a spelling, not a node. See ADR-0012.
   */
  readonly target: string | null;
  /** Supporting locations: the other end of an edge, a cycle members. */
  readonly related: readonly RelatedLocation[];
  /** Concrete next action. */
  readonly hint: string;
}

/* -------------------------------------------------------------------------- */
/* Analysis output                                                            */
/* -------------------------------------------------------------------------- */

/** A problem with the input itself, as opposed to a finding about the graph. */
export interface ParseProblem {
  readonly message: string;
  readonly at: SourceRef;
  /**
   * Front matter held something the graph is built from - a status, an id, an
   * alias or a relation, or the whole block - and it was not read. Problems
   * are listed under `--verbose`, and these are counted without it: a status
   * left out reads as unknown, which can turn a failing check into a passing
   * one.
   */
  readonly unread?: boolean | undefined;
  /**
   * A file or region left out of the graph for a duplicate id. A finding at
   * its place reports it too, and a report a person reads names it once.
   */
  readonly leftOut?: boolean | undefined;
}

export interface AnalysisSummary {
  readonly documents: number;
  readonly items: number;
  readonly edges: number;
  readonly openObligations: number;
  readonly errors: number;
  readonly warnings: number;
  readonly infos: number;
  /** Milliseconds, wall clock. */
  readonly durationMs: number;
  /**
   * Files left out of the graph for an id another file already has: nothing
   * in them was checked. A run reading sources from disk always gives it.
   */
  readonly duplicateIdFiles?: number | undefined;
}

/**
 * A file the patterns name that a run did not read, as spec-guard names one
 * it passes over: its path, why, and its size in bytes.
 */
export interface SkippedFile {
  readonly path: string;
  readonly reason: 'size';
  readonly bytes: number;
}

/**
 * A configured register the run did not read (ADR-0035), with why: a
 * `registers.files` pattern that matches no register - no file, or only
 * files a `!` takes back - placed in the configuration file `config`; a file
 * the run's patterns or an ignore leave out, with the directories on its
 * path that the walk skips by default, outermost first, where giving them
 * back would read it, and none where it would not; one over `limit`, the size a file is read up to; one the
 * read failed on, or a directory under a pattern the walk could not list
 * (`listing`);
 * one the run read and made no document of, which `@spec-ignore` in it does;
 * and one the run made a document of that holds no register table. Read
 * means the run made a document of the file and found a register table in
 * it, and the reason only annotates an entry.
 */
export type UnreadRegister =
  | { readonly reason: 'no-file'; readonly pattern: string; readonly config: string }
  | { readonly reason: 'left-out'; readonly path: string; readonly directories: readonly string[] }
  | { readonly reason: 'size'; readonly path: string; readonly limit: number }
  | { readonly reason: 'unreadable'; readonly path: string; readonly listing?: true | undefined }
  | { readonly reason: 'no-document' | 'no-table'; readonly path: string };

/**
 * Why a table line of a read register is one no register row explains. A
 * cause words the finding and never decides it: a line is uncounted for
 * what explains it, not for what dropped it (ADR-0035). The first four are a
 * register table's row that names nothing: no key cell or an empty one, a
 * key that is an anchor alone, a placeholder such as `TBD`, and punctuation
 * alone. `looks-blank` is a line that shows nothing and is not blank: it
 * holds a character that shows as nothing, or block-quote markers alone.
 */
export type UncountedCause =
  | 'empty'
  | 'anchor-only'
  | 'placeholder'
  | 'punctuation'
  | 'left-out'
  | 'not-a-register-table'
  | 'after-unclosed-comment'
  | 'heading-or-fence'
  | 'looks-blank'
  | 'not-counted';

/** A table line of a read register that nothing the run counted explains (ADR-0035). */
export interface UncountedLine {
  readonly file: string;
  /** 1-based. */
  readonly line: number;
  readonly role: 'header' | 'delimiter' | 'body';
  readonly cause: UncountedCause;
  /**
   * On a `looks-blank` line, the character it holds, as `U+00A0`. A line
   * that holds several has its first one here; one of block-quote markers
   * alone has none.
   */
  readonly character?: string;
}

/**
 * Why a line of a strict register is outside its form (ADR-0036). The reason
 * words the finding and its hint; the line is outside the form for what the
 * form admits, not for what a reason names, so a construct nobody listed
 * still has one. The last three are the agreement: a row spec-graph read
 * that the form reader read otherwise.
 */
export type FormReason =
  | 'character'
  | 'indented'
  | 'trailing-space'
  | 'definition'
  | 'line-start'
  | 'no-text'
  | 'heading'
  | 'list-item'
  | 'front-matter'
  | 'front-matter-header'
  | 'fence'
  | 'unclosed-fence'
  | 'fence-closer'
  | 'comment'
  | 'table-start'
  | 'header'
  | 'delimiter'
  | 'table-end'
  | 'row'
  | 'key'
  | 'unknown-status'
  | 'open-status'
  | 'closed-status'
  | 'plain-text'
  | 'backslash'
  | 'code-span'
  | 'link'
  | 'autolink'
  | 'target'
  | 'row-unread'
  | 'key-differs'
  | 'status-differs';

/** The first line of a strict register outside its form (ADR-0036). */
export interface UnformedLine {
  readonly file: string;
  /** 1-based. */
  readonly line: number;
  readonly reason: FormReason;
  /** What the reason names on the line: the character, the word or the key spec-graph reports; empty where it names none. */
  readonly detail: string;
}

/** A row of a register whose release target does not read, or an open row the release reaches (ADR-0035). */
export interface AccountedRow {
  readonly file: string;
  readonly line: number;
  readonly key: string;
}

/**
 * A release as an account of its registers (ADR-0035): what is there less
 * what was read, the table lines no counted row explains, and the counted
 * rows whose target does not read or that the release reaches. The answer
 * is read from the legs, never from the findings, so nothing that lowers a
 * finding moves it.
 */
export interface ReleaseAccount {
  readonly unread: readonly UnreadRegister[];
  readonly uncounted: readonly UncountedLine[];
  readonly malformed: readonly AccountedRow[];
  /** `target` is `null` for an untargeted row the next major reaches. */
  readonly blocking: readonly (AccountedRow & { readonly target: string | null })[];
  /** The first line outside the form of each strict register (ADR-0036); absent where no register is held to it. */
  readonly unformed?: readonly UnformedLine[] | undefined;
  /** The rules of the legs a `--rule` typed for a release run lowered, whether or not their leg holds an entry. */
  readonly waived: readonly RuleId[];
  /** Whether every leg is empty or waived. */
  readonly passed: boolean;
}
