import { describe, expect, it } from 'vitest';

import type { Source } from '../src/runner.js';

/**
 * Four times the input visits about four times the elements: no stage may
 * take longer than what it reads (AGENTS.md).
 *
 * A guard on the shape of the cost, which a bound in seconds cannot hold.
 * Three stages grew with the square of their input, and a bound in seconds
 * caught none: each reading of a citation was compared with every one before
 * it, an anchor that addresses nothing asked every node of the graph which
 * were under its document - two in each of 8,000 documents took 42.5
 * seconds, and 3.2 without them - and each reference and item walked every
 * heading above it for its section.
 *
 * Counted, not timed. The ratio of two timings held the shape on a quiet
 * machine and not on a busy one: a stage that reads 4.4 here read 9.6 on a
 * macOS runner, past a bar of 8, and a check every pull request needs cannot
 * be one a neighbour on the runner fails. A count is the same on every
 * machine and every run. While the stage runs, and only then, the built-ins
 * a loop over the input goes through are replaced by ones that count: each
 * step of an iterator over an array, a map, a set, a string or a regular
 * expression's matches, each call of a callback an array, a map or a set
 * makes, and each element `indexOf`, `lastIndexOf` or `includes` passes
 * over. That is a loop however it is written but an indexed `for`, and the
 * body of one of those visits something.
 *
 * The marker reader walks one text, so for it alone three more things count:
 * each call of `charAt`, each character a regular expression's search passes,
 * and for every other method of a string the string's length, since it may
 * read all of it. Over a whole file they would hide what is held there: the
 * scan's own searches are most of what they count, and with them the walk
 * over every heading above each reference reads 4.5, under the bar.
 *
 * A stage in proportion to its input reads 4.0 here. One changelog of
 * 1,000 lines and one of 4,000 read 15.3 before the readings were compared
 * by key, and 6.3 until the section was looked up; the anchors read 15.9
 * before they were. The bar is 6: a count does not vary, so the bar leaves
 * no room for noise, only for a sort, whose comparisons grow by 5 at most at
 * these sizes.
 *
 * The mutation suite leaves this file out (vitest.mutation.config.ts):
 * replacing an iterator's `next` ends the engine's fast path for every loop of
 * its kind, for the rest of the worker's life, and a worker of a mutation run
 * runs the suite once for each mutant.
 *
 * The pipeline is imported inside each test: a module that throws while it
 * loads fails no test.
 */

type Method = (this: unknown, ...args: unknown[]) => unknown;

/** Iterators of each kind a loop over the input can step through. */
const iterators = (): object[] => [[][Symbol.iterator](), new Map().entries(), new Set().values(), ''[Symbol.iterator](), ''.matchAll(/x/g)];

const CALLBACKS = ['every', 'some', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'forEach', 'map', 'reduce', 'reduceRight', 'sort'];

const SEARCHES = ['indexOf', 'lastIndexOf', 'includes'];

/** The methods of a string that may read all of it: every one but `charAt`, which reads one character, and the two that read none. */
const STRING_METHODS = Object.getOwnPropertyNames(String.prototype).filter(
  (name) => !['constructor', 'length', 'charAt', 'toString', 'valueOf'].includes(name),
);

/** What counts for the marker reader alone. */
interface Counting {
  /** Whether each call of `charAt` counts, and each character a search passes. */
  readonly characters?: boolean;
  /** Whether any other method of a string counts the string's length. */
  readonly strings?: boolean;
}

/** The expressions the last stage counted by its characters ran, each with the length of the longest text it was run over. */
const ran = new Map<string, number>();

/** Whether an expression holds `*`, `+` or `{n,}`, neither escaped nor in a class. */
const isOpen = (source: string): boolean => /[*+]|\{\d+,\}/.test(source.replace(/\\.|\[(?:\\.|[^\]\\])*\]/g, 'c'));

