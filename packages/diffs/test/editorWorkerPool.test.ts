import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { ElementContent } from 'hast';
import { toHtml } from 'hast-util-to-html';

import { parseDiffFromFile } from '../src';
import { File } from '../src/components/File';
import { FileDiff } from '../src/components/FileDiff';
import { VirtualizedFile } from '../src/components/VirtualizedFile';
import { VirtualizedFileDiff } from '../src/components/VirtualizedFileDiff';
import { Virtualizer } from '../src/components/Virtualizer';
import { Editor } from '../src/editor/editor';
import { TextDocument } from '../src/editor/textDocument';
import {
  disposeHighlighter,
  getSharedHighlighter,
} from '../src/highlighter/shared_highlighter';
import {
  DiffHunksRenderer,
  type HunksRenderResult,
} from '../src/renderers/DiffHunksRenderer';
import { FileRenderer } from '../src/renderers/FileRenderer';
import { preloadDiffHTML } from '../src/ssr/preloadDiffs';
import type {
  DiffsHighlighter,
  FileContents,
  FileDiffMetadata,
  HighlightedToken,
} from '../src/types';
import { getDiffHunksRendererOptions } from '../src/utils/getDiffHunksRendererOptions';
import { renderDiffWithHighlighter } from '../src/utils/renderDiffWithHighlighter';
import { renderFileWithHighlighter } from '../src/utils/renderFileWithHighlighter';
import type { RenderDiffRequest } from '../src/worker/types';
import type { WorkerPoolManager } from '../src/worker/WorkerPoolManager';
import { createRoot, installDom, wait } from './domHarness';
import { createEditorInstance, lineEdit } from './editorTestUtils';
import {
  columnContent,
  createDeferred,
  type Deferred,
  fileContentAST,
} from './testUtils';
import {
  createInitializedManager,
  installAnimationFramePolyfill,
  respondToDiffRequest,
  respondToFileRequest,
  type TestWorker,
  withTimeout,
} from './workerPoolHarness';

// During an edit session (begun at editor attach), File/FileDiff renderers
// stay on the main thread: renders use editor-compatible token-transformer
// markup, no worker requests are issued for the edited surface, and pool
// results that were already in flight are refused. These tests cover that
// behavior at the renderer level plus the component wiring.

let restoreAnimationFrame: (() => void) | undefined;

class DeferredHighlighterDiffRenderer extends DiffHunksRenderer {
  readonly initializations: Deferred<DiffsHighlighter>[] = [];

  override initializeHighlighter(): Promise<DiffsHighlighter> {
    const deferred = createDeferred<DiffsHighlighter>();
    this.initializations.push(deferred);
    return deferred.promise;
  }
}

let sharedHighlighter: DiffsHighlighter;

beforeAll(async () => {
  restoreAnimationFrame = installAnimationFramePolyfill();
  sharedHighlighter = await getSharedHighlighter({
    themes: ['pierre-dark'],
    langs: ['typescript'],
    preferredHighlighter: 'shiki-js',
  });
});

afterAll(async () => {
  restoreAnimationFrame?.();
  await disposeHighlighter();
});

const FILE_CONTENTS = 'const a = 1;\n\nconst b = 2;\n';

function createFile(cacheKey: string): FileContents {
  return { name: 'demo.ts', contents: FILE_CONTENTS, cacheKey };
}

// Applies an edit to the session as the editor does: the document changes,
// then the renderer's model takes the change.
function editFirstLine(
  renderer: FileRenderer,
  session: FileContents,
  text: string
): void {
  const document = new TextDocument<'file', undefined>(
    'inmemory://session',
    session.contents
  );
  const change = document.applyEdits([lineEdit(document, 0, text)]);
  if (change == null) {
    throw new Error('the edit applied nothing');
  }
  renderer.applyChange(change, document);
}

// A structurally valid plain (non-transformer) worker result for `contents`:
// one line element per line, the shape processFileResult requires.
function plainFileCode(contents: string): ElementContent[] {
  return contents.split('\n').map((text, index) => ({
    type: 'element',
    tagName: 'div',
    properties: {
      'data-line': index + 1,
      'data-line-type': 'context',
      'data-line-index': index,
    },
    children: [{ type: 'text', value: text.length > 0 ? text : '\n' }],
  }));
}

function renderedDiffHtml(
  result: ReturnType<DiffHunksRenderer['renderDiff']>
): string {
  return toHtml([
    ...columnContent(result?.columns.unified),
    ...columnContent(result?.columns.additions),
    ...columnContent(result?.columns.deletions),
  ]);
}

function createWorkerDiff(
  cacheKeyPrefix: string,
  contents: string,
  name = 'pending.ts'
): FileDiffMetadata {
  return parseDiffFromFile(
    {
      name,
      contents: name.endsWith('.txt') ? 'before\n' : 'const before = 0;\n',
      cacheKey: `${cacheKeyPrefix}:old`,
    },
    {
      name,
      contents,
      cacheKey: `${cacheKeyPrefix}:new`,
    }
  );
}

function respondWithHighlightedDiff(
  manager: WorkerPoolManager,
  worker: TestWorker,
  request: RenderDiffRequest,
  diff: FileDiffMetadata
): void {
  const options = manager.getDiffRenderOptions();
  worker.respond({
    type: 'success',
    requestType: 'diff',
    id: request.id,
    result: renderDiffWithHighlighter(diff, sharedHighlighter, options),
    options,
    sentAt: Date.now(),
  });
}

async function renderHighlightedDiff(
  renderer: DiffHunksRenderer,
  manager: WorkerPoolManager,
  worker: TestWorker,
  diff: FileDiffMetadata
): Promise<HunksRenderResult> {
  renderer.renderDiff(diff);
  const request = await withTimeout(worker.waitForDiffRequest());
  respondWithHighlightedDiff(manager, worker, request, diff);
  await waitFor(() => expect(manager.getDiffResultCache(diff)).toBeDefined());

  const result = renderer.renderDiff(diff);
  if (result == null) {
    throw new Error('Expected the highlighted diff to render');
  }
  return result;
}

// Budget stays below bun's 5s test timeout so a failing poll rejects (and
// the test's finally-cleanup runs) before bun abandons the test — a zombie
// cleanup firing mid-way through a later test tears down its DOM globals.
async function waitFor(
  assertion: () => void,
  timeoutMs = 4_000
): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() - start > timeoutMs) {
        throw error;
      }
      await wait(10);
    }
  }
}

describe('hydrated FileDiff edit session', () => {
  test('an editor attached to hydrated markup finds its rows without a new highlight', async () => {
    const dom = installDom();
    const options = {
      theme: 'pierre-dark',
      useTokenTransformer: true,
      disableFileHeader: true,
      diffStyle: 'unified',
    } as const;
    const diff = parseDiffFromFile(
      { name: 'a.ts', contents: 'const a = 1;\nconst b = 2;', cacheKey: 'old' },
      { name: 'a.ts', contents: 'const a = 3;\nconst b = 2;', cacheKey: 'new' }
    );
    const html = await preloadDiffHTML({ fileDiff: diff, options });
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const fileDiff = new FileDiff(options, manager);
    const editor = new Editor('file-diff');
    try {
      // A warmed pool cache makes the hydrated markup editor-ready as is.
      const primed = manager.primeDiffHighlightCache(diff);
      const request = await withTimeout(worker.waitForDiffRequest());
      respondWithHighlightedDiff(manager, worker, request, diff);
      await primed;

      fileDiff.hydrate({
        fileDiff: diff,
        fileContainer: container,
        prerenderedHTML: html,
      });
      editor.edit(fileDiff);
      // The cached highlight serves the session; the hydrated columns are
      // written once so the rows get keys the editor can address them by.
      expect(worker.diffRequestCount).toBe(1);
      const rows = [
        ...(container.shadowRoot?.querySelectorAll<HTMLElement>(
          '[data-line]'
        ) ?? []),
      ];
      expect(rows.map((row) => row.textContent)).toEqual([
        'const a = 1;',
        'const a = 3;',
        'const b = 2;',
      ]);
      expect(fileDiff.lineElement(0)).toBe(rows[1]);
      expect(fileDiff.lineElement(1)).toBe(rows[2]);
    } finally {
      editor.cleanUp();
      fileDiff.cleanUp();
      manager.terminate();
      dom.cleanup();
    }
  });
});

