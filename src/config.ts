/**
 * Repository configuration.
 *
 * Three ADRs left the same open question: `--ignore-ref` patterns, include
 * globs and rule severities all belong to a repository rather than to whoever
 * typed the command, and an npm script was doing that job by accumulating
 * flags. A CI invocation carrying eight `--ignore-ref` arguments is a
 * configuration file that has not admitted what it is.
 *
 * The format is JSON, parsed with `JSON.parse`. That is not a shortcut - it is
 * the reason this file exists at all. spec-graph has no runtime dependencies,
 * and a YAML or TOML reader would be the largest thing in the package, to read
 * a file with nine keys in it.
 *
 * Every key but `rules` and `maxRelated` mirrors a flag, and a flag always
 * wins. Configuration is where a team writes down what is true of the
 * repository; a flag is where somebody overrides it for one run.
 */

import { existsSync, readFileSync } from 'node:fs';

import { isFamilyName } from './identity.js';
import { dirnamePosix, toPosix } from './paths.js';
import { compileProjectRules, type ProjectRule } from './project-rules.js';
import { RULE_IDS } from './rules.js';
import { REGISTER_NEEDS } from './registers.js';
import { dispositionOfStateWord, KNOWN_STATE_WORDS } from './state.js';
import { isProjectRule, severityNamed, type AnyRuleId, type ClaimsConfig, type OrientationConfig, type ProtocolsConfig, type RegistersConfig, type RuleId, type Severity } from './types.js';

/** File names looked for, in order. The first that exists is the one used. */
export const CONFIG_FILES: readonly string[] = Object.freeze([
  '.spec-graph.json',
  'spec-graph.config.json',
]);

/** The `package.json` key read when no config file is present. */
export const CONFIG_PACKAGE_KEY = 'spec-graph';

export interface SpecGraphConfig {
  readonly patterns?: readonly string[] | undefined;
  readonly ignore?: readonly string[] | undefined;
  readonly ignoreReferences?: readonly string[] | undefined;
  /**
   * Families a bare identifier in prose may name.
   *
   * When set, `ADR-0099` is only ever read as a citation if `ADR` is listed.
   * Everything else in prose stays prose.
   */
  readonly families?: readonly string[] | undefined;
  /** Families that are never citations, whatever else the corpus contains. */
  readonly ignoreFamilies?: readonly string[] | undefined;
  /**
   * Files that are logs of what was decided rather than decisions themselves.
   *
   * Journals, changelogs, minutes. Their links are still checked; their
   * obligations and lifecycle are not. See ADR-0011.
   */
  readonly historyPatterns?: readonly string[] | undefined;
  /**
   * Documents whose own status is not read: `true` for every one, or the
   * patterns of those it is not read for, such as Spec Kit's specifications,
   * every one written `Draft` and never changed. See ADR-0002.
   */
  readonly ignoreStatus?: boolean | readonly string[] | undefined;
  /**
   * Whose an id is: the repository's, by default, or, under `"directory"`,
   * the directory's of its file for every id that is no family's number,
   * as a documentation site reads a page's (ADR-0033).
   */
  readonly idScope?: 'repository' | 'directory' | undefined;
  /**
   * What an `#anchor` binds to: `"any"`, the default, everything spec-graph
   * knows to name a place by, or `"rendered"`, only what GitHub and Forgejo
   * render as an anchor (ADR-0034).
   */
  readonly anchors?: 'any' | 'rendered' | undefined;
  /** Path to the accepted-debt baseline, relative to the root. See ADR-0012. */
  readonly baseline?: string | undefined;
  /** Fail when a baseline entry no longer occurs. See ADR-0012. */
  readonly ratchet?: boolean | undefined;
  readonly severities?: Partial<Record<AnyRuleId, Severity>> | undefined;
  readonly strict?: boolean | undefined;
  readonly maxRelated?: number | undefined;
  /**
   * Conventions this repository checks that spec-graph does not.
   *
   * A selector, a sentence and a severity. Compiled here rather than carried as
   * raw JSON, so a rule that cannot run is reported at load time next to every
   * other configuration problem - and not as a rule that quietly finds nothing.
   * See ADR-0016.
   */
  readonly rules?: readonly ProjectRule[] | undefined;
  /** Which documents hold claims, and what each label means for work. See ADR-0024. */
  readonly claims?: ClaimsConfig | undefined;
  /** Documents whose done items must cite a claim or a commit. See ADR-0026. */
  readonly checklists?: readonly string[] | undefined;
  /** Documents whose done rows and items may not cite a claim left open. See ADR-0026. */
  readonly ledgers?: readonly string[] | undefined;
  /** The ref whose history the commits a checked document names are looked for in. See ADR-0025. */
  readonly gitRef?: string | undefined;
  /** Registers held to a status vocabulary, and what each status asks for. See ADR-0027. */
  readonly registers?: RegistersConfig | undefined;
  /** Where measurement protocols are written, and what each must say. See ADR-0028. */
  readonly protocols?: ProtocolsConfig | undefined;
  /** The documents that orient a reader, held to the paths they name. See ADR-0029. */
  readonly orientation?: OrientationConfig | undefined;
}

