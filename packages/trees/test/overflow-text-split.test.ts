import { describe, expect, test } from 'bun:test';

import { splitCenter, splitExtension } from '../src/components/OverflowText';

// Keep spaces inside a segment where possible (issue #744).
function boundaryIsWhitespaceFree([first, second]: [string, string]): boolean {
  const before = first[first.length - 1];
  const after = second[0];
  const isSpace = (c: string | undefined) => c !== undefined && /\s/.test(c);
  return !isSpace(before) && !isSpace(after);
}

describe('splitExtension whitespace boundary (issue #744)', () => {
  test('dotless name with a mid-string space does not split on the space', () => {
    // "Hello world" is 11 chars; the naive center split is index 6, which
    // leaves "Hello " with a trailing space that collapses on render.
    const result = splitExtension('Hello world');
    expect(result.join('')).toBe('Hello world');
    expect(boundaryIsWhitespaceFree(result)).toBe(true);
  });

  test('shorter dotless name with a space keeps the space interior', () => {
    const result = splitExtension('my file');
    expect(result.join('')).toBe('my file');
    expect(boundaryIsWhitespaceFree(result)).toBe(true);
  });

  test('multi-word dotless name avoids a whitespace boundary', () => {
    const result = splitExtension('Hello world wide web');
    expect(result.join('')).toBe('Hello world wide web');
    expect(boundaryIsWhitespaceFree(result)).toBe(true);
  });

  test('name with a dot still splits at the extension', () => {
    // Splits after the final dot, and the dot boundary is not whitespace.
    const result = splitExtension('my file.txt');
    expect(result).toEqual(['my file.', 'txt']);
    expect(boundaryIsWhitespaceFree(result)).toBe(true);
  });

  test('name with multiple dots splits at the last dot', () => {
    expect(splitExtension('archive.tar.gz')).toEqual(['archive.tar.', 'gz']);
  });

  test('round-trips the original contents for spaced names', () => {
    for (const name of ['Hello world', 'a quick brown fox', 'one two']) {
      expect(splitExtension(name).join('')).toBe(name);
    }
  });
});

describe('splitCenter whitespace boundary (issue #744)', () => {
  test('dotless spaced name does not split on the space', () => {
    const result = splitCenter('Hello world');
    expect(result.join('')).toBe('Hello world');
    expect(boundaryIsWhitespaceFree(result)).toBe(true);
  });

  test('name without spaces still splits near the center', () => {
    expect(splitCenter('abcdef')).toEqual(['abc', 'def']);
  });
});

describe('filename split priority', () => {
  test('bounds the retained portion of long names without an extension', () => {
    expect(splitExtension('extra-long-identifier')).toEqual([
      'extra-long-ident',
      'ifier',
    ]);
    expect(
      splitExtension('extra-long-identifier.ts', { priority: 'start' })
    ).toEqual(['extra', '-long-identifier.ts']);
    expect(splitExtension('.gitignore')).toEqual(['.giti', 'gnore']);
    expect(splitExtension('archive.1234567890')).toEqual([
      'archive.',
      '1234567890',
    ]);
    expect(splitExtension('archive.12345678901')).toEqual([
      'archive.123456',
      '78901',
    ]);
    expect(splitExtension('trailing.')).toEqual(['trail', 'ing.']);
  });

  test('keeps graphemes, contextual forms and bidirectional runs together', () => {
    expect(splitCenter('ab👩🏽‍💻cd')).toEqual(['ab', '👩🏽‍💻cd']);
    expect(splitExtension('abcde\u0301fgh', { priority: 'start' })).toEqual([
      'abcd',
      'e\u0301fgh',
    ]);
    expect(splitExtension('קובץ-בדיקה-123')).toEqual(['קובץ-בדיקה-123', '']);
    expect(splitExtension('إعدادات-المستخدم.ts')).toEqual([
      'إعدادات-المستخدم.',
      'ts',
    ]);
  });
});