describe('FileRenderer edit session', () => {
  test('editing renders locally with editor-compatible token markup', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const file = createFile('file:session');

      renderer.renderFile(file);
      await withTimeout(worker.waitForFileRequest());
      expect(worker.fileRequestCount).toBe(1);

      const editSessionFile = renderer.startEditSession(file);
      const result = renderer.renderFile(editSessionFile);
      if (result == null) {
        throw new Error('expected a render result');
      }
      const html = toHtml(fileContentAST(result));
      expect(html).toContain('data-char');
      expect(html).toContain('<br>');
      expect(worker.fileRequestCount).toBe(1);
      expect(consoleError).toHaveBeenCalledTimes(1);
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });

  test('ignores a worker result that finishes after editing begins', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const file = createFile('file:late');

      renderer.renderFile(file);
      const request = await withTimeout(worker.waitForFileRequest());

      const editSessionFile = renderer.startEditSession(file);
      renderer.renderFile(editSessionFile);
      const poolMarker: ElementContent[] = [
        {
          type: 'element',
          tagName: 'div',
          properties: { 'data-line': 1, 'data-pool-result': '' },
          children: [],
        },
      ];
      respondToFileRequest(manager, worker, request, poolMarker);
      // Let the refused worker result have a chance to (wrongly) apply before
      // asserting it did not; the session already painted synchronously.
      await wait(50);

      const result = renderer.renderFile(editSessionFile);
      if (result == null) {
        throw new Error('expected a render result');
      }
      expect(toHtml(fileContentAST(result))).not.toContain('data-pool-result');
      expect(consoleError).toHaveBeenCalledTimes(1);
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });

  test('ignores a late worker result even when its render options match the editor', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const file = createFile('file:pool-transformer');

      renderer.renderFile(file);
      const request = await withTimeout(worker.waitForFileRequest());

      const editSessionFile = renderer.startEditSession(file);
      renderer.renderFile(editSessionFile);
      const poolMarker: ElementContent[] = [
        {
          type: 'element',
          tagName: 'div',
          properties: { 'data-line': 1, 'data-pool-result': '' },
          children: [],
        },
      ];
      // With useTokenTransformer already on, the pool's options equal the
      // session options — the refused result must not sneak back in through
      // the manager's result cache on the next session render.
      respondToFileRequest(manager, worker, request, poolMarker);
      // Let the refused worker result have a chance to (wrongly) apply before
      // asserting it did not; the session already painted synchronously.
      await wait(50);

      // The session render stays local: no adoption of the refused result.
      let result = renderer.renderFile(editSessionFile);
      if (result == null) {
        throw new Error('expected a render result');
      }
      expect(toHtml(fileContentAST(result))).not.toContain('data-pool-result');

      result = renderer.renderFile(editSessionFile);
      if (result == null) {
        throw new Error('expected a render result');
      }
      const html = toHtml(fileContentAST(result));
      expect(html).not.toContain('data-pool-result');
      expect(html).toContain('data-char');
      expect(html).toContain('color:');
      expect(worker.fileRequestCount).toBe(1);
    } finally {
      manager.terminate();
    }
  });

  test('hydrating a file during editing does not request a worker render', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const editSessionFile = renderer.startEditSession(
        createFile('file:hydrate')
      );
      renderer.hydrate(editSessionFile);
      await wait(50);
      expect(worker.fileRequestCount).toBe(0);
    } finally {
      manager.terminate();
    }
  });

  test('ending an edit session preserves private edits without changing the external file', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const file = createFile('file:dirty');

      // Pool render settles (and populates the manager cache) before the
      // editor attaches.
      renderer.renderFile(file);
      respondToFileRequest(
        manager,
        worker,
        await withTimeout(worker.waitForFileRequest()),
        plainFileCode(FILE_CONTENTS)
      );

      const editSessionFile = renderer.startEditSession(file);
      renderer.renderFile(editSessionFile);

      editFirstLine(renderer, editSessionFile, 'const edited = 1;');

      renderer.endEditSession();
      const result = renderer.renderFile(editSessionFile);
      if (result == null) {
        throw new Error('expected a render result');
      }
      expect(file.contents).toBe(FILE_CONTENTS);
      expect(editSessionFile.contents).toContain('const edited = 1;');
      expect(toHtml(fileContentAST(result))).toContain('const edited = 1;');
    } finally {
      manager.terminate();
    }
  });

  test('ending an edit session sends later renders back to the worker', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const file = createFile('file:detach');
      const editSessionFile = renderer.startEditSession(file);

      renderer.renderFile(editSessionFile);
      expect(worker.fileRequestCount).toBe(0);

      renderer.endEditSession();
      renderer.renderFile(editSessionFile);
      await withTimeout(worker.waitForFileRequest());
      expect(worker.fileRequestCount).toBe(1);
    } finally {
      manager.terminate();
    }
  });

  test('editing a reused worker render does not change the external cache', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const externalFile = createFile('file:cached-external');
      const externalBefore = structuredClone(externalFile);

      renderer.renderFile(externalFile);
      await respondWithRealFileHighlight(manager, worker, externalFile);
      await waitFor(() => {
        expect(manager.getFileResultCache(externalFile)).toBeDefined();
      });
      renderer.renderFile(externalFile);
      const cachedExternalBefore = structuredClone(
        manager.getFileResultCache(externalFile)
      );

      const editSessionFile = renderer.startEditSession(externalFile);
      expect(renderer.editorRenderReady()).toBe(true);
      editFirstLine(renderer, editSessionFile, 'const edited = true;');

      expect(editSessionFile.contents).toContain('const edited = true;');
      expect(externalFile).toEqual(externalBefore);
      expect(manager.getFileResultCache(externalFile)).toEqual(
        cachedExternalBefore
      );
      expect(
        toHtml(manager.getFileResultCache(externalFile)?.result.code ?? [])
      ).not.toContain('const edited = true;');
    } finally {
      manager.terminate();
    }
  });
});

describe('FileRenderer worker rendering', () => {
  test('moving the window keeps the plain rows already on screen', async () => {
    const { manager } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    const renderer = new FileRenderer(
      { theme: 'pierre-dark' },
      undefined,
      undefined,
      manager
    );
    const file: FileContents = {
      name: 'window.ts',
      contents: Array.from(
        { length: 40 },
        (_, line) => `const value${line} = ${line};`
      ).join('\n'),
      cacheKey: 'window-file',
    };
    const range = (startingLine: number) => ({
      startingLine,
      totalLines: 20,
      bufferBefore: 0,
      bufferAfter: 0,
    });
    try {
      const first = renderer.renderFile(file, range(0));
      const second = renderer.renderFile(file, range(10));
      if (first == null || second == null) {
        throw new Error('expected plain render results');
      }
      expect(second.allRowsChanged).toBe(false);
      expect(second.column[0].content).toBe(first.column[10].content);
      expect(second.column[0].gutter).toBe(first.column[10].gutter);
      expect(second.column[9].content).toBe(first.column[19].content);
      expect(toHtml(fileContentAST(second)[10])).toContain(
        'const value20 = 20;'
      );
    } finally {
      renderer.cleanUp();
      manager.terminate();
    }
  });

  test('a zero-line window adds no rows to the merged result', async () => {
    const { manager } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    const renderer = new FileRenderer(
      { theme: 'pierre-dark' },
      undefined,
      undefined,
      manager
    );
    const file: FileContents = {
      name: 'collapsed.ts',
      contents: 'alpha\nbeta\ngamma',
      cacheKey: 'collapsed-file',
    };
    try {
      // A collapsed file renders a window of no lines before it expands.
      const collapsed = renderer.renderFile(file, {
        startingLine: 0,
        totalLines: 0,
        bufferBefore: 0,
        bufferAfter: 0,
      });
      expect(collapsed?.rowCount).toBe(0);
      const expanded = renderer.renderFile(file, {
        startingLine: 0,
        totalLines: 3,
        bufferBefore: 0,
        bufferAfter: 0,
      });
      expect(fileContentAST(expanded).map((row) => toHtml(row))).toEqual(
        expect.arrayContaining([expect.stringContaining('alpha')])
      );
      expect(toHtml(fileContentAST(expanded)[0])).toContain('alpha');
    } finally {
      renderer.cleanUp();
      manager.terminate();
    }
  });

  test('keeps a hydrated file selected when its replacement cannot render synchronously', async () => {
    const { manager } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    const renderer = new FileRenderer(
      { theme: 'pierre-dark' },
      undefined,
      undefined,
      manager
    );
    const currentFile: FileContents = {
      name: 'current.ts',
      contents: 'const alpha = 1;\n',
      cacheKey: 'hydrated-file:a',
    };
    const replacementFile: FileContents = {
      name: 'replacement.ts',
      contents: 'const beta = 2;\n',
      cacheKey: 'hydrated-file:b',
    };

    try {
      renderer.hydrate(currentFile);
      expect(renderer.fileCache).toBe(currentFile);
      expect(renderer.renderFile(currentFile)).toBeUndefined();
      expect(renderer.fileCache).toBe(currentFile);
      expect(renderer.getFileForNextRender(replacementFile)).toBe(currentFile);
      expect(renderer.renderFile(replacementFile)).toBeUndefined();
      expect(renderer.fileCache).toBe(currentFile);
    } finally {
      renderer.cleanUp();
      manager.terminate();
    }
  });

  test('keeps the current highlighted file visible while highlighting its replacement', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    let renderUpdates = 0;
    const renderer = new FileRenderer(
      { theme: 'pierre-dark' },
      undefined,
      () => renderUpdates++,
      manager
    );
    const currentFile: FileContents = {
      name: 'current.ts',
      contents: 'const currentValue = 1;\n',
      cacheKey: 'file:current',
    };
    const replacementFile: FileContents = {
      name: 'replacement.ts',
      contents: 'const replacementValue = 2;\n',
      cacheKey: 'file:replacement',
    };

    try {
      const primeCurrent = manager.primeFileHighlightCache(currentFile);
      await respondWithRealFileHighlight(manager, worker, currentFile);
      await withTimeout(primeCurrent);
      const currentResult = renderer.renderFile(currentFile);
      expect(toHtml(fileContentAST(currentResult) ?? [])).toContain(
        'currentValue'
      );

      const pendingResult = renderer.renderFile(replacementFile);
      expect(renderer.getFileForNextRender(replacementFile)).toBe(currentFile);
      expect(pendingResult?.file).toBe(currentFile);
      expect(toHtml(fileContentAST(pendingResult) ?? [])).toContain(
        'currentValue'
      );
      expect(toHtml(fileContentAST(pendingResult) ?? [])).not.toContain(
        'replacementValue'
      );

      await waitFor(() => expect(worker.fileRequestCount).toBe(2));
      const replacementRequest = await withTimeout(worker.waitForFileRequest());
      expect(replacementRequest.file.cacheKey).toBe(replacementFile.cacheKey);
      worker.respond({
        type: 'success',
        requestType: 'file',
        id: replacementRequest.id,
        result: renderFileWithHighlighter(
          replacementFile,
          sharedHighlighter,
          manager.getFileRenderOptions()
        ),
        options: manager.getFileRenderOptions(),
        sentAt: Date.now(),
      });
      await waitFor(() =>
        expect(renderer.getFileForNextRender(replacementFile)).toBe(
          replacementFile
        )
      );
      expect(renderer.getFileForNextRender(replacementFile)).toBe(
        replacementFile
      );
      expect(renderer.fileCache).toBe(currentFile);
      const replacementResult = renderer.renderFile(replacementFile);
      expect(renderer.fileCache).toBe(replacementFile);
      expect(replacementResult?.file).toBe(replacementFile);
      expect(toHtml(fileContentAST(replacementResult) ?? [])).toContain(
        'replacementValue'
      );
      expect(toHtml(fileContentAST(replacementResult) ?? [])).not.toContain(
        'currentValue'
      );
    } finally {
      renderer.cleanUp();
      manager.terminate();
    }
  });
});