export interface LoadedConfig {
  readonly config: SpecGraphConfig;
  /** Where it came from, for `--verbose` and for error messages. */
  readonly source: string | null;
  /** Keys that were present but unusable. Reported, never silently dropped. */
  readonly problems: readonly string[];
}

export interface DiscoveredConfig extends LoadedConfig {
  /**
   * The directory the configuration was found in.
   *
   * This is the root of the run. Every path in spec-graph is relative to it -
   * node identities, baseline keys, SARIF locations - so the configuration file
   * naming the repository is the same statement as the repository having a
   * root. See ADR-0018.
   */
  readonly root: string;
}

/** Injected so discovery can be tested without a directory tree. */
export interface DiscoveryIO {
  readonly read?: ((path: string) => string) | undefined;
  readonly exists?: ((path: string) => boolean) | undefined;
}

const EMPTY: LoadedConfig = { config: {}, source: null, problems: [] };

/**
 * Reads configuration from a directory.
 *
 * Never throws, and never decides. Every problem is collected and handed back
 * whole, so the reader sees all of them at once rather than the first; what a
 * problem costs is the caller's to say, and the CLI stops on one.
 *
 * A configuration file that is there and cannot be read is a problem like one
 * that does not parse. Passed over as absent, a directory of that name or a
 * file the run may not open left the run on defaults, or on the configuration
 * of a directory above, with nothing said.
 */
export function loadConfig(root: string, read: (path: string) => string = defaultRead): LoadedConfig {
  for (const name of CONFIG_FILES) {
    let raw: string;
    try {
      raw = read(`${root}/${name}`);
    } catch (error) {
      // Nothing by that name: ENOENT, or ENOTDIR where a directory above is a
      // file. A reader handed in by a caller says the same with an error that
      // has no code.
      const code = (error as { code?: unknown }).code;
      if (code === undefined || code === 'ENOENT' || code === 'ENOTDIR') continue;
      return { config: {}, source: name, problems: [`${name} cannot be read: ${(error as Error).message}`] };
    }
    return parseConfig(raw, name);
  }

  // The first two returns are the third one's answer given early: no file is
  // `JSON.parse(null)`, which is `null`, and a parse that failed leaves
  // `parsed` undefined - neither is a record. Their mutants are equivalent.
  const pkg = tryRead(read, `${root}/package.json`);
  if (pkg === null) return EMPTY;
  let parsed: unknown;
  try {
    parsed = JSON.parse(pkg);
  } catch {
    return EMPTY;
  }
  if (!isRecord(parsed)) return EMPTY;
  const section = parsed[CONFIG_PACKAGE_KEY];
  if (section === undefined) return EMPTY;
  if (!isRecord(section)) {
    return { config: {}, source: `package.json`, problems: [`package.json: "${CONFIG_PACKAGE_KEY}" must be an object`] };
  }
  return readFields(section, `package.json#${CONFIG_PACKAGE_KEY}`);
}

/**
 * Finds the configuration by walking up from a directory.
 *
 * A monorepo is invoked from inside a package - `packages/auth`, or
 * `docs/architecture` - and reading configuration from the working directory
 * meant that the same repository checked differently depending on where
 * somebody stood in it. ADR-0010 worried that discovery would make a run
 * depend on where it started. It does the opposite: because the directory
 * holding the configuration becomes the root, a run from anywhere inside the
 * repository produces byte-identical output to a run from the top.
 *
 * The walk stops at the repository, which is a directory holding `.git`.
 * Above that is somebody else's checkout or a home directory, and a run that
 * silently picked up a configuration file nobody in the repository can see
 * would be worse than no discovery at all. See ADR-0018.
 */
