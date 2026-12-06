import { expect, test } from 'bun:test';

import { parseDiffFromFile, parsePatchFiles, splitWithNewlines } from '../src';
import { hydratePartialDiff } from '../src/utils/hydratePartialDiff';

test('splits like the former LF lookbehind, including empty and unterminated lines', () => {
  for (const contents of [
    '',
    '\n\n',
    'a\r\nb\n\nc\rd\r',
    'é\u2028🍋\n\ud800\n',
    'start\n' + 'x'.repeat(100_000),
  ]) {
    expect(splitWithNewlines(contents)).toEqual(contents.split(/(?<=\n)/));
  }
});

test('single-line inputs do not replace the last regex input', () => {
  for (const contents of ['one', 'one\n', 'one\r\n']) {
    const previous = RegExp.input;
    const lines = splitWithNewlines(contents);
    expect(RegExp.input).toBe(previous);
    expect(lines).toEqual([contents]);
  }
});

test('empty files have no rows when parsed or hydrated', () => {
  const oldFile = { name: 'file', contents: 'a\n' };
  const newFile = { name: 'file', contents: '' };
  const diff = parseDiffFromFile(oldFile, newFile);
  expect(diff.additionLines).toEqual([]);
  expect(parseDiffFromFile(newFile, oldFile).deletionLines).toEqual([]);
  const partial = parsePatchFiles(
    'diff --git a/file b/file\n--- a/file\n+++ b/file\n@@ -1 +0,0 @@\n-a\n'
  )[0].files[0];
  expect(partial.isPartial).toBe(true);
  const hydrated = hydratePartialDiff('merge', partial, { oldFile, newFile });
  expect(hydrated.isPartial).toBe(false);
  expect(hydrated.deletionLines).toEqual(['a\n']);
  expect(hydrated.additionLines).toEqual([]);
});
