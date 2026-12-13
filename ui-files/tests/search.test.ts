import { describe, expect, it } from 'vitest';

import { groupSearchResults, parseGlobs, splitHighlightSegments, summarizeSearch } from '../src/search';

describe('search helpers', () => {
  it('groups flat matches by file preserving order', () => {
    const grouped = groupSearchResults([
      { path: 'src/a.ts', line: 10, column: 2, text: 'const alpha = 1;' },
      { path: 'src/b.ts', line: 4, column: 1, text: 'alpha()' },
      { path: 'src/a.ts', line: 20, column: 5, text: 'return alpha;' },
    ]);
    expect(grouped).toEqual([
      {
        path: 'src/a.ts',
        matches: [
          { line: 10, column: 2, text: 'const alpha = 1;' },
          { line: 20, column: 5, text: 'return alpha;' },
        ],
      },
      {
        path: 'src/b.ts',
        matches: [{ line: 4, column: 1, text: 'alpha()' }],
      },
    ]);
    expect(summarizeSearch(grouped, false, false)).toBe('3 matches in 2 files');
    expect(summarizeSearch(grouped, true, false)).toBe('3 matches in 2 files (more results truncated)');
    expect(summarizeSearch([], false, true)).toBe('No matches before search timed out.');
  });

  it('parses comma-separated include/exclude globs', () => {
    expect(parseGlobs('src/**, *.rs , , tests/*.ts')).toEqual(['src/**', '*.rs', 'tests/*.ts']);
    expect(parseGlobs('   ')).toEqual([]);
  });

  it('splits lines into safe highlight segments for literal, whole-word and regex queries', () => {
    expect(splitHighlightSegments('hello Hello world', 'hello')).toEqual([
      { text: 'hello', hit: true },
      { text: ' ', hit: false },
      { text: 'Hello', hit: true },
      { text: ' world', hit: false },
    ]);
    expect(splitHighlightSegments('foo foobar foo', 'foo', { wholeWord: true })).toEqual([
      { text: 'foo', hit: true },
      { text: ' foobar ', hit: false },
      { text: 'foo', hit: true },
    ]);
    // Invalid regex degrades safely without throwing.
    expect(splitHighlightSegments('abc', '[unterminated', { regex: true })).toEqual([
      { text: 'abc', hit: false },
    ]);
  });
});