export function discoverConfig(from: string, io: DiscoveryIO = {}): DiscoveredConfig {
  const read = io.read ?? defaultRead;
  const exists = io.exists ?? existsSync;
  const start = toPosix(from).replace(/\/+$/, '');

  let directory = start;
  for (;;) {
    const loaded = loadConfig(directory, read);
    if (loaded.source !== null) return { ...loaded, root: directory };
    if (exists(`${directory}/.git`)) break;
    const parent = dirnamePosix(directory);
    // A path with no separator left in it gives back `''`, and stopping there is
    // what keeps a relative start from going on to read `/.spec-graph.json`,
    // which is what a file name joined to `''` spells. The second guard is true
    // only when the directory is `''` already, and then so is the first: its
    // mutant is equivalent. It stays so the loop still ends if the parent of a
    // path is ever spelled as Node's `dirname` spells it, `.` for `.`.
    if (parent === '' || parent === directory) break;
    directory = parent;
  }
  return { ...EMPTY, root: start };
}

/** Parses config text. Exported so the shape can be tested without a disk. */
export function parseConfig(raw: string, source: string): LoadedConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutBom(raw));
  } catch (error) {
    return { config: {}, source, problems: [`${source} is not valid JSON: ${(error as Error).message}`] };
  }
  if (!isRecord(parsed)) return { config: {}, source, problems: [`${source} must contain a JSON object`] };
  return readFields(parsed, source);
}

