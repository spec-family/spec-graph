/**
 * Document identity and reference normalisation.
 *
 * Foreign-key validation across a corpus of Markdown only works if `ADR-7`,
 * `ADR-0007`, `adr 7`, `[[0007-sharding]]` and `../adr/0007-sharding.md` are
 * understood to name the same document. Getting that wrong in either direction
 * is fatal: too strict and every real repository drowns in false "broken
 * reference" findings, too loose and `RFC 7` silently resolves to `ADR-7`.
 *
 * The resolution here is deliberately asymmetric. **Textual aliases** (`adr-7`)
 * are global, because a prefix already names the family. **Bare numbers** (`7`,
 * `#0007`) are resolved only within the citing document's own family, because a
 * repository with both `adr/0007` and `rfc/0007` is normal and guessing between
 * them would be worse than reporting nothing.
 */

import { basenamePosix, dirnamePosix } from './paths.js';
import {
  familyFromPath,
  isSlug,
  numberOfTitle,
  parseNumberedId,
  readStem,
  slugReadAsNumber,
  type StemReading,
} from './vendor/spec-core/records/index.js';

// The family directories, the words that number a part and the reading of a
// file's name are spec-core's, one reading for every tool of the family
// (docs/records/2026-12-13-a-slug-name-is-no-number.md).
export { familyFromPath, isFamilyDirectory } from './vendor/spec-core/records/index.js';

/**
 * File names a template gives every document of its kind, without the
 * extension and in lower case.
 *
 * Spec Kit writes `specs/<feature>/spec.md`, `plan.md` and `tasks.md`, OpenSpec
 * `openspec/changes/<change>/proposal.md`, Kiro `.kiro/specs/<feature>/design.md`.
 * Such a name tells one feature's document from another's by its directory
 * alone, so the path names it (ADR-0030). README and index are not here: a
 * directory stands for its README, and `fileStem` names one after it.
 */
const TEMPLATE_NAMES: ReadonlySet<string> = new Set([
  'spec',
  'specification',
  'plan',
  'tasks',
  'design',
  'proposal',
  'requirements',
  'research',
  'data-model',
  'quickstart',
]);

/**
 * Directories a template fills with files named for what each holds, in
 * every feature alike: Spec Kit writes `specs/<feature>/checklists/ux.md` and
 * `contracts/<api>.md` for each feature that has them. A file directly in
 * one is named by its path, as a template's file name is (ADR-0030, amended
 * 2026-11-08). In lower case.
 */
const TEMPLATE_DIRECTORIES: ReadonlySet<string> = new Set(['checklists', 'contracts']);

/** Front-matter keys that may carry an explicit identifier, in preference order. */
export const ID_KEYS: readonly string[] = ['id', 'adr', 'adr-id', 'rfc', 'rfc-id', 'kep-number', 'number', 'slug'];

/**
 * A bare number, optionally hash-prefixed: `7`, `#0007`. spec-core reads a
 * stem's bare number and exports no reader of one, so a declaration's and a
 * citation's are read here.
 */
const BARE_NUMBER = /^#?(\d{1,6})$/;

export interface DocumentIdentity {
  /** The canonical id: `ADR-0007`, or a path when nothing better exists. */
  readonly id: string;
  /** Family prefix, upper-cased. `null` when the document is not numbered. */
  readonly family: string | null;
  /** Sequence number without leading zeros. `null` when not numbered. */
  readonly number: number | null;
  /** Every lower-cased spelling that should resolve to this document. */
  readonly aliases: readonly string[];
  /**
   * The number a file whose name is a whole slug was read as, from its name
   * or its title, where the number's family is not its directory's:
   * `docs/rules/oauth2-login.md` as OAUTH-2. What `slug-read-as-number`
   * reports, and what an `id:` that is the stem takes back; `null` everywhere
   * else.
   */
  readonly slugNumber: SlugNumber | null;
  /**
   * A file's name that opens with a date the calendar has no such day of,
   * `2026-02-30-x`, or `null`. Such a name is still no number, and still
   * its own id.
   */
  readonly unrealDate: { readonly name: string; readonly date: string } | null;
}

