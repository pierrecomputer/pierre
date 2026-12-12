import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';

import type { DiffLib, LineDiffTypes } from '../src/types';
import {
  computeLineDiffRanges,
  type LineDiffRange,
} from '../src/utils/computeLineDiffRanges';
import { diffLibs } from '../src/utils/diffLibs';

const DIFF_LIBS: DiffLib[] = ['jsdiff', '@pierre/patches'];
const WORD_MODES: LineDiffTypes[] = ['word', 'word-alt', 'word-line'];

// Returns the highlighted text of each line, which reads more clearly in a
// failing test than column numbers.
function highlightedText(
  deletionLine: string,
  additionLine: string,
  lineDiffType: LineDiffTypes,
  preferredDiffLib: DiffLib
): { deletion: string[]; addition: string[] } {
  const ranges = computeLineDiffRanges(
    deletionLine,
    additionLine,
    lineDiffType,
    1000,
    preferredDiffLib
  );
  const slice = (line: string, lineRanges: readonly LineDiffRange[]) =>
    lineRanges.map(([start, end]) => line.slice(start, end));
  return {
    deletion: slice(deletionLine, ranges.deletion),
    addition: slice(additionLine, ranges.addition),
  };
}

afterEach(() => {
  mock.restore();
});

describe('computeLineDiffRanges word modes', () => {
  for (const preferredDiffLib of DIFF_LIBS) {
    for (const lineDiffType of WORD_MODES) {
      describe(`${preferredDiffLib} ${lineDiffType}`, () => {
        test.each([
          ['他喜欢红色汽车', '他喜欢蓝色汽车', '红', '蓝'],
          ['猫が好きです', '猫も好きです', 'が', 'も'],
          ['เขาชอบข้าว', 'เขาชอบข่าว', 'ข้', 'ข่'],
          ['世界мир', '世界друг', 'мир', 'друг'],
        ])(
          'localizes edits in %s → %s',
          (before, after, deletion, addition) => {
            expect(
              highlightedText(before, after, lineDiffType, preferredDiffLib)
            ).toEqual({ deletion: [deletion], addition: [addition] });
          }
        );

        test('highlights whole Cyrillic words', () => {
          expect(
            highlightedText(
              'привет мир',
              'привет друг',
              lineDiffType,
              preferredDiffLib
            )
          ).toEqual({ deletion: ['мир'], addition: ['друг'] });
        });

        test('keeps Hindi vowel signs with their letters', () => {
          // Both words start with द. Split into single letters, the shared द
          // stays unchanged and the vowel sign ु is highlighted without it.
          expect(
            highlightedText(
              'नमस्ते दुनिया',
              'नमस्ते दोस्त',
              lineDiffType,
              preferredDiffLib
            )
          ).toEqual({ deletion: ['दुनिया'], addition: ['दोस्त'] });
        });

        test('keeps code punctuation as separate tokens around non-Latin words', () => {
          expect(
            highlightedText(
              'const greeting = "नमस्ते";',
              'const greeting = "धन्यवाद";',
              lineDiffType,
              preferredDiffLib
            )
          ).toEqual({ deletion: ['नमस्ते'], addition: ['धन्यवाद'] });
        });
      });
    }

    test(`${preferredDiffLib} keeps diffing Latin-only lines with its own word diff`, () => {
      const diffWordsWithSpace = spyOn(
        diffLibs[preferredDiffLib],
        'diffWordsWithSpace'
      );
      expect(
        highlightedText(
          'the quick fox',
          'the quiet fox',
          'word',
          preferredDiffLib
        )
      ).toEqual({ deletion: ['quick'], addition: ['quiet'] });
      expect(diffWordsWithSpace).toHaveBeenCalledTimes(1);
    });
  }
});