function readFields(raw: Record<string, unknown>, source: string): LoadedConfig {
  const problems: string[] = [];
  const config: {
    -readonly [K in keyof SpecGraphConfig]: SpecGraphConfig[K];
  } = {};

  const strings = (key: keyof SpecGraphConfig): readonly string[] | undefined => {
    const value = raw[key];
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
      problems.push(`${source}: "${key}" must be an array of strings`);
      return undefined;
    }
    return value as string[];
  };

  config.patterns = strings('patterns');
  config.ignore = strings('ignore');
  config.ignoreReferences = strings('ignoreReferences');
  // A name no family has matches no citation. Alone in "families" it leaves
  // every citation as prose, and in "ignoreFamilies" it is a line that reads
  // as applied and does nothing.
  const families = (key: 'families' | 'ignoreFamilies'): readonly string[] | undefined => {
    const names = strings(key);
    for (const name of names ?? []) {
      if (!isFamilyName(name)) problems.push(`${source}: "${key}" must be family names, such as "ADR", and "${name}" is not one`);
    }
    return names;
  };

  config.families = families('families');
  config.ignoreFamilies = families('ignoreFamilies');
  // A family on both lists is passed over, since the list that ignores is
  // asked first, and its name on the other reads as applied and does
  // nothing: "families": ["RFC"] beside "ignoreFamilies": ["RFC"] passed
  // over every citation in prose, and the check that fails without the two
  // reported a consistent graph. The command line refuses the same two
  // options given together, and a file is held to what a line is. A name no
  // family has is reported above, and once is enough. A name planted in
  // either fallback is none, so it is never on both lists: equivalent.
  const ignored = new Set((config.ignoreFamilies ?? []).map((name) => name.trim().toUpperCase()));
  for (const name of config.families ?? []) {
    if (isFamilyName(name) && ignored.has(name.trim().toUpperCase())) {
      problems.push(`${source}: "${name}" is in both "families" and "ignoreFamilies", and a family's citations are read or they are passed over: take it off one of the two`);
    }
  }
  config.historyPatterns = strings('historyPatterns');

  if (raw['ignoreStatus'] !== undefined) {
    const value = raw['ignoreStatus'];
    // An empty list names no document and reads as applied, so it is refused
    // as spec-guard refuses it: `false` is how to say none.
    if (typeof value === 'boolean') config.ignoreStatus = value;
    else if (Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === 'string' && entry.trim().length > 0)) {
      const patterns = value as string[];
      const negations = patterns.filter(isNegation);
      for (const pattern of negations) problems.push(`${source}: ${negationRefusal(pattern)}`);
      if (negations.length === 0) config.ignoreStatus = patterns;
    } else problems.push(`${source}: "ignoreStatus" must be true, false or a non-empty array of patterns of the documents whose status is not read, such as ["specs/**/spec.md"]`);
  }

  if (raw['idScope'] !== undefined) {
    const value = raw['idScope'];
    if (value === 'repository' || value === 'directory') config.idScope = value;
    else problems.push(`${source}: "idScope" must be "repository", every id the repository's, or "directory", an id that is no family's number its directory's`);
  }

  if (raw['anchors'] !== undefined) {
    const value = raw['anchors'];
    if (value === 'any' || value === 'rendered') config.anchors = value;
    else problems.push(`${source}: "anchors" must be "any", every anchor spec-graph knows, or "rendered", only what GitHub and Forgejo render as one`);
  }

  if (raw['baseline'] !== undefined) {
    if (typeof raw['baseline'] !== 'string' || raw['baseline'].trim().length === 0) {
      problems.push(`${source}: "baseline" must be a path`);
    } else {
      config.baseline = raw['baseline'];
    }
  }

  if (raw['strict'] !== undefined) {
    if (typeof raw['strict'] !== 'boolean') problems.push(`${source}: "strict" must be true or false`);
    else config.strict = raw['strict'];
  }

  if (raw['ratchet'] !== undefined) {
    if (typeof raw['ratchet'] !== 'boolean') problems.push(`${source}: "ratchet" must be true or false`);
    else config.ratchet = raw['ratchet'];
  }

  if (raw['maxRelated'] !== undefined) {
    const value = raw['maxRelated'];
    // `Number.isInteger` is false for anything but a number, so the `typeof`
    // only narrows the type for `value < 0`, and its mutant is equivalent.
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      problems.push(`${source}: "maxRelated" must be a non-negative whole number`);
    } else {
      config.maxRelated = value;
    }
  }

  if (raw['severities'] !== undefined) {
    const value = raw['severities'];
    if (!isRecord(value)) {
      problems.push(`${source}: "severities" must be an object of rule to severity`);
    } else {
      const severities: Partial<Record<AnyRuleId, Severity>> = {};
      for (const [rule, level] of Object.entries(value)) {
        // A project rule is named here by its full id, `project:no-drafts`, the
        // same spelling `--rule` takes and a report prints. Whether one exists
        // is checked below, once both halves of the file have been read.
        if (!RULE_IDS.includes(rule as RuleId) && !isProjectRule(rule as AnyRuleId)) {
          problems.push(`${source}: unknown rule "${rule}" in "severities"`);
          continue;
        }
        const severity = severityNamed(level);
        if (severity === null) {
          problems.push(`${source}: "severities.${rule}" must be error, warn, info or off`);
          continue;
        }
        severities[rule as AnyRuleId] = severity;
      }
      config.severities = severities;
    }
  }

  config.checklists = strings('checklists');
  config.ledgers = strings('ledgers');
  if (raw['gitRef'] !== undefined) {
    const ref = raw['gitRef'];
    // A ref that opens with a dash is an option to git, whatever it was meant as.
    // A ref of spaces alone is one with space around it.
    if (typeof ref !== 'string' || ref.length === 0 || ref.trim() !== ref || ref.startsWith('-')) {
      problems.push(`${source}: "gitRef" must be a branch, a tag or a commit, such as "origin/main"`);
    } else {
      config.gitRef = ref;
    }
  }

  if (raw['orientation'] !== undefined) {
    const orientation = readOrientation(raw['orientation'], source, problems);
    if (orientation !== null) config.orientation = orientation;
  }

  if (raw['protocols'] !== undefined) {
    const protocols = readProtocols(raw['protocols'], source, problems);
    if (protocols !== null) config.protocols = protocols;
  }

  if (raw['registers'] !== undefined) {
    const registers = readRegisters(raw['registers'], source, problems);
    if (registers !== null) config.registers = registers;
  }

  if (raw['claims'] !== undefined) {
    const claims = readClaims(raw['claims'], source, problems);
    if (claims !== null) config.claims = claims;
  }

  const compiled = raw['rules'] === undefined ? null : compileProjectRules(raw['rules'], source);
  if (compiled !== null) {
    problems.push(...compiled.problems);
    config.rules = compiled.rules;
  }

  // A severity naming a project rule that nothing defines is a line that will
  // never do anything, and reading like it does is the one thing a
  // configuration file must not be allowed to do. (A fallback seeded with
  // something that is not a rule defines no id, so that mutant is equivalent.)
  const defined = new Set<string>((compiled?.rules ?? []).map((rule) => rule.id));
  for (const rule of Object.keys(config.severities ?? {})) {
    if (!isProjectRule(rule as AnyRuleId) || defined.has(rule)) continue;
    problems.push(`${source}: "severities.${rule}" names no rule in "rules"`);
  }

  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.has(key)) problems.push(`${source}: unknown key "${key}"`);
  }

  return { config, source, problems };
}