/** A whole-slug name read as a number, and where the number came from. */
export interface SlugNumber {
  /** The stem, which `id:` declares to name the file by it. */
  readonly name: string;
  readonly from: 'stem' | 'title';
}

/**
 * A number as spec-core reads one: the prefix as written, or none for a bare
 * number, which is its directory's family's, and the digits.
 */
type NumberRead = { readonly prefix: string | null; readonly digits: string; readonly number: number };

export interface IdentityInput {
  /** Repository-relative POSIX path. */
  readonly path: string;
  /** An id declared by a directive or front matter, if any. */
  readonly declaredId: string | null;
  /** Extra aliases declared by a directive or front matter. */
  readonly declaredAliases: readonly string[];
  /** The document H1, if any. */
  readonly heading: string | null;
  /**
   * Whether this identity is the file's own. Default true.
   *
   * A specification that is a *region* of a file must not claim the file's
   * path: the file already answers to it, and two nodes answering to one path
   * would make every link to that file ambiguous. The file's *name* is the same
   * claim spelled differently, so a region does not read a number out of it
   * either: every row of a register kept in `0042-open-issues.md` answered to
   * ADR-0042, and so did the file.
   */
  readonly includePathAliases?: boolean | undefined;
  /**
   * Whether an id that is no family's number is its file's directory's, under
   * `"idScope": "directory"` (ADR-0033). The id it would have had is kept as
   * an alias, so a citation of it resolves where one document declares it.
   */
  readonly directoryScoped?: boolean | undefined;
  /**
   * Whether `declaredId` was written as an `id`, the front matter's key of
   * that name or a directive's attribute. Only an `id` can name a file by its
   * own name: `slug:` holds a URL segment, and a family's key a number.
   * Read only with a `declaredId`. Default false.
   */
  readonly declaresName?: boolean | undefined;
  /**
   * Whether `declaredId` was written as the front matter's `slug:`, with no
   * other key of an id beside it. A URL segment that repeats the file's name
   * says no more than the name did. Read only with a `declaredId`. Default
   * false.
   */
  readonly declaresSlug?: boolean | undefined;
}

/** An id has to be a name. Punctuation alone is what a bad parse leaves behind. */
export const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * Derives a document's canonical id and every alias that should reach it.
 *
 * Evidence is used in order of how deliberate it is: an explicit declaration,
 * then the file name, then the H1. The first two both *name* the document, so a
 * declaration that carries no number still takes the number from the file name
 * beside it - `slug: sharding-the-write-path` in `0007-sharding.md` is ADR-0007.
 * A title only *describes* it, so it is read as a name only where nothing else
 * has given one. A losing declaration or file name still contributes aliases,
 * so a reference written in either form resolves; a title that lost does not,
 * because the identifier it opens with belongs to the document it is about.
 */
