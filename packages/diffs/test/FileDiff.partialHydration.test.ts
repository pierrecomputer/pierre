import { createTwoFilesPatch } from '@pierre/patches';
import { afterAll, describe, expect, jest, spyOn, test } from 'bun:test';

import {
  DEFAULT_HIGHLIGHTER,
  disposeHighlighter,
  FileDiff,
  parseDiffFromFile,
  parsePatchFiles,
} from '../src';
import type {
  FileContents,
  FileDiffLoadedFiles,
  FileDiffMetadata,
} from '../src/types';
import { composeCacheKey } from '../src/utils/composeCacheKey';
import type { WorkerPoolManager } from '../src/worker';
import { installDom, wait } from './domHarness';
import {
  applySessionEdits,
  createEditorInstance,
  createTextDocumentFromLines,
  lineEdit,
} from './editorTestUtils';
import { assertDefined, createDeferred, getRejection } from './testUtils';

afterAll(async () => {
  await disposeHighlighter();
});

class TestFileDiff extends FileDiff<undefined> {
  initializeHighlighterForTest() {
    return this.hunksRenderer.initializeHighlighter();
  }

  getWorkingDiffForTest() {
    return this.getWorkingDiff();
  }

  getInputDiffForTest() {
    return this.getInputDiff();
  }

  getRendererDiffForTest() {
    return this.hunksRenderer.diffCache;
  }

  getExpandedHunkForTest(index: number) {
    return this.hunksRenderer.getExpandedHunk(index);
  }

  getPendingFileLoadPromiseForTest() {
    return this.loadState?.files;
  }

  getLoadingStateForTest() {
    return this.loadState;
  }

  handleFilesLoadedForTest(
    expectedDiff: FileDiffMetadata,
    files: FileDiffLoadedFiles
  ) {
    return this.handleFilesLoaded(expectedDiff, files);
  }

  getLoadedFilesForTest() {
    return {
      oldFile: this.deletionFile,
      newFile: this.additionFile,
    };
  }
}

function createPrimeWorkerManager(): {
  primeDeferred: ReturnType<typeof createDeferred<void>>;
  primedDiffs: FileDiffMetadata[];
  workerManager: WorkerPoolManager;
} {
  const primeDeferred = createDeferred<void>();
  const primedDiffs: FileDiffMetadata[] = [];
  const workerManager = {
    cleanUpTasks() {},
    getPreferredHighlighter() {
      return DEFAULT_HIGHLIGHTER;
    },
    getDiffRenderOptions() {
      return {
        theme: 'github-dark',
        useTokenTransformer: false,
        tokenizeMaxLineLength: 1000,
        lineDiffType: 'word-alt',
        maxLineDiffLength: 1000,
      };
    },
    getDiffResultCache() {
      return undefined;
    },
    getPlainDiffAST() {
      return undefined;
    },
    highlightDiffAST() {},
    renderWhenLocalThemeLoads() {
      return false;
    },
    cancelLocalThemeRender() {},
    isWorkingPool() {
      return true;
    },
    shouldHighlightOnMainThread() {
      return false;
    },
    primeDiffHighlightCache(fileDiff: FileDiffMetadata) {
      primedDiffs.push(fileDiff);
      return primeDeferred.promise;
    },
    subscribeToThemeChanges() {
      return () => undefined;
    },
    unsubscribeToThemeChanges() {},
  } as unknown as WorkerPoolManager;

  return { primeDeferred, primedDiffs, workerManager };
}

function parseSinglePartialFile(patch: string): FileDiffMetadata {
  const file = parsePatchFiles(patch, {
    cacheKeyPrefix: 'partial',
    throwOnError: true,
  })[0]?.files[0];
  assertDefined(file, 'expected patch to contain one file');
  expect(file.isPartial).toBe(true);
  return file;
}

function createPartialChange(name = 'partial.txt'): {
  oldFile: FileContents;
  newFile: FileContents;
  partial: FileDiffMetadata;
} {
  const oldFile: FileContents = {
    name,
    contents: ['keep 1\n', 'old value\n', 'keep 3\n', 'keep 4\n'].join(''),
    cacheKey: `${name}:old`,
  };
  const newFile: FileContents = {
    name,
    contents: ['keep 1\n', 'new value\n', 'keep 3\n', 'keep 4\n'].join(''),
    cacheKey: `${name}:new`,
  };
  const partial = parseSinglePartialFile(
    createTwoFilesPatch(
      oldFile.name,
      newFile.name,
      oldFile.contents,
      newFile.contents,
      undefined,
      undefined,
      { context: 0 }
    )
  );
  expect(partial.hunks[0]?.collapsedBefore).toBeGreaterThan(0);
  return { oldFile, newFile, partial };
}

function createPartialPureRename(): {
  newFile: FileContents;
  partial: FileDiffMetadata;
} {
  const partial = parseSinglePartialFile(
    [
      'diff --git a/old-name.txt b/new-name.txt\n',
      'similarity index 100%\n',
      'rename from old-name.txt\n',
      'rename to new-name.txt\n',
    ].join('')
  );
  const newFile: FileContents = {
    name: 'new-name.txt',
    contents: 'alpha\nbeta\n',
    cacheKey: 'rename:new',
  };
  expect(partial.type).toBe('rename-pure');
  expect(partial.hunks).toEqual([]);
  return { newFile, partial };
}

function createPartialAddedFile(): {
  partial: FileDiffMetadata;
} {
  const partial = parseSinglePartialFile(
    [
      'diff --git a/new-file.txt b/new-file.txt\n',
      'new file mode 100644\n',
      'index 0000000..1111111\n',
      '--- /dev/null\n',
      '+++ b/new-file.txt\n',
      '@@ -0,0 +1,2 @@\n',
      '+alpha\n',
      '+beta\n',
    ].join('')
  );
  expect(partial.type).toBe('new');
  return { partial };
}

function createPartialDeletedFile(): {
  partial: FileDiffMetadata;
} {
  const partial = parseSinglePartialFile(
    [
      'diff --git a/deleted-file.txt b/deleted-file.txt\n',
      'deleted file mode 100644\n',
      'index 1111111..0000000\n',
      '--- a/deleted-file.txt\n',
      '+++ /dev/null\n',
      '@@ -1,2 +0,0 @@\n',
      '-alpha\n',
      '-beta\n',
    ].join('')
  );
  expect(partial.type).toBe('deleted');
  return { partial };
}

