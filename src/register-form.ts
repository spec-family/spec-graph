/**
 * The strict form of a register (ADR-0036): a reader of a register file's
 * raw text that admits only lines GitHub renders as spec-graph reads them.
 *
 * It is an allowlist: a line is one of the kinds listed here, and its inline
 * text tokenizes completely into the tokens listed here, or it is outside the
 * form, whatever construct it holds and whether or not anyone has named it.
 * The reader names the first line outside the form and reads no further.
 *
 * It changes no reading. The extractor reads the file as before; the account
 * holds what this reader finds as a leg of its own, and checks the rows the
 * extractor read against the rows read here, so a bug in either reader is a
 * finding instead of a silent pass.
 *
 * Pure: it reads the text the run already read.
 */

import type { ScannedDocument } from './markdown.js';
import { formatVersion, releaseTargetOf, statusWord, TARGET_OPENS, type RegisterCheck } from './registers.js';
import { isIdHeader, isStatusHeader, schemaOf } from './sections.js';
import type { DocumentNode, FormReason, UnformedLine } from './types.js';

/** A row the form reader read: its 1-based line, its key and its status word as written. */
export interface FormRow {
  readonly line: number;
  readonly key: string;
  readonly word: string;
}

/** The first line outside the form, why, and what the reason names there. */
export interface FormRefusal {
  readonly line: number;
  readonly reason: FormReason;
  readonly detail: string;
}

/** The rows read before the first line outside the form, and that line, or `null` where every line is in it. */
export interface FormReading {
  readonly rows: readonly FormRow[];
  readonly refusal: FormRefusal | null;
}

/**
 * The first line of a strict register outside its form, or `null`. A row
 * the extractor read is held to the row read here at its line, up to the
 * first line outside the form: the same key, character for character, and
 * the same status word. A row read here with no row of the extractor's
 * behind it is the account's uncounted line, and not said again here.
 */
export function firstUnformed(path: string, scanned: ScannedDocument, read: readonly DocumentNode[], check: RegisterCheck): UnformedLine | null {
  const reading = readForm(scanned.text, scanned.bom > 0, check);
  const found = disagreement(reading.rows, read, reading.refusal?.line ?? Infinity) ?? reading.refusal;
  return found === null ? null : { file: path, ...found };
}

/**
 * The first row the extractor read before line `before` that the form
 * reader read otherwise: no row at its line, another key, or another
 * status word.
 */
export function disagreement(rows: readonly FormRow[], read: readonly DocumentNode[], before: number): FormRefusal | null {
  const byLine = new Map(rows.map((row): [number, FormRow] => [row.line, row]));
  for (const row of [...read].sort((a, b) => a.at.span.start.line - b.at.span.start.line)) {
    const line = row.at.span.start.line;
    if (line >= before) break;
    const form = byLine.get(line);
    if (form === undefined) return { line, reason: 'row-unread', detail: row.id };
    if (row.id !== form.key) return { line, reason: 'key-differs', detail: row.id };
    const word = statusWord(row.rawStatus);
    if (word !== form.word.toLowerCase()) return { line, reason: 'status-differs', detail: word };
  }
  return null;
}

/**
 * Reads a register's text as the strict form admits it. `bom` says whether
 * the file opened with a byte order mark, which the scanner has already
 * dropped from the text.
 */
export function readForm(text: string, bom: boolean, check: RegisterCheck): FormReading {
  const rows: FormRow[] = [];
  try {
    if (bom) refuse(1, 'character', 'U+FEFF');
    // A line ends at LF alone, with a CR right before it dropped: a lone CR
    // is a character the file rules refuse, and U+2028 is no line end on
    // GitHub, which is why no pattern here reads lines in multiline mode.
    const lines = text.split(/\r?\n/);
    let state: State = BLOCK;
    for (const [index, line] of lines.entries()) {
      const refused = REFUSED.exec(line);
      if (refused !== null) refuse(index + 1, 'character', codePoint(refused[0]));
      state = step(state, lines, index, check, rows);
    }
    // A header that is the file's last line has no delimiter row under it.
    if (state.kind === 'header') refuse(lines.length, 'delimiter');
    return { rows, refusal: null };
  } catch (error) {
    // A bug is no line outside the form.
    if (!(error instanceof Refusal)) throw error;
    return { rows, refusal: { line: error.line, reason: error.reason, detail: error.detail } };
  }
}

/** A line outside the form, thrown from wherever the reader finds it. */
class Refusal {
  readonly line: number;
  readonly reason: FormReason;
  readonly detail: string;

