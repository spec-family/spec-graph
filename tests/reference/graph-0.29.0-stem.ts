/**
 * spec-graph 0.29.0's reading of a file's stem and directory, frozen: the
 * oracle `records` is held to (P2, P3). Copied from spec-graph's
 * `src/identity.ts` at v0.29.0 (76b8b16), lines 26-45, 92-100, 185-206,
 * 405-418 and 463-476, with only what reads a stem kept and nothing
 * rewritten. Never edit it to agree with `records`: a difference is the
 * finding.
 */

export const FAMILY_DIRECTORIES: ReadonlyMap<string, string> = new Map([
  ['adr', 'ADR'],
  ['adrs', 'ADR'],
  ['architecture-decisions', 'ADR'],
  ['decision-records', 'ADR'],
  ['decisions', 'ADR'],
  ['rfc', 'RFC'],
  ['rfcs', 'RFC'],
  ['kep', 'KEP'],
  ['keps', 'KEP'],
  ['enhancements', 'KEP'],
  ['proposal', 'PROPOSAL'],
  ['proposals', 'PROPOSAL'],
  ['design', 'DESIGN'],
  ['designs', 'DESIGN'],
  ['prd', 'PRD'],
  ['prds', 'PRD'],
  ['spec', 'SPEC'],
  ['specs', 'SPEC'],
]);

export const NOT_A_FAMILY_OF_DOCUMENTS: ReadonlySet<string> = new Set(['phase', 'stage', 'sprint', 'week', 'part', 'chapter', 'v']);

const PREFIXED_ID = /^([A-Za-z][A-Za-z0-9_]{0,15}?)[\s._-]*(\d{1,6})$/;
const BARE_NUMBER = /^#?(\d{1,6})$/;

export function isFamilyDirectory(name: string): boolean {
  return FAMILY_DIRECTORIES.has(name.toLowerCase());
}

export function familyFromPath(posixPath: string): string | null {
  const segments = posixPath.toLowerCase().split('/');
  for (let i = segments.length - 2; i >= 0; i -= 1) {
    const found = FAMILY_DIRECTORIES.get(segments[i] as string);
    if (found) return found;
  }
  return null;
}

function leadingToken(stem: string): string {
  const prefixed = /^([A-Za-z]{1,15}[\s._-]?\d{1,6})(?:[\s._-]|$)/.exec(stem);
  if (prefixed) return prefixed[1] as string;
  const bare = /^(\d{1,6})(?:[\s._-]|$)/.exec(stem);
  if (bare) return bare[1] as string;
  return stem;
}

function unlessAPart(token: string | null): string | null {
  if (token === null) return null;
  const family = PREFIXED_ID.exec(token.trim())?.[1];
  return family !== undefined && NOT_A_FAMILY_OF_DOCUMENTS.has(family.toLowerCase()) ? null : token;
}

/**
 * The candidate `identify` takes from a file's stem: `consider(unlessAPart(leadingToken(stem)), true)`,
 * with the family as the prefix matched upper-cased, and null for a bare number, which takes its
 * directory's family there.
 */
export function stemCandidate(stem: string): { family: string | null; digits: string } | null {
  const raw = unlessAPart(leadingToken(stem));
  if (!raw) return null;
  const cleaned = raw.trim();
  const prefixed = PREFIXED_ID.exec(cleaned);
  if (prefixed) return { family: (prefixed[1] as string).toUpperCase(), digits: prefixed[2] as string };
  const bare = BARE_NUMBER.exec(cleaned);
  if (bare) return { family: null, digits: bare[1] as string };
  return null;
}