const loadedFiles: FileDiffLoadedFiles = {
  oldFile: { name: 'file.ts', contents: 'const oldValue = 1;\n' },
  newFile: { name: 'file.ts', contents: 'const newValue = 2;\n' },
};

async function waitForHydrated(instance: TestFileDiff): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (instance.getInputDiffForTest()?.isPartial === false) {
      return;
    }
    await wait(10);
  }
  throw new Error('Timed out waiting for partial diff hydration');
}

async function waitForSyntheticBottomSeparator(
  fileContainer: HTMLElement,
  hunkIndex: number
): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (querySyntheticBottomSeparator(fileContainer, hunkIndex) != null) {
      return;
    }
    await wait(10);
  }
  throw new Error('Timed out waiting for synthetic bottom separator');
}

function querySyntheticBottomSeparator(
  fileContainer: HTMLElement,
  hunkIndex: number
): Element | null {
  const root = fileContainer.shadowRoot ?? fileContainer;
  return root.querySelector(
    `[data-expand-index="${hunkIndex}"] [data-expand-up]`
  );
}

async function expectOneSidedPartialDoesNotStartHydration({
  partial,
}: {
  partial: FileDiffMetadata;
}): Promise<void> {
  const { cleanup } = installDom();
  let instance: TestFileDiff | undefined;
  try {
    let loadCalls = 0;
    const fileContainer = document.createElement('div');
    instance = new TestFileDiff({
      disableErrorHandling: true,
      disableFileHeader: true,
      expandUnchanged: true,
      loadDiffFiles: () => {
        loadCalls++;
        return Promise.resolve(loadedFiles);
      },
    });

    instance.render({
      fileContainer,
      fileDiff: partial,
      deferManagers: true,
      preventEmit: true,
    });
    expect(loadCalls).toBe(0);
    expect(instance.getPendingFileLoadPromiseForTest()).toBeUndefined();

    instance.expandHunk(0, 'both', 1);
    expect(loadCalls).toBe(0);
    expect(instance.getInputDiffForTest()).toBe(partial);
    expect(instance.getInputDiffForTest()?.isPartial).toBe(true);
    expect(instance.getPendingFileLoadPromiseForTest()).toBeUndefined();
    expect(() => instance?.__prepareForEditing()).toThrow(
      'this partial diff cannot be hydrated'
    );
    let preparationError: unknown;
    try {
      await instance.prepareForEditing();
    } catch (error) {
      preparationError = error;
    }
    expect(preparationError).toBeInstanceOf(Error);
    expect(preparationError).toHaveProperty(
      'message',
      expect.stringContaining('this partial diff cannot be hydrated')
    );
  } finally {
    instance?.cleanUp();
    cleanup();
  }
}