  constructor(line: number, reason: FormReason, detail: string) {
    this.line = line;
    this.reason = reason;
    this.detail = detail;
  }
}

function refuse(line: number, reason: FormReason, detail = ''): never {
  throw new Refusal(line, reason, detail);
}

/** `U+00A0`: a character as a finding names it, since many of them show as nothing. */
export const codePoint = (c: string): string => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * A character the file rules refuse anywhere, fences included: a control
 * character other than the tab, a format or default-ignorable character, a
 * lone surrogate, a line or paragraph separator, and U+FFFD, which is what
 * the run's decoding leaves of bytes that were no UTF-8.
 */
const REFUSED = /(?!\t)[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{FFFD}]/u;

/** Where the reader is: which lines it reads the next one among. */
type State =
  | { readonly kind: 'block' }
  | { readonly kind: 'front'; readonly keys: string[] }
  | { readonly kind: 'fence'; readonly mark: string }
  | { readonly kind: 'header' | 'table'; readonly table: TableShape };

// mutation-equivalent next-line ObjectLiteral `{ kind: 'block' }` -> `{}`: step reads a state as a block for being none of the kinds it compares, so no reader asks this one its kind
// mutation-equivalent next-line StringLiteral `'block'` -> `""`: as above, no reader compares a kind with 'block'
const BLOCK: State = { kind: 'block' };

/** A register table's column count and where its key and its status are. */
interface TableShape {
  readonly columns: number;
  readonly key: number;
  readonly status: number;
}

function step(state: State, lines: readonly string[], index: number, check: RegisterCheck, rows: FormRow[]): State {
  const line = lines[index]!;
  const n = index + 1;
  if (state.kind === 'fence') return inFence(state, line, n);
  if (state.kind === 'header') {
    if (!delimiterOf(state.table.columns).test(line)) refuse(n, 'delimiter');
    return { kind: 'table', table: state.table };
  }
  if (line === '') {
    if (state.kind === 'front') refuse(n, 'front-matter');
    return BLOCK;
  }
  // Indentation opens indented code, nests a block or continues one lazily;
  // two trailing spaces are a hard break; `]:` defines a link reference,
  // inside a code span too, and the line vanishes.
  if (line.startsWith(' ') || line.startsWith('\t')) refuse(n, 'indented');
  if (line.endsWith(' ')) refuse(n, 'trailing-space');
  if (line.includes(']:')) refuse(n, 'definition');
  if (state.kind === 'front') return inFront(state, line, n);
  if (state.kind === 'table') {
    rows.push(readRow(state.table, line, n, check));
    return state;
  }
  return inBlock(lines, index);
}

/* -------------------------------------------------------------------------- */
/* Blocks                                                                     */
/* -------------------------------------------------------------------------- */

/** `- `, `* ` or one to nine digits and `. `: a list item. */
const LIST_ITEM = /^(?:[-*]|[0-9]{1,9}[.]) /;

/** One to nine digits and `.` or `)`, then a space or the line's end: a list marker no list item above takes. */
const NUMBERED = /^[0-9]{1,9}[.)](?: |$)/;

/**
 * What a prose line may open with: a letter or digit, `(`, `[`, `\`, a
 * quote, a run of one or two backticks, `*` or `_` with no space after it,
 * or a non-ASCII character of the plain-text class. No block of GitHub's
 * opens with any of them.
 */