/** The elements a stage visits, by the built-ins it visits them through. */
function visits(stage: () => unknown, { characters = false, strings = false }: Counting = {}): number {
  let count = 0;
  const restore: (() => void)[] = [];
  const replace = (owner: object, name: string, wrap: (original: Method) => Method): void => {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name)!;
    restore.push(() => Object.defineProperty(owner, name, descriptor));
    Object.defineProperty(owner, name, { ...descriptor, value: wrap(descriptor.value as Method) });
  };
  const counted = (original: Method): Method =>
    function (this: unknown, ...args: unknown[]) {
      count += 1;
      return original.apply(this, args);
    };
  // The callback is swapped in place in the arguments, never spread into a
  // new list: a spread steps an array iterator, and would count itself.
  const countingCallbacks = (original: Method): Method =>
    function (this: unknown, ...args: unknown[]) {
      if (typeof args[0] === 'function') args[0] = counted(args[0] as Method);
      return original.apply(this, args);
    };
  for (const iterator of iterators()) replace(Object.getPrototypeOf(iterator) as object, 'next', counted);
  for (const name of CALLBACKS) replace(Array.prototype, name, countingCallbacks);
  replace(Map.prototype, 'forEach', countingCallbacks);
  replace(Set.prototype, 'forEach', countingCallbacks);
  for (const name of SEARCHES) {
    replace(Array.prototype, name, (original) =>
      function (this: unknown, ...args: unknown[]) {
        count += (this as readonly unknown[]).length;
        return original.apply(this, args);
      },
    );
  }
  if (strings) {
    for (const name of STRING_METHODS) {
      replace(String.prototype, name, (original) =>
        function (this: unknown, ...args: unknown[]) {
          count += (this as string).length;
          return original.apply(this, args);
        },
      );
    }
  }
  if (characters) {
    replace(String.prototype, 'charAt', counted);
    // `test`, and `replace`, `matchAll` and the like of a string, go through
    // `exec` too. A sticky expression searches nothing: what it reads is where
    // it stands, and bounded where it holds no open quantifier.
    replace(RegExp.prototype, 'exec', (original) =>
      function (this: unknown, ...args: unknown[]) {
        const pattern = this as RegExp;
        const text = args[0] as string;
        const from = pattern.global || pattern.sticky ? pattern.lastIndex : 0;
        const m = original.apply(this, args) as RegExpExecArray | null;
        if (!pattern.sticky) count += (m === null ? text.length : m.index + m[0].length) - from;
        ran.set(pattern.source, Math.max(ran.get(pattern.source) ?? 0, text.length));
        return m;
      },
    );
  }
  try {
    ran.clear();
    count = 0;
    stage();
    return count;
  } finally {
    for (const undo of restore.reverse()) undo();
  }
}

/** The elements a stage visits on the larger input over those on the smaller. */
const growth = <T>(small: T, large: T, stage: (input: T) => unknown, counting?: Counting): number =>
  visits(() => stage(large), counting) / visits(() => stage(small), counting);

/** One file of many lines, each with a link and several identifiers in prose. */
const changelog = (lines: number): Source => {
  const text = ['# Changelog', ''];
  for (let line = 0; line < lines; line += 1) {
    if (line % 20 === 0) text.push('', `## ${line / 20}.0.0`, '');
    text.push(`- Fixed the parser for RFC ${7000 + line} (see [notes](docs/n${line}.md), GHSA-${line}, ADR-${line % 50}).`);
  }
  return { path: 'CHANGELOG.md', text: `${text.join('\n')}\n` };
};

/** Documents with items, each linking to anchors no document has. */
const anchors = (documents: number): Source[] =>
  Array.from({ length: documents }, (_, at) => ({
    path: `docs/d${at}.md`,
    text: [
      `# D${at}`,
      '',
      '## Open Questions',
      '',
      ...Array.from({ length: 4 }, (_, item) => `- [ ] Question ${item}?`),
      '',
      ...Array.from({ length: 8 }, (_, link) => `See [${link}](d${(at + link + 1) % documents}.md#nowhere-${link}).`),
      '',
    ].join('\n'),
  }));

describe('four times the input', () => {
  it('visits about four times the elements to read one file', async () => {
    const { extractSpecifications } = await import('../src/extract.js');
    expect(growth(changelog(1000), changelog(4000), extractSpecifications)).toBeLessThan(6);
  });

  it('visits about four times the elements to resolve anchors that address nothing', async () => {
    const { extractSpecifications } = await import('../src/extract.js');
    const { resolveCorpus } = await import('../src/resolve.js');
    const read = (sources: Source[]) => sources.flatMap((source) => extractSpecifications(source));
    const small = read(anchors(300));
    const large = read(anchors(1200));
    expect(growth(small, large, resolveCorpus)).toBeLessThan(6);
  });
});