describe('DiffHunksRenderer worker rendering', () => {
  test('keeps a hydrated diff selected until its replacement highlight is ready', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    let renderUpdates = 0;
    const renderer = new DiffHunksRenderer(
      { theme: 'pierre-dark' },
      undefined,
      () => renderUpdates++,
      manager
    );
    try {
      const diffA = createWorkerDiff('hydrated:a', 'const alpha = 1;\n');
      const diffB = createWorkerDiff('hydrated:b', 'const beta = 2;\n');

      renderer.hydrate(diffA);
      const requestA = await withTimeout(worker.waitForDiffRequest());
      expect(renderer.diffCache).toBe(diffA);
      expect(renderer.getDiffForNextRender(diffB)).toBe(diffA);
      expect(renderer.renderDiff(diffB)).toBeUndefined();
      expect(renderer.diffCache).toBe(diffA);

      respondWithHighlightedDiff(manager, worker, requestA, diffA);
      await waitFor(() => expect(worker.diffRequestCount).toBe(2));
      const requestB = await withTimeout(worker.waitForDiffRequest());
      expect(requestB.diff.cacheKey).toBe(diffB.cacheKey);
      expect(renderer.getDiffForNextRender(diffB)).toBe(diffA);

      respondWithHighlightedDiff(manager, worker, requestB, diffB);
      await waitFor(() => expect(renderUpdates).toBe(1));
      expect(renderer.getDiffForNextRender(diffB)).toBe(diffB);
      expect(renderer.diffCache).toBe(diffA);

      const renderedB = renderer.renderDiff(diffB);
      expect(renderedB?.fileDiff).toBe(diffB);
      expect(renderedDiffHtml(renderedB)).toContain('beta');
      expect(renderer.diffCache).toBe(diffB);
    } finally {
      renderer.cleanUp();
      manager.terminate();
    }
  });

  test('keeps the current highlighted diff visible while highlighting its replacement', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    let renderUpdates = 0;
    const renderer = new DiffHunksRenderer(
      { theme: 'pierre-dark' },
      undefined,
      () => renderUpdates++,
      manager
    );
    try {
      const diffA = parseDiffFromFile(
        {
          name: 'pending.ts',
          contents: 'const before = 0;\n',
          cacheKey: 'pending:a:old',
        },
        {
          name: 'pending.ts',
          contents: 'const alpha = 1;\n',
          cacheKey: 'pending:a:new',
        }
      );
      const diffB = parseDiffFromFile(
        {
          name: 'pending.ts',
          contents: 'const before = 0;\n',
          cacheKey: 'pending:b:old',
        },
        {
          name: 'pending.ts',
          contents: 'const beta = 2;\n',
          cacheKey: 'pending:b:new',
        }
      );
      const options = manager.getDiffRenderOptions();
      const highlightedA = renderDiffWithHighlighter(
        diffA,
        sharedHighlighter,
        options
      );
      const highlightedB = renderDiffWithHighlighter(
        diffB,
        sharedHighlighter,
        options
      );
      renderer.renderDiff(diffA);
      const requestA = await withTimeout(worker.waitForDiffRequest());
      worker.respond({
        type: 'success',
        requestType: 'diff',
        id: requestA.id,
        result: highlightedA,
        options,
        sentAt: Date.now(),
      });
      await waitFor(() => expect(renderUpdates).toBe(1));

      const settledA = renderer.renderDiff(diffA);
      const settledAHtml = renderedDiffHtml(settledA);
      expect(settledA?.fileDiff).toBe(diffA);
      expect(settledAHtml).toContain('alpha');
      expect(renderer.diffCache).toBe(diffA);

      renderUpdates = 0;
      const whileBPending = renderer.renderDiff(diffB);
      await waitFor(() => expect(worker.diffRequestCount).toBe(2));
      const requestB = await withTimeout(worker.waitForDiffRequest());

      expect(requestB.diff.cacheKey).toBe(diffB.cacheKey);
      expect(whileBPending?.fileDiff).toBe(diffA);
      expect(renderedDiffHtml(whileBPending)).toBe(settledAHtml);
      expect(renderedDiffHtml(whileBPending)).not.toContain('beta');
      expect(renderer.diffCache).toBe(diffA);
      expect(renderUpdates).toBe(0);

      worker.respond({
        type: 'success',
        requestType: 'diff',
        id: requestB.id,
        result: highlightedB,
        options,
        sentAt: Date.now(),
      });
      await waitFor(() => expect(renderUpdates).toBe(1));

      // Completing B only stages its highlighted result. A stays active until
      // the next render transaction promotes B.
      expect(renderer.diffCache).toBe(diffA);
      expect(renderer.getDiffForNextRender(diffB)).toBe(diffB);
      expect(renderer.diffCache).toBe(diffA);

      const settledB = renderer.renderDiff(diffB);
      const settledBHtml = renderedDiffHtml(settledB);
      expect(settledB?.fileDiff).toBe(diffB);
      expect(settledBHtml).toContain('beta');
      expect(settledBHtml).not.toContain('alpha');
      expect(renderer.diffCache).toBe(diffB);

      renderer.onHighlightSuccess(diffA, highlightedA, options);
      expect(renderUpdates).toBe(1);
      expect(renderer.diffCache).toBe(diffB);
      expect(renderedDiffHtml(renderer.renderDiff(diffB))).toBe(settledBHtml);
    } finally {
      renderer.cleanUp();
      manager.terminate();
    }
  });

  test('renders a plain-text replacement immediately instead of retaining highlighted content', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    const renderer = new DiffHunksRenderer(
      { theme: 'pierre-dark' },
      undefined,
      undefined,
      manager
    );
    try {
      const highlightedDiff = createWorkerDiff(
        'plain:a',
        'const highlighted = 1;\n'
      );
      const plainTextDiff = createWorkerDiff(
        'plain:b',
        'plain replacement\n',
        'pending.txt'
      );
      const current = await renderHighlightedDiff(
        renderer,
        manager,
        worker,
        highlightedDiff
      );
      expect(renderedDiffHtml(current)).toContain('highlighted');

      const replacement = renderer.renderDiff(plainTextDiff);

      expect(replacement?.fileDiff).toBe(plainTextDiff);
      expect(renderedDiffHtml(replacement)).toContain('plain replacement');
      expect(renderedDiffHtml(replacement)).not.toContain('highlighted');
      expect(renderer.diffCache).toBe(plainTextDiff);
      expect(worker.diffRequestCount).toBe(1);
    } finally {
      renderer.cleanUp();
      manager.terminate();
    }
  });

  test('renders an already-cached replacement immediately instead of retaining highlighted content', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    const renderer = new DiffHunksRenderer(
      { theme: 'pierre-dark' },
      undefined,
      undefined,
      manager
    );
    try {
      const currentDiff = createWorkerDiff('cached:a', 'const current = 1;\n');
      const cachedDiff = createWorkerDiff('cached:b', 'const cached = 2;\n');
      const current = await renderHighlightedDiff(
        renderer,
        manager,
        worker,
        currentDiff
      );
      expect(renderedDiffHtml(current)).toContain('current');

      const primeCache = manager.primeDiffHighlightCache(cachedDiff);
      await waitFor(() => expect(worker.diffRequestCount).toBe(2));
      const cachedRequest = await withTimeout(worker.waitForDiffRequest());
      respondWithHighlightedDiff(manager, worker, cachedRequest, cachedDiff);
      await withTimeout(primeCache);

      expect(renderer.diffCache).toBe(currentDiff);
      const replacement = renderer.renderDiff(cachedDiff);

      expect(replacement?.fileDiff).toBe(cachedDiff);
      expect(renderedDiffHtml(replacement)).toContain('cached');
      expect(renderedDiffHtml(replacement)).not.toContain('current');
      expect(renderer.diffCache).toBe(cachedDiff);
      expect(worker.diffRequestCount).toBe(2);
    } finally {
      renderer.cleanUp();
      manager.terminate();
    }
  });

  test('keeps hydrated content selected until a local plain-text replacement is ready', async () => {
    let renderUpdates = 0;
    const renderer = new DeferredHighlighterDiffRenderer(
      { theme: 'andromeeda' },
      undefined,
      () => renderUpdates++
    );
    try {
      const diffA = createWorkerDiff('hydrated-local:a', 'const alpha = 1;\n');
      const diffB = createWorkerDiff(
        'hydrated-local:b',
        'plain replacement\n',
        'pending.txt'
      );

      renderer.hydrate(diffA);
      expect(renderer.initializations).toHaveLength(1);
      expect(renderer.diffCache).toBe(diffA);
      expect(renderer.getDiffForNextRender(diffB)).toBe(diffA);

      expect(renderer.renderDiff(diffB)).toBeUndefined();
      expect(renderer.initializations).toHaveLength(2);
      expect(renderer.diffCache).toBe(diffA);
      expect(renderer.getDiffForNextRender(diffB)).toBe(diffA);

      const replacementHighlighter = await getSharedHighlighter({
        themes: ['andromeeda'],
        langs: ['typescript'],
        preferredHighlighter: 'shiki-js',
      });
      const replacementInitialization = renderer.initializations[1];
      if (replacementInitialization == null) {
        throw new Error('Expected replacement highlighter initialization');
      }
      replacementInitialization.resolve(replacementHighlighter);
      await waitFor(() => expect(renderUpdates).toBe(1));

      expect(renderer.getDiffForNextRender(diffB)).toBe(diffB);
      expect(renderer.diffCache).toBe(diffA);
      const renderedB = renderer.renderDiff(diffB);
      expect(renderedB?.fileDiff).toBe(diffB);
      expect(renderedDiffHtml(renderedB)).toContain('plain replacement');
      expect(renderer.diffCache).toBe(diffB);
    } finally {
      renderer.cleanUp();
    }
  });

  test('keeps a hydrated plain-text diff selected until a local highlighted replacement is ready', async () => {
    let renderUpdates = 0;
    const renderer = new DeferredHighlighterDiffRenderer(
      { theme: 'ayu-dark' },
      undefined,
      () => renderUpdates++
    );
    try {
      const diffA = createWorkerDiff(
        'hydrated-plain:a',
        'plain current\n',
        'current.txt'
      );
      const diffB = createWorkerDiff(
        'hydrated-plain:b',
        'const replacement = 2;\n'
      );

      renderer.hydrate(diffA);
      expect(renderer.initializations).toHaveLength(1);
      expect(renderer.diffCache).toBe(diffA);
      expect(renderer.getDiffForNextRender(diffB)).toBe(diffA);

      expect(renderer.renderDiff(diffB)).toBeUndefined();
      expect(renderer.initializations).toHaveLength(2);
      expect(renderer.diffCache).toBe(diffA);
      expect(renderer.getDiffForNextRender(diffB)).toBe(diffA);

      const replacementHighlighter = await getSharedHighlighter({
        themes: ['ayu-dark'],
        langs: ['typescript'],
        preferredHighlighter: 'shiki-js',
      });
      const replacementInitialization = renderer.initializations[1];
      if (replacementInitialization == null) {
        throw new Error('Expected replacement highlighter initialization');
      }
      replacementInitialization.resolve(replacementHighlighter);
      await waitFor(() => expect(renderUpdates).toBe(1));

      expect(renderer.getDiffForNextRender(diffB)).toBe(diffB);
      expect(renderer.diffCache).toBe(diffA);
      const renderedB = renderer.renderDiff(diffB);
      expect(renderedB?.fileDiff).toBe(diffB);
      expect(renderedDiffHtml(renderedB)).toContain('replacement');
      expect(renderer.diffCache).toBe(diffB);
    } finally {
      renderer.cleanUp();
    }
  });

  test('keeps the rendered diff active until a local async replacement is promoted', async () => {
    let renderUpdates = 0;
    const renderer = new DeferredHighlighterDiffRenderer(
      { theme: 'pierre-dark' },
      undefined,
      () => renderUpdates++
    );
    try {
      const diffA = createWorkerDiff('local:a', 'const alpha = 1;\n');
      const diffB = createWorkerDiff('local:b', 'const beta = 2;\n');
      const settledA = renderer.renderDiff(diffA);
      expect(settledA?.fileDiff).toBe(diffA);
      expect(renderedDiffHtml(settledA)).toContain('alpha');

      renderer.setOptions({ theme: 'github-dark' });
      const whileBPending = renderer.renderDiff(diffB);
      expect(renderer.initializations).toHaveLength(1);
      expect(whileBPending?.fileDiff).toBe(diffA);
      expect(renderedDiffHtml(whileBPending)).toContain('alpha');
      expect(renderer.diffCache).toBe(diffA);

      const githubHighlighter = await getSharedHighlighter({
        themes: ['github-dark'],
        langs: ['typescript'],
        preferredHighlighter: 'shiki-js',
      });
      const initialization = renderer.initializations[0];
      if (initialization == null) {
        throw new Error('Expected a pending highlighter initialization');
      }
      initialization.resolve(githubHighlighter);
      await waitFor(() => expect(renderUpdates).toBe(1));

      expect(renderer.diffCache).toBe(diffA);
      expect(renderer.getDiffForNextRender(diffB)).toBe(diffB);
      expect(renderer.diffCache).toBe(diffA);

      const settledB = renderer.renderDiff(diffB);
      expect(settledB?.fileDiff).toBe(diffB);
      expect(renderedDiffHtml(settledB)).toContain('beta');
      expect(renderedDiffHtml(settledB)).not.toContain('alpha');
    } finally {
      renderer.cleanUp();
    }
  });
});