const STARTS_PROSE = /^(?:[\p{L}\p{N}(["'\\]|`{1,2}(?!`)|[*_](?! )|(?!\p{ASCII})[\p{P}\p{S}])/u;

/** A fence opener: three backticks or tildes, and at most one info word GitHub highlights rather than renders. */
const FENCE = /^(?:```|~~~)(?:text|md|json|ts|js|sh|yaml)?$/;

/** A line GitHub could close a fence with: up to three spaces, three or more of a marker, then spaces and tabs. */
const CLOSER = /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/;

/** A front matter line: one of four keys, and a value with no `/`, no `:` and no markup. */
const FRONT = /^(id|title|status|date): [\p{L}\p{N}][\p{L}\p{N} .,'-]*$/u;

const LETTER = /[\p{L}\p{N}]/u;

function inBlock(lines: readonly string[], index: number): State {
  const line = lines[index]!;
  const n = index + 1;
  if (index === 0 && line === '---') {
    if (!lines.includes('---', 1)) refuse(n, 'front-matter');
    // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: schemaOf finds a header by the names it knows and no front matter line can write this one, so neither its answer on any order of the four keys nor the check for a repeated key changes
    return { kind: 'front', keys: [] };
  }
  if (line.startsWith('#')) {
    const run = runOf(line, '#');
    if (run > 6 || line[run] !== ' ') refuse(n, 'heading');
    // mutation-equivalent next-line MethodExpression `line.slice(run + 1)` -> `line`: the marks and the space before a heading's text are plain characters that open and end no link, autolink or target, so the text reads alike with them
    // mutation-equivalent next-line ArithmeticOperator `run + 1` -> `run - 1`: as above, for one mark and the space
    checkText(line.slice(run + 1), n);
    return BLOCK;
  }
  if (line.startsWith('|')) return { kind: 'header', table: readHeader(lines, index) };
  if (line.startsWith('<!--')) {
    directive(lines, index);
    return BLOCK;
  }
  if (line.startsWith('```') || line.startsWith('~~~')) return openFence(lines, index);
  const item = LIST_ITEM.exec(line);
  if (item !== null) {
    prose(line.slice(item[0].length), n);
    return BLOCK;
  }
  if (NUMBERED.test(line)) refuse(n, 'list-item');
  if (!STARTS_PROSE.test(line)) refuse(n, 'line-start', codePoint(line));
  prose(line, n);
  return BLOCK;
}

/** A list item's text or a prose line: inline text with a letter or a digit in it, so that no thematic break reads as one. */
function prose(raw: string, n: number): void {
  if (!LETTER.test(raw)) refuse(n, 'no-text');
  checkText(raw, n);
}

function inFront(state: State & { readonly kind: 'front' }, line: string, n: number): State {
  if (line === '---') {
    // GitHub's file view draws front matter as a table whose header is its
    // keys, so keys spec-graph would read as a register's header are a
    // register table no row of which is counted.
    if (schemaOf(state.keys) !== null) refuse(1, 'front-matter-header');
    return BLOCK;
  }
  const found = FRONT.exec(line);
  if (found === null) refuse(n, 'front-matter');
  const key = found[1]!;
  if (state.keys.includes(key)) refuse(n, 'front-matter', key);
  state.keys.push(key);
  return state;
}

function inFence(state: State & { readonly kind: 'fence' }, line: string, n: number): State {
  if (line === state.mark) return BLOCK;
  // A line GitHub could take for the closer, and spec-graph might not, ends
  // the fence on one reader alone.
  if (CLOSER.test(line) && line.trimStart().startsWith(state.mark)) refuse(n, 'fence-closer');
  return state;
}

function openFence(lines: readonly string[], index: number): State {
  const line = lines[index]!;
  if (!FENCE.test(line)) refuse(index + 1, 'fence');
  const mark = line.slice(0, 3);
  if (!lines.includes(mark, index + 1)) refuse(index + 1, 'unclosed-fence');
  return { kind: 'fence', mark };
}

/**
 * A directive line: one `@spec-edge` comment, the whole line, with a blank
 * line on each side. Text after `-->` belongs to the HTML block on GitHub
 * and shows verbatim, and every other directive drops, declares or adds
 * something a register must not.
 */
function directive(lines: readonly string[], index: number): void {
  const line = lines[index]!;
  const n = index + 1;
  const alone = (lines[index - 1] ?? '') === '' && (lines[index + 1] ?? '') === '';
  if (!line.startsWith('<!-- @spec-edge ') || line.indexOf('-->') !== line.length - 3 || !alone) refuse(n, 'comment');
  if (triggers(line) > 0) refuse(n, 'target');
}

/** How many of `mark` a text opens with. */
function runOf(text: string, mark: string): number {
  let run = 0;
  for (const c of text) {
    if (c !== mark) break;
    run += 1;
  }
  return run;
}

/* -------------------------------------------------------------------------- */
/* Register tables                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A key cell: `K`, `` `K` ``, or either after the row anchor `<a id="K"></a>`
 * with the same K. K holds nothing `flatten` removes, so the key the
 * extractor reports can be held to it character for character.
 */
const KEY = /^(?:<a id="([A-Za-z0-9][A-Za-z0-9./-]*)"><\/a> ?)?(`?)([A-Za-z0-9][A-Za-z0-9./-]*)\2$/;

/** Where a status word ends, as `statusWord` ends it in a cell that holds no tab. */
const WORD_END = /[ :;,(]/;

/** What may follow a closed row's word before its citation. */
const SEPARATORS = ':;, ';

/** The delimiter row of a header of `columns` cells. */
const delimiterOf = (columns: number): RegExp => new RegExp(`^[|](?: *:?-+:? *[|]){${columns}}$`);

function readHeader(lines: readonly string[], index: number): TableShape {
  const line = lines[index]!;
  const n = index + 1;
  // GitHub takes a table's header from the end of a paragraph, so only a
  // blank line or a heading may come before it.
  const before = lines[index - 1] ?? '';
  if (before !== '' && !before.startsWith('#')) refuse(n, 'table-start');
  const headers = cellsOf(line, n, 'header');
  for (const header of headers) if (![...header].every(isPlain)) refuse(n, 'header', header);
  const schema = schemaOf(headers);
  if (schema === null) refuse(n, 'header');
  const { id, title, status } = schema;
  if (status === null) refuse(n, 'header');
  // spec-graph reads the first column of each, and GitHub shows both.
  for (const [column, header] of headers.entries()) {
    if (column !== id && column !== title && isIdHeader(header)) refuse(n, 'header', header);
    if (column !== status && isStatusHeader(header)) refuse(n, 'header', header);
  }
  return { columns: headers.length, key: id, status };
}

/**
 * A table line's cells, each without the spaces that pad it. The line is
 * split at each `|` no `\` precedes, as GitHub splits it; `\\|` is refused,
 * since a reader that pairs backslashes would split there and GitHub does
 * not. A cell is one or more spaces, its content and one or more spaces.
 */
function cellsOf(line: string, n: number, reason: FormReason): string[] {
  if (line.includes('\\\\|')) refuse(n, 'backslash');
  const parts = line.slice(1).split(/(?<!\\)[|]/);
  if (parts.pop() !== '') refuse(n, reason);
  return parts.map((part) => {
    if (!part.startsWith(' ') || !part.endsWith(' ')) refuse(n, reason);
    return unpadded(part);
  });
}

/**
 * A cell without the spaces that pad it, and no other whitespace. A pattern
 * for the spaces at its end reads a run of them inside it once from each of
 * them, and `trim` takes more than spaces.
 */
function unpadded(part: string): string {
  let end = part.length;
  while (part[end - 1] === ' ') end -= 1;
  return part.slice(runOf(part, ' '), end);
}

function readRow(table: TableShape, line: string, n: number, check: RegisterCheck): FormRow {
  // GitHub carries a table on through any line after a row but a blank one.
  if (!line.startsWith('|')) refuse(n, 'table-end');
  const cells = cellsOf(line, n, 'row');
  if (cells.length !== table.columns) refuse(n, 'row');
  const key = keyOf(cells[table.key]!, n);
  const word = statusOf(cells[table.status]!, n, check);
  for (const [column, cell] of cells.entries()) if (column !== table.key && column !== table.status) checkText(cell, n);
  return { line: n, key, word };
}

function keyOf(cell: string, n: number): string {
  const found = KEY.exec(cell);
  if (found === null || (found[1] !== undefined && found[1] !== found[3])) refuse(n, 'key', cell);
  const key = found[3]!;
  if (WWW.test(key)) refuse(n, 'autolink');
  return key;
}

/**
 * A status cell: a configured word as the configuration writes it; on an
 * open row, nothing after it but a target in its one exact form; on a
 * closed row, a separator and a citation whose one target, if any, is in
 * that form. Returns the word.
 */
function statusOf(cell: string, n: number, check: RegisterCheck): string {
  const word = cell.split(WORD_END)[0]!;
  if (!check.words.includes(word)) refuse(n, 'unknown-status', word);
  const count = triggers(cell);
  const canonical = canonicalTarget(cell, count);
  if (!check.statuses.get(word.toLowerCase())!.closes) {
    if (cell !== `${word}${canonical}`) refuse(n, 'open-status', cell);
    return word;
  }
  const rest = cell.slice(word.length);
  if (rest !== '' && !SEPARATORS.includes(rest[0]!)) refuse(n, 'closed-status', cell);
  const read = inline(rest, n);
  autolinks(read, n);
  if (triggers(shownOf(read.shown)) > count) refuse(n, 'target');
  if (count > 0 && (canonical === '' || !cell.includes(canonical))) refuse(n, 'closed-status', cell);
  return word;
}

/**
 * ` (before v1.2.0)`, the one way a strict register writes the target a
 * status opens, or empty where it opens none that reads as one. Several are
 * never in the form and are not read for one: each that nothing closes would
 * be read to the end of the cell.
 */
function canonicalTarget(status: string, count: number): string {
  const target = count === 1 ? releaseTargetOf(status).target : null;
  return target === null ? '' : ` (before v${formatVersion(target)})`;
}

/* -------------------------------------------------------------------------- */
/* Inline text                                                                */
/* -------------------------------------------------------------------------- */

/** ASCII punctuation but `@`: a backslash escapes nothing else, and an escaped `@` is still an email autolink's. */
const ESCAPABLE = '!"#$%&\'()*+,-./:;<=>?[\\]^_`{|}~';

/** The ASCII characters of the plain-text class besides letters and digits. */
const PLAIN_ASCII = ' !"#%\'()+,-./:;=>?^{}';

/** A letter, mark or number, or a non-ASCII punctuation or symbol character. */
const PLAIN = /[\p{L}\p{M}\p{N}]|(?!\p{ASCII})[\p{P}\p{S}]/u;

const isPlain = (c: string): boolean => PLAIN_ASCII.includes(c) || PLAIN.test(c);

/** A link's destination, right after its label: no space, angle bracket, parenthesis, backtick, quote or backslash. */
const DESTINATION = /^\([^\s<>()`"'\\]*\)/u;

const WWW = /www\./i;

/**
 * Inline text, read as tokens: plain text, an escape, a code span, an
 * emphasis mark, or a link with a destination. `outside` is the text with
 * each escape read as its character and code spans, marks and destinations
 * left out; `shown` is `outside` with the code spans' text put back.
 */
interface Inline {
  readonly outside: string;
  readonly shown: string;
}

function inline(text: string, n: number): Inline {
  // mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: outside is only searched for an autolink or a target, and no text opens one with this before it
  let outside = '';
  // mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: as above for shown, which normalization leaves as it is
  let shown = '';
  let label = false;
  let at = 0;
  let resume = 0;
  for (const c of text) {
    const here = at;
    at += c.length;
    if (here < resume) continue;
    if (c === '\\') {
      // The space stands for the end of the text: a trailing backslash is a hard break.
      const next = text[at] ?? ' ';
      if (!ESCAPABLE.includes(next)) refuse(n, 'backslash');
      outside += next;
      shown += next;
      resume = at + 1;
    } else if (c === '`') {
      const run = runOf(text.slice(here), '`');
      const from = here + run;
      const length = spanLength(text.slice(from), run);
      if (length === undefined) refuse(n, 'code-span');
      shown += text.slice(from, from + length);
      resume = from + length + run;
    } else if (c === '*' || c === '_' || c === '~') {
      // An emphasis mark shows as nothing, so it is in neither text.
    } else if (c === '[') {
      if (label || text[at] === '^' || text[here - 1] === '!') refuse(n, 'link');
      label = true;
    } else if (c === ']') {
      const destination = label ? DESTINATION.exec(text.slice(at)) : null;
      if (destination === null) refuse(n, 'link');
      label = false;
      resume = at + destination[0].length;
    } else {
      if (!isPlain(c)) refuse(n, 'plain-text', codePoint(c));
      outside += c;
      shown += c;
    }
  }
  if (label) refuse(n, 'link');
  return { outside, shown };
}

/**
 * How long a code span is that `run` backticks opened, up to the first run
 * of as many, or nothing where no such run closes it.
 *
 * It reads no further than that run. The reader goes on after it, and
 * refuses the line at a span nothing closes, so a line's text is searched
 * once for all its spans together and at most once more.
 */
function spanLength(text: string, run: number): number | undefined {
  for (const found of text.matchAll(/`+/g)) if (found[0].length === run) return found.index;
  return undefined;
}

/** Inline text outside a status cell: no autolink, and no target but one quoted in a code span. */
function checkText(raw: string, n: number): void {
  const read = inline(raw, n);
  autolinks(read, n);
  if (triggers(read.outside) > 0 || triggers(shownOf(read.shown)) > triggers(raw)) refuse(n, 'target');
}

/** GitHub's extended autolinks run to the next whitespace and swallow a code span's backtick, so their triggers are refused. */
function autolinks(read: Inline, n: number): void {
  if (read.outside.includes('://') || WWW.test(read.outside)) refuse(n, 'autolink');
}

/** How many targets a text opens, as spec-graph's trigger reads them. */
const triggers = (text: string): number => [...text.matchAll(TARGET_OPENS)].length;

/**
 * Text as GitHub may show it, with what Unicode normalization folds folded: a
 * full-width parenthesis is a parenthesis. Each character is decomposed
 * alone, since normalization sorts a run of marks in time quadratic in the
 * run, and no mark is left here to have an order.
 */
const shownOf = (text: string): string =>
  text
    .replace(/\P{ASCII}/gu, (c) => c.normalize('NFKD'))
    .replace(/\p{M}/gu, '')
    .normalize('NFKC');