describe('the count', () => {
  const values = (size: number): string[] => Array.from({ length: size }, (_, at) => `value-${at}`);

  it('sees a loop over everything kept before, in each way the two stages wrote one', () => {
    // As readings were compared before the fix: each against those kept.
    const findIndex = (input: readonly string[]) => {
      const kept: string[] = [];
      for (const value of input) if (kept.findIndex((other) => other === value) === -1) kept.push(value);
    };
    // As an anchor that addressed nothing asked every node of the graph.
    const spread = (input: readonly string[]) => {
      const nodes = new Map(input.map((value) => [value, value]));
      for (const value of input) [...nodes.keys()].filter((id) => id.startsWith(value));
    };
    const includes = (input: readonly string[]) => {
      const kept: string[] = [];
      for (const value of input) if (!kept.includes(value)) kept.push(value);
    };
    const matches = (input: readonly string[]) => {
      const text = input.join(' ');
      for (const value of input) [...text.matchAll(new RegExp(value.slice(0, 5), 'g'))];
    };
    for (const stage of [findIndex, spread, includes, matches]) expect(growth(values(50), values(200), stage), stage.name).toBeGreaterThan(12);
  });

  it('sees a text read again from each of its characters, in each way that counts for the marker reader', () => {
    const again = (read: (text: string, at: number) => void) => (text: string) => {
      for (let at = 0; at < text.length; at += 1) read(text, at);
    };
    const ways = {
      charAt: again((text, at) => { for (let to = at; to < text.length; to += 1) text.charAt(to); }),
      slice: again((text, at) => text.slice(at)),
      'a search that finds nothing': again((text, at) => { const search = /x/g; search.lastIndex = at; search.exec(text); }),
      'a search that finds the end': again((text, at) => { const search = /$/g; search.lastIndex = at; search.test(text); }),
    };
    for (const [way, stage] of Object.entries(ways)) expect(growth(' '.repeat(50), ' '.repeat(200), stage, { characters: true, strings: true }), way).toBeGreaterThan(12);
  });

  it('notes each expression run with the longest text it was run over, and tells an open one', () => {
    visits(() => [/a+/.test('aa'), /a+/.test('a'), 'bb'.replace(/b/y, '')], { characters: true });
    expect([...ran]).toEqual([['a+', 2], ['b', 2]]);
    expect(['a*', 'a+', 'a{2,}', '[ab]+', '\\s*'].filter((source) => !isOpen(source))).toEqual([]);
    expect(['a', '\\*', '[*+]', 'a{1,9}', 'a?', '[\\]*]'].filter(isOpen)).toEqual([]);
  });

  it('reads a loop in proportion to its input as four', () => {
    const tallied = (input: readonly string[]) => {
      const kept = new Map<string, number>();
      for (const value of input) kept.set(value, (kept.get(value) ?? 0) + 1);
      [...kept.values()].filter((count) => count > 1);
    };
    // Each loop takes one step more than its input, the step that ends it.
    expect(growth(values(50), values(200), tallied)).toBeCloseTo(4, 1);
  });

  it('is the same on every run', async () => {
    const { extractSpecifications } = await import('../src/extract.js');
    const source = changelog(100);
    expect(visits(() => extractSpecifications(source))).toBe(visits(() => extractSpecifications(source)));
  });

  it('puts back every built-in it replaced, when the stage throws too', () => {
    const owners = [...iterators().map((iterator) => Object.getPrototypeOf(iterator) as object), Array.prototype, Map.prototype, Set.prototype, String.prototype, RegExp.prototype];
    // Compared one by one: a map of Array.prototype's descriptors has a
    // `Symbol.iterator` key of its own, and `toEqual` takes it for an iterable.
    const properties = owners.flatMap((owner) => Reflect.ownKeys(owner).map((key) => ({ owner, key, value: Object.getOwnPropertyDescriptor(owner, key)!.value as unknown })));
    expect(() =>
      visits(() => {
        throw new Error('the stage failed');
      }, { characters: true, strings: true }),
    ).toThrow('the stage failed');
    expect(properties.filter(({ owner, key, value }) => !Object.is(Object.getOwnPropertyDescriptor(owner, key)!.value, value)).map(({ key }) => String(key))).toEqual([]);
    expect(properties.length).toBeGreaterThan(CALLBACKS.length + SEARCHES.length + STRING_METHODS.length);
  });
});