describe('VirtualizedFileDiff worker rendering', () => {
  test.each([false, true])('updates layout (hidden=%s)', async (hidden) => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    const virtualizer = new Virtualizer();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const instance = new VirtualizedFileDiff<undefined>(
      { theme: 'pierre-dark', disableFileHeader: true },
      virtualizer,
      undefined,
      manager
    );
    const onRender = spyOn(instance, 'onRender');
    const currentDiff = createWorkerDiff(
      'virtualized:current',
      'const current = 1;\n'
    );
    const replacementDiff = createWorkerDiff(
      'virtualized:replacement',
      'const replacement = 2;\nconst extra = 3;\nconst last = 4;\n'
    );
    const primeCurrent = manager.primeDiffHighlightCache(currentDiff);

    try {
      const currentRequest = await withTimeout(worker.waitForDiffRequest());
      respondWithHighlightedDiff(manager, worker, currentRequest, currentDiff);
      await withTimeout(primeCurrent);

      const root = createRoot();
      const content = document.createElement('div');
      const fileContainer = document.createElement('div');
      root.appendChild(content);
      content.appendChild(fileContainer);
      virtualizer.setup(root, content);

      expect(instance.render({ fileDiff: currentDiff, fileContainer })).toBe(
        true
      );
      expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain('current');
      dom.triggerIntersectionObserver(fileContainer, true);
      await waitFor(() => expect(onRender).toHaveReturnedWith(false));

      // The replacement keeps the highlighted current diff visible, and the
      // following real virtualizer frame records that current diff for layout.
      expect(instance.render({ fileDiff: replacementDiff })).toBe(true);
      onRender.mockClear();
      expect(fileContainer.shadowRoot?.innerHTML ?? '').not.toContain(
        'replacement'
      );

      await waitFor(() => expect(worker.diffRequestCount).toBe(2));
      const replacementRequest = await withTimeout(worker.waitForDiffRequest());
      // Observe a completed no-op pass while the worker still holds B. This
      // proves the stale layout exists without assuming a particular delay.
      await waitFor(() => expect(onRender).toHaveReturnedWith(false));

      const previousHeight = instance.height;
      if (hidden) {
        dom.triggerIntersectionObserver(fileContainer, false);
        await waitFor(() =>
          expect(
            fileContainer.shadowRoot?.querySelector('[data-placeholder]')
          ).not.toBeNull()
        );
        expect(instance.height).toBe(previousHeight);
      }
      respondWithHighlightedDiff(
        manager,
        worker,
        replacementRequest,
        replacementDiff
      );
      if (hidden) {
        // The completed worker result must update the retained placeholder
        // layout before the instance is shown again.
        await waitFor(() =>
          expect(instance.height).toBeGreaterThan(previousHeight)
        );
        expect(
          fileContainer.shadowRoot?.querySelector<HTMLElement>(
            '[data-placeholder]'
          )?.style.height
        ).toBe(`${instance.height}px`);
        dom.triggerIntersectionObserver(fileContainer, true);
      }

      await waitFor(() =>
        expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain(
          'replacement'
        )
      );
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      onRender.mockRestore();
      consoleError.mockRestore();
      instance.cleanUp();
      virtualizer.cleanUp();
      manager.terminate();
      dom.cleanup();
    }
  });
});

describe('VirtualizedFile worker rendering', () => {
  test.each([false, true])('updates layout (hidden=%s)', async (hidden) => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    const virtualizer = new Virtualizer();
    const instance = new VirtualizedFile<undefined>(
      { theme: 'pierre-dark', disableFileHeader: true },
      virtualizer,
      undefined,
      manager
    );
    const onRender = spyOn(instance, 'onRender');
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const currentFile: FileContents = {
      name: 'pending.ts',
      contents: 'const current = 1;\n',
      cacheKey: 'virtualized-file:current',
    };
    const replacementFile: FileContents = {
      name: 'pending.ts',
      contents: 'const replacement = 2;\nconst extra = 3;\nconst last = 4;\n',
      cacheKey: 'virtualized-file:replacement',
    };

    try {
      const primeCurrent = manager.primeFileHighlightCache(currentFile);
      await respondWithRealFileHighlight(manager, worker, currentFile);
      await withTimeout(primeCurrent);

      const root = createRoot();
      const content = document.createElement('div');
      const fileContainer = document.createElement('div');
      root.appendChild(content);
      content.appendChild(fileContainer);
      virtualizer.setup(root, content);

      expect(instance.render({ file: currentFile, fileContainer })).toBe(true);
      expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain('current');
      dom.triggerIntersectionObserver(fileContainer, true);
      await waitFor(() => expect(onRender).toHaveReturnedWith(false));

      expect(instance.render({ file: replacementFile })).toBe(true);
      onRender.mockClear();
      expect(fileContainer.shadowRoot?.innerHTML ?? '').not.toContain(
        'replacement'
      );

      // Keep the worker result pending until the real virtualizer has
      // prepared the old file's layout and completed a no-op render pass.
      await waitFor(() => expect(onRender).toHaveReturnedWith(false));

      const previousHeight = instance.height;
      if (hidden) {
        dom.triggerIntersectionObserver(fileContainer, false);
        await waitFor(() =>
          expect(
            fileContainer.shadowRoot?.querySelector('[data-placeholder]')
          ).not.toBeNull()
        );
        expect(instance.height).toBe(previousHeight);
      }
      await respondWithRealFileHighlight(manager, worker, replacementFile);
      if (hidden) {
        // The completed worker result must update the retained placeholder
        // layout before the instance is shown again.
        await waitFor(() =>
          expect(instance.height).toBeGreaterThan(previousHeight)
        );
        expect(
          fileContainer.shadowRoot?.querySelector<HTMLElement>(
            '[data-placeholder]'
          )?.style.height
        ).toBe(`${instance.height}px`);
        dom.triggerIntersectionObserver(fileContainer, true);
      }

      await waitFor(() =>
        expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain(
          'replacement'
        )
      );
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      onRender.mockRestore();
      consoleError.mockRestore();
      instance.cleanUp();
      virtualizer.cleanUp();
      manager.terminate();
      dom.cleanup();
    }
  });
});

