/**
 * Item state resolution.
 *
 * The premise of this module is that `- [ ]` and `- [x]` are the *least*
 * reliable statement a document makes about an obligation. Real specifications
 * record outcomes in prose, on a continuation line, days after the checkbox was
 * written and nobody went back to tick it:
 *
 * ```md
 * - [ ] Should the write path shard before the migration?
 *       **Resolved (2026-03):** no - one node holds three years of growth.
 * ```
 *
 * A grep for `- [ ]` calls that an open question and re-opens a settled debate.
 * A grep for `- [x]` misses it entirely. spec-graph reads both signals, lets the
 * more specific one win, and *reports the disagreement* rather than hiding it,
 * because a checkbox that contradicts its own body is itself a defect worth
 * knowing about.
 */

import type { Directive } from './directives.js';
import { attr } from './directives.js';
import type { ListItem } from './markdown.js';
import { refOf, type LineIndex } from './source.js';
import { OPENNESS_OF, type Disposition, type Openness, type SourceRef, type StateSignal } from './types.js';

/** Which signal wins when two disagree. Higher is more specific. */
const SIGNAL_PRIORITY: Readonly<Record<StateSignal['source'], number>> = {
  directive: 6,
  // A claim's label is how far its author says it holds, and the
  // configuration says what each label means for work (ADR-0024): more
  // specific than any word in its prose, and overridden only by a directive.
  label: 5,
  marker: 4,
  strikethrough: 3,
  checkbox: 2,
  section: 1,
  default: 0,
};

/**
 * Checkbox characters.
 *
 * `[ ]` and `[x]` are universal; the rest come from conventions that several
 * ecosystems share (`[~]` partial, `[-]` dropped, `[?]` question, `[/]` in
 * progress). Reading them costs nothing and refusing to would throw away the
 * one place a document states its nuance unambiguously.
 */
const CHECKBOX_STATE: Readonly<Record<string, Disposition>> = {
  ' ': 'unresolved',
  x: 'satisfied',
  X: 'satisfied',
  '+': 'satisfied',
  '~': 'narrowed',
  '/': 'narrowed',
  '-': 'rejected',
  '?': 'unresolved',
  '!': 'unresolved',
  '*': 'unresolved',
};

/**
 * Prose markers, by the state they announce.
 *
 * Matched only in the qualified forms real documents use - `**Resolved:**`,
 * `RESOLVED -`, `**Moot**` - never as bare words, so ordinary prose such as
 * "we resolved to keep the queue" does not close an item.
 */
const MARKERS: Readonly<Record<Disposition, readonly string[]>> = {
  satisfied: [
    'resolved',
    'answered',
    'decided',
    'settled',
    'done',
    'complete',
    'completed',
    'closed',
    'fixed',
    'shipped',
    'addressed',
    'implemented',
    'solved',
    'confirmed',
  ],
  narrowed: [
    'partially resolved',
    'partially answered',
    'partially done',
    'partly resolved',
    'narrowed',
    'narrowed to',
    'scoped down',
    'reduced scope',
    'reduced to',
    'partial',
    'in progress',
    'remaining',
    'split',
  ],
  delegated: [
    'delegated',
    'delegated to',
    'moved to',
    'tracked in',
    'tracked by',
    'handed off',
    'handed off to',
    'handed to',
    'deferred to',
    'follow up in',
    'follow-up in',
    'followup in',
    'continued in',
    'owned by',
  ],
  'accepted-debt': [
    'accepted debt',
    'accepted as debt',
    'accepted risk',
    'known limitation',
    'known issue',
    'known gap',
    'technical debt',
    'tech debt',
    'wontfix',
    "won't fix",
    'will not fix',
    'by design',
    'tolerated',
    'living with it',
  ],
  rejected: [
    'rejected',
    'declined',
    'dropped',
    'not doing',
    'will not do',
    'abandoned',
    'cancelled',
    'canceled',
    'withdrawn',
  ],
  obviated: [
    'no longer applicable',
    'no longer relevant',
    'no longer needed',
    'overtaken by events',
    'premise invalid',
    'obviated',
    'obsolete',
    'not applicable',
    'moot',
    'void',
    'n/a',
    'obe',
  ],
  unresolved: ['unresolved', 'still open', 'open question', 'tbd', 'undecided', 'reopened'],
};

/**
 * Words accepted in a `state=` attribute, including friendly synonyms.
 *
 * A map, because the word comes from a document and an object answers to more
 * names than it was given: `state="constructor"` was a state, of no
 * disposition, and the run that met it ended there.
 */
