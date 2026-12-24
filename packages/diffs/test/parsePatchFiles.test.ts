import { afterAll, describe, expect, spyOn, test } from 'bun:test';

import type { ParsePatchOptions } from '../src';
import { disposeHighlighter } from '../src/highlighter/shared_highlighter';
import { DiffHunksRenderer } from '../src/renderers/DiffHunksRenderer';
import { composeCacheKey } from '../src/utils/composeCacheKey';
import { getTotalLineCountFromHunks } from '../src/utils/getTotalLineCountFromHunks';
import {
  parsePatchFiles,
  processFile,
  processPatch,
} from '../src/utils/parsePatchFiles';
import {
  diffPatch,
  finalBlankLinePatch,
  formatPatchWithVersionTrailer,
  malformedPatch,
} from './mocks';
import {
  assertDefined,
  contentAST,
  countRenderedLines,
  countSplitRows,
  patchDigest,
  verifyFileDiffHunkValues,
  verifyPatchHunkValues,
} from './testUtils';

afterAll(async () => {
  await disposeHighlighter();
});

const issue1094Patch = [
  '--- f\n',
  '+++ f\n',
  '@@ -1,6 +1,6 @@\n',
  '-a\n',
  '+A\n',
  ' c0\n',
  ' c1\n',
  '-b\n',
  '+B\n',
].join('');

const validIssue1094Patch = issue1094Patch.replace(
  '@@ -1,6 +1,6 @@',
  '@@ -1,4 +1,4 @@'
);

function createFilePatch(name: string): string {
  return [
    `diff --git a/${name} b/${name}\n`,
    'index 1111111..2222222 100644\n',
    `--- a/${name}\n`,
    `+++ b/${name}\n`,
    '@@ -1 +1 @@\n',
    '-old\n',
    '+new\n',
  ].join('');
}