export function identify(input: IdentityInput): DocumentIdentity {
  // A declaration carrying no letter or digit is discarded rather than honoured.
  // `<!-- @spec-node id=\"ADR-9\" -->`, written inside a JavaScript string in a
  // worked example, parses its bare value as a lone backslash - and a document
  // whose id is `\` collides with every other one that made the same mistake,
  // exports as invalid Mermaid, and names itself in findings a reader cannot act
  // on. There is nothing to gain by taking such a value seriously. The null
  // check is for the type: `test(null)` reads the word "null" and passes, and
  // the value it would keep is null anyway.
  const declaredId = input.declaredId !== null && HAS_LETTER_OR_DIGIT.test(input.declaredId) ? input.declaredId : null;
  // What the flag decides, named for what it means: the file's path and its
  // name are one claim, and a region makes neither of them.
  const ownsFile = input.includePathAliases !== false;
  const stem = fileStem(input.path);
  const directoryFamily = familyFromPath(input.path);
  const templateNamed =
    ownsFile && (TEMPLATE_NAMES.has(ownName(input.path).toLowerCase()) || TEMPLATE_DIRECTORIES.has(parentName(input.path).toLowerCase()));
  const aliases = new Set<string>();

  const add = (value: string | null | undefined): void => {
    if (!value) return;
    const key = normaliseRef(value);
    if (key.length > 0) aliases.add(key);
  };

  // How the file's own name reads, by spec-core's one reading of a stem: the
  // shape of a date, a number, a slug or anything else. Only for the file's
  // own identity: the name names the file, and a region reading its number is
  // the collision ADR-0009 forbids, reached by a second route.
  const reading: StemReading | null = ownsFile ? readStem(stem) : null;
  // The foreign number a whole-slug name takes, read without the declaration,
  // from the stem or from a slug stem's title, and whether an `id` that is the
  // stem takes it back (the escape): spec-core's one answer for this and for
  // `slug-read-as-number`, so the two cannot drift apart. A known family's
  // number is never foreign: Docusaurus's `id: adr-0001-x` in any directory
  // names nothing new, and the number stands. Nowhere else does an `id` that
  // repeats the name change the reading: `sprint-12.md` with `id: sprint-12`
  // is SPRINT-12, as it was. A template's title is never read. A region names
  // no file, and only an `id` can name one by its name.
  const slug = ownsFile ? slugReadAsNumber(input.path, templateNamed ? null : input.heading, input.declaresName === true ? declaredId : null) : null;
  const named = slug?.escaped === true;

  // Only a spelling that yields a number decides anything below, so only those
  // are kept. `digits` is the number as it was written there, and `prefix` as
  // its family was.
  const candidates: NumberRead[] = [];

  const declared = !named && declaredId !== null ? declaredNumber(declaredId.trim()) : null;
  if (declared !== null) candidates.push(declared);
  // `0007-sharding-the-write-path.md` and `kep-1234-foo.md` both start with
  // the identifier, and spec-core reads the leading token. A name with a
  // date's shape is never a number: `2026-11-11-x.md` was ADR-2026, and
  // every dated record of a year the same document.
  if (!named && reading?.kind === 'numbered') {
    const { prefix, digits, number } = reading;
    candidates.push({ prefix, digits, number });
  }

  // A title is prose *about* a document, so it names one only where nothing has
  // named it yet, and where it does not it registers no alias either - an alias
  // is the same mistake one step removed, landing on a document that is real.
  // A number disqualifies it, because a different number in a title is about a
  // different document; so does being a region, because a row's id column
  // exists to hold an identifier while its title cell is prose about the rest
  // of the corpus. `| OI-V-05 | ADR-040's enforcement point has no browser
  // test |` became ADR-040, collided with the real one and left the issue with
  // no node at all: 27 of 232 rows of one register, nine inventing a `STAGE-1`
  // nobody had written. A *file* keeps the looser reading deliberately - there
  // the two cases are one shape, `slug:` holds a URL segment rather than an id,
  // and `slug: sharding` under `# ADR-0007` has to stay ADR-0007. See the fifth
  // asymmetry in ADR-0004 for what that costs and why it is not guessed at.
  //
  // Considered last, it names the document only where nothing before it gave
  // a number: only the first candidate is read. A title that does name it
  // supplies the number, and the spellings of that number registered below
  // include the title's own.
  //
  // A template's file is named by its path whatever its title opens with: the
  // template writes the title too, and Spec Kit's `# Phase 0 Research` in every
  // feature's `research.md` was PHASE-0, the first of them the only one the
  // graph kept (ADR-0030, amended 2026-11-12). A dated name is the record's
  // whole name, and `# Node 22 is the floor` above it was NODE-22. A number,
  // read or taken back by the escape, is the name's.
  // The escape again: a file that declares its slug its `id` is not renamed
  // by the title whose foreign number it took back. A known family's number is
  // the document's, whatever it declares: `docs/adr/use-postgres.md` under
  // `# ADR-0007: Use Postgres` stays ADR-0007 (ADR-0004).
  const titled = reading !== null && !templateNamed && !named && (reading.kind === 'slug' || reading.kind === 'other') ? numberOfTitle(input.heading) : null;
  if (titled !== null) {
    candidates.push(titled);
  }

  const numbered = candidates[0];
  // A bare number is its directory's family's.
  const family = numbered?.prefix?.toUpperCase() ?? directoryFamily;
  const number = numbered?.number ?? null;

  let id: string;
  if (numbered !== undefined && family !== null) {
    // Written as the number was written where it was found, which is the local
    // zero-padding convention: an id read from the H1 of `sharding.md` still
    // renders as ADR-0007, not ADR-7, and one declared as `S3-0012` stays that.
    id = `${family}-${numbered.digits}`;
  } else if (declaredId) {
    id = declaredId.trim();
  } else if (number !== null) {
    // Numbered but with no family to prefix - a Rust RFC in `text/0001-foo.md`,
    // say. The file stem is a far better identity than a bare "1": it is what
    // people actually type, and it stays unique across the repository.
    //
    // A file's stem is never empty - `.md` is its own - so this fallback, and
    // with it the difference between this branch and the next, is reached only
    // by a caller identifying an empty path.
    id = stem.length > 0 ? stem : String(number);
  } else if (templateNamed) {
    // Every feature of the layout has one, so the name is no name: two were one
    // id, and the later left the graph. At the root the path is the name.
    id = stripExtension(input.path);
  } else {
    id = stem.length > 0 ? stem : input.path;
  }

  // A family's number names one decision across the repository, and a
  // template's path is already where it is.
  const directory = dirnamePosix(input.path);
  if (input.directoryScoped === true && !(numbered !== undefined && family !== null) && !templateNamed && directory !== '') {
    // The id it had is the declared one or the file's stem, both aliases below.
    id = `${directory}/${id}`;
  }

  add(id);
  if (ownsFile) {
    add(stem);
    add(input.path);
    add(stripExtension(input.path));
  }
  add(declaredId);
  for (const alias of input.declaredAliases) add(alias);

  if (numbered !== undefined) {
    const spellings = numberSpellings(numbered.number, numbered.digits);
    if (family !== null) {
      // Every spelling a human might type. `normaliseRef` folds separators, so
      // `adr-7`, `adr 7` and `adr7` collapse to one key; the padding variants do
      // not, and each needs registering.
      for (const digits of spellings) add(`${family}-${digits}`);
    } else {
      // With no family there is only one number space in the repository, so a
      // bare `0001` is unambiguous and worth resolving.
      for (const digits of spellings) add(digits);
    }
  }

  // A foreign number read from a whole-slug name is what made OAUTH a family
  // and the prose "OAuth1" a broken reference. It is reported where the
  // escape would take it back and has not, and where the graph used it,
  // which is wherever the file declares no number: the name's number, from
  // its stem or its title, is then the first candidate. A number the file
  // declares is meant, unless it is a `slug:` that only repeats a stem the
  // number was read from: `slug: pep-0008` in `pep-0008.md`, a URL segment,
  // gives the number the name gave, and the rule speaks as it would without
  // it. An `id` that repeats the name is the escape, and a family's key
  // states a number. Where the number is the title's, a `slug: phase-1`
  // that repeats the stem gives the graph PHASE-1, which the name never had.
  const repeatsName = input.declaresSlug === true && declaredId === stem && slug?.from === 'stem';
  const slugNumber: SlugNumber | null = slug !== null && !slug.escaped && (declared === null || repeatsName) ? { name: slug.name, from: slug.from } : null;
  const unrealDate = reading?.kind === 'dated' && !reading.real ? { name: stem, date: reading.date } : null;

  return { id, family, number, aliases: [...aliases], slugNumber, unrealDate };
}

