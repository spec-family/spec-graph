/**
 * Corpus-level reference resolution - the foreign-key check.
 *
 * Extraction produces relations whose targets are still just text. This module
 * turns each into an edge or into an explicit, reportable failure. The whole
 * value of the exercise is in refusing to do either job carelessly:
 *
 * - **A deliberate reference that does not resolve is an error.** A link, a
 *   front-matter field or a directive naming a document that does not exist is
 *   a broken foreign key, and silence about it is how reference graphs rot.
 * - **An opportunistic reference that does not resolve is nothing.** `ADR-0007`
 *   written in prose is a citation; `SHA-256` is not. Since the two are
 *   indistinguishable in isolation, bare identifiers are only reported when
 *   their family already exists in the corpus - so `ADR-0099` in a repository
 *   full of ADRs is a finding, and `T-1000` in the same repository is not.
 * - **Two candidates is worse than none.** A reference that matches several
 *   documents is reported as ambiguous rather than silently bound to whichever
 *   one happened to be indexed first.
 */

import type { ExtractedDocument, ReferenceCandidate } from './extract.js';
import {
  hasDocumentExtension,
  isDocumentTarget,
  isExternal,
  looksLikePath,
  normaliseRef,
  parseBareRef,
  parsePrefixedRef,
  splitAnchor,
  withinOneEdit,
} from './identity.js';
import { basenamePosix, dirnamePosix, extnamePosix, resolveFrom } from './paths.js';
import type { CommandMention, DanglingRef, DocumentNode, Edge, ItemNode, MisreadKey, ParseProblem, SpecNode, SuppressedRef, CommitCitation, DuplicateId, Figure, PathMention, Protocol, RegisterRow, SlugReadAsNumber } from './types.js';

export interface ResolveOptions {
  /**
   * Whether a repository-relative path exists on disk.
   *
   * Used only to tell "you linked to a file that is not a specification" apart
   * from "you linked to nothing at all", which are different mistakes with
   * different fixes.
   */
  readonly fileExists?: ((path: string) => boolean) | undefined;
  /**
   * Whether a repository-relative path is a directory on disk.
   *
   * A link to a directory cites no document, written with a trailing slash or
   * without one: `[the guides](../guides)` names a directory as surely as
   * `[the guides](../guides/)` does.
   */
  readonly isDirectory?: ((path: string) => boolean) | undefined;
  /**
   * Whether a repository-relative path is a file the run did not read for its
   * size. A link to one names a document nobody checked, and the run's note
   * names the file: told it was outside the corpus, the reader was handed a
   * pattern the run already used.
   */
  readonly isOversized?: ((path: string) => boolean) | undefined;
  /**
   * Targets whose failure to resolve should not be reported.
   *
   * This is a *suppression* filter, not a resolution one: it is consulted only
   * when a reference has already failed to resolve. A reference that resolves
   * still becomes an edge no matter what this says, so no amount of
   * configuration can silently delete a relation from the graph.
   */
  readonly isIgnoredReference?: ((target: string) => boolean) | undefined;
  /**
   * Families that are never citations in this repository.
   *
   * `RFC 2119` is the canonical case: every specification cites it, and a
   * repository that keeps its own `RFC-*` documents will otherwise read that
   * sentence as a dangling reference to a local RFC 2119 it does not have.
   * Consulted only after resolution has failed, like every other filter here.
   */
  readonly isIgnoredFamily?: ((family: string) => boolean) | undefined;
  /**
   * What an `#anchor` binds to. `any`, the default: everything spec-graph
   * knows to name a place by. `rendered`: only what GitHub and Forgejo
   * render as an anchor, exactly and in its case (ADR-0034).
   */
  readonly anchors?: 'any' | 'rendered' | undefined;
}

