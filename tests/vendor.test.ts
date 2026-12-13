/**
 * The copy of spec-core under src/vendor/ is spec-core's, byte for byte.
 *
 * spec-core is copied into each tool rather than depended on, and the copies
 * stay one library only if nobody edits one in place (spec-core ADR-0001).
 * `VENDOR.json` holds the SHA-256 of every file as it was copied, and this
 * recomputes them: a fix made here instead of in spec-core fails the build here,
 * rather than drifting from every other tool's copy. The way to change a file is
 * to change spec-core and copy it again with its `scripts/vendor.mjs`.
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { compilePattern, PatternError } from '../src/index.js';
import { compileRegex, RegexError } from '../src/vendor/spec-core/pattern/index.js';

const DIRECTORY = 'src/vendor/spec-core';

interface VendorRecord {
  readonly source: string;
  readonly commit: string | null;
  readonly modules: Readonly<Record<string, { readonly files: Readonly<Record<string, string>> }>>;
}

const record = JSON.parse(readFileSync(`${DIRECTORY}/VENDOR.json`, 'utf8')) as VendorRecord;

const sha256 = (path: string): string => `sha256-${createHash('sha256').update(readFileSync(path)).digest('hex')}`;

describe('the vendored spec-core', () => {
  it('names the commit it was copied from', () => {
    // A copy made from a working tree with uncommitted changes records no
    // commit, and then nobody can say which spec-core this is.
    expect(record.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it('holds the modules spec-graph uses, and the ones they import', () => {
    expect(Object.keys(record.modules).sort()).toEqual(['color', 'markdown', 'path', 'pattern', 'records', 'report', 'text']);
  });

  it("carries spec-core's licence, and the package ships it", () => {
    // The tarball's dist/vendor/spec-core/ is spec-core's code, compiled, and
    // MIT asks for its notice to travel with it. tsc copies no licence into
    // dist/, so the package names the one beside the copies.
    expect(readFileSync(`${DIRECTORY}/LICENSE`, 'utf8')).toMatch(/^MIT License/);
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as { files: readonly string[] };
    expect(manifest.files).toContain(`${DIRECTORY}/LICENSE`);
  });

  for (const [module, { files }] of Object.entries(record.modules)) {
    it(`has every file of ${module} exactly as it was copied`, () => {
      const edited = Object.entries(files)
        .filter(([name, hash]) => sha256(`${DIRECTORY}/${module}/${name}`) !== hash)
        .map(([name]) => `${module}/${name}`);
      expect(edited, 'edited in place: change spec-core and copy it again').toEqual([]);
    });

    it(`has no file in ${module} that was not copied`, () => {
      // A file added beside the copies is spec-graph code wearing spec-core's
      // name, and nothing would ever check it against anything.
      expect(readdirSync(`${DIRECTORY}/${module}`).sort()).toEqual(Object.keys(files).sort());
    });
  }
});

describe('the names the matcher was published under here', () => {
  it('are the vendored matcher, not a second copy of it', () => {
    // src/regex.ts moved to spec-core unchanged (ADR-0017), and the API keeps
    // exporting it under the names it had. Two engines would be two answers.
    expect(compilePattern).toBe(compileRegex);
    expect(PatternError).toBe(RegexError);
    expect(() => compilePattern('ab(?=c)')).toThrow(PatternError);
  });
});

/**
 * The mutation gate's scripts are spec-core's too, copied apart from the
 * sources (spec-core's ADR-0010): a re-vendor of one does not move the other,
 * and nothing of them is built into the package. The workflow that runs them
 * is spec-core's at the same commit, which tests/mutation-gate.test.ts holds.
 */
describe("the vendored mutation gate's scripts", () => {
  const SCRIPTS = 'scripts/vendor/spec-core';
  const scripts = JSON.parse(readFileSync(`${SCRIPTS}/VENDOR.json`, 'utf8')) as VendorRecord;

  it('name the commit they were copied from, and hold the one module', () => {
    expect(scripts.source).toBe('https://github.com/spec-family/spec-core');
    expect(scripts.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(scripts.modules)).toEqual(['mutation']);
    expect(readdirSync(SCRIPTS).sort()).toEqual(['LICENSE', 'README.md', 'VENDOR.json', 'mutation']);
  });

  it('are each the file that was copied, and no other', () => {
    const files = scripts.modules['mutation']?.files ?? {};
    expect(Object.keys(files).length).toBeGreaterThan(0);
    expect(Object.entries(files).filter(([name, hash]) => sha256(`${SCRIPTS}/mutation/${name}`) !== hash).map(([name]) => name)).toEqual([]);
    expect(readdirSync(`${SCRIPTS}/mutation`).sort()).toEqual(Object.keys(files).sort());
  });

  it('are not shipped or built here', () => {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as { files: readonly string[] };
    expect(manifest.files.filter((entry) => entry.startsWith('scripts/'))).toEqual([]);
    const build = JSON.parse(readFileSync('tsconfig.build.json', 'utf8')) as { include?: readonly string[] };
    expect(build.include?.every((pattern) => pattern.startsWith('src/'))).toBe(true);
  });
});