/**
 * Folds a reference to its lookup key.
 *
 * Case, separators and surrounding punctuation carry no meaning in a citation,
 * so `ADR-0007`, `adr 0007` and `Adr_0007` all become `adr0007`.
 */
export function normaliseRef(value: string): string {
  // The separators go last and take every space with them, so nothing is left
  // to trim. `+` only saves work: each separator is removed either way.
  return value
    .trim()
    .toLowerCase()
    .replace(/^[#<([]+|[)\]>.,;:]+$/g, '')
    .replace(/[\s._-]+/g, '');
}

/** Splits a `target#anchor` reference. */
export function splitAnchor(target: string): { target: string; anchor: string | null } {
  const hash = target.indexOf('#');
  if (hash === -1) return { target, anchor: null };
  // A leading `#` leaves the target empty: an anchor in the citing document.
  return { target: target.slice(0, hash), anchor: target.slice(hash + 1) };
}

/** Parses `ADR-0007` into its family and number, or returns `null`. */
export function parsePrefixedRef(value: string): { family: string; number: number } | null {
  const parsed = parseNumberedId(value.trim().replace(/^[#([]+/, ''));
  return parsed === null ? null : { family: parsed.prefix.toUpperCase(), number: parsed.number };
}

/**
 * Whether a family can have this name, spaces around it aside.
 *
 * Asked of the reader of identifiers itself, with a number put after the
 * name, so the two cannot drift apart: a name is a family's when an
 * identifier written with it is read as that family. `--family` and
 * `families` take a name on trust and compare it to what that reader finds,
 * so one it can never find - an empty one, `ADR,RFC`, `ADR-0001` - matched
 * nothing, and as the only name on an allowlist it turned every citation
 * into prose and the check off with it (ADR-0010).
 */
export function isFamilyName(value: string): boolean {
  const name = value.trim();
  return parsePrefixedRef(`${name}-0`)?.family === name.toUpperCase();
}

/** Parses a bare `7` or `#0007`, or returns `null`. */
export function parseBareRef(value: string): number | null {
  const match = BARE_NUMBER.exec(value.trim());
  return match ? Number.parseInt(match[1] as string, 10) : null;
}

/** True when a reference target names a location rather than an identifier. */
export function looksLikePath(target: string): boolean {
  return target.includes('/') || DOCUMENT_EXTENSION.test(target);
}

const DOCUMENT_EXTENSION = /\.(md|markdown|mdx|txt|rst|adoc|asciidoc)$/i;

/**
 * True when a target's name ends in a document's extension.
 *
 * Asked of a file the disk has and the corpus does not: `LICENSE`, `Makefile`
 * and `docs/Dockerfile` are files, and no include pattern of documents can
 * reach one, so a link to one is no reference at all.
 */
export function hasDocumentExtension(target: string): boolean {
  return DOCUMENT_EXTENSION.test(target);
}

/**
 * True when a path-like target could name a specification.
 *
 * A specification linking to `../../src/rules.ts` is citing source code, which
 * is a different tool's job. Treating it as a dangling specification reference
 * would report an error on one of the most ordinary things a design document
 * does, so targets carrying a non-document extension are not references at all.
 *
 * A dotfile is such a target too - `../.nvmrc` names a file whose extension is
 * its whole name - and so is a file whose extension is long: `arch.excalidraw`
 * is a drawing, not an identifier with a dot in it (ADR-0006).
 */
export function isDocumentTarget(target: string): boolean {
  const withoutAnchor = splitAnchor(target).target;
  const base = withoutAnchor.slice(withoutAnchor.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  // No extension: a directory, or an extensionless spec such as `rfcs/0007`.
  // Said outright rather than left to the test below, which would refuse the
  // last character `slice(-1)` handed it and answer the same.
  if (dot === -1) return true;
  const extension = base.slice(dot);
  // Only a file extension disqualifies a target, and one starts with a letter.
  // An identifier like `v1.2` or `ADR-0007.1` keeps its dot and is still
  // resolved as an id. The extension starts at the last dot and holds no
  // other, so the leading anchor decides nothing; it says the dot is where the
  // extension begins.
  if (!/^\.[A-Za-z][A-Za-z0-9]*$/.test(extension)) return true;
  return DOCUMENT_EXTENSION.test(base);
}

/** True when a reference target points outside the repository. */
export function isExternal(target: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target);
}

/* -------------------------------------------------------------------------- */
/* Internals                                                                  */
/* -------------------------------------------------------------------------- */

/** A file's own name, less its extension: `docs/adr/README.md` -> `README`. */
function ownName(posixPath: string): string {
  const base = posixPath.slice(posixPath.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/** The name of the directory holding a file, or nothing at the root: `specs/001/checklists/ux.md` -> `checklists`. */
function parentName(posixPath: string): string {
  return basenamePosix(dirnamePosix(posixPath));
}

function fileStem(posixPath: string): string {
  const stem = ownName(posixPath);
  // `docs/adr/0007-sharding/README.md` is identified by its directory - but a
  // README at the repository root has no directory to be named after, and must
  // keep its own name. A repository-relative path never starts with `/`, so
  // `slash > 0` and `slash >= 0` agree on every path this is given.
  const slash = posixPath.lastIndexOf('/');
  if (slash > 0 && /^(readme|index)$/i.test(stem)) {
    const parent = posixPath.slice(0, slash);
    return parent.slice(parent.lastIndexOf('/') + 1);
  }
  return stem;
}

function stripExtension(posixPath: string): string {
  const dot = posixPath.lastIndexOf('.');
  const slash = posixPath.lastIndexOf('/');
  return dot > slash ? posixPath.slice(0, dot) : posixPath;
}

/**
 * `# ADR-0007: Sharding the write path` -> `ADR-0007`. A heading whose whole
 * text is a slug is a name, never a number: `## oauth2-login` is no OAUTH-2,
 * and `# adr-0007` over `sharding.md` no ADR-0007. The regions of a file are
 * read by this too (`sections.ts`), so the two readings are one.
 */
export function headingId(heading: string | null): string | null {
  // `exec` would read null as the word "null"; an empty heading holds nothing.
  if (!heading) return null;
  if (isSlug(heading.trim())) return null;
  const match = /^\s*([A-Za-z]{1,15}[\s._-]?\d{1,6})\b/.exec(heading);
  return match ? match[1]! : null;
}

/** A declaration's number: a prefix and a number, or a bare number. */
function declaredNumber(declared: string): NumberRead | null {
  const prefixed = parseNumberedId(declared);
  if (prefixed !== null) return prefixed;
  const bare = BARE_NUMBER.exec(declared);
  if (bare === null) return null;
  const digits = bare[1]!;
  return { prefix: null, digits, number: Number.parseInt(digits, 10) };
}

/**
 * Zero-padded spellings a citation might reasonably use: the number as it was
 * written, unpadded, and padded to three and to four digits.
 */
function numberSpellings(number: number, written: string): string[] {
  const unpadded = String(number);
  return [...new Set([written, unpadded, unpadded.padStart(3, '0'), unpadded.padStart(4, '0')])];
}

/**
 * True when two folded spellings are one edit apart.
 *
 * One edit, not two, and a transposition counts as one: `supercedesby` for
 * `supercededby` is a slip of the finger, `categories` for `dependencies` is a
 * different word. Written out rather than as a distance matrix because the
 * answer is a yes or a no and the bound is one - the general algorithm would be
 * more code, not less.
 */
export function withinOneEdit(a: string, b: string): boolean {
  // The loop bounds are not boundaries: one step past the end of equal-length
  // strings compares undefined with undefined and continues, and one past the
  // end of the shorter compares nothing with the last character of the longer
  // and finds the two empty remainders equal - both the answer the loop's exit
  // gives. Nor does `<` against `<=` below matter: equal lengths never get there.
  if (a === b) return false;
  if (a.length === b.length) {
    let first = -1;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] === b[i]) continue;
      if (first === -1) {
        first = i;
        continue;
      }
      // A second difference is allowed only if the two are a swapped pair, and
      // only if there is no third.
      return first === i - 1 && a[first] === b[i] && a[i] === b[first] && a.slice(i + 1) === b.slice(i + 1);
    }
    return true;
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (long.length - short.length !== 1) return false;
  for (let i = 0; i < short.length; i += 1) {
    if (short[i] === long[i]) continue;
    return short.slice(i) === long.slice(i + 1);
  }
  return true;
}