describe.each([
  ['parsePatchFiles', parsePatchFiles],
  ['processPatch', processPatch],
] as const)('%s options', (name, parse) => {
  test.each([undefined, '', 'legacy'])(
    'preserves positional strictness and prefix %j',
    (prefix) => {
      const patch = createFilePatch('file.txt');
      expect(parse(patch, prefix, true)).toEqual(
        parse(patch, { cacheKeyPrefix: prefix, throwOnError: true })
      );
      expect(() => parse(malformedPatch, prefix, true)).toThrow();
    }
  );

  test('ignores the index and array passed by Array.map', () => {
    const parseOne: (data: string) => ReturnType<typeof parse> = parse;
    const patches = [createFilePatch('file.txt'), malformedPatch];
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(patches.map(parseOne)).toEqual(
        patches.map((patch) => parse(patch))
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  test.each([undefined, '', 'patch-prefix'])(
    'derives file keys from cache prefix %j',
    (cacheKeyPrefix) => {
      const patch = `${createFilePatch('one.txt')}${createFilePatch('two.txt')}`;
      const options: ParsePatchOptions = {
        cacheKeyPrefix,
        throwOnError: true,
        disableLineMatching: false,
      };

      const result = parse(patch, options);
      const files = Array.isArray(result) ? result[0].files : result.files;
      expect(files.map((file) => file.cacheKey)).toEqual(
        cacheKeyPrefix == null
          ? [undefined, undefined]
          : name === 'parsePatchFiles'
            ? [
                composeCacheKey('patch-file', cacheKeyPrefix, '0', '0'),
                composeCacheKey('patch-file', cacheKeyPrefix, '0', '1'),
              ]
            : [
                composeCacheKey('patch-file', cacheKeyPrefix, '0'),
                composeCacheKey('patch-file', cacheKeyPrefix, '1'),
              ]
      );
      expect(parse(patch, {})).toEqual(parse(patch));
    }
  );

  test.each([false, true])(
    'honors strict errors with disableLineMatching=%p',
    (disableLineMatching) => {
      expect(() =>
        parse(malformedPatch, { throwOnError: true, disableLineMatching })
      ).toThrow('invalid hunk line');
    }
  );

  test.each([undefined, '', 'prefix-0:1', 'prefix","no-line-matching'])(
    'separates matching modes for cache prefix %j',
    (cacheKeyPrefix) => {
      const patch = `${createFilePatch('one.txt')}${createFilePatch('two.txt')}`;
      const getKeys = (disableLineMatching?: boolean) => {
        const result = parse(patch, {
          cacheKeyPrefix,
          disableLineMatching,
          throwOnError: true,
        });
        const files = Array.isArray(result) ? result[0].files : result.files;
        return files.map((file) => file.cacheKey);
      };
      const defaultKeys = getKeys();
      const unmatchedKeys = getKeys(true);
      expect(getKeys(false)).toEqual(defaultKeys);
      expect(getKeys(true)).toEqual(unmatchedKeys);
      if (cacheKeyPrefix == null) {
        expect(unmatchedKeys).toEqual([undefined, undefined]);
      } else {
        expect(new Set([...defaultKeys, ...unmatchedKeys]).size).toBe(4);
      }
    }
  );

  test('keeps forgiving recovery as the options-object default', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(parse(malformedPatch, {})).toEqual(parse(malformedPatch));
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('parsePatchFiles', () => {
  const result = parsePatchFiles(diffPatch);
  test('preserves the line-16 blank insertion from issue 1139', () => {
    const patch = [
      'diff --git a/x.ts b/x.ts',
      '--- a/x.ts',
      '+++ b/x.ts',
      '@@ -13,6 +13,7 @@',
      ' // the cheap failure is charging full price for a discount we could not see,',
      ' // and a provider that renames a field should not silently start billing double.',
      ' ',
      '+',
      " /** One completion's token cost, split by what it actually costs to serve. */",
      ' export interface CompletionUsage {',
      '   /** Prompt tokens the upstream had to process, cache reads EXCLUDED. */',
      '',
    ].join('\n');

    const files = [
      processFile(patch, { isGitDiff: true, throwOnError: true }),
      processPatch(patch, { throwOnError: true }).files[0],
      parsePatchFiles(patch, { throwOnError: true })[0].files[0],
    ];
    for (const file of files) {
      assertDefined(file, 'Expected the issue patch to parse');
      expect(file.isPartial).toBe(true);
      const hunk = file.hunks[0];
      const change = hunk.hunkContent.find((c) => c.type === 'change');
      assertDefined(change, 'Expected a blank-line insertion');
      expect(change.additionLineIndex).toBe(3);
      expect(
        hunk.additionStart + change.additionLineIndex - hunk.additionLineIndex
      ).toBe(16);
      expect(verifyFileDiffHunkValues(file)).toEqual({
        valid: true,
        errors: [],
      });
    }
  });

  test.each([
    ['+', 0],
    ['+', 1],
    ['+', 2],
    ['-', 0],
    ['-', 1],
    ['-', 2],
  ] as const)(
    'preserves %s at blank-run offset %i in each hunk',
    (prefix, offset) => {
      const blankLines = [' ', ' '];
      blankLines.splice(offset, 0, prefix);
      const body = [' anchor', ...blankLines, ' tail', ''].join('\n');
      const oldCount = prefix === '-' ? 5 : 4;
      const newCount = prefix === '+' ? 5 : 4;
      const patch = [
        'diff --git a/blanks.ts b/blanks.ts\n',
        '--- a/blanks.ts\n+++ b/blanks.ts\n',
        `@@ -13,${oldCount} +13,${newCount} @@\n`,
        body,
        `@@ -40,${oldCount} +${40 + newCount - oldCount},${newCount} @@\n`,
        body,
      ].join('');
      const file = processFile(patch, { throwOnError: true });
      assertDefined(file, 'Expected the blank-run patch to parse');
      expect(file.hunks).toHaveLength(2);
      for (const hunk of file.hunks) {
        const change = hunk.hunkContent.find((c) => c.type === 'change');
        expect(change).toEqual({
          type: 'change',
          additions: prefix === '+' ? 1 : 0,
          deletions: prefix === '-' ? 1 : 0,
          additionLineIndex: hunk.additionLineIndex + 1 + offset,
          deletionLineIndex: hunk.deletionLineIndex + 1 + offset,
        });
      }
      expect(verifyFileDiffHunkValues(file)).toEqual({
        valid: true,
        errors: [],
      });
    }
  );

  test('should parse diff.patch and match its digest snapshot', () => {
    // Per-file hunk geometry of the whole 400KB patch; line-level accuracy
    // is covered by the invariant and render-count tests below
    expect(patchDigest(result)).toMatchSnapshot('git pr patch digest');
  });

  test.each([false, true])(
    'generates deterministic keys from patch and file indexes with disableLineMatching=%p',
    (disableLineMatching) => {
      const scope = disableLineMatching ? 'patch-file-raw' : 'patch-file';
      const prefix = 'prefix-0:1';
      const firstPatch = `${createFilePatch('one.txt')}${createFilePatch('two.txt')}`;
      const patchFile = [
        'From aaaaa first patch\n',
        firstPatch,
        'From bbbbb second patch\n',
        createFilePatch('three.txt'),
        createFilePatch('four.txt'),
      ].join('');
      const getKeys = () =>
        parsePatchFiles(patchFile, {
          cacheKeyPrefix: prefix,
          disableLineMatching,
          throwOnError: true,
        }).map((patch) => patch.files.map((file) => file.cacheKey));
      const expectedKeys = [
        [
          composeCacheKey(scope, prefix, '0', '0'),
          composeCacheKey(scope, prefix, '0', '1'),
        ],
        [
          composeCacheKey(scope, prefix, '1', '0'),
          composeCacheKey(scope, prefix, '1', '1'),
        ],
      ];

      const keys = getKeys();
      expect(keys).toEqual(expectedKeys);
      expect(new Set(keys.flat()).size).toBe(4);
      expect(getKeys()).toEqual(keys);

      const directPrefix = `${prefix}-0`;
      const directKeys = processPatch(firstPatch, {
        cacheKeyPrefix: directPrefix,
        disableLineMatching,
        throwOnError: true,
      }).files.map((file) => file.cacheKey);
      expect(directKeys).toEqual([
        composeCacheKey(scope, directPrefix, '0'),
        composeCacheKey(scope, directPrefix, '1'),
      ]);
      expect(new Set([...keys.flat(), ...directKeys]).size).toBe(6);
    }
  );

  test.each([undefined, false, true])(
    'keeps a direct processFile cache key authoritative with disableLineMatching=%p',
    (disableLineMatching) => {
      const cacheKey = 'caller:key-0-0:hydrated';
      const file = processFile(createFilePatch('direct.txt'), {
        cacheKey,
        disableLineMatching,
        isGitDiff: true,
        throwOnError: true,
      });

      expect(file?.cacheKey).toBe(cacheKey);
    }
  );

  test('patches with a final blank line should have a \\n added', () => {
    const result = parsePatchFiles(finalBlankLinePatch);
    expect(result).toMatchSnapshot('final blank line patch');
  });

  test('should have accurate hunk line values', () => {
    expect(verifyPatchHunkValues(result).errors).toEqual([]);
  });

  test('should warn on malformed patch with bare newline in hunk', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(
      (...args: unknown[]) => {
        console.log('  * test expected console.error:', args);
      }
    );
    try {
      const result = parsePatchFiles(malformedPatch);

      // Should have logged an error for the invalid line, but should still try
      // to do its best to parse things out
      expect(consoleError).toHaveBeenCalled();
      expect(consoleError.mock.calls[0][0]).toContain('Invalid firstChar');

      // The declared count should be repaired to match the usable hunk body.
      const hunk = result[0].files[0].hunks[0];
      expect(hunk.deletionCount).toBe(86);
      expect(hunk.deletionLines).toBe(86);
      expect(verifyPatchHunkValues(result).errors).toEqual([]);
      expect(result).toMatchSnapshot('malformed patch');
    } finally {
      consoleError.mockRestore();
    }
  });

  test('throws in strict mode for malformed patch with bare newline in hunk', () => {
    expect(() =>
      parsePatchFiles(malformedPatch, { throwOnError: true })
    ).toThrow('invalid hunk line');
  });

  test('throws in strict mode when a hunk has too few lines', () => {
    expect(() =>
      parsePatchFiles(
        [
          '--- incomplete.txt\n',
          '+++ incomplete.txt\n',
          '@@ -1 +1 @@\n',
          '-old line\n',
        ].join(''),
        { throwOnError: true }
      )
    ).toThrow('hunk line count mismatch');
  });

  test('repairs issue 1094 hunk counts in forgiving mode', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = parsePatchFiles(issue1094Patch);
      const file = result[0].files[0];
      const hunk = file.hunks[0];

      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0][0]).toContain(
        'parsePatchContent: hunk line count mismatch'
      );
      expect(consoleError.mock.calls[0][0]).toContain('@@ -1,6 +1,6 @@');
      expect(consoleError.mock.calls[0][0]).toContain('declared old/new 6/6');
      expect(consoleError.mock.calls[0][0]).toContain('parsed old/new 4/4');
      expect(hunk.additionCount).toBe(4);
      expect(hunk.deletionCount).toBe(4);
      expect(file.additionLines).toEqual(['A\n', 'c0\n', 'c1\n', 'B\n']);
      expect(file.deletionLines).toEqual(['a\n', 'c0\n', 'c1\n', 'b\n']);
      expect(hunk.hunkContent.map((content) => content.type)).toEqual([
        'change',
        'context',
        'change',
      ]);
      expect(hunk.hunkSpecs).toBe('@@ -1,6 +1,6 @@\n');
      expect(getTotalLineCountFromHunks(file.hunks)).toBe(4);
      expect(verifyPatchHunkValues(result).errors).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  test('throws for the issue 1094 patch in strict mode', () => {
    expect(() =>
      parsePatchFiles(issue1094Patch, { throwOnError: true })
    ).toThrow('hunk line count mismatch');
  });

  test('leaves the valid issue 1094 patch unchanged', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = parsePatchFiles(validIssue1094Patch);
      const file = result[0].files[0];
      const hunk = file.hunks[0];

      expect(consoleError).not.toHaveBeenCalled();
      expect(hunk.additionCount).toBe(4);
      expect(hunk.deletionCount).toBe(4);
      expect(hunk.hunkSpecs).toBe('@@ -1,4 +1,4 @@\n');
      expect(getTotalLineCountFromHunks(file.hunks)).toBe(4);
      expect(verifyPatchHunkValues(result).errors).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  test('repairs only the underfilled side of an asymmetric hunk', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = parsePatchFiles(
        [
          '--- asymmetric.txt\n',
          '+++ asymmetric.txt\n',
          '@@ -1,3 +1,2 @@\n',
          '-old\n',
          '+new\n',
          ' context\n',
        ].join('')
      );
      const hunk = result[0].files[0].hunks[0];

      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0][0]).toContain('@@ -1,3 +1,2 @@');
      expect(consoleError.mock.calls[0][0]).toContain('declared old/new 3/2');
      expect(consoleError.mock.calls[0][0]).toContain('parsed old/new 2/2');
      expect(hunk.deletionCount).toBe(2);
      expect(hunk.additionCount).toBe(2);
      expect(verifyPatchHunkValues(result).errors).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  for (const {
    name,
    header,
    body,
    expectedAddition,
    expectedDeletion,
    expectedError,
  } of [
    {
      name: 'addition count changing from positive to zero',
      header: '@@ -5,1 +5,1 @@\n',
      body: '-gone\n',
      expectedAddition: { start: 4, count: 0 },
      expectedDeletion: { start: 5, count: 1 },
      expectedError: true,
    },
    {
      name: 'deletion count changing from positive to zero',
      header: '@@ -5,1 +5,1 @@\n',
      body: '+added\n',
      expectedAddition: { start: 5, count: 1 },
      expectedDeletion: { start: 4, count: 0 },
      expectedError: true,
    },
    {
      name: 'addition count changing from zero to positive',
      header: '@@ -5,1 +4,0 @@\n',
      body: '-old\n+new\n',
      expectedAddition: { start: 5, count: 1 },
      expectedDeletion: { start: 5, count: 1 },
      expectedError: true,
    },
    {
      name: 'deletion count changing from zero to positive',
      header: '@@ -4,0 +5,1 @@\n',
      body: '-old\n+new\n',
      expectedAddition: { start: 5, count: 1 },
      expectedDeletion: { start: 5, count: 1 },
      expectedError: true,
    },
    {
      name: 'both sides crossing zero in opposite directions',
      header: '@@ -5,1 +4,0 @@\n',
      body: '+added\n',
      expectedAddition: { start: 5, count: 1 },
      expectedDeletion: { start: 4, count: 0 },
      expectedError: true,
    },
    {
      name: 'both zero counts growing from hunk content',
      header: '@@ -4,0 +4,0 @@\n',
      body: '-old\n+new\n',
      expectedAddition: { start: 5, count: 1 },
      expectedDeletion: { start: 5, count: 1 },
      expectedError: true,
    },
    {
      name: 'a positive count growing from extra hunk content',
      header: '@@ -5,1 +5,1 @@\n',
      body: '-old\n+new\n-extra old\n',
      expectedAddition: { start: 5, count: 1 },
      expectedDeletion: { start: 5, count: 2 },
      expectedError: true,
    },
    {
      name: 'a valid zero-count side remaining unchanged',
      header: '@@ -4,0 +5,1 @@\n',
      body: '+added\n',
      expectedAddition: { start: 5, count: 1 },
      expectedDeletion: { start: 4, count: 0 },
      expectedError: false,
    },
  ]) {
    test(`preserves boundaries for ${name}`, () => {
      const consoleError = spyOn(console, 'error').mockImplementation(() => {});
      try {
        const result = parsePatchFiles(
          ['--- boundary.txt\n', '+++ boundary.txt\n', header, body].join('')
        );
        const hunk = result[0].files[0].hunks[0];

        expect(consoleError).toHaveBeenCalledTimes(expectedError ? 1 : 0);
        expect({
          start: hunk.additionStart,
          count: hunk.additionCount,
        }).toEqual(expectedAddition);
        expect({
          start: hunk.deletionStart,
          count: hunk.deletionCount,
        }).toEqual(expectedDeletion);
        expect(hunk.collapsedBefore).toBe(4);
        expect(verifyPatchHunkValues(result).errors).toEqual([]);
      } finally {
        consoleError.mockRestore();
      }
    });
  }

  test('shifts hydrated hunk and content indexes with a repaired start', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const file = processFile(
        [
          '--- hydrated.txt\n',
          '+++ hydrated.txt\n',
          '@@ -5,1 +4,0 @@\n',
          '+new\n',
          '-old\n',
        ].join(''),
        {
          oldFile: {
            name: 'hydrated.txt',
            contents: 'a\nb\nc\nd\nold\nz\n',
          },
          newFile: {
            name: 'hydrated.txt',
            contents: 'a\nb\nc\nd\nnew\nz\n',
          },
        }
      );
      assertDefined(file, 'file should be parsed');
      const hunk = file.hunks[0];
      const content = hunk.hunkContent[0];

      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(hunk.additionLineIndex).toBe(4);
      expect(hunk.deletionLineIndex).toBe(4);
      expect(content.additionLineIndex).toBe(4);
      expect(content.deletionLineIndex).toBe(4);
    } finally {
      consoleError.mockRestore();
    }
  });

  test('chains later hunk geometry from a zero-to-positive repair', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = parsePatchFiles(
        [
          '--- multiple-zero.txt\n',
          '+++ multiple-zero.txt\n',
          '@@ -5,1 +4,0 @@\n',
          '+new\n',
          '-old\n',
          '@@ -8 +8 @@\n',
          '-later old\n',
          '+later new\n',
        ].join('')
      );
      const file = result[0].files[0];
      const [firstHunk, secondHunk] = file.hunks;

      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(firstHunk.additionStart).toBe(5);
      expect(firstHunk.additionCount).toBe(1);
      expect(secondHunk.collapsedBefore).toBe(2);
      expect(verifyPatchHunkValues(result).errors).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  test('uses repaired counts for geometry after an underfilled hunk', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = parsePatchFiles(
        [
          '--- multiple.txt\n',
          '+++ multiple.txt\n',
          '@@ -1,4 +1,4 @@\n',
          '-old\n',
          '+new\n',
          ' context\n',
          '-tail\n',
          '+TAIL\n',
          '@@ -6 +6 @@\n',
          '-later old\n',
          '+later new\n',
        ].join('')
      );
      const file = result[0].files[0];
      const [firstHunk, secondHunk] = file.hunks;

      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0][0]).toContain('@@ -1,4 +1,4 @@');
      expect(consoleError.mock.calls[0][0]).toContain('declared old/new 4/4');
      expect(consoleError.mock.calls[0][0]).toContain('parsed old/new 3/3');
      expect(firstHunk.additionCount).toBe(3);
      expect(firstHunk.deletionCount).toBe(3);
      expect(secondHunk.additionCount).toBe(1);
      expect(secondHunk.deletionCount).toBe(1);
      expect(secondHunk.collapsedBefore).toBe(2);
      expect(secondHunk.splitLineStart).toBe(5);
      expect(secondHunk.unifiedLineStart).toBe(7);
      expect(file.splitLineCount).toBe(6);
      expect(file.unifiedLineCount).toBe(9);
      expect(verifyPatchHunkValues(result).errors).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  test('throws in strict mode when a hunk has extra content lines', () => {
    expect(() =>
      parsePatchFiles(
        [
          '--- extra.txt\n',
          '+++ extra.txt\n',
          '@@ -1 +1 @@\n',
          '-old line\n',
          '+new line\n',
          '-extra old line\n',
        ].join(''),
        { throwOnError: true }
      )
    ).toThrow('hunk has more lines than expected');
  });

  test('throws in strict mode when a fake unified header creates a file without hunks', () => {
    expect(() =>
      parsePatchFiles(
        [
          '--- markers.txt\n',
          '+++ markers.txt\n',
          '@@ -1 +1 @@\n',
          '--- old marker\n',
          '+++ new marker\n',
          '--- fake-old-marker\n',
          '+++ fake-new-marker\n',
        ].join(''),
        { throwOnError: true }
      )
    ).toThrow('unified file has no hunks');
  });

  test('ignores format-patch version trailers after the final hunk', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = parsePatchFiles(formatPatchWithVersionTrailer);

      expect(consoleError).not.toHaveBeenCalled();
      expect(verifyPatchHunkValues(result).errors).toEqual([]);
      expect(result[0].files[0].hunks[0].additionLines).toBe(1);
      expect(result[0].files[0].hunks[0].deletionLines).toBe(0);
    } finally {
      consoleError.mockRestore();
    }
  });

  test('ignores hunk-looking patch metadata before unified file headers', () => {
    const result = parsePatchFiles(
      [
        'Patch metadata mentions @@ -1 +1 @@ before the file header.\n',
        '@@ -1 +1 @@ is here.\n',
        '\n',
        '--- metadata.txt\n',
        '+++ metadata.txt\n',
        '@@ -1 +1 @@\n',
        '-old line\n',
        '+new line\n',
      ].join(''),
      { throwOnError: true }
    );

    expect(result[0]?.patchMetadata).toBe(
      'Patch metadata mentions @@ -1 +1 @@ before the file header.\n@@ -1 +1 @@ is here.\n\n'
    );
    expect(result[0]?.files).toHaveLength(1);
    expect(result[0]?.files[0]?.name).toBe('metadata.txt');
  });

  test('parses deleted SQL comment lines as hunk content in unified patches', () => {
    const result = parsePatchFiles(
      [
        '--- sql/test.sql\n',
        '+++ sql/test.sql\n',
        '@@ -1,5 +1,4 @@\n',
        ' -- This is a test sql file\n',
        '--- This is an sql comment\n',
        ' \n',
        ' CREATE TABLE users (\n',
        ' id BIGSERIAL PRIMARY KEY,\n',
      ].join(''),
      { throwOnError: true }
    );

    const file = result[0]?.files[0];
    expect(result[0]?.files).toHaveLength(1);
    expect(file?.name).toBe('sql/test.sql');
    expect(file?.deletionLines).toEqual([
      '-- This is a test sql file\n',
      '-- This is an sql comment\n',
      '\n',
      'CREATE TABLE users (\n',
      'id BIGSERIAL PRIMARY KEY,\n',
    ]);
    expect(file?.additionLines).toEqual([
      '-- This is a test sql file\n',
      '\n',
      'CREATE TABLE users (\n',
      'id BIGSERIAL PRIMARY KEY,\n',
    ]);
  });

  test('does not split hunk content that resembles unified file headers', () => {
    const result = parsePatchFiles(
      [
        '--- markers.txt\n',
        '+++ markers.txt\n',
        '@@ -1 +1 @@\n',
        '--- old marker\n',
        '+++ new marker\n',
      ].join(''),
      { throwOnError: true }
    );

    const file = result[0]?.files[0];
    expect(result[0]?.files).toHaveLength(1);
    expect(file?.name).toBe('markers.txt');
    expect(file?.deletionLines).toEqual(['-- old marker\n']);
    expect(file?.additionLines).toEqual(['++ new marker\n']);
  });

  test('preserves leading BOM characters in parsed hunk lines', () => {
    const result = parsePatchFiles(
      [
        'diff --git a/bom.txt b/bom.txt\n',
        'index 1111111..2222222 100644\n',
        '--- a/bom.txt\n',
        '+++ b/bom.txt\n',
        '@@ -1 +1 @@\n',
        '-\uFEFFold\n',
        '+\uFEFFnew\n',
      ].join('')
    );

    const file = result[0]?.files[0];
    expect(file?.deletionLines[0]).toBe('\uFEFFold\n');
    expect(file?.additionLines[0]).toBe('\uFEFFnew\n');
  });

  test('preserves lone surrogate characters in parsed hunk lines', () => {
    const result = parsePatchFiles(
      [
        'diff --git a/surrogate.txt b/surrogate.txt\n',
        'index 1111111..2222222 100644\n',
        '--- a/surrogate.txt\n',
        '+++ b/surrogate.txt\n',
        '@@ -1 +1 @@\n',
        '-old\ud800\n',
        '+new\ud800\n',
      ].join('')
    );

    const file = result[0]?.files[0];
    expect(file?.deletionLines[0]).toBe('old\ud800\n');
    expect(file?.additionLines[0]).toBe('new\ud800\n');
  });

  test.each([
    ['a/sp ace.ts b/sp ace.ts', 'sp ace.ts', 'sp ace.ts'],
    ['a/日本語.ts b/日本語.ts', '日本語.ts', '日本語.ts'],
    [
      String.raw`a/literal\303.ts b/literal\303.ts`,
      String.raw`literal\303.ts`,
      String.raw`literal\303.ts`,
    ],
    [String.raw`"a/\303\274ber.ts" "b/\303\274ber.ts"`, 'über.ts', 'über.ts'],
    [String.raw`"a/\303\274ber.ts" b/sp ace.ts`, 'über.ts', 'sp ace.ts'],
    [String.raw`a/sp ace.ts "b/\303\274ber.ts"`, 'sp ace.ts', 'über.ts'],
    [
      String.raw`"a/a/\303\274ber.ts" "b/b/\303\274ber.ts"`,
      'a/über.ts',
      'b/über.ts',
    ],
    [
      String.raw`"a/old\" b/inside.ts" "b/new\"name.ts"`,
      'old" b/inside.ts',
      'new"name.ts',
    ],
    ['"a/ leading.ts " "b/ trailing.ts "', ' leading.ts ', ' trailing.ts '],
  ])('reads Git header paths %s', (paths, prevName, name) => {
    const file = processFile(`diff --git ${paths}\nsimilarity index 100%\n`, {
      throwOnError: true,
    });
    expect(file?.name).toBe(name);
    expect(file?.prevName).toBe(prevName === name ? undefined : prevName);
    expect(file?.hunks).toEqual([]);
  });

  test('preserves embedded b/ separators in mode-only Git headers', () => {
    const name = 'folder b/sub b/name.txt';
    const file = processFile(
      `diff --git a/${name} b/${name}\nold mode 100644\nnew mode 100755\n`,
      { throwOnError: true }
    );
    expect(file?.name).toBe(name);
    expect(file?.prevName).toBeUndefined();
  });

  test('decodes quoted Git file headers before removing one prefix', () => {
    const file = processFile(
      [
        'diff --git a/fallback.ts b/fallback.ts\n',
        'similarity index 80%\n',
        String.raw`--- "a/a/\303\274ber.ts"` + '\n',
        String.raw`+++ "b/b/\303\274ber.ts"` + '\n',
        '@@ -1 +1 @@\n-old\n+new\n',
      ].join(''),
      { throwOnError: true }
    );
    expect(file?.prevName).toBe('a/über.ts');
    expect(file?.name).toBe('b/über.ts');
    expect(file?.deletionLines).toEqual(['old\n']);
    expect(file?.additionLines).toEqual(['new\n']);
  });

  test('decodes multiple unified files with timestamps and literal directories', () => {
    const patch = [
      String.raw`--- "a/\303\274ber.ts"` + '\told timestamp\n',
      String.raw`+++ "b/\303\274ber.ts"` + '\tnew timestamp\n',
      '@@ -1 +1 @@\n-old\n+new\n',
      '--- sp ace.ts\told timestamp\n',
      '+++ sp ace.ts\tnew timestamp\n',
      '@@ -1 +1 @@\n-before\n+after\n',
    ].join('');
    const files = parsePatchFiles(patch, { throwOnError: true })[0]?.files;
    expect(
      files?.map(({ name, prevName, type }) => ({ name, prevName, type }))
    ).toEqual([
      { name: 'b/über.ts', prevName: 'a/über.ts', type: 'rename-changed' },
      { name: 'sp ace.ts', prevName: undefined, type: 'change' },
    ]);
  });

  test.each(['rename', 'copy'])(
    'decodes %s metadata without stripping real directories',
    (kind) => {
      const file = processFile(
        [
          'diff --git a/fallback-old.ts b/fallback-new.ts\n',
          'similarity index 100%\n',
          `${kind} from ` + String.raw`"a/\303\274ber.ts"` + '\n',
          `${kind} to ` + String.raw`"b/new\"name.ts"` + '\n',
        ].join(''),
        { throwOnError: true }
      );
      expect(file?.prevName).toBe('a/über.ts');
      expect(file?.name).toBe('b/new"name.ts');
      expect(file?.type).toBe('rename-pure');
      expect(file?.hunks).toEqual([]);
    }
  );

  test.each(['new', 'deleted'])(
    'keeps /dev/null absent for a quoted %s file',
    (type) => {
      const added = type === 'new';
      const file = processFile(
        [
          String.raw`diff --git "a/\303\274ber.ts" "b/\303\274ber.ts"` + '\n',
          `${added ? 'new' : 'deleted'} file mode 100644\n`,
          added ? '--- /dev/null\n' : String.raw`--- "a/\303\274ber.ts"` + '\n',
          added ? String.raw`+++ "b/\303\274ber.ts"` + '\n' : '+++ /dev/null\n',
          added ? '@@ -0,0 +1 @@\n+new\n' : '@@ -1 +0,0 @@\n-old\n',
        ].join(''),
        { throwOnError: true }
      );
      expect(file?.name).toBe('über.ts');
      expect(file?.prevName).toBeUndefined();
      expect(file?.type).toBe(type);
    }
  );

  test.each([
    ['old mode 100644\nnew mode 100755\n', 'change'],
    [
      'new file mode 100644\nBinary files /dev/null and b/filename differ\n',
      'new',
    ],
  ] as const)(
    'decodes a hunkless Git file with metadata %j',
    (metadata, type) => {
      const file = parsePatchFiles(
        String.raw`diff --git "a/\303\274ber.ts" "b/\303\274ber.ts"` +
          '\n' +
          metadata,
        { throwOnError: true }
      )[0]?.files[0];
      expect(file?.name).toBe('über.ts');
      expect(file?.type).toBe(type);
      expect(file?.hunks).toEqual([]);
    }
  );

  test('compares decoded unified names and keeps malformed quoted tokens intact', () => {
    const file = processFile(
      [
        String.raw`--- "\303\274ber.ts"` + '\n',
        '+++ über.ts\n',
        '@@ -1 +1 @@\n-old\n+new\n',
      ].join(''),
      { throwOnError: true }
    );
    expect(file?.name).toBe('über.ts');
    expect(file?.prevName).toBeUndefined();
    expect(file?.type).toBe('change');

    const malformed = processFile(
      [
        String.raw`--- "bad\q.ts"` + '\n',
        String.raw`+++ "bad\q.ts"` + '\n',
        '@@ -1 +1 @@\n-old\n+new\n',
      ].join(''),
      { throwOnError: true }
    );
    expect(malformed?.name).toBe(String.raw`"bad\q.ts"`);
  });

  test('parses quoted git diff headers with escaped file names', () => {
    const oldName =
      'test/integration/image-optimizer/app/public/\\303\\244\\303\\266\\303\\274\\305\\241\\304\\215\\305\\231\\303\\255.png';
    const newName =
      'test/e2e/image-optimizer/app/public/\\303\\244\\303\\266\\303\\274\\305\\241\\304\\215\\305\\231\\303\\255.png';
    const file = processFile(
      [
        `diff --git "a/${oldName}" "b/${newName}"\n`,
        'similarity index 100%\n',
      ].join(''),
      { isGitDiff: true }
    );

    expect(file?.name).toBe('test/e2e/image-optimizer/app/public/äöüščří.png');
    expect(file?.prevName).toBe(
      'test/integration/image-optimizer/app/public/äöüščří.png'
    );
    expect(file?.type).toBe('rename-pure');
  });

  test(
    'splitLineCount should match rendered line count in split mode',
    async () => {
      for (const patch of result) {
        for (const file of patch.files) {
          if (file.hunks.length === 0) continue;

          const renderer = new DiffHunksRenderer({ diffStyle: 'split' });
          const renderResult = await renderer.asyncRender(file);
          // Split mode: both columns have the same visual height due to a
          // combination of lines and empty buffer regions.  Line types will be a
          // mix of context, additions and deletions.  Lets make sure what we
          // math from parsePatchFiles is correctly rendered and vice versa.
          const expectedSplitRows = file.hunks.reduce(
            (sum, hunk) => sum + hunk.splitLineCount,
            0
          );
          expect(expectedSplitRows).toBe(countSplitRows(renderResult));
        }
      }
    },
    { timeout: 15000 }
  );

  test(
    'unifiedLineCount should match rendered line count in unified mode',
    async () => {
      for (const patch of result) {
        for (const file of patch.files) {
          if (file.hunks.length === 0) continue;
          const renderer = new DiffHunksRenderer({ diffStyle: 'unified' });
          const rendered = await renderer.asyncRender(file);
          const unifiedContentAST = contentAST(rendered, 'unified');
          assertDefined(
            unifiedContentAST,
            'unifiedContentAST should be defined'
          );
          // In 'unified' style we stack all output as context, deletions,
          // additions. Lets ensure we are mathing correctly and rendering to
          // this math
          const expectedUnifiedLines = file.hunks.reduce(
            (sum, hunk) => sum + hunk.unifiedLineCount,
            0
          );
          expect(expectedUnifiedLines).toBe(
            countRenderedLines(unifiedContentAST)
          );
        }
      }
    },
    { timeout: 15000 }
  );
});
