/**
 * A release as an account of its registers (ADR-0035).
 *
 * What is there less what was read, the table lines no counted row explains,
 * the counted rows whose target does not read or that the release reaches,
 * and, where the registers are held to the strict form, the first line of
 * each outside it (ADR-0036). Each leg is read from what the run holds,
 * never from the findings, so nothing that lowers or hides a finding moves
 * the answer: only a `--rule` typed for the run waives a leg, and the
 * account says which.
 *
 * Pure: the walks that say what is there are the runner's, and this module
 * reads only the text the run already read.
 */

import type { ScannedDocument } from './markdown.js';
import { codePoint, firstUnformed } from './register-form.js';
import { blocksRelease, formatVersion, registerRows, releaseTargetOf, statusWord, type RegisterCheck } from './registers.js';
import type { ResolvedCorpus } from './resolve.js';
import { findSkippedRows, isRegisterTable } from './sections.js';
import type { AccountedRow, DocumentNode, ReleaseAccount, RuleId, UncountedCause, UncountedLine, UnformedLine, UnreadRegister } from './types.js';
import { splitLines } from './vendor/spec-core/text/index.js';

/** What a table line is to the reader: a table's header, its delimiter row, or a line of its body. */
export type LineRole = UncountedLine['role'];

/** The rules whose findings say why a leg is not empty, leg by leg: a typed `--rule` lowering one waives its leg. */
export const ACCOUNT_RULES: readonly AccountRule[] = ['unread-register', 'uncounted-register-row', 'malformed-release-target', 'unmet-release-target', 'malformed-register-line'];

/** A rule that names a leg of the account. */
type AccountRule = Extract<RuleId, 'unread-register' | 'uncounted-register-row' | 'malformed-release-target' | 'unmet-release-target' | 'malformed-register-line'>;

/** A register file the run made a document of, with what the scanner read of its text. */
export interface ReadRegister {
  readonly path: string;
  readonly scanned: ScannedDocument;
}

export interface AccountInput {
  /** Every configured register the run made a document of. */
  readonly registers: readonly ReadRegister[];
  readonly corpus: ResolvedCorpus;
  readonly check: RegisterCheck;
  /** What the walks found there and the run did not make a document of. */
  readonly unread: readonly UnreadRegister[];
  /** The account's rules a `--rule` typed for a release run lowered. */
  readonly waived: readonly RuleId[];
}

/**
 * The account of a run's registers. A file the run made a document of with
 * no register table in it is unread too (`no-table`): a register is a table,
 * so one with none has lost its header or its delimiter row. Only a read
 * register's lines are counted, so an unread file is one finding and never
 * one a line besides.
 */
export function releaseAccount(input: AccountInput): ReleaseAccount {
  const { check } = input;
  const rows = registerRows(input.corpus, check);
  const rowLines = linesByFile(rows.map((row) => row.at));
  const fileRows = rowsByFile(rows);
  const leftOut = linesByFile(input.corpus.duplicates.filter((duplicate) => duplicate.row === true).map((duplicate) => duplicate.at));
  const unread = [...input.unread];
  const uncounted: UncountedLine[] = [];
  const unformed: UnformedLine[] = [];
  for (const { path, scanned } of input.registers) {
    if (!scanned.tables.some(isRegisterTable)) {
      unread.push({ reason: 'no-table', path });
      continue;
    }
    uncounted.push(...uncountedLines(path, scanned, rowLines.get(path) ?? NONE, leftOut.get(path) ?? NONE));
    if (check.strict) {
      const first = firstUnformed(path, scanned, fileRows.get(path) ?? [], check);
      if (first !== null) unformed.push(first);
    }
  }
  const malformed = rows.filter((row) => releaseTargetOf(row.rawStatus).malformed.length > 0).map(accounted);
  const release = check.release;
  const blocking =
    release === null
      ? []
      : rows.flatMap((row) => {
          const { target } = releaseTargetOf(row.rawStatus);
          if (check.statuses.get(statusWord(row.rawStatus))?.closes === true || !blocksRelease(target, check, release)) return [];
          return [{ ...accounted(row), target: target === null ? null : formatVersion(target) }];
        });
  const legs: Readonly<Record<AccountRule, readonly unknown[]>> = {
    'unread-register': unread,
    'uncounted-register-row': uncounted,
    'malformed-release-target': malformed,
    'unmet-release-target': blocking,
    'malformed-register-line': unformed,
  };
  const passed = ACCOUNT_RULES.every((rule) => legs[rule].length === 0 || input.waived.includes(rule));
  // The form is a leg only where the configuration asks for it, so an
  // account of a register held to no form says nothing of one.
  return { unread, uncounted, malformed, blocking, ...(check.strict ? { unformed } : {}), waived: input.waived, passed };
}

const NONE: ReadonlySet<number> = new Set();

