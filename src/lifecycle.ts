/**
 * Status vocabulary normalisation.
 *
 * Every specification ecosystem invented its own status words, and no two agree.
 * MADR says `accepted`; Kubernetes KEPs say `implementable`; Rust RFCs say
 * `merged`; a hundred internal wikis say `Live`, `Signed off`, or `DONE ✅`.
 *
 * spec-graph refuses to care. What it needs from a status is one bit - *can this
 * document still absorb an obligation?* - and that bit is recoverable from all
 * of those vocabularies at once. The tables below are the only place in the
 * codebase that knows any ecosystem-specific word, which is what keeps the
 * engine domain-agnostic: supporting a new convention is a table entry, never a
 * rule change.
 */

import { isDocumentTarget, isExternal } from './identity.js';
import type { Phase, Receptivity } from './types.js';

/**
 * Recognised status words, most terminal first.
 *
 * Order matters. A status of "accepted, superseded by ADR-0009" is retired, not
 * active: retirement is terminal, so a retirement word anywhere in the string
 * wins over anything else in it.
 *
 * A hyphenated term is found anywhere in the status, so a row needs no term
 * another in it already finds: `replaced` reads "replaced by", `review` reads
 * "in review" and "under review", and `in-progress` reads "work in progress".
 */
const VOCABULARY: readonly (readonly [Phase, readonly string[]])[] = [
  [
    'retired',
    [
      'superseded',
      // Misspelled in the wild often enough that omitting it would silently
      // mis-classify real documents as active.
      'superceded',
      'supersedes-by',
      'replaced',
      'deprecated',
      'obsolete',
      'obsoleted',
      'retired',
      'rejected',
      'declined',
      'withdrawn',
      'abandoned',
      'cancelled',
      'canceled',
      'dropped',
      'revoked',
      'reverted',
      'moved',
      'historical',
      'defunct',
      'inactive',
      'dead',
      'void',
      'closed',
      'postponed',
      'deferred',
      'not-planned',
      'wontfix',
    ],
  ],
  [
    // A finished round of work kept as it was left: spec-brief archives a brief
    // by writing this word and moving the file. Every spec-* tool reads it as a
    // record rather than as a retired decision - depending on one is normal,
    // its unticked boxes were never going to be ticked, and its links still
    // have to go somewhere (ADR-0011). After retirement, so a brief written
    // `archived, superseded by B-0007` is still retired.
    'record',
    ['archived', 'archive'],
  ],
  [
    'frozen',
    ['final', 'finalised', 'finalized', 'frozen', 'locked', 'ratified', 'immutable', 'sealed', 'standard', 'published'],
  ],
  // Ahead of `active`, whose `accepted` it contains: read after it, as the
  // rest of the draft row is, `provisionally accepted` would be active. So
  // would `to be decided` and `not yet resolved`, the question still open.
  [
    'draft',
    [
      'provisionally-accepted',
      'to-be-decided',
      'not-decided',
      'not-yet-decided',
      'to-be-settled',
      'not-settled',
      'not-yet-settled',
      'to-be-resolved',
      'not-resolved',
      'not-yet-resolved',
    ],
  ],
  [
    'active',
    [
      'accepted',
      'active',
      'approved',
      'adopted',
      'agreed',
      'implementable',
      'implemented',
      'implementing',
      'current',
      'effective',
      'in-effect',
      'enforced',
      'stable',
      'merged',
      'released',
      'shipped',
      'live',
      'done',
      'complete',
      'completed',
      'signed-off',
      'committed',
      // What a register writes when its question is answered; spec-brief
      // settles an awaited row on whatever word `registers.settled` names.
      'decided',
      'settled',
      'resolved',
    ],
  ],
  [
    'draft',
    [
      'draft',
      'drafting',
      'proposed',
      'proposal',
      'provisional',
      'prospective',
      'wip',
      'in-progress',
      // Read as `in-progress` and `review` inside them too, but a register row's
      // phase is the term its status opens with, and these open with none other.
      'work-in-progress',
      'in-review',
      'under-review',
      'review',
      'reviewing',
      'discussion',
      'discussing',
      'pending',
      'idea',
      'exploratory',
      'candidate',
      'open',
      'undecided',
      'unresolved',
      'new',
      'unreviewed',
      'rfc',
      'experimental',
      'alpha',
      'beta',
      'incubating',
    ],
  ],
];

/** Path segments that retire every document beneath them. */
const RETIRING_DIRECTORIES: ReadonlySet<string> = new Set([
  'archive',
  'archived',
  'attic',
  'deprecated',
  'graveyard',
  'historical',
  'obsolete',
  'rejected',
  'retired',
  'superseded',
  'superceded',
  'withdrawn',
]);