/**
 * Whether a pattern of `ignoreStatus` starts with a `!`. Neither spec-graph
 * nor spec-guard takes one in this key, or `.`: each refuses it, so every
 * list both accept names the same documents (spec-core ADR-0005). Every
 * other list here reads a `!` as taking back a match.
 */
export function isNegation(pattern: string): boolean {
  return pattern.trim().startsWith('!');
}

/** What `ignoreStatus` is told about a pattern that starts with a `!`. */
export function negationRefusal(pattern: string): string {
  return `"ignoreStatus" takes no pattern that starts with "!", and "${pattern}" does: neither spec-graph nor spec-guard takes one in this key, so name only the documents whose status is not read`;
}

const KNOWN_KEYS: ReadonlySet<string> = new Set([
  'patterns',
  'ignore',
  'ignoreReferences',
  'families',
  'ignoreFamilies',
  'historyPatterns',
  'ignoreStatus',
  'idScope',
  'anchors',
  'baseline',
  'ratchet',
  'rules',
  'severities',
  'strict',
  'maxRelated',
  'claims',
  'checklists',
  'ledgers',
  'gitRef',
  'registers',
  'protocols',
  'orientation',
  // Tolerated so an editor can be pointed at a schema without being told off.
  '$schema',
]);

/**
 * Reads `claims`: patterns for the documents that hold claims, and each label
 * with the state it means, in the words `@spec-item state=` takes. A part that
 * is missing, empty or names no state is a problem, and the whole of `claims`
 * is left out then, since half of it would read claims by a guess (ADR-0024).
 */
function readClaims(value: unknown, source: string, problems: string[]): ClaimsConfig | null {
  if (!isRecord(value)) {
    problems.push(`${source}: "claims" must be an object such as { "files": ["spec/*.md"], "labels": { "Implemented": "done", "Specified": "open" } }`);
    return null;
  }
  const before = problems.length;
  const files = value['files'];
  if (!Array.isArray(files) || files.length === 0 || files.some((entry) => typeof entry !== 'string' || entry.trim().length === 0)) {
    problems.push(`${source}: "claims.files" must be a non-empty array of patterns`);
  }
  const labels = value['labels'];
  if (!isRecord(labels) || Object.keys(labels).length === 0) {
    problems.push(`${source}: "claims.labels" must be an object of label to state, such as { "Implemented": "done", "Specified": "open" }`);
  } else {
    for (const [label, word] of Object.entries(labels)) {
      if (label.length === 0 || label !== label.trim()) {
        problems.push(`${source}: "claims.labels" has "${label}", and a label is the word a claim's code span holds, with no space around it`);
      }
      if (typeof word !== 'string' || dispositionOfStateWord(word) === undefined) {
        problems.push(`${source}: "claims.labels.${label}" must be a state, one of ${KNOWN_STATE_WORDS.join(', ')}`);
      }
    }
  }
  for (const key of Object.keys(value)) {
    if (key !== 'files' && key !== 'labels') problems.push(`${source}: unknown key "claims.${key}"`);
  }
  return problems.length === before ? { files: files as string[], labels: labels as Record<string, string> } : null;
}

/**
 * Reads `registers`: patterns for the registers, the column a resolution is
 * written in, and each status word with what it asks for. A part that cannot
 * be read leaves the whole of `registers` out, since half of it would hold a
 * row to a guess (ADR-0027).
 */