const accounted = (row: DocumentNode): AccountedRow => ({ file: row.at.file, line: row.at.span.start.line, key: row.id });

/** The rows each file holds, by file. */
function rowsByFile(rows: readonly DocumentNode[]): Map<string, DocumentNode[]> {
  const byFile = new Map<string, DocumentNode[]>();
  for (const row of rows) {
    const held = byFile.get(row.at.file) ?? [];
    byFile.set(row.at.file, held);
    held.push(row);
  }
  return byFile;
}

/** The lines each file holds a place on, by file. */
function linesByFile(places: readonly { readonly file: string; readonly span: { readonly start: { readonly line: number } } }[]): Map<string, Set<number>> {
  const byFile = new Map<string, Set<number>>();
  for (const place of places) {
    const lines = byFile.get(place.file) ?? new Set<number>();
    byFile.set(place.file, lines);
    lines.add(place.span.start.line);
  }
  return byFile;
}

/**
 * The table lines of a read register that nothing the run counted explains.
 * What explains a line is positive, and names no cause, so a way of losing a
 * row nobody has listed yet still leaves a line with nothing on it:
 *
 * - a header line H, only a register table the extractor read whose header
 *   is on H;
 * - a delimiter line D, only such a table whose header is on D - 1;
 * - a body line B, only a counted row of this file on B.
 *
 * Explaining a header or a delimiter by any table let a dropped row over
 * `| --- |` pass as the header of a table that is not there.
 */
function uncountedLines(path: string, scanned: ScannedDocument, counted: ReadonlySet<number>, leftOut: ReadonlySet<number>): UncountedLine[] {
  const heads = new Set(scanned.tables.filter(isRegisterTable).map((table) => table.line));
  const cause = causes(scanned, leftOut);
  const out: UncountedLine[] = [];
  for (const [line, role] of tableLinesOf(scanned)) {
    const explained = role === 'header' ? heads.has(line) : role === 'delimiter' ? heads.has(line - 1) : counted.has(line);
    if (!explained) out.push({ file: path, line, role, ...cause(line) });
  }
  return out;
}

/**
 * The table lines of a register, by 1-based line: the naive reader's, with
 * every row line of every table the extractor read made a body line too. The
 * extractor reads past a comment or a fence the naive reader knows nothing
 * of, and the union keeps the account from resting on the two agreeing.
 * Body first: a line inside a table is a row of it on GitHub, whatever it
 * looks like, so a body line is never a header or a delimiter.
 */
function tableLinesOf(scanned: ScannedDocument): Map<number, LineRole> {
  const roles = readTableLines(scanned.text);
  for (const table of scanned.tables) for (const row of table.rows) roles.set(row.line, 'body');
  return new Map([...roles].sort(([a], [b]) => a - b));
}

/**
 * Every line of a text the naive reader takes for a table's, by 1-based line.
 *
 * It reads the run's own text of the file, split as the extractor's line
 * table splits it, so its numbers are the extractor's; it never reads the
 * file a second time, which could find other text there than the run read.
 * It knows nothing of comments, fences, HTML or directives, so it sees every
 * table the extractor sees and some it does not, and it fails closed on
 * those: a pipe table in a fence in a register file is a line no row
 * explains, and the remedy is to move it out.
 *
 * A delimiter row, once leading whitespace and `>` markers are stripped, is
 * `|`, `-`, `:` and whitespace alone, with a `|` and a `-`, under a line that
 * is not blank: that line is its header. Every line after it, to the next
 * blank line, is its body. Whitespace there is every character `trim`
 * removes, as the extractor's table reader trims; a blank line holds only
 * spaces and tabs, as CommonMark and the scanner read one, so a line of
 * no-break spaces keeps a table going on GitHub and here.
 */
export function readTableLines(text: string): Map<number, LineRole> {
  const lines = splitLines(text);
  const roles = new Map<number, LineRole>();
  let inBody = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (isBlank(line)) {
      inBody = false;
      continue;
    }
    if (inBody) {
      roles.set(i + 1, 'body');
      continue;
    }
    // Outside a body, the line above is not one: a body runs to a blank line.
    if (i > 0 && isDelimiterRow(line) && !isBlank(lines[i - 1]!)) {
      roles.set(i, 'header');
      roles.set(i + 1, 'delimiter');
      inBody = true;
    }
  }
  return roles;
}

/** Whether a line is blank as CommonMark reads one: empty, or spaces and tabs alone. */
function isBlank(line: string): boolean {
  for (const c of line) if (c !== ' ' && c !== '\t') return false;
  return true;
}

/** Whether a character is one `String.prototype.trim` removes. */
const isSpace = (c: string): boolean => c.trim().length === 0;