const STATE_ALIASES: ReadonlyMap<string, Disposition> = new Map<string, Disposition>([
  ['open', 'unresolved'],
  ['unresolved', 'unresolved'],
  ['todo', 'unresolved'],
  ['narrowed', 'narrowed'],
  ['partial', 'narrowed'],
  ['delegated', 'delegated'],
  ['satisfied', 'satisfied'],
  ['resolved', 'satisfied'],
  ['done', 'satisfied'],
  ['closed', 'satisfied'],
  ['accepted-debt', 'accepted-debt'],
  ['debt', 'accepted-debt'],
  ['wontfix', 'accepted-debt'],
  ['rejected', 'rejected'],
  ['declined', 'rejected'],
  ['obviated', 'obviated'],
  ['moot', 'obviated'],
]);

const PHRASE = phrasePattern();
const MARKER_LOOKUP = markerLookup();

export interface StateInput {
  readonly file: string;
  readonly index: LineIndex;
  readonly item: ListItem;
  /** Heading path the item sits under. */
  readonly section: readonly string[];
  /** A `@spec-item` directive attached to the item, when there is one. */
  readonly directive: Directive | null;
  /** True when the item sits under a heading that declares obligations. */
  readonly inObligationSection: boolean;
  /** The claim's label, with what it means and where it is written, where the item is a claim. */
  readonly label?: { readonly text: string; readonly disposition: Disposition; readonly start: number; readonly end: number } | null | undefined;
}

export interface ResolvedState {
  readonly disposition: Disposition;
  readonly openness: Openness;
  readonly evidence: StateSignal;
  /** Signals that disagree with `evidence` about how open the item is. */
  readonly conflicts: readonly StateSignal[];
}

/** Collects every state signal on an item and decides between them. */
export function resolveItemState(input: StateInput): ResolvedState {
  const { file, index, item } = input;
  const signals: StateSignal[] = [];

  const at = (start: number, end: number): SourceRef => refOf(file, index, start, end);

  if (input.directive) {
    const declared = attr(input.directive, 'state');
    if (declared) {
      const mapped = STATE_ALIASES.get(declared.value.toLowerCase());
      if (mapped) {
        signals.push({
          source: 'directive',
          disposition: mapped,
          raw: declared.value,
          at: at(declared.start, declared.end),
        });
      }
    }
  }

  if (input.label) {
    signals.push({
      source: 'label',
      disposition: input.label.disposition,
      raw: input.label.text,
      at: at(input.label.start, input.label.end),
    });
  }

  // Markers are searched in the masked body: a fenced example nested under an
  // item must never be able to close it.
  for (const found of findMarkers(item.maskedBody)) {
    signals.push({
      source: 'marker',
      disposition: found.disposition,
      raw: found.raw,
      at: at(item.textStart + found.start, item.textStart + found.end),
    });
  }

  const struck = strikethroughOf(item.firstLine);
  if (struck) {
    signals.push({
      source: 'strikethrough',
      disposition: 'satisfied',
      raw: struck,
      at: at(item.textStart, item.textStart + item.firstLine.length),
    });
  }

  // The scanner reads a checkbox only from the ten characters above, and gives
  // it a start exactly when it gives it a character: these guards narrow types
  // and decide nothing, so their mutants are equivalent.
  if (item.checkbox !== null && item.checkboxStart !== null) {
    const mapped = CHECKBOX_STATE[item.checkbox];
    if (mapped) {
      signals.push({
        source: 'checkbox',
        disposition: mapped,
        raw: `[${item.checkbox}]`,
        at: at(item.checkboxStart, item.checkboxStart + 3),
      });
    }
  }

  if (input.inObligationSection) {
    signals.push({
      source: 'section',
      disposition: 'unresolved',
      // An item in an obligation section is under a heading, so the fallback
      // narrows the type and is never read.
      raw: input.section[input.section.length - 1] ?? '',
      at: at(item.start, item.end),
    });
  }

  if (signals.length === 0) {
    const fallback: StateSignal = {
      source: 'default',
      disposition: 'unresolved',
      raw: '',
      at: at(item.start, item.end),
    };
    return { disposition: 'unresolved', openness: 'open', evidence: fallback, conflicts: [] };
  }

  // The most specific signal wins; ties go to the one written last, which is
  // the one a reader of the document sees as the final word.
  //
  // Signals are pushed most specific first and markers in document order, so
  // the winner only changes on a tie, where array order and document order
  // agree. Mutants of the comparisons are equivalent for that reason; they are
  // written out so that neither fact about the pushes above is load-bearing.
  let winner = signals[0] as StateSignal;
  for (const signal of signals) {
    const better = SIGNAL_PRIORITY[signal.source] - SIGNAL_PRIORITY[winner.source];
    if (better > 0 || (better === 0 && signal.at.span.start.offset > winner.at.span.start.offset)) {
      winner = signal;
    }
  }

  const openness = OPENNESS_OF[winner.disposition];
  // Only disagreement about *openness* is a conflict. A body that says
  // "Resolved" under a ticked checkbox agrees with it; one under an empty
  // checkbox does not, and that is worth a human looking at. The winner agrees
  // with itself, so it is never among them.
  const conflicts = signals.filter(
    (signal) => signal.source !== 'section' && OPENNESS_OF[signal.disposition] !== openness,
  );

  return { disposition: winner.disposition, openness, evidence: winner, conflicts };
}