describe('DiffHunksRenderer edit session', () => {
  test('editing renders the diff locally and ignores a worker result that finishes late', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      let renderUpdates = 0;
      const renderer = new DiffHunksRenderer(
        { theme: 'pierre-dark' },
        undefined,
        () => renderUpdates++,
        manager
      );
      const externalDiff = parseDiffFromFile(
        {
          name: 'demo.ts',
          contents: 'const value = "old";\n',
          cacheKey: 'd:old',
        },
        {
          name: 'demo.ts',
          contents: 'const value = "new";\n',
          cacheKey: 'd:new',
        }
      );

      renderer.renderDiff(externalDiff);
      const request = await withTimeout(worker.waitForDiffRequest());
      expect(worker.diffRequestCount).toBe(1);

      const sessionDiff = renderer.startEditSession(externalDiff);
      respondToDiffRequest(manager, worker, request);
      // Refused outright: nothing is applied and nothing is requested — the
      // session render issued at editor attach supplies the highlight.
      await wait(50);
      expect(renderUpdates).toBe(0);

      // The session render stays local and completes the highlight with
      // editor-compatible markup, synchronously.
      const result = renderer.renderDiff(sessionDiff);
      expect(worker.diffRequestCount).toBe(1);
      if (result == null) {
        throw new Error('expected a render result');
      }
      const html = toHtml([
        ...columnContent(result?.columns.unified),
        ...columnContent(result?.columns.additions),
        ...columnContent(result?.columns.deletions),
      ]);
      expect(html).toContain('data-char');
      expect(renderer.diffCache).toBe(sessionDiff);
      expect(sessionDiff.cacheKey).toBeUndefined();
      expect(worker.diffRequestCount).toBe(1);
      expect(consoleError).toHaveBeenCalledTimes(1);
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });

  test('refreshing highlights during editing does not request a worker render', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const renderer = new DiffHunksRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const externalDiff = parseDiffFromFile(
        {
          name: 'demo.ts',
          contents: 'const value = "old";\n',
          cacheKey: 'r:old',
        },
        {
          name: 'demo.ts',
          contents: 'const value = "new";\n',
          cacheKey: 'r:new',
        }
      );

      const sessionDiff = renderer.startEditSession(externalDiff);
      renderer.renderDiff(sessionDiff);
      expect(worker.diffRequestCount).toBe(0);

      await renderer.refreshHighlightedResult();
      expect(worker.diffRequestCount).toBe(0);
    } finally {
      manager.terminate();
    }
  });

  test('entering edit mode reuses editor-compatible worker markup without modifying its cached copy', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      let renderUpdates = 0;
      const renderer = new DiffHunksRenderer(
        { theme: 'pierre-dark' },
        undefined,
        () => renderUpdates++,
        manager
      );
      const externalDiff = parseDiffFromFile(
        {
          name: 'cached.ts',
          contents: 'const value = "old";\n',
          cacheKey: 'cached:old',
        },
        {
          name: 'cached.ts',
          contents: 'const value = "new";\n',
          cacheKey: 'cached:new',
        }
      );

      renderer.renderDiff(externalDiff);
      respondWithHighlightedDiff(
        manager,
        worker,
        await withTimeout(worker.waitForDiffRequest()),
        externalDiff
      );
      await waitFor(() => {
        expect(manager.getDiffResultCache(externalDiff)).toBeDefined();
      });
      const renderedExternal = renderer.renderDiff(externalDiff);
      expect(renderedExternal?.fileDiff).toBe(externalDiff);
      const cachedExternalBefore = manager.getDiffResultCache(externalDiff);
      if (cachedExternalBefore == null) {
        throw new Error('expected a cached external result');
      }
      const cachedExternalSnapshot = structuredClone(cachedExternalBefore);
      const renderUpdatesBeforeSession = renderUpdates;

      const sessionDiff = renderer.startEditSession(externalDiff);
      expect(renderer.editorRenderReady()).toBe(true);
      expect(renderer.diffCache).toBe(sessionDiff);
      expect(renderUpdates).toBe(renderUpdatesBeforeSession);

      renderer.setTokens(
        new Map<number, HighlightedToken[]>([
          [0, [[0, '', 'const edited = true;']]],
        ])
      );
      renderer.renderDiff(sessionDiff);

      const cachedExternalResult = manager.getDiffResultCache(externalDiff);
      expect(cachedExternalResult).toEqual(cachedExternalSnapshot);
      expect(
        toHtml(cachedExternalResult?.result.code.additionLines ?? [])
      ).not.toContain('const edited = true;');
      expect(renderer.diffCache).toBe(sessionDiff);
      expect(sessionDiff.cacheKey).toBeUndefined();
      expect(worker.diffRequestCount).toBe(1);
    } finally {
      manager.terminate();
    }
  });

  test('entering edit mode reuses highlighted markup that is ready but not yet rendered', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    const renderer = new DiffHunksRenderer(
      { theme: 'pierre-dark' },
      undefined,
      undefined,
      manager
    );
    try {
      const externalDiff = createWorkerDiff(
        'pending-edit',
        'const pendingEdit = true;\n'
      );

      renderer.renderDiff(externalDiff);
      respondWithHighlightedDiff(
        manager,
        worker,
        await withTimeout(worker.waitForDiffRequest()),
        externalDiff
      );
      await waitFor(() => {
        expect(manager.getDiffResultCache(externalDiff)).toBeDefined();
      });

      // The cached result is ready but the plain rows are still on screen,
      // so the session is not editor-ready until its first render lays the
      // highlighted rows out; that render reuses the result as is.
      const highlight = spyOn(sharedHighlighter, 'codeToTokens');
      try {
        const sessionDiff = renderer.startEditSession(externalDiff);
        expect(renderer.editorRenderReady()).toBe(false);

        const result = renderer.renderDiff(sessionDiff);
        expect(renderer.editorRenderReady()).toBe(true);
        expect(result?.fileDiff).toBe(sessionDiff);
        expect(renderedDiffHtml(result)).toContain('data-char');
        expect(
          highlight.mock.calls.filter(
            ([, renderOptions]) => renderOptions.lang !== 'text'
          )
        ).toEqual([]);
      } finally {
        highlight.mockRestore();
      }
    } finally {
      renderer.cleanUp();
      manager.terminate();
    }
  });

  test('entering edit mode rehighlights settled markup without editor token metadata', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      let renderUpdates = 0;
      const renderer = new DiffHunksRenderer(
        { theme: 'pierre-dark' },
        undefined,
        () => renderUpdates++,
        manager
      );
      const externalDiff = parseDiffFromFile(
        {
          name: 'incompatible.ts',
          contents: 'const value = "old";\n',
          cacheKey: 'incompatible:old',
        },
        {
          name: 'incompatible.ts',
          contents: 'const value = "new";\n',
          cacheKey: 'incompatible:new',
        }
      );

      renderer.renderDiff(externalDiff);
      respondToDiffRequest(
        manager,
        worker,
        await withTimeout(worker.waitForDiffRequest())
      );
      await waitFor(() => expect(renderUpdates).toBe(1));

      const sessionDiff = renderer.startEditSession(externalDiff);
      expect(renderer.editorRenderReady()).toBe(false);

      const result = renderer.renderDiff(sessionDiff);
      expect(renderer.editorRenderReady()).toBe(true);
      if (result == null) {
        throw new Error('expected an editor-compatible session render');
      }
      const html = toHtml([
        ...columnContent(result?.columns.unified),
        ...columnContent(result?.columns.additions),
        ...columnContent(result?.columns.deletions),
      ]);

      expect(html).toContain('data-char');
      expect(renderer.diffCache).toBe(sessionDiff);
      expect(sessionDiff.cacheKey).toBeUndefined();
      expect(worker.diffRequestCount).toBe(1);
      expect(consoleError).toHaveBeenCalledTimes(1);
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });

  test('entering edit mode does not reuse settled markup from another diff', async () => {
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      let renderUpdates = 0;
      const renderer = new DiffHunksRenderer(
        { theme: 'pierre-dark' },
        undefined,
        () => renderUpdates++,
        manager
      );
      const renderedExternalDiff = parseDiffFromFile(
        {
          name: 'rendered.ts',
          contents: 'const before = 0;\n',
          cacheKey: 'rendered:old',
        },
        {
          name: 'rendered.ts',
          contents: 'const rendered = 1;\n',
          cacheKey: 'rendered:new',
        }
      );
      const sessionExternalDiff = parseDiffFromFile(
        {
          name: 'session.ts',
          contents: 'const before = 0;\n',
          cacheKey: 'session:old',
        },
        {
          name: 'session.ts',
          contents: 'const session = 2;\n',
          cacheKey: 'session:new',
        }
      );

      renderer.renderDiff(renderedExternalDiff);
      respondToDiffRequest(
        manager,
        worker,
        await withTimeout(worker.waitForDiffRequest())
      );
      await waitFor(() => expect(renderUpdates).toBe(1));

      const sessionDiff = renderer.startEditSession(sessionExternalDiff);
      expect(renderer.editorRenderReady()).toBe(false);

      const result = renderer.renderDiff(sessionDiff);
      expect(renderer.editorRenderReady()).toBe(true);
      if (result == null) {
        throw new Error('expected an editor-compatible session render');
      }
      const html = toHtml([
        ...columnContent(result?.columns.unified),
        ...columnContent(result?.columns.additions),
        ...columnContent(result?.columns.deletions),
      ]);

      expect(html).toContain('session');
      expect(html).not.toContain('rendered');
      expect(renderer.diffCache).toBe(sessionDiff);
      expect(sessionDiff.cacheKey).toBeUndefined();
      expect(worker.diffRequestCount).toBe(1);
    } finally {
      manager.terminate();
    }
  });

  test('an older highlight result cannot overwrite the diff being edited', async () => {
    // Use a theme no other test in this file loads, so it stays unattached and
    // the renderer's grab cannot render synchronously — that keeps the async
    // initialization path this test exercises.
    const renderer = new DeferredHighlighterDiffRenderer({
      theme: 'nord',
      useTokenTransformer: true,
    });
    try {
      // Exercise the renderer's async initialization path without resetting
      // the shared highlighter used by the rest of this file.
      renderer.recycle();
      const externalDiff = parseDiffFromFile(
        {
          name: 'stale.ts',
          contents: 'const value = "old";\n',
        },
        {
          name: 'stale.ts',
          contents: 'const staleResult = true;\n',
        }
      );

      renderer.renderDiff(externalDiff);
      expect(renderer.initializations).toHaveLength(1);
      const sessionDiff = renderer.startEditSession(externalDiff);
      renderer.renderDiff(sessionDiff);
      expect(renderer.initializations).toHaveLength(2);

      const staleInitialization = renderer.initializations[0];
      const sessionInitialization = renderer.initializations[1];
      if (staleInitialization == null || sessionInitialization == null) {
        throw new Error('expected two pending highlighter initializations');
      }

      const editHighlighter = await getSharedHighlighter({
        themes: ['nord'],
        langs: ['typescript'],
        preferredHighlighter: 'shiki-js',
      });
      sessionInitialization.resolve(editHighlighter);
      await wait(0);
      renderer.renderDiff(sessionDiff);
      expect(renderer.diffCache).toBe(sessionDiff);
      expect(renderer.editorRenderReady()).toBe(true);

      const sessionDocument = new TextDocument<'file-diff', undefined>(
        'inmemory://stale',
        externalDiff.additionLines.join('')
      );
      const change = sessionDocument.applyEdits([
        lineEdit(sessionDocument, 0, 'const sessionResult = true;'),
      ]);
      if (change == null) {
        throw new Error('expected a document change');
      }
      renderer.applyChange(
        change,
        sessionDocument,
        new Map<number, HighlightedToken[]>([
          [0, [[0, '', 'const sessionResult = true;']]],
        ])
      );

      const renderSessionHtml = (): string => {
        const result = renderer.renderDiff(sessionDiff);
        if (result == null) {
          throw new Error('expected a session render result');
        }
        return toHtml([
          ...columnContent(result?.columns.unified),
          ...columnContent(result?.columns.additions),
          ...columnContent(result?.columns.deletions),
        ]);
      };

      expect(renderSessionHtml()).toContain('sessionResult');

      staleInitialization.resolve(editHighlighter);
      await wait(0);

      expect(renderer.diffCache).toBe(sessionDiff);
      expect(renderer.editorRenderReady()).toBe(true);
      expect(renderSessionHtml()).toContain('sessionResult');
      expect(renderSessionHtml()).not.toContain('staleResult');
    } finally {
      renderer.cleanUp();
    }
  });
});

describe('File component edit session', () => {
  test('attaching an editor switches to editor-compatible markup and detaching returns rendering to the worker', async () => {
    const dom = installDom();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const instance = new File(
        { theme: 'pierre-dark', disableFileHeader: true },
        manager
      );
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const file = createFile('file:component');

      instance.render({ file, fileContainer, forceRender: true });
      const request = await withTimeout(worker.waitForFileRequest());
      expect(worker.fileRequestCount).toBe(1);
      // Resolve the pool highlight before attaching so the session phase
      // starts from settled pool markup and an idle task queue — a session
      // render that leaked to the pool would then show up as request #2.
      respondToFileRequest(
        manager,
        worker,
        request,
        plainFileCode(FILE_CONTENTS)
      );

      const editor = new Editor('file');
      const detach = instance.__attachEditor(editor);
      instance.rerender();
      await waitFor(() => {
        expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain(
          'data-char'
        );
      });
      expect(worker.fileRequestCount).toBe(1);

      // The private session is keyless, so the post-edit worker render cannot
      // reuse the external file's cached result.
      detach();
      instance.rerender();
      expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain('data-char');
      await waitFor(() => expect(worker.fileRequestCount).toBe(2));
      const detachedRequest = await withTimeout(worker.waitForFileRequest());
      respondToFileRequest(
        manager,
        worker,
        detachedRequest,
        plainFileCode(FILE_CONTENTS)
      );
      await waitFor(() => {
        expect(fileContainer.shadowRoot?.innerHTML ?? '').not.toContain(
          'data-char'
        );
      });
      expect(consoleError).toHaveBeenCalledTimes(1);
      instance.cleanUp();
    } finally {
      manager.terminate();
      dom.cleanup();
      consoleError.mockRestore();
    }
  });
});

describe('FileDiff component edit session', () => {
  test('attaching an editor renders the diff locally with editor-compatible markup', async () => {
    const dom = installDom();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const instance = new FileDiff(
        { theme: 'pierre-dark', disableFileHeader: true },
        manager
      );
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const fileDiff = parseDiffFromFile(
        {
          name: 'demo.ts',
          contents: 'const value = "old";\n',
          cacheKey: 'fd:old',
        },
        {
          name: 'demo.ts',
          contents: 'const value = "new";\n',
          cacheKey: 'fd:new',
        }
      );

      instance.render({ fileDiff, fileContainer, forceRender: true });
      await withTimeout(worker.waitForDiffRequest());
      expect(worker.diffRequestCount).toBe(1);

      const editor = new Editor('file-diff');
      instance.__attachEditor(editor);
      instance.rerender();
      await waitFor(() => {
        expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain(
          'data-char'
        );
      });
      expect(consoleError).toHaveBeenCalledTimes(1);
      instance.cleanUp();
    } finally {
      manager.terminate();
      dom.cleanup();
      consoleError.mockRestore();
    }
  });
});