/**
 * A directory that holds a layout's records, written after the directory it
 * sits in.
 * OpenSpec moves each change it has applied - the proposal, the tasks and
 * its specs' deltas - to `openspec/changes/archive/<date>-<change>/`: what is
 * there is what was done, as an archived brief is, and no decision retired.
 * Read before the retiring directories, whose `archive` it is too (ADR-0031).
 */
const RECORD_DIRECTORIES: ReadonlySet<string> = new Set(['changes/archive']);

/**
 * Words that turn the status word after them into none: `Not Accepted` and
 * `not implemented` read as active, from the very word they deny. A word
 * after one, or after one and `yet`, is not read; the phrases a row above
 * spells with one, `not-planned` and `not-yet-decided`, still are.
 */
const NEGATIONS: ReadonlySet<string> = new Set(['not']);

/**
 * A status a template offers as a choice: MADR writes
 * `{proposed | rejected | accepted | deprecated | … | superseded by ADR-0123}`
 * in its template, and read as a status it was retired, superseded by an
 * ADR-0123 nobody wrote. A brace opens it and a bar is inside, closed or not:
 * MADR 4.0's own template never closes the brace.
 */
const TEMPLATE_CHOICE = /^[\s*_`"']*\{[^}\n]*\|/;

/**
 * A file named a template is one: `adr-template.md`, `0000-template.md`,
 * `template.md`. Its status is the template's placeholder, and is not read.
 * The word whole, so `templates` and `templating` are not one.
 */
const TEMPLATE_FILE = /(?:^|[^\p{L}\p{N}])template(?:[^\p{L}\p{N}]|$)/iu;

/** Front-matter keys that may carry a status, in order of preference. */
export const STATUS_KEYS: readonly string[] = ['status', 'state', 'stage', 'lifecycle', 'phase', 'adr-status'];

/** Heading names whose body declares the document status. */
const STATUS_HEADINGS: ReadonlySet<string> = new Set(['status', 'state', 'stage', 'lifecycle', 'current status']);

/**
 * Reduces a status string to lookup form.
 *
 * Strips Markdown emphasis, badge syntax, emoji and dates, so `**Accepted**`,
 * `` `accepted` ``, `Accepted ✅` and `Accepted (2026-03-01)` all land on the
 * same token.
 */
export function normaliseStatus(raw: string): string {
  // An underscore between two letters joins two words - `not_planned`,
  // `in_progress` - where one at either end of a word is emphasis. Stripped
  // with the emphasis, it ran the two words into one that is neither.
  // Struck text is what the status was: `~~Proposed~~ Accepted` is accepted.
  return withoutStruck(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/(?<=[\p{L}\p{N}])_(?=[\p{L}\p{N}])/gu, ' ')
    .replace(/[`*_~"'#]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\p{Extended_Pictographic}/gu, ' ')
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Maps a raw status string onto a lifecycle phase.
 *
 * Returns `unknown` rather than guessing when nothing matches: a document with
 * an unrecognised status is not evidence of anything, and inventing a phase for
 * it would produce exactly the confident-but-wrong findings this tool exists to
 * eliminate.
 */
export function phaseOf(raw: string | null | undefined): Phase {
  return readingOf(raw)?.[0] ?? 'unknown';
}

/**
 * The phase of a register row's status: the term of the table its status
 * cell opens with, and nothing after it (ADR-0027, amended 2026-12-12).
 *
 * A row's status is the word its cell opens with; what follows is its note,
 * which cites what the row changed and the commit that changed it. Read
 * whole, a `done:` row citing `release-blockers-fail-closed` was retired
 * by the `closed` of the slug it cites, and `done (commit "Closed the gap")`
 * by its commit's message, since the table tries retirement first. The
 * opening term is read through emphasis, emoji, dates and struck text, as
 * every status is, and as words: `in progress` opens with `in-progress`.
 * A row that opens with no term, `Partially accepted`, reads as none.
 */
export function rowPhaseOf(raw: string | null | undefined): Phase {
  return openingOf(raw)?.[0] ?? 'unknown';
}

/**
 * The words that set a document aside rather than end it: its work is
 * paused, not dropped (ADR-0003, amended 2026-12-06). A document that says
 * one is retired, and takes no new work, but its open items are not
 * orphaned. Only these two: `on hold` and `paused` are no status word here,
 * and a document that says one is read as saying none. The set takes
 * `undefined`, what a status no word of the table reads is read by, and
 * holds none.
 */
const SET_ASIDE: ReadonlySet<string | undefined> = new Set(['postponed', 'deferred']);

/**
 * Whether a status sets its document aside: the word it is read by is one of
 * `SET_ASIDE`. `Deferred, superseded by ADR-0009` is not: `superseded` comes
 * earlier in the table, and reads it.
 */
export function isSetAside(raw: string | null | undefined): boolean {
  return SET_ASIDE.has(readingOf(raw)?.[1]);
}

/**
 * The phase and the term of the table a status opens with, whole words of
 * it. No term opens one of another phase (`tests/lifecycle-vocabulary.test.ts`
 * holds it), so the first found gives the phase.
 */
function openingOf(raw: string | null | undefined): readonly [Phase, string] | null {
  if (raw === null || raw === undefined || isTemplateChoice(raw)) return null;
  const opening = `${normaliseStatus(raw).replace(/ /g, '-')}-`;
  for (const [phase, terms] of VOCABULARY) {
    for (const term of terms) if (opening.startsWith(`${term}-`)) return [phase, term];
  }
  return null;
}

/** The phase a status is read as, and the word of the table it is read by. */
function readingOf(raw: string | null | undefined): readonly [Phase, string] | null {
  if (raw === null || raw === undefined) return null;
  if (isTemplateChoice(raw)) return null;
  const text = normaliseStatus(raw);
  const tokens = text.split(' ');
  // A read before the first token is undefined, and the `''` that stands in
  // for it is there for the type: it is no negation, and nor is the text a
  // mutant puts in its place, so that mutant is equivalent.
  const denied = (at: number): boolean =>
    NEGATIONS.has(tokens[at - 1] ?? '') || (tokens[at - 1] === 'yet' && NEGATIONS.has(tokens[at - 2] ?? ''));
  const words = new Set(tokens.filter((_, at) => !denied(at)));
  const hyphenated = text.replace(/ /g, '-');

  for (const [phase, terms] of VOCABULARY) {
    for (const term of terms) {
      if (term.includes('-')) {
        if (hyphenated.includes(term)) return [phase, term];
      } else if (words.has(term)) {
        return [phase, term];
      }
    }
  }
  return null;
}

/**
 * Whether a line of a status section opens with a word that retires a
 * document: the history adr-tools writes, `Accepted` and then `Superseded by
 * [2. Second](0002-second.md)` below it, is retired. Only the opening word, so a
 * sentence that mentions an approach rejected elsewhere retires nothing.
 */
export function opensRetired(raw: string): boolean {
  if (isTemplateChoice(raw)) return false;
  const text = normaliseStatus(raw);
  // Retirement is the table's first entry, which is what makes it win in
  // `phaseOf`, so a mutant that takes the first entry is equivalent.
  const terms = VOCABULARY.find(([phase]) => phase === 'retired')![1];
  return terms.some((term) => `${text.replace(/ /g, '-')}-`.startsWith(`${term}-`));
}

/** Whether a status is a template's offer of choices rather than one of them. */
export function isTemplateChoice(raw: string): boolean {
  return TEMPLATE_CHOICE.test(raw);
}

/** Whether a file's name says it is a template, whose status is a placeholder. */
export function isTemplateFile(posixPath: string): boolean {
  // The extension is no word of the name, and a word of it never holds a dot.
  return TEMPLATE_FILE.test(posixPath.slice(posixPath.lastIndexOf('/') + 1).replace(/\.[^.]*$/, ''));
}

/** A status with its struck text taken out. */
function withoutStruck(raw: string): string {
  return raw.replace(/~~[^~\n]*~~/g, ' ');
}

/** Whether a document in this phase can take on a new open obligation. */
export function receptivityOf(phase: Phase): Receptivity {
  switch (phase) {
    case 'draft':
    case 'active':
      return 'receptive';
    case 'frozen':
    case 'retired':
    // A record was never asking for an obligation, so it cannot take one on.
    // Sealed for the same reason a retired document is, by a different route.
    case 'record':
      return 'sealed';
    case 'unknown':
      return 'unknown';
  }
}

/** True when the phase means the document no longer binds anybody. */
export function isRetired(phase: Phase): boolean {
  return phase === 'retired';
}

/** True when the heading names a section that declares the document status. */
export function isStatusHeading(text: string): boolean {
  return STATUS_HEADINGS.has(text.toLowerCase().replace(/[:*_`]/g, '').trim());
}

/**
 * Infers retirement from where a file lives.
 *
 * Moving an ADR into `docs/adr/archive/` is the most common way a team retires a
 * decision without touching its front matter, and a graph that misses it will
 * happily let obligations be delegated into the archive.
 */
export function phaseFromPath(posixPath: string): Phase {
  const segments = posixPath.toLowerCase().split('/');
  // The file name itself is not a directory; a document called `archive`, with
  // or without an extension, is not retired.
  for (let i = 1; i < segments.length - 1; i += 1) {
    if (RECORD_DIRECTORIES.has(`${segments[i - 1]!}/${segments[i]!}`)) return 'record';
  }
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (RETIRING_DIRECTORIES.has(segments[i] as string)) return 'retired';
  }
  return 'unknown';
}

/**
 * Pulls a supersession target out of a status string.
 *
 * `Superseded by ADR-0009` is the single most common way a supersession is ever
 * recorded, and it is written in the status field rather than as a link. Reading
 * it here means the relation reaches the graph even in repositories that never
 * adopted an explicit field for it.
 *
 * A link in the tail is one target, read before the rest is split: its
 * destination where that names a document, and its label where it does not.
 * The rest is split on a list's punctuation and on a standalone `and`, so
 * `2026-12-01-cache-and-queue` stays one name; split at `-and-`, it named
 * nothing, and the supersession was neither an edge nor a finding
 * (docs/records/2026-12-13-a-slug-name-is-no-number.md).
 */
export function supersessionTargetsIn(raw: string): string[] {
  const out: string[] = [];
  // A template's choices name no successor, and struck text names none any more.
  if (isTemplateChoice(raw)) return out;
  // The tail runs to the end of the line, not of the string: a status that
  // wraps onto a second line still names its successor on the first.
  const pattern = /(?:super[sc]eded|replaced|obsoleted)\s*(?:by|with|through)?\s*[:\-–—]?\s*(.+)/i;
  const match = pattern.exec(withoutEmphasis(withoutStruck(raw)));
  if (!match) return out;
  const tail = match[1]!;
  let last = 0;
  for (const link of tail.matchAll(LINK)) {
    out.push(...targetsIn(tail.slice(last, link.index)));
    // A title after the destination is the link's, not the target's.
    const destination = link[2]!.trim().split(/\s/)[0]!;
    out.push(...cleaned(destination.length > 0 && isDocumentTarget(destination) && !isExternal(destination) ? destination : unwrapped(link[1]!)));
    last = link.index + link[0].length;
  }
  out.push(...targetsIn(tail.slice(last)));
  return out;
}

/** A Markdown link: its label, then its destination and any title after it. */
const LINK = /\[([^\]]*)\]\(([^)]*)\)/g;

/**
 * Each target a run of a tail names. A list punctuated full-width,
 * `ADR-0003，ADR-0004`, is split as one punctuated in ASCII. Left whole it
 * named no document, and each successor was reported as one the status never
 * acknowledged.
 */
function targetsIn(text: string): string[] {
  // A bracket or a quote stands between words as a space does. `unwrapped`
  // reads a token's ends as it reads a space, so the space is left for
  // `cleaned` to take off.
  return text.split(/[,;、，；]|\sand\s/).flatMap((token) => cleaned(unwrapped(token.replace(/[()<>"'（）]/g, ' '))));
}

/** A target with the space around it taken off, or none where nothing or a sentence is left. */
function cleaned(token: string): string[] {
  const target = token.trim();
  return target.length > 0 && target.length < 200 ? [target] : [];
}

/**
 * A status without the emphasis that wraps its words: `` ` `` and `*`
 * anywhere, and `_` only where it opens or closes a word. A name or a path
 * that holds a `_` keeps it, and a link is left whole, its destination
 * with it.
 */
function withoutEmphasis(text: string): string {
  const plain = text.replace(/[`*]/g, '');
  // mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: the one caller only searches the result for a supersession keyword and reads what follows it, and no keyword starts in the marker, which ends in a mark, so the match and its tail are the same with it in front.
  let out = '';
  let last = 0;
  for (const link of plain.matchAll(LINK)) {
    out += unwrapped(plain.slice(last, link.index)) + link[0];
    last = link.index + link[0].length;
  }
  return out + unwrapped(plain.slice(last));
}

/**
 * Text with the `_` that open or close its words taken off: `_ADR-0009_` -> `ADR-0009`.
 *
 * A closing run is tried from its first `_` alone. Tried from each, every
 * `_` of a run that no space ends scanned the rest of it, and a status of
 * 80,000 took 20 seconds, a supersession or not.
 */
function unwrapped(text: string): string {
  return text.replace(/(^|\s)_+|(?<!_)_+(?=\s|$)/g, '$1');
}