function isDelimiterRow(line: string): boolean {
  let start = 0;
  while (start < line.length && (line[start] === '>' || isSpace(line[start]!))) start += 1;
  let pipe = false;
  let dash = false;
  for (const c of line.slice(start)) {
    if (c === '|') pipe = true;
    else if (c === '-') dash = true;
    else if (c !== ':' && !isSpace(c)) return false;
  }
  return pipe && dash;
}

/**
 * Why a line is uncounted, for its message and hint alone: the account never
 * reads a cause. A register table's row that names nothing says why; then a
 * row left out for its key; a line of a table whose header is no register's;
 * a heading or a fence right under a table the extractor read, which ends
 * the table on GitHub while the naive reader reads on to a blank line; a
 * line from a comment that never closes on, which the extractor read as
 * running to the end; a line that shows nothing and is not blank; and
 * otherwise nothing read it as a row.
 *
 * The heading or fence must be right under a table the extractor ended on
 * the line above, so the hint's blank line is the one edit that ends it on
 * both. The closing fence of a pipe table in a fence, or a `#` line in that
 * fence, is under no table on GitHub, and its remedy is to move the fence out.
 */
function causes(scanned: ScannedDocument, leftOut: ReadonlySet<number>): (line: number) => Because {
  const skipped = new Map(findSkippedRows(scanned).map((row): [number, UncountedCause] => [row.line, row.reason]));
  const other = new Set<number>();
  for (const table of scanned.tables) {
    if (isRegisterTable(table)) continue;
    other.add(table.line).add(table.line + 1);
    for (const row of table.rows) other.add(row.line);
  }
  const unclosed = scanned.comments.find((comment) => !comment.closed)?.line ?? Infinity;
  const ends = new Set(scanned.tables.map((table) => table.endLine + 1));
  const text = splitLines(scanned.text);
  return (line) => {
    const reason = skipped.get(line);
    if (reason !== undefined) return { cause: reason };
    if (leftOut.has(line)) return { cause: 'left-out' };
    if (other.has(line)) return { cause: 'not-a-register-table' };
    if (ends.has(line) && opensBlock(text[line - 1]!)) return { cause: 'heading-or-fence' };
    if (line >= unclosed) return { cause: 'after-unclosed-comment' };
    return looksBlank(text[line - 1]!) ?? { cause: 'not-counted' };
  };
}

/** Why a line is uncounted, as its entry holds it. */
type Because = Pick<UncountedLine, 'cause' | 'character'>;

/**
 * A character that shows as nothing: white space, one a renderer leaves out
 * where it has no use for it, as the zero-width space and the soft hyphen
 * are, and the Braille pattern with no dots.
 */
const UNSEEN = /[\p{White_Space}\p{Default_Ignorable_Code_Point}\u{2800}]/u;

/**
 * The cause of a line that shows nothing, or none for one that shows
 * something. A line of spaces and tabs is blank and is never asked about:
 * what keeps this one from it is a character that shows as nothing, or the
 * markers of a block quote, which are markers only before any other text.
 */
function looksBlank(line: string): Because | undefined {
  let character: string | undefined;
  for (const c of line) {
    if (c === ' ' || c === '\t' || (c === '>' && character === undefined)) continue;
    if (!UNSEEN.test(c)) return undefined;
    character ??= codePoint(c);
  }
  return character === undefined ? { cause: 'looks-blank' } : { cause: 'looks-blank', character };
}

/**
 * Whether a line opens a block GitHub ends a table at: an ATX heading, up to
 * three spaces, one to six `#` and then a space, a tab or the line's end; or
 * a fence, up to three spaces and three or more backticks or tildes, with no
 * backtick after a backtick fence's run. It reads the line as the naive
 * reader does, character by character and past its block-quote markers. A
 * marker takes one space after it with it, as CommonMark's does, so the
 * indentation counted is the quoted text's own.
 */
export function opensBlock(line: string): boolean {
  let at = 0;
  let indent = 0;
  for (const c of line) {
    if (c !== '>' && c !== ' ') break;
    indent = c === '>' ? -1 : indent + 1;
    at += 1;
  }
  const mark = line[at];
  if (indent > 3 || (mark !== '#' && mark !== '`' && mark !== '~')) return false;
  // The run is counted over the rest of the line, so it ends with the line
  // even where `mark` is no character: a loop that compares past the end
  // compares `undefined` with `undefined` forever.
  let run = 0;
  for (const char of line.slice(at)) {
    if (char !== mark) break;
    run += 1;
  }
  const end = at + run;
  if (mark === '#') return run <= 6 && (end === line.length || line[end] === ' ' || line[end] === '\t');
  if (run < 3) return false;
  // A backtick fence's info string holds no backtick (CommonMark 0.31,
  // 4.5), so such a line is text and GitHub keeps it a row of the table. A
  // tilde fence's may hold anything.
  if (mark === '`') {
    for (const char of line.slice(end)) {
      if (char === '`') return false;
    }
  }
  return true;
}