// Renders `file` the way a transformer-configured pool worker would, so
// tests can settle a pool highlight with genuine editor-compatible markup.
async function respondWithRealFileHighlight(
  manager: Awaited<ReturnType<typeof createInitializedManager>>['manager'],
  worker: Awaited<ReturnType<typeof createInitializedManager>>['worker'],
  file: FileContents
): Promise<void> {
  const request = await withTimeout(worker.waitForFileRequest());
  worker.respond({
    type: 'success',
    requestType: 'file',
    id: request.id,
    result: renderFileWithHighlighter(
      file,
      sharedHighlighter,
      manager.getFileRenderOptions()
    ),
    options: manager.getFileRenderOptions(),
    sentAt: Date.now(),
  });
}

// The content element the editor owns once it has synced. The editor sets
// contentEditable as a property, which the DOM harness does not reflect to an
// attribute, so both are checked.
function editableElement(fileContainer: HTMLElement): HTMLElement | null {
  return (
    Array.from(
      fileContainer.shadowRoot?.querySelectorAll<HTMLElement>(
        '[data-content]'
      ) ?? []
    ).find(
      (element) =>
        element.contentEditable === 'true' ||
        element.getAttribute('contenteditable') === 'true'
    ) ?? null
  );
}

describe('an editor attaching while the pool is highlighting', () => {
  test('a File waits for the pool result and the session adopts its rows', async () => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    const editor = new Editor('file');
    try {
      const instance = new File(
        { theme: 'pierre-dark', disableFileHeader: true },
        manager
      );
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const file = createFile('file:entry-wait');

      instance.render({ file, fileContainer, forceRender: true });
      await withTimeout(worker.waitForFileRequest());
      expect(instance.isReadyToEdit()).toBe(false);
      expect(() => editor.edit(instance)).toThrow('not ready to edit');
      const ready = instance.prepareForEditing();
      // Preparing joins the request already in flight.
      await wait(20);
      expect(worker.fileRequestCount).toBe(1);
      expect(
        fileContainer.shadowRoot?.querySelector('[data-line="1"]')?.innerHTML ??
          ''
      ).not.toContain('color:');

      await respondWithRealFileHighlight(manager, worker, file);
      await withTimeout(ready);
      expect(instance.isReadyToEdit()).toBe(true);
      const html = fileContainer.shadowRoot?.innerHTML ?? '';
      expect(html).toContain('data-char');
      expect(html).toContain('color:');
      const lineBefore =
        fileContainer.shadowRoot?.querySelector('[data-line="1"]');

      editor.edit(instance);
      await waitFor(() => {
        expect(editableElement(fileContainer)).not.toBeNull();
      });
      // The rows the pool highlighted are the session's rows: nothing was
      // rendered again, locally or through the pool.
      expect(
        fileContainer.shadowRoot?.querySelector('[data-line="1"]') ===
          lineBefore
      ).toBe(true);
      expect(worker.fileRequestCount).toBe(1);
      expect(editor.getText()).toBe(FILE_CONTENTS);
      editor.cleanUp();
      instance.cleanUp();
    } finally {
      editor.cleanUp();
      manager.terminate();
      dom.cleanup();
    }
  });

  test('a FileDiff waits for the pool result and the session adopts its rows', async () => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    const editor = new Editor('file-diff');
    try {
      const instance = new FileDiff(
        { theme: 'pierre-dark', disableFileHeader: true, diffStyle: 'unified' },
        manager
      );
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const fileDiff = createWorkerDiff(
        'diff:entry-wait',
        'const after = 1;\n'
      );

      instance.render({ fileDiff, fileContainer, forceRender: true });
      const request = await withTimeout(worker.waitForDiffRequest());
      expect(instance.isReadyToEdit()).toBe(false);
      expect(() => editor.edit(instance)).toThrow('not ready to edit');
      const ready = instance.prepareForEditing();
      await wait(20);
      expect(worker.diffRequestCount).toBe(1);

      respondWithHighlightedDiff(manager, worker, request, fileDiff);
      await withTimeout(ready);
      expect(instance.isReadyToEdit()).toBe(true);
      const html = fileContainer.shadowRoot?.innerHTML ?? '';
      expect(html).toContain('data-char');
      expect(html).toContain('color:');
      const lineBefore = fileContainer.shadowRoot?.querySelector(
        '[data-line="1"][data-line-type="change-addition"]'
      );
      expect(lineBefore).not.toBeNull();

      editor.edit(instance);
      await waitFor(() => {
        expect(editableElement(fileContainer)).not.toBeNull();
      });
      expect(
        fileContainer.shadowRoot?.querySelector(
          '[data-line="1"][data-line-type="change-addition"]'
        ) === lineBefore
      ).toBe(true);
      expect(worker.diffRequestCount).toBe(1);
      expect(editor.getText()).toBe('const after = 1;\n');
      editor.cleanUp();
      instance.cleanUp();
    } finally {
      editor.cleanUp();
      manager.terminate();
      dom.cleanup();
    }
  });

  test('a VirtualizedFile can attach as soon as the pool result is ready, before its frame renders', async () => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    const virtualizer = new Virtualizer();
    const editor = new Editor('file');
    const instance = new VirtualizedFile<undefined>(
      { theme: 'pierre-dark', disableFileHeader: true },
      virtualizer,
      undefined,
      manager
    );
    try {
      const root = createRoot();
      const content = document.createElement('div');
      const fileContainer = document.createElement('div');
      root.appendChild(content);
      content.appendChild(fileContainer);
      virtualizer.setup(root, content);
      const file = createFile('virtualized-file:entry-wait');

      instance.render({ file, fileContainer, forceRender: true });
      dom.triggerIntersectionObserver(fileContainer, true);
      await withTimeout(worker.waitForFileRequest());
      expect(instance.isReadyToEdit()).toBe(false);
      const ready = instance.prepareForEditing();

      await respondWithRealFileHighlight(manager, worker, file);
      await withTimeout(ready);
      // A virtualized render runs in a later frame; the data is what counts.
      expect(instance.isReadyToEdit()).toBe(true);
      editor.edit(instance);
      await waitFor(() => {
        expect(editableElement(fileContainer)).not.toBeNull();
        expect(
          fileContainer.shadowRoot?.querySelector('[data-line="1"]')
            ?.innerHTML ?? ''
        ).toContain('color:');
      });
      expect(worker.fileRequestCount).toBe(1);
      expect(editor.getText()).toBe(FILE_CONTENTS);
    } finally {
      editor.cleanUp();
      instance.cleanUp();
      virtualizer.cleanUp();
      manager.terminate();
      dom.cleanup();
    }
  });

  test('a VirtualizedFileDiff can attach as soon as the pool result is ready, before its frame renders', async () => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    const virtualizer = new Virtualizer();
    const editor = new Editor('file-diff');
    const instance = new VirtualizedFileDiff<undefined>(
      { theme: 'pierre-dark', disableFileHeader: true, diffStyle: 'unified' },
      virtualizer,
      undefined,
      manager
    );
    try {
      const root = createRoot();
      const content = document.createElement('div');
      const fileContainer = document.createElement('div');
      root.appendChild(content);
      content.appendChild(fileContainer);
      virtualizer.setup(root, content);
      const fileDiff = createWorkerDiff(
        'virtualized-diff:entry-wait',
        'const after = 1;\n'
      );

      instance.render({ fileDiff, fileContainer, forceRender: true });
      dom.triggerIntersectionObserver(fileContainer, true);
      const request = await withTimeout(worker.waitForDiffRequest());
      expect(instance.isReadyToEdit()).toBe(false);
      const ready = instance.prepareForEditing();

      respondWithHighlightedDiff(manager, worker, request, fileDiff);
      await withTimeout(ready);
      expect(instance.isReadyToEdit()).toBe(true);
      editor.edit(instance);
      await waitFor(() => {
        expect(editableElement(fileContainer)).not.toBeNull();
        expect(
          fileContainer.shadowRoot?.querySelector(
            '[data-line="1"][data-line-type="change-addition"]'
          )?.innerHTML ?? ''
        ).toContain('color:');
      });
      expect(worker.diffRequestCount).toBe(1);
      expect(editor.getText()).toBe('const after = 1;\n');
    } finally {
      editor.cleanUp();
      instance.cleanUp();
      virtualizer.cleanUp();
      manager.terminate();
      dom.cleanup();
    }
  });

  test('a File stops waiting as soon as new options make it massive, without a render', async () => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      const options = { theme: 'pierre-dark', disableFileHeader: true };
      const instance = new File(options, manager);
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const file = createFile('file:entry-massive-later');

      instance.render({ file, fileContainer, forceRender: true });
      await withTimeout(worker.waitForFileRequest());
      expect(instance.isReadyToEdit()).toBe(false);
      // A massive file is never highlighted, so there is nothing to wait for.
      // The renderer sees the new limit at once, not on the next render, as an
      // offscreen virtualized file may not render for a while.
      instance.setOptions({ ...options, tokenizeMaxLength: 1 });
      expect(instance.isReadyToEdit()).toBe(true);
      instance.cleanUp();
    } finally {
      manager.terminate();
      dom.cleanup();
    }
  });

  test('a file whose pool highlight failed is not waited for', async () => {
    const dom = installDom();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    const editor = new Editor('file');
    try {
      const instance = new File(
        { theme: 'pierre-dark', disableFileHeader: true },
        manager
      );
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const file = createFile('file:entry-failed');

      instance.render({ file, fileContainer, forceRender: true });
      const request = await withTimeout(worker.waitForFileRequest());
      expect(instance.isReadyToEdit()).toBe(false);
      const ready = instance.prepareForEditing();

      // The worker refuses this one file; the pool itself keeps working.
      worker.respond({
        type: 'error',
        id: request.id,
        error: 'highlight failed',
        stack: undefined,
      });
      await withTimeout(ready);
      expect(manager.isWorkingPool()).toBe(true);
      // Nothing to wait for: the session highlights locally, as a read-only
      // render of this file would stay plain.
      expect(instance.isReadyToEdit()).toBe(true);
      editor.edit(instance);
      await waitFor(() => {
        expect(editableElement(fileContainer)).not.toBeNull();
        expect(
          fileContainer.shadowRoot?.querySelector('[data-line="1"]')
            ?.innerHTML ?? ''
        ).toContain('color:');
      });
      // The render that made the file attachable asked the pool once more,
      // as any read-only render of an unhighlighted file does; the session
      // asks no further.
      instance.rerender();
      await wait(20);
      expect(worker.fileRequestCount).toBe(2);
      expect(consoleError).toHaveBeenCalled();
      instance.cleanUp();
    } finally {
      editor.cleanUp();
      manager.terminate();
      dom.cleanup();
      consoleError.mockRestore();
    }
  });

  test('a highlight that failed while nothing was rendered is not waited for either', async () => {
    const dom = installDom();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      const file = createFile('file:entry-failed-offscreen');
      // Only a cache prime is in flight, as for a virtualized file that has
      // not rendered yet: no renderer is subscribed to hear the failure.
      const primed = manager.primeFileHighlightCache(file);
      const request = await withTimeout(worker.waitForFileRequest());
      worker.respond({
        type: 'error',
        id: request.id,
        error: 'highlight failed',
        stack: undefined,
      });
      let rejection: unknown;
      await withTimeout(primed).catch((error: unknown) => {
        rejection = error;
      });
      expect(rejection).toBeInstanceOf(Error);
      expect(manager.isWorkingPool()).toBe(true);
      expect(manager.didHighlightFail(file)).toBe(true);

      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      expect(renderer.awaitsPoolHighlight(file)).toBe(false);
      renderer.cleanUp();
    } finally {
      manager.terminate();
      dom.cleanup();
      consoleError.mockRestore();
    }
  });

  test('the pool forgets failed highlights with its result caches', async () => {
    const dom = installDom();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager(
      { theme: 'pierre-dark', useTokenTransformer: true },
      { totalASTLRUCacheSize: 1 }
    );
    try {
      const failHighlight = async (file: FileContents): Promise<void> => {
        const requestsBefore = worker.fileRequestCount;
        const primed = manager.primeFileHighlightCache(file);
        await waitFor(() => {
          expect(worker.fileRequestCount).toBe(requestsBefore + 1);
        });
        const request = await withTimeout(worker.waitForFileRequest());
        worker.respond({
          type: 'error',
          id: request.id,
          error: 'highlight failed',
          stack: undefined,
        });
        await withTimeout(primed).catch(() => {});
      };
      const first = createFile('file:failed-first');
      const second = createFile('file:failed-second');
      await failHighlight(first);
      expect(manager.didHighlightFail(first)).toBe(true);
      // The registry is bounded like the result caches.
      await failHighlight(second);
      expect(manager.didHighlightFail(second)).toBe(true);
      expect(manager.didHighlightFail(first)).toBe(false);
      // Changing the render options starts every input afresh.
      void manager.setRenderOptions({ tokenizeMaxLineLength: 500 });
      expect(manager.didHighlightFail(second)).toBe(false);
    } finally {
      manager.terminate();
      dom.cleanup();
      consoleError.mockRestore();
    }
  });

  test('a file without a cache key is not waited for', async () => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    const editor = new Editor('file');
    try {
      const instance = new File(
        { theme: 'pierre-dark', disableFileHeader: true },
        manager
      );
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const file: FileContents = { name: 'demo.ts', contents: FILE_CONTENTS };

      instance.render({ file, fileContainer, forceRender: true });
      await withTimeout(worker.waitForFileRequest());
      // Without a key the pool task cannot be joined, so the session starts
      // now and highlights locally.
      expect(instance.isReadyToEdit()).toBe(true);
      editor.edit(instance);
      await waitFor(() => {
        expect(editableElement(fileContainer)).not.toBeNull();
        expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain('color:');
      });
      expect(worker.fileRequestCount).toBe(1);
      instance.cleanUp();
    } finally {
      editor.cleanUp();
      manager.terminate();
      dom.cleanup();
    }
  });

  test('a file highlighted on the main thread is not waited for', async () => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager(
      { theme: 'pierre-dark', useTokenTransformer: true },
      { mainThreadMaxCharacters: 10_000 }
    );
    const editor = new Editor('file');
    try {
      const instance = new File(
        { theme: 'pierre-dark', disableFileHeader: true },
        manager
      );
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const file = createFile('file:entry-main-thread');

      instance.render({ file, fileContainer, forceRender: true });
      expect(instance.isReadyToEdit()).toBe(true);
      await instance.prepareForEditing();
      editor.edit(instance);
      await waitFor(() => {
        expect(editableElement(fileContainer)).not.toBeNull();
      });
      expect(worker.fileRequestCount).toBe(0);
      instance.cleanUp();
    } finally {
      editor.cleanUp();
      manager.terminate();
      dom.cleanup();
    }
  });
});