/* -------------------------------------------------------------------------- */
/* Marker matching                                                            */
/* -------------------------------------------------------------------------- */

interface MarkerHit {
  readonly disposition: Disposition;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
}

/**
 * The phrases of the table as one expression, to read one at a given place.
 *
 * This and the three under it are what the walk below reads by. Each starts
 * where it is told and reads a bounded number of characters: none holds a `*`,
 * a `+` or an open `{n,}`. What can be of any length is a loop.
 */
function phrasePattern(): RegExp {
  const phrases = Object.values(MARKERS)
    .flat()
    // Longest first so `complete` does not read the start of `completed`.
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    // Allow the writer to space, hyphenate or underscore a multi-word marker
    // whichever way, and to type its apostrophe straight or curly.
    .map((phrase) => phrase.replace(/\\?[ -]/g, '[ _\\-]').replace(/'/g, "['’]"));
  return new RegExp(phrases.join('|'), 'iy');
}

/**
 * A block-quote mark or a list marker, which a statement may open with. A list
 * marker is one only before a space or a tab: without that the `*` of
 * `*Resolved*` reads as a bullet and the emphasis is lost. `1.` is not here,
 * because its stop starts a statement as any other does.
 */
const QUOTE_OR_LIST = /[>•]|(?:[-*+]|\d{1,9}\))(?=[ \t])/y;
const EMPHASIS = /\*{1,2}|_{1,2}/y;
/** An optional dated parenthetical: `Resolved (2026-03):`. */
const PARENTHETICAL = /[(\[][^)\]\n]{0,60}[)\]]/y;
/** What after a phrase makes a marker of it, a dash only before a blank. */
const QUALIFIER = /[:：.]|[-–—]\s/y;