describe('FileDiff partial hydration', () => {
  test('a new edit waits for its external baseline before creating a keyless session', async () => {
    const { cleanup } = installDom();
    const { oldFile, newFile, partial } = createPartialChange('session.ts');
    partial.cacheKey = 'external:partial-session';
    const deferred = createDeferred<FileDiffLoadedFiles>();
    const fileContainer = document.createElement('div');
    document.body.appendChild(fileContainer);
    const instance = new TestFileDiff({
      disableErrorHandling: true,
      disableFileHeader: true,
      useTokenTransformer: true,
      loadDiffFiles: (fileDiff) => {
        expect(fileDiff).toBe(partial);
        return deferred.promise;
      },
    });
    let detach: ReturnType<TestFileDiff['__attachEditor']> | undefined;

    try {
      instance.render({
        fileDiff: partial,
        fileContainer,
        forceRender: true,
      });
      expect(() =>
        instance.__attachEditor(createEditorInstance('file-diff'))
      ).toThrow('the component is not ready to edit');
      const readyForEditing = instance.prepareForEditing();

      const partialSession = instance.getWorkingDiffForTest();
      expect(partialSession).toBeDefined();
      // Partial inputs remain external-only until the complete files arrive;
      // session ownership begins with the fully hydrated value.
      expect(partialSession).toBe(partial);

      const loadPromise = instance.getPendingFileLoadPromiseForTest();
      expect(loadPromise).toBeDefined();
      deferred.resolve({ oldFile, newFile });
      await readyForEditing;
      detach = instance.__attachEditor(createEditorInstance('file-diff'));

      const hydratedSession = instance.getWorkingDiffForTest();
      expect(hydratedSession).toBeDefined();
      expect(hydratedSession).not.toBe(partial);
      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(partial.isPartial).toBe(false);
      expect(partial.cacheKey).toBe('external:partial-session:hydrated');
      expect(hydratedSession?.isPartial).toBe(false);
      expect(hydratedSession?.cacheKey).toBeUndefined();
      expect(hydratedSession?.additionLines).toBe(partial.additionLines);
      expect(hydratedSession?.deletionLines).toBe(partial.deletionLines);
      expect(hydratedSession?.hunks).toBe(partial.hunks);
      expect(hydratedSession?.additionLines.join('')).toBe(newFile.contents);
      expect(hydratedSession?.deletionLines.join('')).toBe(oldFile.contents);
    } finally {
      detach?.();
      instance.cleanUp();
      cleanup();
    }
  });

  test('a full replacement can start editing before the old partial load completes', async () => {
    const { cleanup } = installDom();
    const { oldFile, newFile, partial } = createPartialChange('replaced.txt');
    partial.cacheKey = 'external:partial';
    const replacement = parseDiffFromFile(
      { name: 'replaced.txt', contents: 'previous\n' },
      { name: 'replaced.txt', contents: 'replacement\n' }
    );
    replacement.cacheKey = 'external:full';
    const deferred = createDeferred<FileDiffLoadedFiles>();
    const fileContainer = document.createElement('div');
    document.body.appendChild(fileContainer);
    const instance = new TestFileDiff({
      disableErrorHandling: true,
      disableFileHeader: true,
      useTokenTransformer: true,
      loadDiffFiles: () => deferred.promise,
    });
    let detach: ReturnType<TestFileDiff['__attachEditor']> | undefined;
    let loadPromise: Promise<void> | undefined;

    try {
      await instance.initializeHighlighterForTest();
      instance.render({
        fileDiff: partial,
        fileContainer,
        forceRender: true,
      });
      void instance.__prepareForEditing();
      loadPromise = instance.getPendingFileLoadPromiseForTest();
      assertDefined(loadPromise, 'expected partial hydration to be pending');

      instance.render({
        fileDiff: replacement,
        fileContainer,
        forceRender: true,
      });
      expect(instance.getLoadingStateForTest()).toBeUndefined();
      detach = instance.__attachEditor(createEditorInstance('file-diff'));

      const editSessionDiff = instance.getWorkingDiffForTest();
      expect(instance.getInputDiffForTest()).toBe(replacement);
      expect(editSessionDiff).not.toBe(replacement);
      expect(editSessionDiff?.cacheKey).toBeUndefined();
      expect(editSessionDiff?.additionLines).toBe(replacement.additionLines);
      const sessionDocument = createTextDocumentFromLines<'file-diff'>(
        'file-diff',
        replacement.additionLines,
        'inmemory://file-diff-partial'
      );
      expect(() =>
        applySessionEdits(instance, sessionDocument, [
          lineEdit(sessionDocument, 0, 'edited'),
        ])
      ).not.toThrow();
      expect(editSessionDiff?.additionLines[0]).toBe('edited\n');
      expect(replacement.additionLines[0]).toBe('replacement\n');

      deferred.resolve({ oldFile, newFile });
      await loadPromise;
      expect(partial.isPartial).toBe(true);
      expect(instance.getInputDiffForTest()).toBe(replacement);
      expect(instance.getWorkingDiffForTest()).toBe(editSessionDiff);
    } finally {
      deferred.resolve({ oldFile, newFile });
      await loadPromise;
      detach?.();
      instance.cleanUp();
      cleanup();
    }
  });

  test('recycle reuses an in-flight load before the editor attaches', async () => {
    const { cleanup } = installDom();
    const { oldFile, newFile, partial } = createPartialChange(
      'recycled-session.ts'
    );
    partial.cacheKey = 'external:recycled-partial-session';
    const deferred = createDeferred<FileDiffLoadedFiles>();
    const fileContainer = document.createElement('div');
    document.body.appendChild(fileContainer);
    let loadCalls = 0;
    const instance = new TestFileDiff({
      disableErrorHandling: true,
      disableFileHeader: true,
      useTokenTransformer: true,
      loadDiffFiles: (fileDiff) => {
        loadCalls++;
        expect(fileDiff).toBe(partial);
        return deferred.promise;
      },
    });
    let detach: ReturnType<TestFileDiff['__attachEditor']> | undefined;

    try {
      instance.render({
        fileDiff: partial,
        fileContainer,
        forceRender: true,
      });
      const editing = instance.__prepareForEditing();
      assertDefined(editing, 'expected editor preparation to be pending');
      const loadPromise = instance.getPendingFileLoadPromiseForTest();
      expect(loadPromise).toBeDefined();
      expect(loadCalls).toBe(1);

      instance.cleanUp(true);
      instance.virtualizedSetup();
      instance.rerender();
      expect(instance.__prepareForEditing()).toBe(editing);

      expect(loadCalls).toBe(1);
      deferred.resolve({ oldFile, newFile });
      await editing;
      expect(instance.getLoadingStateForTest()).toBeUndefined();
      detach = instance.__attachEditor(createEditorInstance('file-diff'));

      const hydratedSession = instance.getWorkingDiffForTest();
      expect(hydratedSession).toBeDefined();
      expect(hydratedSession).not.toBe(partial);
      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(partial.isPartial).toBe(false);
      expect(partial.cacheKey).toBe(
        'external:recycled-partial-session:hydrated'
      );
      expect(hydratedSession?.isPartial).toBe(false);
      expect(hydratedSession?.cacheKey).toBeUndefined();
      expect(hydratedSession?.additionLines).toBe(partial.additionLines);
      expect(hydratedSession?.deletionLines).toBe(partial.deletionLines);
      expect(hydratedSession?.hunks).toBe(partial.hunks);
      expect(hydratedSession?.additionLines.join('')).toBe(newFile.contents);
      expect(hydratedSession?.deletionLines.join('')).toBe(oldFile.contents);
      expect(loadCalls).toBe(1);
    } finally {
      detach?.();
      instance.cleanUp();
      cleanup();
    }
  });

  test('the first edit after pure-rename hydration separates the aliased file sides', async () => {
    const { cleanup } = installDom();
    const { newFile, partial } = createPartialPureRename();
    partial.cacheKey = 'external:partial-rename';
    const deferred = createDeferred<FileDiffLoadedFiles>();
    const fileContainer = document.createElement('div');
    document.body.appendChild(fileContainer);
    const instance = new TestFileDiff({
      disableErrorHandling: true,
      disableFileHeader: true,
      useTokenTransformer: true,
      loadDiffFiles: (fileDiff) => {
        expect(fileDiff).toBe(partial);
        return deferred.promise;
      },
    });
    let detach: ReturnType<TestFileDiff['__attachEditor']> | undefined;

    try {
      instance.render({
        fileDiff: partial,
        fileContainer,
        forceRender: true,
      });
      void instance.__prepareForEditing();
      const loadPromise = instance.getPendingFileLoadPromiseForTest();
      expect(loadPromise).toBeDefined();
      deferred.resolve({ oldFile: null, newFile });
      await loadPromise;
      detach = instance.__attachEditor(createEditorInstance('file-diff'));

      const hydratedSession = instance.getWorkingDiffForTest();
      expect(hydratedSession).toBeDefined();
      if (hydratedSession == null) return;
      expect(hydratedSession).not.toBe(partial);
      expect(hydratedSession.isPartial).toBe(false);
      expect(hydratedSession.cacheKey).toBeUndefined();
      expect(partial.isPartial).toBe(false);
      expect(partial.cacheKey).toBe('external:partial-rename:hydrated');
      // hydratePartialDiff intentionally reuses one owned line array for both
      // sides of a pure rename. The first addition-side write must break that
      // alias instead of changing the read-only deletion side.
      expect(hydratedSession.additionLines).toBe(hydratedSession.deletionLines);
      expect(hydratedSession.additionLines).toBe(partial.additionLines);
      expect(partial.additionLines).toBe(partial.deletionLines);
      const hydratedBaseBefore = structuredClone(partial);

      const renameDocument = createTextDocumentFromLines<'file-diff'>(
        'file-diff',
        hydratedSession.additionLines,
        'inmemory://file-diff-rename'
      );
      applySessionEdits(instance, renameDocument, [
        lineEdit(renameDocument, 0, 'ALPHA'),
      ]);

      expect(instance.getRendererDiffForTest()).toBe(hydratedSession);
      expect(hydratedSession.additionLines).not.toBe(
        hydratedSession.deletionLines
      );
      expect(hydratedSession.deletionLines).toEqual(['alpha\n', 'beta\n']);
      expect(hydratedSession.deletionLines).toBe(partial.deletionLines);
      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(partial.additionLines).toBe(partial.deletionLines);
      expect(partial).toEqual(hydratedBaseBefore);
    } finally {
      detach?.();
      instance.cleanUp();
      cleanup();
    }
  });

  for (const [control, selector, chunk] of [
    ['label', '[data-unmodified-lines]', 3],
    ['both', '[data-expand-both]', 3],
    ['up', '[data-expand-up]', 1],
    ['down', '[data-expand-down]', 1],
  ] as const) {
    test(`keeps the ${control} target when Shift expands the entire gap`, async () => {
      const { cleanup, window } = installDom();
      const partial = parseSinglePartialFile(
        '--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-a\n+A\n@@ -5 +5 @@\n-b\n+B\n'
      );
      const fileContainer = document.createElement('div');
      const deferred = createDeferred<FileDiffLoadedFiles>();
      const instance = new TestFileDiff({
        diffStyle: 'unified',
        expansionLineCount: chunk,
        loadDiffFiles: () => deferred.promise,
      });
      try {
        instance.render({ fileContainer, fileDiff: partial });
        await waitForSyntheticBottomSeparator(
          fileContainer,
          partial.hunks.length
        );
        const target = fileContainer.shadowRoot?.querySelector(
          `[data-gutter] [data-expand-index="1"] ${selector}`
        );
        assertDefined(target, 'expected a middle separator control');
        target.dispatchEvent(
          new window.MouseEvent('click', {
            bubbles: true,
            composed: true,
            shiftKey: true,
          })
        );
        expect(instance.getLoadingStateForTest()?.separator).toMatchObject({
          hunkIndex: 1,
          control,
          state: 'waiting',
        });
        // A pending click must not block a programmatic expansion.
        instance.expandHunk(2, 'up', 1);
        expect(instance.getExpandedHunkForTest(2).fromStart).toBe(1);
        deferred.resolve({
          oldFile: { name: 'file.txt', contents: 'a\n2\n3\n4\nb\n6\n' },
          newFile: { name: 'file.txt', contents: 'A\n2\n3\n4\nB\n6\n' },
        });
        await instance.getPendingFileLoadPromiseForTest();
        expect(instance.getLoadingStateForTest()).toBeUndefined();
      } finally {
        instance.cleanUp();
        cleanup();
      }
    });
  }

  test('expandHunk hydrates once and preserves expansion state changes made while loading', async () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile, partial } = createPartialChange('partial.ts');
      const loadedContents = { oldFile, newFile };
      const deferred = createDeferred<typeof loadedContents>();
      let loadCalls = 0;
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
        loadDiffFiles: (fileDiff) => {
          loadCalls++;
          expect(fileDiff).toBe(partial);
          return deferred.promise;
        },
      });

      instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });
      instance.expandHunk(0, 'down', 1);
      instance.expandHunk(0, 'up', 2);

      expect(loadCalls).toBe(1);
      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(true);
      expect(instance.getExpandedHunkForTest(0)).toEqual({
        fromStart: 2,
        fromEnd: 1,
      });

      deferred.resolve(loadedContents);
      await waitForHydrated(instance);

      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);
      expect(instance.getInputDiffForTest()?.additionLines).toEqual([
        'keep 1\n',
        'new value\n',
        'keep 3\n',
        'keep 4\n',
      ]);
      expect(instance.getInputDiffForTest()?.deletionLines).toEqual([
        'keep 1\n',
        'old value\n',
        'keep 3\n',
        'keep 4\n',
      ]);
      expect(instance.getExpandedHunkForTest(0)).toEqual({
        fromStart: 2,
        fromEnd: 1,
      });
      const hydratedInstanceFileDiff = instance.getInputDiffForTest();
      assertDefined(
        hydratedInstanceFileDiff,
        'expected FileDiff to keep hydrated file diff'
      );
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('expandHunk without a file loader throws before changing the hunk', () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { partial } = createPartialChange();
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
      });

      instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });
      const expandedBefore = instance.getExpandedHunkForTest(0);
      expect(() => instance?.expandHunk(0, 'down', 1)).toThrow(
        'loadDiffFiles is required to load full files'
      );

      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(true);
      expect(instance.getPendingFileLoadPromiseForTest()).toBeUndefined();
      expect(instance.getExpandedHunkForTest(0)).toEqual(expandedBefore);
      expect(() => instance?.__prepareForEditing()).toThrow(
        'loadDiffFiles is required to load full files'
      );
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('expandUnchanged and expandHunk do not hydrate added or deleted partial diffs', async () => {
    await expectOneSidedPartialDoesNotStartHydration(createPartialAddedFile());
    await expectOneSidedPartialDoesNotStartHydration(
      createPartialDeletedFile()
    );
  });

  test('ignores loaded files if the source diff is already full', async () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile, partial } = createPartialChange('partial.ts');
      const loadedContents = { oldFile, newFile };
      const cleanedTasks: unknown[] = [];
      const workerManager = {
        subscribeToThemeChanges() {},
        unsubscribeToThemeChanges() {},
        getPreferredHighlighter() {
          return DEFAULT_HIGHLIGHTER;
        },
        getDiffRenderOptions() {
          return {
            theme: 'github-dark',
            useTokenTransformer: false,
            tokenizeMaxLineLength: 1000,
            lineDiffType: 'word-alt',
            maxLineDiffLength: 1000,
          };
        },
        getDiffResultCache() {
          return undefined;
        },
        getPlainDiffAST() {
          return undefined;
        },
        highlightDiffAST() {},
        renderWhenLocalThemeLoads() {
          return false;
        },
        cancelLocalThemeRender() {},
        isWorkingPool() {
          return true;
        },
        shouldHighlightOnMainThread() {
          return false;
        },
        primeDiffHighlightCache() {
          return Promise.resolve();
        },
        cleanUpTasks(task: unknown) {
          cleanedTasks.push(task);
        },
      } as unknown as WorkerPoolManager;
      instance = new TestFileDiff(
        {
          disableErrorHandling: true,
          disableFileHeader: true,
        },
        workerManager
      );

      instance.fileDiff = partial;
      partial.isPartial = false;

      await instance.handleFilesLoadedForTest(partial, loadedContents);

      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(partial.isPartial).toBe(false);
      expect(cleanedTasks).toHaveLength(0);
      expect(instance.getLoadedFilesForTest()).toEqual({
        oldFile: undefined,
        newFile: undefined,
      });
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('expanding the synthetic bottom hunk hydrates once and clears partial-only UI', async () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile, partial } = createPartialChange('partial.ts');
      const loadedContents = { oldFile, newFile };
      const deferred = createDeferred<typeof loadedContents>();
      let loadCalls = 0;
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
        diffStyle: 'unified',
        hunkSeparators: 'line-info',
        loadDiffFiles: (fileDiff) => {
          loadCalls++;
          expect(fileDiff).toBe(partial);
          return deferred.promise;
        },
      });

      instance.render({
        fileContainer,
        fileDiff: partial,
        preventEmit: true,
      });
      await waitForSyntheticBottomSeparator(
        fileContainer,
        partial.hunks.length
      );
      expect(fileContainer.shadowRoot?.textContent).toContain(
        'More unchanged context may be available'
      );

      instance.expandHunk(partial.hunks.length, 'up');
      expect(loadCalls).toBe(1);
      assertDefined(
        instance.getPendingFileLoadPromiseForTest(),
        'expected hydration to be pending after expanding synthetic bottom hunk'
      );

      instance.expandHunk(partial.hunks.length, 'up');
      expect(loadCalls).toBe(1);

      deferred.resolve(loadedContents);
      await waitForHydrated(instance);

      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);
      expect(fileContainer.shadowRoot?.textContent).not.toContain(
        'More unchanged context may be available'
      );
      expect(
        querySyntheticBottomSeparator(fileContainer, partial.hunks.length)
      ).toBeNull();
      expect(instance.getPendingFileLoadPromiseForTest()).toBeUndefined();
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('expandHunk on full diffs does not start partial hydration', () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile } = createPartialChange();
      const fullDiff = parseDiffFromFile(oldFile, newFile);
      let loadCalls = 0;
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
        loadDiffFiles: () => {
          loadCalls++;
          return Promise.resolve({ oldFile, newFile });
        },
      });

      instance.render({
        fileContainer,
        fileDiff: fullDiff,
        deferManagers: true,
        preventEmit: true,
      });
      instance.expandHunk(0, 'both', 1);

      expect(loadCalls).toBe(0);
      expect(instance.getInputDiffForTest()).toBe(fullDiff);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);
      expect(instance.getPendingFileLoadPromiseForTest()).toBeUndefined();
      expect(instance.getExpandedHunkForTest(0)).toEqual({
        fromStart: 1,
        fromEnd: 1,
      });
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('rendering a partial diff after a full diff replaces the rendered metadata', () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile, partial } = createPartialChange();
      const fullDiff = parseDiffFromFile(oldFile, newFile);
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
      });

      instance.render({
        fileContainer,
        fileDiff: fullDiff,
        deferManagers: true,
        preventEmit: true,
      });

      const didRender = instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });

      expect(didRender).toBe(true);
      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(true);
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('hydrate can only initialize a FileDiff instance', () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile } = createPartialChange();
      const fullDiff = parseDiffFromFile(oldFile, newFile);
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
      });

      instance.hydrate({
        fileContainer,
        fileDiff: fullDiff,
        preventEmit: true,
      });

      expect(() => {
        instance!.hydrate({
          fileContainer,
          fileDiff: fullDiff,
          preventEmit: true,
        });
      }).toThrow(
        'FileDiff.hydrate: hydrate can only be called before the instance has rendered or hydrated'
      );
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('hydrate after render rejects FileDiff updates', () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile } = createPartialChange();
      const fullDiff = parseDiffFromFile(oldFile, newFile);
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
      });

      instance.render({
        fileContainer,
        fileDiff: fullDiff,
        deferManagers: true,
        preventEmit: true,
      });

      expect(() => {
        instance!.hydrate({
          fileContainer,
          fileDiff: fullDiff,
          preventEmit: true,
        });
      }).toThrow(
        'FileDiff.hydrate: hydrate can only be called before the instance has rendered or hydrated'
      );
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('ignores stale loader results after the rendered diff changes', async () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile, partial } = createPartialChange('first.txt');
      const nextDiff = parseDiffFromFile(
        { name: 'second.txt', contents: 'before\n' },
        { name: 'second.txt', contents: 'after\n' }
      );
      const deferred = createDeferred<{
        oldFile: FileContents;
        newFile: FileContents;
      }>();
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
        loadDiffFiles: () => deferred.promise,
      });

      instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });
      instance.expandHunk(0, 'down', 1);
      instance.render({
        fileContainer,
        fileDiff: nextDiff,
        deferManagers: true,
        preventEmit: true,
      });

      deferred.resolve({ oldFile, newFile });
      await wait(10);

      expect(instance.getInputDiffForTest()).toBe(nextDiff);
      expect(instance.getInputDiffForTest()?.name).toBe('second.txt');
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);
      expect(instance.getInputDiffForTest()?.additionLines).toEqual([
        'after\n',
      ]);
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  for (const disableLineMatching of [false, true]) {
    test(`derives hydrated cache keys using disableLineMatching=${disableLineMatching}`, async () => {
      const { cleanup } = installDom();
      let instance: TestFileDiff | undefined;
      try {
        const { oldFile, newFile, partial } = createPartialChange();
        delete partial.cacheKey;
        instance = new TestFileDiff({
          disableErrorHandling: true,
          disableFileHeader: true,
          parseDiffOptions: { disableLineMatching },
          loadDiffFiles: () => Promise.resolve({ oldFile, newFile }),
        });
        instance.render({
          fileContainer: document.createElement('div'),
          fileDiff: partial,
          deferManagers: true,
          preventEmit: true,
        });
        instance.expandHunk(0, 'down', 1);
        await instance.getPendingFileLoadPromiseForTest();

        expect(partial.isPartial).toBe(false);
        expect(instance.getInputDiffForTest()?.cacheKey).toBe(
          composeCacheKey(
            disableLineMatching ? 'hydrated-files-raw' : 'hydrated-files',
            oldFile.cacheKey!,
            newFile.cacheKey!
          )
        );
      } finally {
        instance?.cleanUp();
        cleanup();
      }
    });
  }

  test('primes eligible worker highlights with the hydrated source diff', async () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile, partial } = createPartialChange('partial.ts');
      partial.cacheKey = 'partial-cache';
      const loadedContents = { oldFile, newFile };
      const loadDeferred = createDeferred<typeof loadedContents>();
      const { primeDeferred, primedDiffs, workerManager } =
        createPrimeWorkerManager();
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff(
        {
          disableErrorHandling: true,
          disableFileHeader: true,
          loadDiffFiles: () => loadDeferred.promise,
        },
        workerManager
      );

      instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });
      instance.expandHunk(0, 'down', 1);
      const hydrationPromise = instance.getPendingFileLoadPromiseForTest();
      assertDefined(hydrationPromise, 'expected hydration to be pending');

      loadDeferred.resolve(loadedContents);
      await wait(0);

      expect(primedDiffs).toHaveLength(1);
      expect(primedDiffs[0]).toBe(partial);
      expect(primedDiffs[0]?.isPartial).toBe(false);
      expect(primedDiffs[0]?.cacheKey).toBe('partial-cache:hydrated');
      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);

      primeDeferred.resolve(undefined);
      await hydrationPromise;

      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('continues after the worker priming timeout elapses', async () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile, partial } = createPartialChange('partial.ts');
      partial.cacheKey = 'partial-cache';
      const loadedContents = { oldFile, newFile };
      const { primeDeferred, primedDiffs, workerManager } =
        createPrimeWorkerManager();
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff(
        {
          disableErrorHandling: true,
          disableFileHeader: true,
          loadDiffFiles: () => Promise.resolve(loadedContents),
        },
        workerManager
      );

      instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });
      instance.expandHunk(0, 'down', 1);
      const hydrationPromise = instance.getPendingFileLoadPromiseForTest();
      assertDefined(hydrationPromise, 'expected hydration to be pending');

      await waitForHydrated(instance);
      await hydrationPromise;

      expect(primedDiffs).toHaveLength(1);
      expect(primedDiffs[0]).toBe(partial);
      expect(primedDiffs[0]?.cacheKey).toBe('partial-cache:hydrated');
      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);
      primeDeferred.resolve(undefined);
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('commits hydrated diffs when worker priming rejects', async () => {
    const { cleanup } = installDom();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile, partial } = createPartialChange('partial.ts');
      partial.cacheKey = 'partial-cache';
      const loadedContents = { oldFile, newFile };
      const primingError = new Error('prime failed');
      const { primeDeferred, primedDiffs, workerManager } =
        createPrimeWorkerManager();
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff(
        {
          disableErrorHandling: true,
          disableFileHeader: true,
          loadDiffFiles: () => Promise.resolve(loadedContents),
        },
        workerManager
      );

      instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });
      instance.expandHunk(0, 'down', 1);
      await wait(0);

      primeDeferred.reject(primingError);
      await waitForHydrated(instance);

      expect(primedDiffs).toHaveLength(1);
      expect(primedDiffs[0]).toBe(partial);
      expect(primedDiffs[0]?.cacheKey).toBe('partial-cache:hydrated');
      expect(consoleError.mock.calls[0]?.[0]).toBe(primingError);
      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);
    } finally {
      consoleError.mockRestore();
      instance?.cleanUp();
      cleanup();
    }
  });

  test('ignores stale hydration results after the rendered diff changes while priming is pending', async () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile, partial } = createPartialChange('first.ts');
      partial.cacheKey = 'partial-cache';
      const nextDiff = parseDiffFromFile(
        { name: 'second.ts', contents: 'const value = "before";\n' },
        { name: 'second.ts', contents: 'const value = "after";\n' }
      );
      const loadedContents = { oldFile, newFile };
      const { primeDeferred, primedDiffs, workerManager } =
        createPrimeWorkerManager();
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff(
        {
          disableErrorHandling: true,
          disableFileHeader: true,
          loadDiffFiles: () => Promise.resolve(loadedContents),
        },
        workerManager
      );

      instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });
      instance.expandHunk(0, 'down', 1);
      await wait(0);

      expect(primedDiffs).toHaveLength(1);
      expect(primedDiffs[0]?.cacheKey).toBe('partial-cache:hydrated');
      instance.render({
        fileContainer,
        fileDiff: nextDiff,
        deferManagers: true,
        preventEmit: true,
      });
      primeDeferred.resolve(undefined);
      await wait(0);

      expect(instance.getInputDiffForTest()).toBe(nextDiff);
      expect(instance.getInputDiffForTest()?.name).toBe('second.ts');
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);
      expect(instance.getInputDiffForTest()?.additionLines).toEqual([
        'const value = "after";\n',
      ]);
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('expandUnchanged starts hydration for pure rename partial diffs', async () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { newFile, partial } = createPartialPureRename();
      let loadCalls = 0;
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
        expandUnchanged: true,
        loadDiffFiles: (fileDiff) => {
          loadCalls++;
          expect(fileDiff).toBe(partial);
          return Promise.resolve({ oldFile: null, newFile });
        },
      });

      instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });

      expect(loadCalls).toBe(1);
      await waitForHydrated(instance);

      expect(instance.getInputDiffForTest()?.type).toBe('rename-pure');
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);
      expect(instance.getInputDiffForTest()?.additionLines).toEqual([
        'alpha\n',
        'beta\n',
      ]);
      expect(instance.getInputDiffForTest()?.deletionLines).toEqual([
        'alpha\n',
        'beta\n',
      ]);
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });

  test('only a separator joining an Edit load starts feedback, even across recycling', async () => {
    const { cleanup } = installDom();
    const { partial, oldFile, newFile } = createPartialChange();
    const deferred = createDeferred<FileDiffLoadedFiles>();
    const fileContainer = document.createElement('div');
    const instance = new TestFileDiff({
      diffStyle: 'unified',
      loadDiffFiles: () => deferred.promise,
    });
    const loading = () =>
      fileContainer.shadowRoot?.querySelector('[data-separator-loading]');
    try {
      instance.render({ fileContainer, fileDiff: partial });
      await waitForSyntheticBottomSeparator(
        fileContainer,
        partial.hunks.length
      );
      jest.useFakeTimers();
      const editing = instance.prepareForEditing();
      const load = instance.getPendingFileLoadPromiseForTest();
      jest.advanceTimersByTime(250);
      expect(loading()).toBeNull();
      instance.handleExpandHunk(partial.hunks.length, 'up');
      expect(instance.getPendingFileLoadPromiseForTest()).toBe(load);
      jest.advanceTimersByTime(199);
      expect(loading()).toBeNull();
      instance.cleanUp(true);
      jest.advanceTimersByTime(1);
      instance.virtualizedSetup();
      instance.render({ fileContainer, fileDiff: partial, forceRender: true });
      expect(loading()?.getAttribute('data-separator-loading')).toBe('up');
      deferred.resolve({ oldFile, newFile });
      await editing;
      expect(loading()).toBeNull();
      expect(instance.getLoadingStateForTest()).toBeUndefined();
    } finally {
      jest.useRealTimers();
      instance.cleanUp();
      cleanup();
    }
  });

  for (const retry of ['prepareForEditing', 'expandHunk']) {
    test(`a successful ${retry} retry clears the separator error immediately`, async () => {
      const { cleanup } = installDom();
      const { partial, oldFile, newFile } = createPartialChange();
      const fileContainer = document.createElement('div');
      const first = createDeferred<FileDiffLoadedFiles>();
      const failure = new Error('load failed');
      let files = first.promise;
      const instance = new TestFileDiff({
        disableErrorHandling: true,
        diffStyle: 'unified',
        expansionLineCount: 1,
        collapsedContextThreshold: 0,
        loadDiffFiles: () => files,
      });
      try {
        instance.render({ fileContainer, fileDiff: partial });
        await waitForSyntheticBottomSeparator(
          fileContainer,
          partial.hunks.length
        );
        const root = fileContainer.shadowRoot;
        assertDefined(root, 'expected a rendered diff');
        const separator = () =>
          root.querySelector('[data-gutter] [data-expand-index="1"]');
        const button =
          separator()?.querySelector<HTMLElement>('[data-expand-up]');
        assertDefined(button, 'expected a bottom separator');
        jest.useFakeTimers();
        button.click();
        const load = instance.getPendingFileLoadPromiseForTest();
        assertDefined(load, 'expected a pending load');
        first.reject(failure);
        expect(await getRejection(load)).toBe(failure);
        expect(separator()?.hasAttribute('data-separator-error')).toBe(true);

        files = Promise.resolve({ oldFile, newFile });
        if (retry === 'prepareForEditing') {
          await instance.prepareForEditing();
        } else {
          instance.expandHunk(0, 'down', 1);
          await instance.getPendingFileLoadPromiseForTest();
        }
        expect(partial.isPartial).toBe(false);
        expect(separator()?.hasAttribute('data-separator-error')).toBe(false);
        expect(instance.getLoadingStateForTest()).toBeUndefined();
      } finally {
        jest.useRealTimers();
        instance.cleanUp();
        cleanup();
      }
    });
  }

  for (const change of [
    'removing the loader',
    'switching to custom separators',
  ]) {
    test(`${change} clears feedback on the existing separator`, async () => {
      const { cleanup } = installDom();
      const partial = parseSinglePartialFile(
        '--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-a\n+A\n@@ -5 +5 @@\n-b\n+B\n'
      );
      const fileContainer = document.createElement('div');
      const deferred = createDeferred<FileDiffLoadedFiles>();
      const instance = new TestFileDiff({
        disableErrorHandling: true,
        diffStyle: 'split',
        expansionLineCount: 1,
        loadDiffFiles: () => deferred.promise,
      });
      try {
        instance.render({ fileContainer, fileDiff: partial });
        await waitForSyntheticBottomSeparator(
          fileContainer,
          partial.hunks.length
        );
        const root = fileContainer.shadowRoot;
        assertDefined(root, 'expected a rendered diff');
        const button = root.querySelector<HTMLElement>(
          '[data-gutter] [data-expand-up]'
        );
        assertDefined(button, 'expected a middle separator');
        jest.useFakeTimers();
        button.click();
        const load = instance.getPendingFileLoadPromiseForTest();
        assertDefined(load, 'expected a pending load');
        const failure = new Error('load failed');
        if (change === 'removing the loader') {
          deferred.reject(failure);
          expect(await getRejection(load)).toBe(failure);
          expect(root.querySelectorAll('[data-separator-error]')).toHaveLength(
            2
          );
          instance.setOptions({
            ...instance.options,
            loadDiffFiles: undefined,
          });
          instance.rerender();
          expect(instance.getExpandedHunkForTest(1).fromStart).toBe(0);
        } else {
          jest.advanceTimersByTime(200);
          expect(
            root.querySelectorAll('[data-separator-loading]')
          ).toHaveLength(2);
          instance.setOptions({
            ...instance.options,
            hunkSeparators: () => null,
          });
          instance.rerender();
          deferred.reject(failure);
          expect(await getRejection(load)).toBe(failure);
        }
        expect(
          root.querySelectorAll(
            '[data-separator-loading], [data-separator-error]'
          )
        ).toHaveLength(0);
        expect(instance.getLoadingStateForTest()).toBeUndefined();
      } finally {
        jest.useRealTimers();
        instance.cleanUp();
        cleanup();
      }
    });
  }

  test('disposal drops a shared load and its pending separator timer', async () => {
    const { cleanup } = installDom();
    const { partial, oldFile, newFile } = createPartialChange();
    const deferred = createDeferred<FileDiffLoadedFiles>();
    const instance = new TestFileDiff({
      loadDiffFiles: () => deferred.promise,
    });
    try {
      instance.render({
        fileContainer: document.createElement('div'),
        fileDiff: partial,
      });
      const editing = instance.__prepareForEditing();
      instance.handleExpandHunk(0, 'down');
      expect(instance.getLoadingStateForTest()?.separator?.state).toBe(
        'waiting'
      );
      instance.cleanUp();
      expect(instance.getLoadingStateForTest()).toBeUndefined();
      deferred.resolve({ oldFile, newFile });
      await editing;
      expect(partial.isPartial).toBe(true);
      expect(instance.getLoadingStateForTest()).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test('assigning fileDiff releases the previous load and its separator', async () => {
    const { cleanup } = installDom();
    const first = createPartialChange('first.txt');
    const second = createPartialChange('second.txt');
    const deferred = createDeferred<FileDiffLoadedFiles>();
    const fileContainer = document.createElement('div');
    const instance = new TestFileDiff({
      diffStyle: 'unified',
      loadDiffFiles: (diff) =>
        diff === first.partial ? deferred.promise : Promise.resolve(second),
    });
    try {
      instance.render({ fileContainer, fileDiff: first.partial });
      await waitForSyntheticBottomSeparator(
        fileContainer,
        first.partial.hunks.length
      );
      const root = fileContainer.shadowRoot;
      assertDefined(root, 'expected a rendered diff');
      const button = root.querySelector<HTMLElement>(
        '[data-gutter] [data-expand-up]'
      );
      assertDefined(button, 'expected a bottom separator');
      jest.useFakeTimers();
      button.click();
      const pending = instance.getPendingFileLoadPromiseForTest();
      instance.fileDiff = first.partial;
      jest.advanceTimersByTime(200);
      expect(root.querySelectorAll('[data-separator-loading]')).toHaveLength(1);

      instance.fileDiff = second.partial;
      expect(root.querySelectorAll('[data-separator-loading]')).toHaveLength(0);
      expect(instance.getPendingFileLoadPromiseForTest()).toBeUndefined();
      await instance.prepareForEditing();
      expect(second.partial.isPartial).toBe(false);
      deferred.resolve(first);
      await pending;
      expect(first.partial.isPartial).toBe(true);
      expect(instance.fileDiff).toBe(second.partial);
    } finally {
      jest.useRealTimers();
      instance.cleanUp();
      cleanup();
    }
  });

  test('a replaced load cannot clear a newer error or restart its timer', async () => {
    const { cleanup } = installDom();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const first = createPartialChange('first.txt');
    const second = createPartialChange('second.txt');
    second.partial.cacheKey = 'replacement';
    const deferred = createDeferred<FileDiffLoadedFiles>();
    const fileContainer = document.createElement('div');
    const instance = new TestFileDiff({
      diffStyle: 'unified',
      loadDiffFiles: (diff) => {
        if (diff === first.partial) return deferred.promise;
        throw new Error('second load failed');
      },
    });
    const error = () =>
      fileContainer.shadowRoot?.querySelector('[data-separator-error]');
    try {
      instance.render({ fileContainer, fileDiff: first.partial });
      await waitForSyntheticBottomSeparator(
        fileContainer,
        first.partial.hunks.length
      );
      jest.useFakeTimers();
      instance.handleExpandHunk(0, 'down');
      const stale = instance.getPendingFileLoadPromiseForTest();
      jest.advanceTimersByTime(200);
      instance.render({ fileContainer, fileDiff: second.partial });
      expect(
        fileContainer.shadowRoot?.querySelector('[data-separator-loading]')
      ).toBeNull();
      instance.handleExpandHunk(second.partial.hunks.length, 'up');
      await instance.getPendingFileLoadPromiseForTest();
      expect(error()?.getAttribute('data-expand-index')).toBe('1');
      jest.advanceTimersByTime(1999);
      deferred.reject(new Error('first load failed'));
      await stale;
      expect(error()?.getAttribute('data-expand-index')).toBe('1');
      jest.advanceTimersByTime(1);
      expect(error()).toBeNull();
      expect(instance.getLoadingStateForTest()).toBeUndefined();
    } finally {
      jest.useRealTimers();
      consoleError.mockRestore();
      instance.cleanUp();
      cleanup();
    }
  });

  test('logs loader errors, keeps partial diff intact, and allows retry', async () => {
    const { cleanup } = installDom();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    let instance: TestFileDiff | undefined;
    try {
      const { oldFile, newFile, partial } = createPartialChange();
      const loadedContents = { oldFile, newFile };
      const loadError = new Error('load failed');
      let loadCalls = 0;
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableFileHeader: true,
        loadDiffFiles: () => {
          loadCalls++;
          if (loadCalls === 1) {
            return Promise.reject(loadError);
          }
          return Promise.resolve(loadedContents);
        },
      });

      instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });
      instance.expandHunk(0, 'down', 1);
      await wait(10);

      expect(loadCalls).toBe(1);
      expect(consoleError.mock.calls[0]?.[0]).toBe(loadError);
      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(true);
      expect(instance.getPendingFileLoadPromiseForTest()).toBeUndefined();

      instance.expandHunk(0, 'up', 1);
      expect(loadCalls).toBe(2);
      await waitForHydrated(instance);

      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(false);
      expect(instance.getInputDiffForTest()?.additionLines).toEqual([
        'keep 1\n',
        'new value\n',
        'keep 3\n',
        'keep 4\n',
      ]);
    } finally {
      consoleError.mockRestore();
      instance?.cleanUp();
      cleanup();
    }
  });

  test('rejects the hydration promise when disableErrorHandling is true', async () => {
    const { cleanup } = installDom();
    let instance: TestFileDiff | undefined;
    try {
      const { partial } = createPartialChange();
      const loadError = new Error('load failed');
      const fileContainer = document.createElement('div');
      instance = new TestFileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
        loadDiffFiles: () => Promise.reject(loadError),
      });

      instance.render({
        fileContainer,
        fileDiff: partial,
        deferManagers: true,
        preventEmit: true,
      });
      instance.expandHunk(0, 'down', 1);
      const hydrationPromise = instance.getPendingFileLoadPromiseForTest();
      assertDefined(hydrationPromise, 'expected hydration to be pending');

      let rejectedError: unknown;
      try {
        await hydrationPromise;
      } catch (error: unknown) {
        rejectedError = error;
      }

      expect(rejectedError).toBe(loadError);
      expect(instance.getInputDiffForTest()).toBe(partial);
      expect(instance.getInputDiffForTest()?.isPartial).toBe(true);
      expect(instance.getPendingFileLoadPromiseForTest()).toBeUndefined();
    } finally {
      instance?.cleanUp();
      cleanup();
    }
  });
});
