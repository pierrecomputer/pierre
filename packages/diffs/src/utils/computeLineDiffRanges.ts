import type { ChangeObject } from '@pierre/patches';
import { diffArrays } from 'diff';

import type { DiffLib, LineDiffTypes } from '../types';
import { cleanLastNewline } from './cleanLastNewline';
import { diffLibs, resolveDiffLib } from './diffLibs';
import { pushOrJoinSpan } from './parseDiffDecorations';

/** Start and end column of changed text in a line. The end is exclusive. */
export type LineDiffRange = readonly [start: number, end: number];

export interface LineDiffRanges {
  readonly deletion: readonly LineDiffRange[];
  readonly addition: readonly LineDiffRange[];
}

// Returned whenever a line pair has nothing to highlight.
const NO_RANGES: LineDiffRanges = Object.freeze({
  deletion: Object.freeze([]),
  addition: Object.freeze([]),
});

/**
 * Compares an old line with its new version and returns which parts of each
 * one changed, as column ranges. Returns no ranges when `lineDiffType` is
 * 'none' or when either line is longer than `maxLineDiffLength`.
 */
export function computeLineDiffRanges(
  deletionLine: string,
  additionLine: string,
  lineDiffType: LineDiffTypes,
  maxLineDiffLength: number,
  preferredDiffLib: DiffLib = 'jsdiff'
): LineDiffRanges {
  if (lineDiffType === 'none') {
    return NO_RANGES;
  }
  // Lines are shown without their trailing newline, so leave it out of the
  // comparison.
  deletionLine = cleanLastNewline(deletionLine);
  additionLine = cleanLastNewline(additionLine);
  // Skip very long lines, because comparing them is slow.
  if (
    deletionLine.length > maxLineDiffLength ||
    additionLine.length > maxLineDiffLength
  ) {
    return NO_RANGES;
  }
  const { diffChars, diffWordsWithSpace } =
    diffLibs[resolveDiffLib(preferredDiffLib)];
  const lineDiff =
    lineDiffType === 'char'
      ? diffChars(deletionLine, additionLine)
      : diffWords(deletionLine, additionLine, diffWordsWithSpace);
  if (lineDiffType === 'word-line') {
    return getWordLineRanges(lineDiff);
  }
  const deletionSpans: [0 | 1, string][] = [];
  const additionSpans: [0 | 1, string][] = [];
  const enableJoin = lineDiffType === 'word-alt';
  const lastItem = lineDiff.at(-1);
  for (const item of lineDiff) {
    const isLastItem = item === lastItem;
    if (!item.added && !item.removed) {
      pushOrJoinSpan({
        item,
        arr: deletionSpans,
        enableJoin,
        isNeutral: true,
        isLastItem,
      });
      pushOrJoinSpan({
        item,
        arr: additionSpans,
        enableJoin,
        isNeutral: true,
        isLastItem,
      });
    } else if (item.removed) {
      pushOrJoinSpan({ item, arr: deletionSpans, enableJoin, isLastItem });
    } else {
      pushOrJoinSpan({ item, arr: additionSpans, enableJoin, isLastItem });
    }
  }
  return {
    deletion: getSpanRanges(deletionSpans),
    addition: getSpanRanges(additionSpans),
  };
}

// The characters that jsdiff's `diffWordsWithSpace` counts as part of a word:
// ASCII letters, digits and `_`, plus Latin letters with diacritics. Copied
// from `extendedWordChars` in jsdiff 9.0.0. `@pierre/patches` uses the same
// set, because its output must match jsdiff byte for byte.
const LATIN_WORD_CHARS = String.raw`a-zA-Z0-9_\u{AD}\u{C0}-\u{D6}\u{D8}-\u{F6}\u{F8}-\u{2C6}\u{2C8}-\u{2D7}\u{2DE}-\u{2FF}\u{1E00}-\u{1EFF}`;