export interface ResolvedCorpus {
  readonly nodes: ReadonlyMap<string, SpecNode>;
  readonly documents: readonly DocumentNode[];
  readonly items: readonly ItemNode[];
  readonly edges: readonly Edge[];
  readonly dangling: readonly DanglingRef[];
  readonly problems: readonly ParseProblem[];
  readonly misreadKeys: readonly MisreadKey[];
  /**
   * References this repository declared none of its business.
   *
   * Not findings, and never reported as such - they are the audit trail for
   * the two settings that can silence one. See ADR-0008.
   */
  readonly suppressed: readonly SuppressedRef[];
  /**
   * The families a document here belongs to, sorted: those an identifier of
   * some document names, as `ADR` is named by `ADR-0007`.
   *
   * What a citation in prose is witnessed by (ADR-0004), and what an
   * allowlist of families is held against: one that names none of these
   * allows nothing the corpus has (ADR-0010).
   */
  readonly families: readonly string[];
  /** Every commit the documents name, with the node that names it (ADR-0025). */
  readonly commits: readonly CommitCitation[];
  /** Each register row kept as a table, by its specification's id (ADR-0027). */
  readonly rows: ReadonlyMap<string, RegisterRow>;
  /** Each specification whose id was already taken, and left out of the graph. */
  readonly duplicates: readonly DuplicateId[];
  /**
   * The ids the graph kept that fold to one key, each set in the order the
   * corpus was read: `set-up-ci` and `setup-ci`. A citation spelled as one
   * of them reaches it, and one spelled otherwise is ambiguous.
   */
  readonly foldedIds: readonly (readonly string[])[];
  /** Each file the graph kept whose whole-slug name was read as a number of another family. */
  readonly slugNumbers: readonly SlugReadAsNumber[];
  /** Each measurement protocol, by the id of the item it is (ADR-0028). */
  readonly protocols: ReadonlyMap<string, Protocol>;
  /** Every figure a document marks (ADR-0028). */
  readonly figures: readonly Figure[];
  /** Every path an orientation document names, and the paths each may name unheld (ADR-0029). */
  readonly paths: readonly PathMention[];
  readonly pathsAllowed: ReadonlyMap<string, ReadonlySet<string>>;
  /** Every command an orientation document names, and the names each may run undeclared (ADR-0029). */
  readonly commands: readonly CommandMention[];
  readonly commandsAllowed: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * Every set in these maps is created holding its first member, so an entry
 * that is there is never empty and a lookup asks only whether it is there.
 */
interface Index {
  /** Each id as it is written. */
  readonly exactId: Map<string, string>;
  /**
   * The ids by the key `normaliseRef` folds them to. Two ids can fold to one,
   * `set-up-ci` and `setup-ci`, and a map from the key to one id kept the
   * last of them, so an exact citation of the first reached the second.
   */
  readonly byFoldedId: Map<string, Set<string>>;
  readonly byAlias: Map<string, Set<string>>;
  /** The literal path of a file. Unique: no two files share one. */
  readonly byPath: Map<string, string>;
  /**
   * Spellings that address a file without naming it exactly - the extension
   * dropped, a directory standing for its README. Several files can answer to
   * one of those, so this is a set, exactly as `byAlias` is.
   */
  readonly byPathAlias: Map<string, Set<string>>;
  readonly byFamilyNumber: Map<string, Set<string>>;
  readonly families: Set<string>;
  /** The file of the first document read in each family: the one that made it a family here. */
  readonly startedBy: Map<string, string>;
  /** Every file by the directory holding it, for a basename that was mistyped. */
  readonly byDirectory: Map<string, { stem: string; id: string }[]>;
  /**
   * Alias keys grouped by length.
   *
   * A one-edit match can only differ in length by one, so this turns the scan
   * behind a suggestion from the whole corpus into three buckets of it.
   */
  readonly aliasesByLength: Map<number, string[]>;
  readonly anchors: Map<string, ReadonlySet<string>>;
  readonly itemIds: Set<string>;
  readonly familyOf: Map<string, string | null>;
  /**
   * The specifications declared inside each file, by their ids in lower case:
   * what an anchor into a register names, `register.md#refund-limit` its row.
   */
  readonly regionsOf: Map<string, Map<string, string>>;
  /**
   * The register rows inside each file that name themselves by an explicit
   * anchor, by the anchor in lower case: `review.md#refund-limit` reaches
   * the row whose key cell opens with `<a id="refund-limit"></a>` before the
   * file's own anchor of that name (ADR-0027, amended 2026-12-12).
   */
  readonly rowAnchorsOf: Map<string, Map<string, string>>;
  /** The same rows by their anchors as written, which `"anchors": "rendered"` matches exactly. */
  readonly renderedRowAnchorsOf: Map<string, Map<string, string>>;
  /** Each document's anchors as GitHub and Forgejo render them (ADR-0034). */
  readonly renderedAnchors: Map<string, ReadonlySet<string>>;
}

/** Resolves every extracted reference against the whole corpus. */
export function resolveCorpus(
  extracted: readonly ExtractedDocument[],
  options: ResolveOptions = {},
): ResolvedCorpus {
  const nodes = new Map<string, SpecNode>();
  const documents: DocumentNode[] = [];
  const items: ItemNode[] = [];
  const problems: ParseProblem[] = [];
  const misreadKeys: MisreadKey[] = [];
  const rows = new Map<string, RegisterRow>();
  const duplicates: DuplicateId[] = [];
  // What the graph holds. A specification whose id was taken is left out,
  // and so is everything in it: read under the id it shares, its citations
  // were the first document's, and a link from one to the other was that
  // document depending on itself.
  const kept: ExtractedDocument[] = [];
  const leftOut: ExtractedDocument[] = [];

  for (const entry of extracted) {
    const existing = nodes.get(entry.document.id);
    if (existing && existing.kind === 'document') {
      const file = entry.containerId === null;
      problems.push({
        message: `duplicate document id "${entry.document.id}", already declared by ${existing.path}, so this ${file ? 'file' : 'region'} is left out of the graph: nothing in it is checked`,
        at: entry.document.at,
        leftOut: true,
      });
      duplicates.push({ id: entry.document.id, at: entry.document.at, first: existing.at, file, row: entry.row !== null });
      leftOut.push(entry);
      continue;
    }
    kept.push(entry);
    nodes.set(entry.document.id, entry.document);
    documents.push(entry.document);
    if (entry.row !== null) rows.set(entry.document.id, entry.row);
    for (const item of entry.items) {
      // Nodes are keyed by id, so a second item would replace the first in the
      // graph while both were still counted, and one of them would vanish from
      // the export without a word.
      const taken = nodes.get(item.id);
      if (taken) {
        problems.push({
          message: `duplicate item id "${item.id}", already taken at ${taken.at.file}:${taken.at.span.start.line}`,
          at: item.at,
        });
        continue;
      }
      nodes.set(item.id, item);
      items.push(item);
    }
    problems.push(...entry.problems);
    misreadKeys.push(...entry.misreadKeys);
  }

  const edges: Edge[] = [];
  const dangling: DanglingRef[] = [];
  const suppressed: SuppressedRef[] = [];
  const byKey = new Map<string, number>();
  // Indexed under the id it shares, a file left out answered for the one that
  // kept it: its anchors, family and regions replaced that file's, so a link
  // to a heading the kept file has was a broken reference, and its path
  // reached the kept file by its stem. It has an index of its own, which a
  // reference that reaches nothing else is asked of.
  const index = buildIndex(kept);
  const outside = buildIndex(leftOut);

  // Structural edges: a register contains the specifications written inside it.
  // A duplicate id leaves another file's document under that id, so the edge is
  // drawn only from this file's own document to a region of it the graph kept:
  // checked by presence alone, it said an unrelated file held the row. A
  // region's file is extracted before it, so its container's id is taken.
  for (const entry of extracted) {
    if (entry.containerId === null) continue;
    const container = nodes.get(entry.containerId) as SpecNode;
    if (container.at.file !== entry.document.at.file || nodes.get(entry.document.id) !== entry.document) continue;
    edges.push({
      kind: 'contains',
      from: entry.containerId,
      to: entry.document.id,
      origin: 'structural',
      declaredAt: entry.document.at,
      raw: entry.document.title,
      declaredIn: [entry.document.at.file],
      reflexive: false,
    });
  }

  // Structural edges: a document contains its items.
  for (const item of items) {
    edges.push({
      kind: 'contains',
      from: item.document,
      to: item.id,
      origin: 'structural',
      declaredAt: item.at,
      raw: item.text,
      declaredIn: [item.at.file],
      reflexive: false,
    });
  }

  const under = idsUnder(nodes);
  for (const entry of kept) {
    for (const candidate of entry.references) {
      if (!nodes.has(candidate.from)) continue;
      const outcome = resolveOne(candidate, entry, index, outside, under, options);
      if (outcome === null) continue;
      if ('by' in outcome) {
        suppressed.push(outcome);
        continue;
      }
      if ('reason' in outcome) {
        dangling.push(outcome);
        continue;
      }
      // Collapse duplicates: the same relation stated twice is one edge - but
      // every declaration site is kept, because a supersession recorded in only
      // one of the two documents is itself a finding.
      const key = `${outcome.kind} ${outcome.from} ${outcome.to}`;
      const existing = byKey.get(key);
      if (existing !== undefined) {
        const previous = edges[existing] as Edge;
        if (!previous.declaredIn.includes(outcome.declaredAt.file)) {
          edges[existing] = { ...previous, declaredIn: [...previous.declaredIn, outcome.declaredAt.file] };
        }
        continue;
      }
      byKey.set(key, edges.length);
      edges.push(outcome);
    }
  }

  return {
    nodes,
    documents,
    items,
    edges,
    dangling,
    problems,
    misreadKeys,
    suppressed,
    families: [...index.families].sort(),
    commits: kept.flatMap((entry) => entry.commits),
    rows,
    duplicates,
    foldedIds: [...index.byFoldedId.values()].filter((ids) => ids.size > 1).map((ids) => [...ids]),
    slugNumbers: kept.flatMap(({ identity, document }) =>
      identity.slugNumber === null ? [] : [{ id: document.id, ...identity.slugNumber, at: document.at }],
    ),
    protocols: new Map(kept.flatMap((entry) => entry.protocols).map((protocol) => [protocol.id, protocol])),
    figures: kept.flatMap((entry) => entry.figures),
    paths: kept.flatMap((entry) => entry.paths),
    pathsAllowed: new Map(extracted.map((entry) => [entry.document.at.file, new Set(entry.pathsAllowed)])),
    commands: kept.flatMap((entry) => entry.commands),
    commandsAllowed: new Map(extracted.map((entry) => [entry.document.at.file, new Set(entry.commandsAllowed)])),
  };
}

/* -------------------------------------------------------------------------- */
/* Indexing                                                                   */
/* -------------------------------------------------------------------------- */

function buildIndex(extracted: readonly ExtractedDocument[]): Index {
  const index: Index = {
    exactId: new Map(),
    byFoldedId: new Map(),
    byAlias: new Map(),
    byPath: new Map(),
    byPathAlias: new Map(),
    byFamilyNumber: new Map(),
    families: new Set(),
    startedBy: new Map(),
    byDirectory: new Map(),
    aliasesByLength: new Map(),
    anchors: new Map(),
    itemIds: new Set(),
    familyOf: new Map(),
    regionsOf: new Map(),
    rowAnchorsOf: new Map(),
    renderedRowAnchorsOf: new Map(),
    renderedAnchors: new Map(),
  };

  for (const entry of extracted) {
    const id = entry.document.id;
    index.exactId.set(id, id);
    const folded = index.byFoldedId.get(normaliseRef(id)) ?? new Set<string>();
    folded.add(id);
    index.byFoldedId.set(normaliseRef(id), folded);
    index.anchors.set(id, entry.anchors);
    index.renderedAnchors.set(id, entry.renderedAnchors);
    index.familyOf.set(id, entry.identity.family);

    for (const alias of entry.document.aliases) {
      const set = index.byAlias.get(alias) ?? new Set<string>();
      set.add(id);
      index.byAlias.set(alias, set);
    }

    // Only a file answers to its path. A region keeps the path on its node, so a
    // finding can say where it lives and `document[path=...]` can select it, but
    // it must not be reachable *by* that path: two nodes answering to one path
    // makes every link to the file ambiguous, and this index resolves a
    // collision by keeping whichever was written last. A link to a file holding
    // a register bound to its final row, quietly and with no diagnostic, and
    // anchors were then checked against that row's span rather than the file's.
    // ADR-0009 said a region does not claim the file's path; this is the index
    // where that had to be true.
    if (entry.containerId === null) {
      const path = entry.document.path.toLowerCase();
      index.byPath.set(path, id);
      for (const spelling of pathAliases(entry.document.path)) {
        const set = index.byPathAlias.get(spelling) ?? new Set<string>();
        set.add(id);
        index.byPathAlias.set(spelling, set);
      }
      const directory = dirnamePosix(path);
      const siblings = index.byDirectory.get(directory) ?? [];
      siblings.push({ stem: stemOf(path), id });
      index.byDirectory.set(directory, siblings);
    }

    if (entry.identity.family !== null && entry.identity.number !== null) {
      index.families.add(entry.identity.family);
      if (!index.startedBy.has(entry.identity.family)) index.startedBy.set(entry.identity.family, entry.document.path);
      const key = `${entry.identity.family}:${entry.identity.number}`;
      const set = index.byFamilyNumber.get(key) ?? new Set<string>();
      set.add(id);
      index.byFamilyNumber.set(key, set);
    }

    for (const item of entry.items) index.itemIds.add(item.id);
    const regions = new Map<string, string>();
    const rowAnchors = new Map<string, string>();
    const renderedRowAnchors = new Map<string, string>();
    for (const region of entry.subSpecifications) {
      // The first to declare an id keeps it, as the graph keeps the first,
      // and the first row to name itself by an anchor keeps the anchor.
      const key = region.document.id.toLowerCase();
      if (!regions.has(key)) regions.set(key, region.document.id);
      const anchor = region.row?.anchor;
      if (anchor?.names !== true) continue;
      const folded = anchor.id.toLowerCase();
      if (!rowAnchors.has(folded)) rowAnchors.set(folded, region.document.id);
      // Two rows can share an anchor as written only by sharing a key, and
      // so an id: whichever is kept, the anchor names the one row.
      renderedRowAnchors.set(anchor.id, region.document.id);
    }
    index.regionsOf.set(id, regions);
    index.rowAnchorsOf.set(id, rowAnchors);
    index.renderedRowAnchorsOf.set(id, renderedRowAnchors);
  }

  // A bucket seeded with anything but the empty list would hold a spelling no
  // document answers to, which a suggestion finds no id for and skips.
  for (const alias of index.byAlias.keys()) {
    const bucket = index.aliasesByLength.get(alias.length) ?? [];
    bucket.push(alias);
    index.aliasesByLength.set(alias.length, bucket);
  }

  return index;
}

/** A file name with its extension taken off: `docs/a/0004-sharding.md` -> `0004-sharding`. */
function stemOf(path: string): string {
  const base = basenamePosix(path);
  return base.slice(0, base.length - extnamePosix(base).length);
}

/**
 * Every spelling of a path that addresses a file without naming it exactly.
 *
 * None of them is ever a file's own whole path, and one that is another file's
 * - the stem of `docs/a.md.md` is `docs/a.md` - cannot make a link to that file
 * ambiguous, because `lookupExact` asks for the literal path first.
 */
function pathAliases(path: string): string[] {
  const keys = new Set<string>();
  const extension = extnamePosix(path);
  // Without an extension the stem is the path itself, which the literal path
  // already answers to first: adding it anyway changes no lookup.
  if (extension.length > 0) keys.add(path.slice(0, path.length - extension.length).toLowerCase());
  // `docs/adr/0007/README.md` is also addressed as `docs/adr/0007`.
  const base = basenamePosix(path);
  if (/^(readme|index)\./i.test(base)) {
    // A repository-relative path never starts with `/`, so this is never
    // empty and the check decides nothing. At the root it is the name cut
    // short, `readme.m`: `.m` is not a document's extension, so only a link
    // that percent-escaped that dot would ever be looked up by it.
    const parent = path.slice(0, path.length - base.length - 1);
    if (parent.length > 0) keys.add(parent.toLowerCase());
  }
  return [...keys];
}

/* -------------------------------------------------------------------------- */
/* Resolution                                                                 */
/* -------------------------------------------------------------------------- */

const ELLIPSIS = /^…+$/u;

function resolveOne(
  candidate: ReferenceCandidate,
  entry: ExtractedDocument,
  index: Index,
  outside: Index,
  under: IdsUnder,
  options: ResolveOptions,
): Edge | DanglingRef | SuppressedRef | null {
  const { target: bare, anchor } = splitAnchor(candidate.target);

  // A pure `#anchor` points inside the citing document. Extraction never hands
  // over an empty target, so an empty part before the `#` always has an anchor
  // after it: the second test is for the type.
  if (bare.length === 0 && anchor !== null) {
    return bindAnchor(candidate, entry.document.id, anchor, index, under, options);
  }

  if (isExternal(bare)) return null;
  // A destination that is an ellipsis character alone, `[NN](…)`, is a link
  // not written yet, as a sentence describing a template writes one. Only
  // U+2026 is matched: three ASCII dots name nothing already, since a target's
  // trailing dots are the sentence's.
  if (ELLIPSIS.test(bare)) return null;
  // A link to source code, an image or a config file is not a specification
  // reference. Validating it would report an error on the most ordinary thing a
  // design document does.
  if (!isDocumentTarget(bare)) return null;
  // A file the graph left out, for an id another file already has, is no
  // document a reference reaches, and the warning that left it out names the
  // fix. Asked before the stem, by which its path reached the file that kept
  // the id; a spelling a kept file answers to is that file's.
  if (namesLeftOutFile(bare, entry, index, outside)) return null;

  const found = lookup(bare, entry, index);

  if (found.ids.length === 0) {
    if (lookupExact(bare, entry, outside).length > 0) return null;
    if (candidate.opportunistic && !worthReporting(bare, index)) return null;
    const silenced = filteredBy(candidate.target, bare, options);
    if (silenced !== null) return suppression(candidate, silenced);
    // A trailing slash names a directory. Linking to one is ordinary - "the
    // decisions live in [archive/](archive/)" - and is not a citation of any
    // document. Resolution is still attempted first, so a directory-style
    // document written as `0007-sharding/` continues to resolve. Without the
    // slash, the disk says whether the path is a directory.
    if (bare.endsWith('/')) return null;
    const reason = pathMissingReason(candidate, bare, entry, options);
    if (reason === null) return null;
    const missing = dangle(candidate, reason, found.near);
    // Prose that reads as a citation is reported only in a family a document
    // has, so where the family is the mistake - `Phase 2` read after a
    // `# Phase 1` - the hint has to say which document that is. Every reading
    // of prose is opportunistic, so it reaches here only through
    // `worthReporting` above: a prefixed id, of a family the index holds and
    // has a first document for. The `?.` and the two tests for `undefined`
    // are there for the type, and the mutants that drop them are equivalent.
    const family = candidate.origin === 'text' ? parsePrefixedRef(bare)?.family : undefined;
    const startedBy = family === undefined ? undefined : index.startedBy.get(family);
    return family === undefined || startedBy === undefined ? missing : { ...missing, family: { name: family, startedBy } };
  }

  if (found.ids.length > 1) {
    if (candidate.opportunistic) return null;
    const silenced = filteredBy(candidate.target, bare, options);
    if (silenced !== null) return suppression(candidate, silenced);
    return dangle(candidate, 'ambiguous', found.ids);
  }

  const documentId = found.ids[0] as string;

  // A document naming itself in prose - almost always its own H1, `# ADR-0007:
  // Sharding` - is not a citation. Deliberate self-links are kept, because a
  // link that points at its own document is a real mistake worth reporting.
  if (candidate.opportunistic && documentId === entry.document.id) return null;

  if (anchor !== null) return bindAnchor(candidate, documentId, anchor, index, under, options);

  return makeEdge(candidate, documentId);
}

interface Lookup {
  readonly ids: readonly string[];
  /** Near-misses worth suggesting in the report. */
  readonly near: readonly string[];
}

/**
 * The same path with its percent-escapes read.
 *
 * `[Design](docs/my%20design.md)` is what a renderer, a documentation site and
 * GitHub's own "copy link" all produce for a file with a space in its name, and
 * it names a real file. Returns `null` when there was nothing to decode or when
 * the escapes are malformed - `100%` in a path is not an escape sequence, and
 * `decodeURIComponent` throws on it.
 */
function percentDecoded(target: string): string | null {
  // Either test stands in for the other: with no `%` the decode gives the text
  // back unchanged, and with one a decode that succeeds always changes it.
  if (!target.includes('%')) return null;
  try {
    const decoded = decodeURIComponent(target);
    return decoded === target ? null : decoded;
  } catch {
    return null;
  }
}

/** Whether a path names a file the graph left out, and no file it kept answers to that spelling. */
function namesLeftOutFile(target: string, entry: ExtractedDocument, index: Index, outside: Index): boolean {
  if (!looksLikePath(target)) return false;
  const resolved = resolveFrom(entry.document.path, target).toLowerCase();
  // No two files share a path, so a left-out file's own is never a kept one's.
  return (outside.byPath.has(resolved) || outside.byPathAlias.has(resolved)) && !index.byPathAlias.has(resolved);
}

/** `near` is read only when nothing resolved, so what the early returns put there is never read. */
function lookup(target: string, entry: ExtractedDocument, index: Index): Lookup {
  const exact = lookupExact(target, entry, index);
  if (exact.length > 0) return { ids: exact, near: [] };
  // Tried second and never first, so a repository holding a file whose name
  // genuinely contains a percent escape keeps resolving by its written spelling.
  const decoded = percentDecoded(target);
  const relaxed = decoded === null ? [] : lookupExact(decoded, entry, index);
  if (relaxed.length > 0) return { ids: relaxed, near: [] };
  // Suggestions are computed only once resolution has failed outright, so their
  // cost is bounded by the number of findings rather than by the corpus.
  return { ids: [], near: nearMisses(target, entry, index) };
}

function lookupExact(target: string, entry: ExtractedDocument, index: Index): readonly string[] {
  if (looksLikePath(target)) {
    const resolved = resolveFrom(entry.document.path, target).toLowerCase();
    // Naming the file exactly is never ambiguous, whatever else is spelled the
    // same way.
    const byPath = index.byPath.get(resolved);
    if (byPath) return [byPath];
    // An inexact spelling can belong to more than one file: `docs/A` is both
    // `docs/A.md` with its extension dropped and `docs/A/README.md` standing
    // for its directory. Handing back every claimant makes that an
    // ambiguous-reference the author can settle, rather than a silent pick of
    // whichever happened to be indexed last.
    const spelled = index.byPathAlias.get(resolved);
    if (spelled) return [...spelled];
    // An id a directory holds, `docs/auth/provider` under `"idScope":
    // "directory"`, is written as a path, and names its document before its
    // last segment names every page that shares it (ADR-0033).
    const byId = byIdentifier(resolveFrom(entry.document.path, target), index);
    if (byId.length > 0) return byId;
    // A path may still be spelled as an identifier in a nested folder layout.
    const stem = basenamePosix(resolved);
    const byStem = index.byAlias.get(normaliseRef(stem.replace(/\.[^.]+$/, '')));
    if (byStem) return [...byStem];
    return [];
  }

  const key = normaliseRef(target);
  if (key.length === 0) return [];

  const byId = byIdentifier(target, index);
  if (byId.length > 0) return byId;

  const byAlias = index.byAlias.get(key);
  if (byAlias) return [...byAlias];

  const prefixed = parsePrefixedRef(target);
  if (prefixed) {
    const byFamily = index.byFamilyNumber.get(`${prefixed.family}:${prefixed.number}`);
    if (byFamily) return [...byFamily];
    return [];
  }

  // A bare number resolves only inside the citing document's own family. A
  // repository with both `adr/0007` and `rfc/0007` is ordinary, and guessing
  // between them would be worse than reporting nothing.
  // Without a number, or without a family, the key names no entry either, so
  // the two tests that return early save a lookup and decide nothing alone.
  const number = parseBareRef(target);
  if (number !== null) {
    const family = index.familyOf.get(entry.document.id) ?? null;
    if (family === null) return [];
    const byFamily = index.byFamilyNumber.get(`${family}:${number}`);
    if (byFamily) return [...byFamily];
  }

  return [];
}

/**
 * The documents an identifier names: the one whose id it is as written, or
 * else every one whose id folds to its key. One of those is the document; two
 * are an ambiguous reference naming both, never whichever was indexed last.
 */
function byIdentifier(written: string, index: Index): readonly string[] {
  const exact = index.exactId.get(written);
  if (exact !== undefined) return [exact];
  return [...(index.byFoldedId.get(normaliseRef(written)) ?? [])];
}

/* -------------------------------------------------------------------------- */
/* Near misses                                                                */
/* -------------------------------------------------------------------------- */

/**
 * The one document a failed reference was probably meant to name.
 *
 * A suggestion is cheap to read and expensive to get wrong: "did you mean
 * ADR-0008?" against a citation that meant ADR-0012 sends a reader to the wrong
 * decision with a confidence nobody earned. So the bar is not closeness, it is
 * closeness *in the part of the spelling that is not the identity*. A family
 * name is a word people misremember. A number is the identity itself, and
 * `ADR-0009` sits one edit from every neighbour it has - so numbers are never
 * guessed at, and a repository of fifteen ADRs citing a sixteenth is told the
 * plain truth instead.
 *
 * Two gates, plus a fallback:
 *
 * - a path in the right directory whose basename is one edit out - a typo;
 * - a family one edit out with its number intact - `ARD-0009` for `ADR-0009`.
 *
 * Anything else falls through to a one-edit match against the folded spellings
 * documents already answer to, which is where a mistyped slug or wiki name
 * lands.
 *
 * There is deliberately no gate for a file that moved. Resolution already binds
 * a path by its basename, so `../guides/onboarding.md` finds the document that
 * is now in `handbook/` without anybody being asked to confirm a guess - and a
 * suggestion nobody needs is a suggestion that can only be wrong.
 *
 * Every gate ends the same way: **exactly one** candidate, or nothing. Two
 * suggestions is the ambiguity this module refuses to resolve anywhere else,
 * and the tail of a hint is no place to start.
 */
function nearMisses(target: string, entry: ExtractedDocument, index: Index): string[] {
  if (looksLikePath(target)) {
    const resolved = resolveFrom(entry.document.path, target).toLowerCase();
    const stem = stemOf(resolved);
    const siblings = index.byDirectory.get(dirnamePosix(resolved)) ?? [];
    return sole(siblings.filter((file) => withinOneEdit(file.stem, stem)).map((file) => file.id));
  }

  const prefixed = parsePrefixedRef(target);
  if (prefixed !== null) {
    const hits: string[] = [];
    for (const family of index.families) {
      // The family as written needs no exclusion: one edit is never zero edits.
      if (!withinOneEdit(family.toLowerCase(), prefixed.family.toLowerCase())) continue;
      for (const id of index.byFamilyNumber.get(`${family}:${prefixed.number}`) ?? []) hits.push(id);
    }
    return sole(hits);
  }

  // A bare `12` carries nothing but a number, which is the one thing this
  // refuses to guess at.
  if (parseBareRef(target) !== null) return [];

  const key = normaliseRef(target);
  if (key.length < MIN_SUGGESTIBLE) return [];
  const hits: string[] = [];
  // Every bucketed spelling is a key of `byAlias`, so its `?? []` is for the
  // type; and a spelling in place of an empty bucket names no document here.
  for (const length of [key.length - 1, key.length, key.length + 1]) {
    for (const alias of index.aliasesByLength.get(length) ?? []) {
      if (!withinOneEdit(alias, key)) continue;
      for (const id of index.byAlias.get(alias) ?? []) hits.push(id);
    }
  }
  return sole(hits);
}

/**
 * How long a folded spelling has to be before one edit means anything.
 *
 * Below six characters an edit is most of the word, and every corpus is full of
 * short names that differ by exactly that much.
 */
const MIN_SUGGESTIBLE = 6;

/** The candidates, if there is exactly one of them. Otherwise nothing. */
function sole(ids: Iterable<string>): string[] {
  const unique = new Set(ids);
  return unique.size === 1 ? [...unique] : [];
}

/**
 * Which setting, if any, declared this reference none of the repository's
 * business.
 *
 * Returns the mechanism rather than a boolean so the audit trail can say which
 * line of configuration to go and look at. A team that silenced eight things
 * with one glob and one with a family needs to be told them apart.
 */
function filteredBy(target: string, bare: string, options: ResolveOptions): SuppressedRef['by'] | null {
  if (options.isIgnoredReference?.(target)) return 'reference';
  const prefixed = parsePrefixedRef(bare);
  if (prefixed !== null && options.isIgnoredFamily?.(prefixed.family) === true) return 'family';
  return null;
}

/**
 * Whether an unresolved bare identifier deserves a report.
 *
 * Only when the corpus already contains that family. `ADR-0099` in a repository
 * of ADRs is a real dangling citation; `T-1000` in the same repository is a
 * sentence about a robot.
 */
function worthReporting(target: string, index: Index): boolean {
  const prefixed = parsePrefixedRef(target);
  return prefixed !== null && index.families.has(prefixed.family);
}

/**
 * Why a target that resolved to nothing did not, or `null` when the disk says
 * it is no reference: a directory, as `../guides` can be, or a file that is
 * not a document, as `LICENSE`, `Makefile` and `docs/Dockerfile` are. A file
 * with a document's extension is one the include patterns did not reach.
 */
function pathMissingReason(
  candidate: ReferenceCandidate,
  target: string,
  entry: ExtractedDocument,
  options: ResolveOptions,
): DanglingRef['reason'] | null {
  if (!addressesDisk(candidate, target)) return 'unknown-target';
  const resolved = resolveFrom(entry.document.path, target);
  if (options.isDirectory?.(resolved) === true) return null;
  if (options.isOversized?.(resolved) === true) return null;
  if (options.fileExists?.(resolved) !== true) return 'unknown-target';
  return hasDocumentExtension(resolved) ? 'not-a-spec' : null;
}

/**
 * Whether the disk is asked what a target names.
 *
 * A path is, however it is written. So is a Markdown link's destination with
 * no slash: it is a URL, read against the document's own directory, so
 * `[MIT](LICENSE)` names the file beside the document as `./LICENSE` does. A
 * wiki link carries a name and no path (ADR-0008), and a front-matter value
 * or a directive spelled without a slash is an identifier.
 */
function addressesDisk(candidate: ReferenceCandidate, target: string): boolean {
  return looksLikePath(target) || (candidate.origin === 'link' && !candidate.raw.startsWith('[['));
}

/**
 * Binds a `#anchor` to an item or a section.
 *
 * Anchors are how a delegation names a specific obligation rather than a whole
 * document, so resolving them precisely is what lets a ghost-handover finding
 * say *which* question was handed into the archive.
 */
function bindAnchor(
  candidate: ReferenceCandidate,
  documentId: string,
  anchor: string,
  index: Index,
  under: IdsUnder,
  options: ResolveOptions,
): Edge | DanglingRef | SuppressedRef | null {
  // An empty anchor, `[Back to top](#)` or `b.md#`, is the top of the
  // document, in HTML and on GitHub alike, in either mode.
  if (anchor.length === 0) return makeEdge(candidate, documentId);
  // A renderer, an editor and GitHub's own "copy link" write a heading's
  // anchor percent-encoded: `#%E6%A6%82%E8%A6%81` is `## 概要`, and was a
  // broken reference. Read as written first, so an anchor that holds a `%`
  // of its own still binds as it did. A browser reads a fragment the same
  // way, so the rendered mode does too.
  const decoded = percentDecoded(anchor);
  const spellings = decoded === null ? [anchor] : [anchor, decoded];
  const rendered = options.anchors === 'rendered';
  const bound = rendered ? renderedTarget(documentId, spellings, index) : anyTarget(documentId, anchor, decoded, spellings, index);
  if (bound !== null) return makeEdge(candidate, bound);

  const silenced = filteredBy(candidate.target, splitAnchor(candidate.target).target, options);
  if (silenced !== null) return suppression(candidate, silenced);

  const loose = looseAnchor(anchor, decoded);
  const candidates = under(documentId).filter((id) => id.toLowerCase().includes(loose));
  // What the default mode would have bound it to, which the hint names: the
  // way from a link that passed to one a forge renders.
  const unrendered = rendered ? anyTarget(documentId, anchor, decoded, spellings, index) : null;
  return {
    kind: candidate.kind,
    from: candidate.from,
    target: candidate.target,
    reason: 'unknown-anchor',
    origin: candidate.origin,
    declaredAt: candidate.declaredAt,
    raw: candidate.raw,
    candidates,
    ...(unrendered === null ? {} : unrenderedAs(unrendered, documentId, spellings, index)),
  };
}

/**
 * What the default mode bound an anchor to that the rendered mode does not,
 * for the hint (ADR-0034). A row's own anchor in another case comes first:
 * the row has an anchor already, and the link is what to change.
 */
function unrenderedAs(target: string, documentId: string, spellings: readonly string[], index: Index): Pick<DanglingRef, 'unrendered' | 'rowAnchor'> {
  for (const written of index.renderedRowAnchorsOf.get(documentId)!.keys()) {
    if (spellings.some((spelling) => spelling.toLowerCase() === written.toLowerCase())) return { unrendered: 'row-anchor', rowAnchor: written };
  }
  return { unrendered: target === documentId ? 'anchor' : index.itemIds.has(target) ? 'item' : 'region' };
}

/**
 * What an anchor names under `"anchors": "any"`: a register row by its
 * explicit anchor, an item by its id, a heading or a declared anchor, a loose
 * spelling of one, and a specification declared inside the file by its id.
 * In that order, in any case; `null` for nothing.
 */
function anyTarget(documentId: string, anchor: string, decoded: string | null, spellings: readonly string[], index: Index): string | null {
  // Every document, a file or a region of one, registered its anchors, its
  // rows and its regions, and a document id here is always one of theirs.
  const anchors = index.anchors.get(documentId)!;
  // A row's explicit anchor is also in the file's anchors, which would bind
  // the link to the file: the row is asked first.
  const rowAnchors = index.rowAnchorsOf.get(documentId)!;
  for (const spelling of spellings) {
    const row = rowAnchors.get(spelling.toLowerCase());
    if (row !== undefined) return row;
    const itemId = `${documentId}#${spelling}`;
    if (index.itemIds.has(itemId)) return itemId;
    if (anchors.has(spelling.toLowerCase())) return documentId;
  }

  // Some renderers slugify differently; try the loosest reasonable match before
  // calling it broken.
  if (anchors.has(looseAnchor(anchor, decoded))) return documentId;

  // A specification declared inside the file, a register's row among them, is
  // named by its id: `register.md#refund-limit` reaches the row that
  // `refund-limit` names, which renders as no heading anywhere (ADR-0027).
  return index.regionsOf.get(documentId)!.get(anchor.toLowerCase()) ?? null;
}

/**
 * What an anchor names under `"anchors": "rendered"`: a register row by
 * its explicit anchor, then what GitHub and Forgejo render as an anchor,
 * exactly as written (ADR-0034). `null` for nothing.
 */
function renderedTarget(documentId: string, spellings: readonly string[], index: Index): string | null {
  const anchors = index.renderedAnchors.get(documentId)!;
  const rowAnchors = index.renderedRowAnchorsOf.get(documentId)!;
  for (const spelling of spellings) {
    const row = rowAnchors.get(spelling);
    if (row !== undefined) return row;
    if (anchors.has(spelling)) return documentId;
  }
  return null;
}

/** An anchor in its loosest spelling: lower case, every run of what is no letter or digit one hyphen. */
function looseAnchor(anchor: string, decoded: string | null): string {
  return (decoded ?? anchor).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
}

/** The ids that open with a document's id and a `#`, in the order the graph holds them. */
type IdsUnder = (documentId: string) => readonly string[];

/**
 * Every id under each document's, read once and only once asked.
 *
 * An anchor that addresses nothing asked every node of the graph which of
 * them were under its document: two such anchors in each of 8,000 documents
 * took 42.5 seconds, and 3.2 without them. An id is under each id that ends
 * where one of its `#` begins, which is one for an item's.
 */
function idsUnder(nodes: ReadonlyMap<string, SpecNode>): IdsUnder {
  let byPrefix: Map<string, string[]> | null = null;
  // The map saves building it again and never changes what it holds, so a
  // mutant that builds it on every call is equivalent but for its cost. One
  // that looks for the first `#` as an empty string adds the prefix `''`,
  // which is no document's id: equivalent too.
  return (documentId) => {
    if (byPrefix === null) {
      byPrefix = new Map();
      for (const id of nodes.keys()) {
        for (let hash = id.indexOf('#'); hash !== -1; hash = id.indexOf('#', hash + 1)) {
          const prefix = id.slice(0, hash);
          const ids = byPrefix.get(prefix);
          if (ids === undefined) byPrefix.set(prefix, [id]);
          else ids.push(id);
        }
      }
    }
    return byPrefix.get(documentId) ?? [];
  };
}

function makeEdge(candidate: ReferenceCandidate, resolved: string): Edge {
  const from = candidate.inverted ? resolved : candidate.from;
  const to = candidate.inverted ? candidate.from : resolved;
  return {
    kind: candidate.kind,
    from,
    to,
    origin: candidate.origin,
    declaredAt: candidate.declaredAt,
    raw: candidate.raw,
    declaredIn: [candidate.declaredAt.file],
    reflexive: documentOf(from) === documentOf(to),
  };
}

function suppression(candidate: ReferenceCandidate, by: SuppressedRef['by']): SuppressedRef {
  return { target: candidate.target, from: candidate.from, at: candidate.declaredAt, by };
}

function dangle(
  candidate: ReferenceCandidate,
  reason: DanglingRef['reason'],
  candidates: readonly string[],
): DanglingRef {
  return {
    kind: candidate.kind,
    from: candidate.from,
    target: candidate.target,
    reason,
    origin: candidate.origin,
    declaredAt: candidate.declaredAt,
    raw: candidate.raw,
    candidates,
  };
}

/** The document part of a node id: `ADR-7#q.1` -> `ADR-7`. */
export function documentOf(nodeId: string): string {
  const hash = nodeId.indexOf('#');
  return hash === -1 ? nodeId : nodeId.slice(0, hash);
}