/** Where a statement can start: at the start of a line, a bracket or a stop. */
const START = /^|[(\[.?!]/gm;
/** The characters `^` stands after. */
const LINE_END = /[\n\r\u2028\u2029]/;
const BLANK = /\s/;

/**
 * Every marker of a body, found in one walk forward.
 *
 * A marker counts only where a statement starts: at the start of the item or
 * of a line, after the end of a sentence, or after an opening bracket, with
 * nothing between but quote and list markers, one emphasis and blanks. The
 * walk either stands there or goes to the next start.
 *
 * Every turn goes on from past what it read, so a character is read a bounded
 * number of times whatever stands around it. The expression this replaces read
 * a run of blanks once for each way of sharing it out, and again from each
 * line end in it, and a masked code block is such a run (ADR-0017). Only the
 * tail of a marker is read again, by the walk that goes on from the marker,
 * and the 60 characters of a parenthetical bound how many tails share a place.
 *
 * Exported for its tests, which hold the whole list: a resolved state shows
 * only the marker that won and those that disagree with it. It is no part of
 * the package's interface.
 */
export function findMarkers(body: string): MarkerHit[] {
  const out: MarkerHit[] = [];
  // Whether a quote mark, a list marker or an emphasis may stand here: not
  // after an emphasis, nor after a blank that is no space, tab or line end.
  let open = true;
  let emphasisOpen = false;

  let at = 0;
  while (at < body.length) {
    const char = body.charAt(at);
    let next = at + 1;
    const sentenceEnd = /[.?!]/.test(char) && BLANK.test(body.charAt(next));
    if (BLANK.test(char)) {
      open = LINE_END.test(char) || (open && /[ \t]/.test(char));
    } else if (sentenceEnd || /[(\[]/.test(char)) {
      open = true;
      emphasisOpen = false;
      // The blanks right after a stop belong to the sentence that ends, so
      // none of them closes what follows.
      if (sentenceEnd) next = pastBlanks(body, next);
    } else {
      const mark = open ? readAt(QUOTE_OR_LIST, body, at) : '';
      const emphasis = open ? readAt(EMPHASIS, body, at) : '';
      if (mark !== '') {
        emphasisOpen = false;
        next = at + mark.length;
      } else if (emphasis !== '') {
        open = false;
        emphasisOpen = true;
        next = at + emphasis.length;
      } else {
        const phrase = readAt(PHRASE, body, at);
        if (phrase !== '') {
          const end = at + phrase.length;
          const tail = readTail(body, end);
          // Without one of these three it is ordinary prose. "We resolved to
          // keep the queue" must not close an item.
          const qualified = (emphasisOpen && tail.emphasisClose) || tail.punctuated || phrase === phrase.toUpperCase();
          if (qualified) out.push({ disposition: MARKER_LOOKUP.get(normalisePhrase(phrase))!, raw: phrase, start: at, end });
          // On from the marker, so that the stop that qualified it can start
          // the next statement. Prose is passed over with its tail.
          next = qualified ? end : tail.end;
        }
        next = nextStart(body, next);
        open = true;
        emphasisOpen = false;
      }
    }
    at = next;
  }

  return out;
}

/** What follows a phrase: whether an emphasis closes on it, whether a stop makes a marker of it, and where that stop would stand. */
function readTail(body: string, from: number): { readonly emphasisClose: boolean; readonly punctuated: boolean; readonly end: number } {
  const close = readAt(EMPHASIS, body, from);
  const at = pastBlanks(body, from + close.length);
  const end = pastBlanks(body, at + readAt(PARENTHETICAL, body, at).length);
  return { emphasisClose: close !== '', punctuated: readAt(QUALIFIER, body, end) !== '', end };
}

/** What a sticky pattern reads at a place, or `''`. */
function readAt(pattern: RegExp, body: string, at: number): string {
  pattern.lastIndex = at;
  return pattern.exec(body)?.[0] ?? '';
}

/** The first place from `from` on that holds no blank. */
function pastBlanks(body: string, from: number): number {
  let at = from;
  while (BLANK.test(body.charAt(at))) at += 1;
  return at;
}

/** The first place from `from` on where a statement can start, or the end. */
function nextStart(body: string, from: number): number {
  START.lastIndex = from;
  return START.exec(body)?.index ?? body.length;
}

/** Built once: this used to be rebuilt for every item in the corpus. */
function markerLookup(): Map<string, Disposition> {
  const map = new Map<string, Disposition>();
  for (const [disposition, phrases] of Object.entries(MARKERS) as [Disposition, readonly string[]][]) {
    for (const phrase of phrases) map.set(normalisePhrase(phrase), disposition);
  }
  return map;
}

/**
 * The key a phrase is looked up by, from the table and from a match alike.
 *
 * Its case and separator mutants are equivalent, because it folds both sides
 * of one lookup: folded to upper case, or with the separator dropped, the same
 * phrases share a key - no two of the table's dispositions collide without
 * their spaces - and neither a table phrase nor a match ever holds two
 * separators in a row. The apostrophe is folded for the match alone: the table
 * spells it straight.
 */
function normalisePhrase(phrase: string): string {
  return phrase.toLowerCase().replace(/’/g, "'").replace(/[\s_-]+/g, ' ');
}

/** Returns the struck text when the whole line, which arrives trimmed, is wrapped in `~~`. */
function strikethroughOf(line: string): string | null {
  if (!line.startsWith('~~') || !line.endsWith('~~')) return null;
  const inner = line.slice(2, -2);
  // Something has to be struck: `~~~~~` is the fence of a code block nested
  // under the item, and strikes nothing.
  return /[^~]/.test(inner) && !inner.includes('~~') ? line : null;
}

/**
 * No phrase in the table holds a metacharacter today, so blanking the
 * replacement is an equivalent mutant; this keeps the dots of a future `n.a.`
 * dots, rather than any character.
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Exposed for the query language, which lets users filter on these names. */
export const KNOWN_STATE_WORDS: readonly string[] = [...STATE_ALIASES.keys()];

/**
 * The disposition a `state=` word names, as `@spec-item` reads it, or
 * `undefined` for a word that names none. A claim's label is given its
 * meaning in these words (ADR-0024).
 */
export function dispositionOfStateWord(word: string): Disposition | undefined {
  return STATE_ALIASES.get(word.toLowerCase());
}

/**
 * The disposition a status cell's word says: a `state=` word, or else a
 * marker of the table above, in any case and spelled with any separator -
 * `done`, `Implemented`, `in progress`. `undefined` for a word that says
 * neither, which leaves its row no item (ADR-0026).
 */
export function dispositionOfWord(word: string): Disposition | undefined {
  return dispositionOfStateWord(word) ?? MARKER_LOOKUP.get(normalisePhrase(word));
}