// The same set plus every Unicode letter, combining mark and number, so words
// in Cyrillic, Greek, Arabic, Devanagari and other scripts stay whole. Marks
// matter for scripts like Devanagari, where a vowel sign is its own code point
// that belongs to the letter before it.
const UNICODE_WORD_CHARS = String.raw`${LATIN_WORD_CHARS}\p{L}\p{M}\p{N}`;

// A letter, mark or number that jsdiff would treat as punctuation.
const NON_LATIN_WORD_CHAR = new RegExp(
  String.raw`(?![${LATIN_WORD_CHARS}])[\p{L}\p{M}\p{N}]`,
  'u'
);

// A run of letters in these scripts can span a whole sentence. Match each
// character with its marks, even when it sits next to a word in another script.
const UNSPACED_CHAR = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]`;
const UNICODE_WORD = String.raw`(?:(?!${UNSPACED_CHAR})[${UNICODE_WORD_CHARS}])+`;
const UNICODE_WORD_TOKEN = new RegExp(
  String.raw`\r?\n|${UNSPACED_CHAR}\p{M}*|${UNICODE_WORD}|[^\S\n\r]+|[\s\S]`,
  'gu'
);

/**
 * Word diff of one line pair that keeps non-Latin words whole.
 *
 * jsdiff's `diffWordsWithSpace` (and `@pierre/patches`) only treat Latin
 * letters as word characters. Every Cyrillic or Hindi letter becomes its own
 * token, so changed words are highlighted as fragments, and a Hindi vowel sign
 * can be highlighted without its letter. Lines that only hold Latin words keep
 * using the chosen diff library, which tokenizes them the same way. Lines with
 * other letters, marks or numbers are split into Unicode words and compared
 * as token lists with jsdiff's `diffArrays`, which runs the same algorithm.
 */
function diffWords(
  deletionLine: string,
  additionLine: string,
  diffWordsWithSpace: (oldStr: string, newStr: string) => ChangeObject[]
): ChangeObject[] {
  if (
    !NON_LATIN_WORD_CHAR.test(deletionLine) &&
    !NON_LATIN_WORD_CHAR.test(additionLine)
  ) {
    return diffWordsWithSpace(deletionLine, additionLine);
  }
  return diffArrays(
    deletionLine.match(UNICODE_WORD_TOKEN) ?? [],
    additionLine.match(UNICODE_WORD_TOKEN) ?? []
  ).map(({ value, count, added, removed }) => ({
    value: value.join(''),
    count,
    added,
    removed,
  }));
}

// Turns a list of changed (1) and unchanged (0) text pieces into ranges for
// the changed ones.
function getSpanRanges(spans: [0 | 1, string][]): LineDiffRange[] {
  const ranges: LineDiffRange[] = [];
  let spanIndex = 0;
  for (const [changed, value] of spans) {
    if (changed === 1) {
      ranges.push([spanIndex, spanIndex + value.length]);
    }
    spanIndex += value.length;
  }
  return ranges;
}

// For 'word-line': returns one range per side, from the first change to the
// last, so each line gets a single highlight.
function getWordLineRanges(lineDiff: ChangeObject[]): LineDiffRanges {
  let deletionOffset = 0;
  let additionOffset = 0;
  let deletionStart = -1;
  let deletionEnd = 0;
  let additionStart = -1;
  let additionEnd = 0;
  for (const { value, added, removed } of lineDiff) {
    if (removed) {
      if (deletionStart === -1) deletionStart = deletionOffset;
      deletionOffset += value.length;
      deletionEnd = deletionOffset;
    } else if (added) {
      if (additionStart === -1) additionStart = additionOffset;
      additionOffset += value.length;
      additionEnd = additionOffset;
    } else {
      deletionOffset += value.length;
      additionOffset += value.length;
    }
  }
  return {
    deletion: deletionStart !== -1 ? [[deletionStart, deletionEnd]] : [],
    addition: additionStart !== -1 ? [[additionStart, additionEnd]] : [],
  };
}