function readRegisters(value: unknown, source: string, problems: string[]): RegistersConfig | null {
  const example = '{ "files": ["docs/review.md"], "resolution": "Proposed resolution", "statuses": { "open": {}, "done": { "closes": true, "needs": ["citation", "commit"] } } }';
  if (!isRecord(value)) {
    problems.push(`${source}: "registers" must be an object such as ${example}`);
    return null;
  }
  const before = problems.length;
  const files = value['files'];
  if (!Array.isArray(files) || files.length === 0 || files.some((entry) => typeof entry !== 'string' || entry.trim().length === 0)) {
    problems.push(`${source}: "registers.files" must be a non-empty array of patterns`);
  }
  const resolution = value['resolution'];
  if (resolution !== undefined && (typeof resolution !== 'string' || resolution.trim().length === 0)) {
    problems.push(`${source}: "registers.resolution" must be the header of the column a resolution is written in`);
  }
  const statuses = value['statuses'];
  let asksResolution = false;
  if (!isRecord(statuses) || Object.keys(statuses).length === 0) {
    problems.push(`${source}: "registers.statuses" must be an object of status word to what it asks for, such as ${example}`);
  } else {
    for (const [word, status] of Object.entries(statuses)) {
      const at = `${source}: "registers.statuses.${word}"`;
      // A status is read as the word a cell opens with, so a key that holds a
      // space or a colon is one no cell could ever say.
      if (!/^[^\s:;,(]+$/.test(word)) problems.push(`${at} is no status word: a status is the word a status cell opens with`);
      if (!isRecord(status)) {
        problems.push(`${at} must be an object, {} for a status that asks for nothing`);
        continue;
      }
      for (const key of Object.keys(status)) {
        if (key !== 'closes' && key !== 'needs') problems.push(`${at} has an unknown key "${key}"`);
      }
      if (status['closes'] !== undefined && typeof status['closes'] !== 'boolean') problems.push(`${at}.closes must be true or false`);
      const needs = status['needs'];
      if (needs !== undefined && (!Array.isArray(needs) || needs.some((need) => !(REGISTER_NEEDS as readonly unknown[]).includes(need)))) {
        problems.push(`${at}.needs must list some of ${REGISTER_NEEDS.join(', ')}`);
      } else if (Array.isArray(needs) && needs.includes('resolution')) {
        asksResolution = true;
      }
    }
  }
  if (asksResolution && resolution === undefined) {
    problems.push(`${source}: a status in "registers.statuses" needs a resolution, and "registers.resolution" names no column to read it in`);
  }
  const untargeted = value['untargeted'];
  // One value, so that an open row with no target blocks only what the
  // configuration said it blocks (ADR-0032).
  if (untargeted !== undefined && untargeted !== 'major') {
    problems.push(`${source}: "registers.untargeted" must be "major", for an open row with no release target to block the next major release`);
  }
  const form = value['form'];
  // Two values, so that a register is held to the form only where the
  // configuration says it is (ADR-0036).
  if (form !== undefined && form !== 'any' && form !== 'strict') {
    problems.push(`${source}: "registers.form" must be "any" or "strict", for each register to be held to a form GitHub renders as it is read`);
  }
  for (const key of Object.keys(value)) {
    if (key !== 'files' && key !== 'resolution' && key !== 'statuses' && key !== 'untargeted' && key !== 'form') problems.push(`${source}: unknown key "registers.${key}"`);
  }
  if (problems.length !== before) return null;
  return {
    files: files as string[],
    ...(typeof resolution === 'string' ? { resolution } : {}),
    // Each status was read above: an object, its `closes` a boolean, its
    // `needs` some of the three.
    statuses: statuses as RegistersConfig['statuses'],
    ...(untargeted === 'major' ? { untargeted } : {}),
    ...(form === 'any' || form === 'strict' ? { form } : {}),
  };
}

/**
 * Reads `protocols`: patterns for the documents, the heading whose sections
 * are protocols, the field that holds a result, the fields each must write,
 * and the labels of the claims that must cite one. A part that cannot be read
 * leaves the whole of it out (ADR-0028).
 */
function readProtocols(value: unknown, source: string, problems: string[]): ProtocolsConfig | null {
  const example = '{ "files": ["ROADMAP.md"], "heading": "Measurement protocols", "result": "Last result" }';
  if (!isRecord(value)) {
    problems.push(`${source}: "protocols" must be an object such as ${example}`);
    return null;
  }
  const before = problems.length;
  const words = (entry: unknown): boolean => Array.isArray(entry) && entry.every((word) => typeof word === 'string' && word.trim().length > 0);
  const files = value['files'];
  const heading = value['heading'];
  const result = value['result'];
  if (!words(files) || (files as unknown[]).length === 0) problems.push(`${source}: "protocols.files" must be a non-empty array of patterns`);
  for (const key of ['heading', 'result']) {
    const text = value[key];
    if (typeof text !== 'string' || text.trim().length === 0) problems.push(`${source}: "protocols.${key}" must name ${key === 'heading' ? 'the heading the protocols are written under' : 'the field a result is written in'}`);
  }
  const fields = value['fields'];
  if (fields !== undefined && (!isRecord(fields) || !Object.values(fields).every(words))) {
    problems.push(`${source}: "protocols.fields" must be an object of protocol anchor, or "*" for every protocol, to the fields it must write`);
  }
  const claims = value['claims'];
  if (claims !== undefined && !words(claims)) problems.push(`${source}: "protocols.claims" must be an array of labels`);
  for (const key of Object.keys(value)) {
    if (!['files', 'heading', 'result', 'fields', 'claims'].includes(key)) problems.push(`${source}: unknown key "protocols.${key}"`);
  }
  if (problems.length !== before) return null;
  return {
    files: files as string[],
    heading: heading as string,
    result: result as string,
    ...(fields === undefined ? {} : { fields: fields as Record<string, string[]> }),
    ...(claims === undefined ? {} : { claims: claims as string[] }),
  };
}

/**
 * Reads `orientation`: patterns for the documents, the extensions that make
 * a token a path, the roots a bare file name is looked for in, and whether
 * fenced shell blocks are read for their commands. A part
 * that cannot be read leaves the whole of it out (ADR-0029).
 */
function readOrientation(value: unknown, source: string, problems: string[]): OrientationConfig | null {
  if (!isRecord(value)) {
    problems.push(`${source}: "orientation" must be an object such as { "files": ["CLAUDE.md"], "extensions": [".md"], "roots": ["spec"] }`);
    return null;
  }
  const before = problems.length;
  const words = (entry: unknown): entry is string[] => Array.isArray(entry) && entry.every((word) => typeof word === 'string' && word.trim().length > 0);
  const files = value['files'];
  if (!words(files) || files.length === 0) problems.push(`${source}: "orientation.files" must be a non-empty array of patterns`);
  const extensions = value['extensions'];
  if (extensions !== undefined && (!words(extensions) || extensions.some((extension) => !/^\.[^./\s]+$/.test(extension)))) {
    problems.push(`${source}: "orientation.extensions" must be extensions, each a dot and a name, such as ".md"`);
  }
  const roots = value['roots'];
  if (roots !== undefined && !words(roots)) problems.push(`${source}: "orientation.roots" must be an array of directories`);
  const fences = value['fences'];
  if (fences !== undefined && typeof fences !== 'boolean') problems.push(`${source}: "orientation.fences" must be true, to read the commands of fenced shell blocks, or false`);
  for (const key of Object.keys(value)) {
    if (!['files', 'extensions', 'roots', 'fences'].includes(key)) problems.push(`${source}: unknown key "orientation.${key}"`);
  }
  if (problems.length !== before) return null;
  return {
    files: files as string[],
    ...(extensions === undefined ? {} : { extensions: extensions as string[] }),
    ...(roots === undefined ? {} : { roots: roots as string[] }),
    ...(fences === undefined ? {} : { fences: fences as boolean }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tryRead(read: (path: string) => string, path: string): string | null {
  try {
    return withoutBom(read(path));
  } catch {
    // package.json is the one file still read this way, and its reader
    // passes over a text that does not parse as it does over no file: the
    // mutant that answers nothing here is equivalent.
    return null;
  }
}

/**
 * Drops a leading byte-order mark.
 *
 * `JSON.parse` rejects one, and several Windows editors write one by default -
 * a config that silently stops applying because of an invisible first character
 * is the worst kind of configuration bug.
 */
function withoutBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function defaultRead(path: string): string {
  return readFileSync(path, 'utf8');
}