describe('rendering when an editor attaches', () => {
  test('reuses an existing editor-compatible worker render for a file', async () => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      let updates = 0;
      const instance = new File(
        {
          theme: 'pierre-dark',
          disableFileHeader: true,
          onPostRender: (_node, _instance, phase) => {
            if (phase === 'update') updates++;
          },
        },
        manager
      );
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const file = createFile('file:entry-ready');

      instance.render({ file, fileContainer, forceRender: true });
      await respondWithRealFileHighlight(manager, worker, file);
      await waitFor(() => {
        expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain(
          'data-char'
        );
      });

      const updatesBefore = updates;
      const lineBefore =
        fileContainer.shadowRoot?.querySelector('[data-line="1"]');
      const detach = instance.__attachEditor(createEditorInstance('file'));
      await wait(50);

      expect(updates).toBe(updatesBefore);
      expect(
        fileContainer.shadowRoot?.querySelector('[data-line="1"]') ===
          lineBefore
      ).toBe(true);
      expect(worker.fileRequestCount).toBe(1);
      detach();
      instance.cleanUp();
    } finally {
      manager.terminate();
      dom.cleanup();
    }
  });

  test('rerenders only the edited file when its worker render is not editor-compatible', async () => {
    const dom = installDom();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      let updates = 0;
      let siblingUpdates = 0;
      const instance = new File(
        {
          theme: 'pierre-dark',
          disableFileHeader: true,
          onPostRender: (_node, _instance, phase) => {
            if (phase === 'update') updates++;
          },
        },
        manager
      );
      const sibling = new File(
        {
          theme: 'pierre-dark',
          disableFileHeader: true,
          onPostRender: (_node, _instance, phase) => {
            if (phase === 'update') siblingUpdates++;
          },
        },
        manager
      );
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const siblingContainer = document.createElement('div');
      siblingContainer.attachShadow({ mode: 'open' });
      const file = createFile('file:entry-plain');
      const siblingFile = createFile('file:entry-sibling');

      instance.render({ file, fileContainer, forceRender: true });
      respondToFileRequest(
        manager,
        worker,
        await withTimeout(worker.waitForFileRequest()),
        plainFileCode(FILE_CONTENTS)
      );
      sibling.render({
        file: siblingFile,
        fileContainer: siblingContainer,
        forceRender: true,
      });
      respondToFileRequest(
        manager,
        worker,
        await withTimeout(worker.waitForFileRequest()),
        plainFileCode(FILE_CONTENTS)
      );
      await wait(50);

      const updatesBefore = updates;
      const siblingUpdatesBefore = siblingUpdates;
      const detach = instance.__attachEditor(createEditorInstance('file'));
      await waitFor(() => {
        expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain(
          'data-char'
        );
      });

      expect(updates - updatesBefore).toBeGreaterThan(0);
      expect(siblingUpdates).toBe(siblingUpdatesBefore);
      expect(siblingContainer.shadowRoot?.innerHTML ?? '').not.toContain(
        'data-char'
      );
      expect(worker.fileRequestCount).toBe(2);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0]?.[0]).toContain('"demo.ts"');
      detach();
      instance.cleanUp();
      sibling.cleanUp();
    } finally {
      manager.terminate();
      dom.cleanup();
      consoleError.mockRestore();
    }
  });

  test('a pool highlight without the transformer is not waited for: the session renders locally and refuses the late result', async () => {
    const dom = installDom();
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const instance = new File(
        { theme: 'pierre-dark', disableFileHeader: true },
        manager
      );
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const file = createFile('file:entry-inflight');

      instance.render({ file, fileContainer, forceRender: true });
      const request = await withTimeout(worker.waitForFileRequest());

      // Pool rows without token spans are useless to the editor, so nothing
      // is gained by waiting: the editor attaches now.
      expect(instance.isReadyToEdit()).toBe(true);
      const detach = instance.__attachEditor(createEditorInstance('file'));
      await waitFor(() => {
        const html = fileContainer.shadowRoot?.innerHTML ?? '';
        expect(html).toContain('data-char');
        expect(html).toContain('color:');
      });

      // The late pool result is refused silently and replaces nothing.
      respondToFileRequest(manager, worker, request, [
        {
          type: 'element',
          tagName: 'div',
          properties: { 'data-line': 1, 'data-pool-result': '' },
          children: [],
        },
      ]);
      await wait(50);
      expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain('data-char');
      expect(fileContainer.shadowRoot?.innerHTML ?? '').not.toContain(
        'data-pool-result'
      );
      expect(worker.fileRequestCount).toBe(1);
      detach();
      instance.cleanUp();
    } finally {
      manager.terminate();
      dom.cleanup();
      consoleError.mockRestore();
    }
  });

  test('entering edit mode reuses an existing editor-compatible render', async () => {
    const dom = installDom();
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    let attaches = 0;
    const editor = new Editor('file-diff', {
      onAttach: () => attaches++,
    });
    try {
      const root = document.createElement('div');
      document.body.appendChild(root);
      let instanceChangedCalls = 0;
      const virtualizer = {
        type: 'simple',
        config: {},
        connect() {},
        disconnect() {},
        getRoot: () => root,
        getWindowSpecs: () => ({ top: 0, bottom: 800 }),
        measureFile: () => ({ top: 0, scale: 1 }),
        instanceChanged(target: {
          onRender(dirty: boolean): boolean;
          flushManagers(): void;
        }) {
          instanceChangedCalls++;
          if (target.onRender(true)) {
            target.flushManagers();
          }
        },
        isInstanceVisible: () => true,
        markDOMDirty() {},
        requestHeightReconcile() {},
        cancelScroll() {},
      } as never;
      const instance = new VirtualizedFileDiff<undefined>(
        { theme: 'pierre-dark', disableFileHeader: true },
        virtualizer,
        undefined,
        manager
      );
      const fileContainer = document.createElement('div');
      root.appendChild(fileContainer);
      const fileDiff = parseDiffFromFile(
        {
          name: 'demo.ts',
          contents: 'const value = "old";\n',
          cacheKey: 'vr:old',
        },
        {
          name: 'demo.ts',
          contents: 'const value = "new";\n',
          cacheKey: 'vr:new',
        }
      );

      instance.render({ fileDiff, fileContainer, forceRender: true });
      const request = await withTimeout(worker.waitForDiffRequest());
      // Deliver a genuine transformer-shaped highlight, as a configured
      // pool worker would.
      worker.respond({
        type: 'success',
        requestType: 'diff',
        id: request.id,
        result: renderDiffWithHighlighter(
          fileDiff,
          sharedHighlighter,
          manager.getDiffRenderOptions()
        ),
        options: manager.getDiffRenderOptions(),
        sentAt: Date.now(),
      });
      await waitFor(() => {
        expect(fileContainer.shadowRoot?.innerHTML ?? '').toContain(
          'data-char'
        );
      });

      const callsBefore = instanceChangedCalls;
      const contentBefore =
        fileContainer.shadowRoot?.querySelector('[data-content]');
      const lineBefore =
        fileContainer.shadowRoot?.querySelector('[data-line="1"]');
      expect(contentBefore).not.toBeNull();
      expect(lineBefore).not.toBeNull();

      const detach = editor.edit(instance);
      // Compatible transformer markup is retained while its renderer cache is
      // moved onto the private, keyless session model: the session's render
      // keeps the rows on screen by key and adds the row for the editor's
      // empty last line after the file's final newline.
      await waitFor(() => expect(attaches).toBe(1));
      await wait(50);

      expect(instanceChangedCalls).toBe(callsBefore + 1);
      expect(fileContainer.shadowRoot?.querySelector('[data-content]')).toBe(
        contentBefore
      );
      expect(fileContainer.shadowRoot?.querySelector('[data-line="1"]')).toBe(
        lineBefore
      );
      expect(
        fileContainer.shadowRoot?.querySelector('[data-line="2"]')
      ).not.toBeNull();
      expect(editor.getFile()?.cacheKey).toBeUndefined();
      expect(instance.options.useTokenTransformer).toBeUndefined();
      expect(worker.diffRequestCount).toBe(1);
      detach();
      instance.cleanUp();
    } finally {
      editor.cleanUp();
      manager.terminate();
      dom.cleanup();
    }
  });

  test('reuses an existing editor-compatible local render', async () => {
    const dom = installDom();
    try {
      let updates = 0;
      const instance = new File({
        theme: 'pierre-dark',
        disableFileHeader: true,
        useTokenTransformer: true,
        onPostRender: (_node, _instance, phase) => {
          if (phase === 'update') updates++;
        },
      });
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const file = createFile('file:nopool-explicit');

      instance.render({ file, fileContainer, forceRender: true });
      await waitFor(() => {
        const html = fileContainer.shadowRoot?.innerHTML ?? '';
        expect(html).toContain('data-char');
        expect(html).toContain('color:');
      });

      const updatesBefore = updates;
      const lineBefore =
        fileContainer.shadowRoot?.querySelector('[data-line="1"]');
      const detach = instance.__attachEditor(createEditorInstance('file'));
      await wait(50);

      expect(updates).toBe(updatesBefore);
      expect(
        fileContainer.shadowRoot?.querySelector('[data-line="1"]') ===
          lineBefore
      ).toBe(true);
      detach();
      instance.cleanUp();
    } finally {
      dom.cleanup();
    }
  });

  // The option snapshots map shouldUseTokenTransformer, so token callbacks
  // alone give a no-pool render its data-char markup — which also means an
  // editor can attach to it without triggering a re-render.
  test('reuses the initial render when token callbacks already made it editor-compatible', async () => {
    const dom = installDom();
    try {
      let updates = 0;
      const instance = new File({
        theme: 'pierre-dark',
        disableFileHeader: true,
        onTokenClick: () => undefined,
        onPostRender: (_node, _instance, phase) => {
          if (phase === 'update') updates++;
        },
      });
      const fileContainer = document.createElement('div');
      fileContainer.attachShadow({ mode: 'open' });
      const file = createFile('file:nopool-callbacks');

      instance.render({ file, fileContainer, forceRender: true });
      await waitFor(() => {
        const html = fileContainer.shadowRoot?.innerHTML ?? '';
        expect(html).toContain('data-char');
        expect(html).toContain('color:');
      });

      const updatesBefore = updates;
      const detach = instance.__attachEditor(createEditorInstance('file'));
      await wait(50);

      expect(updates).toBe(updatesBefore);
      expect(instance.options.useTokenTransformer).toBeUndefined();
      // The diff snapshot applies the same implication.
      expect(
        getDiffHunksRendererOptions({
          theme: 'pierre-dark',
          onTokenClick: () => undefined,
        }).useTokenTransformer
      ).toBe(true);
      detach();
      instance.cleanUp();
    } finally {
      dom.cleanup();
    }
  });
});