/**
 * The bodies the marker reader takes, with code and comments blanked: a blank
 * is what can be read again for each way of sharing out the run it stands in,
 * and a line end is where a statement can start each time. The expression
 * these were read by until 0.32.0 took 35 seconds over one code span of 4,000
 * characters, 4 to 7 over a comment or fence of 200 lines, and four times as
 * long for each more list marker with four blanks (ADR-0017, amended
 * 2026-12-23).
 *
 * Four things are asked of each, in this order. No expression run over the
 * body holds an open quantifier: such a one reads on without a bound, and the
 * count does not see how far. It is asked over the smaller body, which any
 * expression ends, and first, because the larger body can hang one. Every
 * blank was read through what is counted: a reader that indexed the body
 * would count nothing, and grow by nothing. Four times the body is about four
 * times the count. And the marker each ends with is found where it stands,
 * after a hundred times the run too: a reader that gave up on a long run, or
 * late in a long body, would be quick.
 */
describe('four times the blanks in an item', () => {
  const code = "  const value = await store.read('key', { fresh: true });";
  const lines = (first: string, open: string, n: number, close: string): string => [first, open, ...Array<string>(n).fill(code), close, '  Done: yes.'].join('\n');
  const items: Readonly<Record<string, { readonly text: (n: number) => string; readonly small: number }>> = {
    'a long code span after a sentence': { text: (n) => `- [ ] Ship it. \`${'x'.repeat(n)}\` is the key. Done: yes.`, small: 200 },
    'a long code span that opens the item': { text: (n) => `- [ ] \`${'x'.repeat(n)}\` is the key. Done: yes.`, small: 200 },
    'a long code span after a marker': { text: (n) => `- [ ] Ship it. Done \`${'x'.repeat(n)}\`: yes.`, small: 200 },
    'a long fence after a sentence': { text: (n) => lines('- [ ] Ship it.', '\n  ```ts', n, '  ```'), small: 10 },
    'a long fence after no stop': { text: (n) => lines('- [ ] Ship it', '\n  ```ts', n, '  ```'), small: 10 },
    'a long comment after a sentence': { text: (n) => lines('- [ ] Ship it.', '  <!--', n, '  -->'), small: 10 },
    'list markers with several blanks': { text: (n) => `- [ ] ${'-    '.repeat(n)}Done: yes.`, small: 6 },
    'numbers, each with a stop': { text: (n) => `- [ ] ${'1. '.repeat(n)}Done: yes.`, small: 60 },
    'markers in brackets that never close': { text: (n) => `- [ ] ${'(OBE '.repeat(n)} go. Done: yes.`, small: 60 },
  };

  it.each(Object.entries(items))('reads the characters of %s about four times', async (_, { text, small }) => {
    const { scanMarkdown } = await import('../src/markdown.js');
    const { createLineIndex } = await import('../src/source.js');
    const { findMarkers, resolveItemState } = await import('../src/state.js');
    const inputOf = (n: number) => {
      const scanned = scanMarkdown(text(n));
      return { file: 'test.md', index: createLineIndex(scanned.text), item: scanned.listItems[0]!, section: [], directive: null, inObligationSection: false };
    };
    const [less, more] = [inputOf(small), inputOf(4 * small)];
    const body = less.item.maskedBody;
    expect(more.item.maskedBody.length).toBeGreaterThan(3 * body.length);

    const read = visits(() => resolveItemState(less), { characters: true });
    expect([...ran].filter(([source, over]) => over >= body.length / 2 && isOpen(source))).toEqual([]);
    expect(read).toBeGreaterThan(body.replace(/\S/g, '').length);
    expect(growth(less, more, resolveItemState, { characters: true, strings: true })).toBeLessThan(6);
    for (const { item: { maskedBody } } of [less, more, inputOf(100 * small)]) {
      expect(findMarkers(maskedBody).at(-1)).toMatchObject({ raw: 'Done', start: maskedBody.lastIndexOf('Done') });
    }
  });
});