describe('local highlighter engine', () => {
  // The shared highlighter keeps the engine selected by its first caller, so
  // a local initialization on a pool-backed surface must consult the pool's
  // configured engine instead of seeding the singleton from component
  // defaults.
  test("file and diff renderers use the worker pool's preferred engine for local highlighting", async () => {
    const { manager } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const preferred = spyOn(manager, 'getPreferredHighlighter');
      const fileRenderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      await fileRenderer.initializeHighlighter();
      expect(preferred).toHaveBeenCalled();
      fileRenderer.cleanUp();

      preferred.mockClear();
      const diffRenderer = new DiffHunksRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      await diffRenderer.initializeHighlighter();
      expect(preferred).toHaveBeenCalled();
      diffRenderer.cleanUp();
      preferred.mockRestore();
    } finally {
      manager.terminate();
    }
  });
});

describe('entering edit mode without the token transformer', () => {
  // Renders `file` through the pool and lets the result land, so the
  // renderer holds a highlighted read-only result for it. A file the pool
  // already holds renders from its cache without a worker request.
  async function renderThroughPool(
    renderer: FileRenderer,
    manager: WorkerPoolManager,
    worker: TestWorker,
    file: FileContents
  ): Promise<void> {
    const requestsBefore = worker.fileRequestCount;
    renderer.renderFile(file);
    if (manager.getFileResultCache(file) == null) {
      await waitFor(() => {
        expect(worker.fileRequestCount).toBe(requestsBefore + 1);
      });
      respondToFileRequest(
        manager,
        worker,
        await withTimeout(worker.waitForFileRequest()),
        plainFileCode(FILE_CONTENTS)
      );
      await waitFor(() => {
        expect(manager.getFileResultCache(file)).toBeDefined();
      });
    }
    renderer.renderFile(file);
  }

  test('a file renderer reports markup highlighted without the transformer on every session', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const file = createFile('file:no-transformer');
      await renderThroughPool(renderer, manager, worker, file);

      const session = renderer.startEditSession(file);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0]?.[0]).toContain('"demo.ts"');
      expect(consoleError.mock.calls[0]?.[0]).toContain('useTokenTransformer');
      renderer.renderFile(session);
      renderer.endEditSession();

      // The same renderer enters edit mode again from pool markup without
      // the transformer: the error is repeated.
      await renderThroughPool(renderer, manager, worker, file);
      renderer.startEditSession(file);
      expect(consoleError).toHaveBeenCalledTimes(2);
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });

  test('a second file renderer in the same pool reports its own file', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const first = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const second = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const firstFile = createFile('file:first-no-transformer');
      const secondFile: FileContents = {
        name: 'other.ts',
        contents: FILE_CONTENTS,
        cacheKey: 'file:second-no-transformer',
      };
      await renderThroughPool(first, manager, worker, firstFile);
      await renderThroughPool(second, manager, worker, secondFile);

      first.startEditSession(firstFile);
      second.startEditSession(secondFile);
      expect(consoleError).toHaveBeenCalledTimes(2);
      expect(consoleError.mock.calls[0]?.[0]).toContain('"demo.ts"');
      expect(consoleError.mock.calls[1]?.[0]).toContain('"other.ts"');
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });

  test('a file renderer stays quiet when the pool markup carries the transformer', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const file = createFile('file:with-transformer');
      await renderThroughPool(renderer, manager, worker, file);

      renderer.startEditSession(file);
      expect(renderer.editorRenderReady()).toBe(true);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });

  test('a file renderer stays quiet without a cached result and reports from other contents', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const fresh = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      fresh.startEditSession(createFile('file:fresh'));
      expect(consoleError).not.toHaveBeenCalled();

      const renderer = new FileRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const file = createFile('file:other-contents');
      await renderThroughPool(renderer, manager, worker, file);
      renderer.startEditSession({
        ...file,
        contents: 'const changed = true;\n',
      });
      expect(consoleError).toHaveBeenCalledTimes(1);
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });

  test('a file renderer without a pool reports its own markup too', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const renderer = new FileRenderer({ theme: 'pierre-dark' });
      const file = createFile('file:local');
      await renderer.initializeHighlighter();
      renderer.renderFile(file);
      renderer.startEditSession(file);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0]?.[0]).toContain('"demo.ts"');
    } finally {
      consoleError.mockRestore();
    }
  });

  // Renders `diff` through the pool and lets the highlighted result land, so
  // the renderer holds a highlighted read-only result for it. A diff the pool
  // already holds renders from its cache without a worker request.
  async function renderDiffThroughPool(
    renderer: DiffHunksRenderer,
    manager: WorkerPoolManager,
    worker: TestWorker,
    diff: FileDiffMetadata
  ): Promise<void> {
    const requestsBefore = worker.diffRequestCount;
    renderer.renderDiff(diff);
    if (manager.getDiffResultCache(diff) == null) {
      await waitFor(() => {
        expect(worker.diffRequestCount).toBe(requestsBefore + 1);
      });
      respondWithHighlightedDiff(
        manager,
        worker,
        await withTimeout(worker.waitForDiffRequest()),
        diff
      );
      await waitFor(() => {
        expect(manager.getDiffResultCache(diff)).toBeDefined();
      });
    }
    renderer.renderDiff(diff);
  }

  test('a diff renderer reports markup highlighted without the transformer on every session', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const renderer = new DiffHunksRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const diff = createWorkerDiff(
        'diff:no-transformer',
        'const after = 1;\n',
        'plain.ts'
      );
      await renderDiffThroughPool(renderer, manager, worker, diff);

      const session = renderer.startEditSession(diff);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0]?.[0]).toContain('"plain.ts"');
      expect(consoleError.mock.calls[0]?.[0]).toContain('useTokenTransformer');
      renderer.renderDiff(session);
      renderer.endEditSession();

      await renderDiffThroughPool(renderer, manager, worker, diff);
      renderer.startEditSession(diff);
      expect(consoleError).toHaveBeenCalledTimes(2);
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });

  test('a diff renderer stays quiet when the pool markup carries the transformer', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
      useTokenTransformer: true,
    });
    try {
      const renderer = new DiffHunksRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const diff = createWorkerDiff(
        'diff:with-transformer',
        'const after = 1;\n'
      );
      await renderDiffThroughPool(renderer, manager, worker, diff);

      renderer.startEditSession(diff);
      expect(renderer.editorRenderReady()).toBe(true);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });

  test('a diff renderer without a pool reports its own markup too', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const renderer = new DiffHunksRenderer({ theme: 'pierre-dark' });
      const diff = createWorkerDiff('diff:local', 'const after = 1;\n');
      await renderer.initializeHighlighter();
      renderer.renderDiff(diff);
      renderer.startEditSession(diff);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0]?.[0]).toContain('"pending.ts"');
    } finally {
      consoleError.mockRestore();
    }
  });

  test('a diff renderer stays quiet without a cached result and reports from other contents', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    const { manager, worker } = await createInitializedManager({
      theme: 'pierre-dark',
    });
    try {
      const fresh = new DiffHunksRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      fresh.startEditSession(createWorkerDiff('diff:fresh', 'const a = 1;\n'));
      expect(consoleError).not.toHaveBeenCalled();

      const renderer = new DiffHunksRenderer(
        { theme: 'pierre-dark' },
        undefined,
        undefined,
        manager
      );
      const diff = createWorkerDiff('diff:other', 'const after = 1;\n');
      await renderDiffThroughPool(renderer, manager, worker, diff);
      renderer.startEditSession(
        createWorkerDiff('diff:changed', 'const changed = true;\n')
      );
      expect(consoleError).toHaveBeenCalledTimes(1);
    } finally {
      manager.terminate();
      consoleError.mockRestore();
    }
  });
});
