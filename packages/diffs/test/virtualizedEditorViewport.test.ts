import { describe, expect, test } from 'bun:test';

import type { FileEditCompleteEvent } from '../src/components/File';
import { VirtualizedFile } from '../src/components/VirtualizedFile';
import { VirtualizedFileDiff } from '../src/components/VirtualizedFileDiff';
import { DEFAULT_THEMES } from '../src/constants';
import { Editor } from '../src/editor/editor';
import { TextDocument } from '../src/editor/textDocument';
import type { EditorChangeEvent, EditorViewState } from '../src/editor/types';
import type {} from '../src/types';
import { parseDiffFromFile } from '../src/utils/parseDiffFromFile';
import { dispatchScroll, installDom, wait, waitFor } from './domHarness';

function createSimpleVirtualizer(root: HTMLElement) {
  return {
    type: 'simple',
    config: {},
    connect() {},
    disconnect() {},
    getRoot: () => root,
    getWindowSpecs: () => ({ top: 0, bottom: 800 }),
    measureFile: () => ({ top: 0, scale: 1 }),
    instanceChanged(instance: { onRender(dirty: boolean): boolean }) {
      instance.onRender(true);
    },
    isInstanceVisible: () => true,
    markDOMDirty() {},
    requestHeightReconcile() {},
    scrollSpanIntoView() {},
    cancelScroll() {},
  } as never;
}

async function renderFile(
  file: VirtualizedFile<undefined>,
  root: HTMLElement
): Promise<HTMLElement> {
  const fileContainer = document.createElement('div');
  root.appendChild(fileContainer);
  file.render({
    file: { name: 'state.txt', contents: 'alpha\nbravo\n', lang: 'text' },
    fileContainer,
    forceRender: true,
  });
  await waitFor(
    () =>
      fileContainer.shadowRoot?.querySelector('[data-code]') instanceof
      HTMLElement
  );
  const code = fileContainer.shadowRoot?.querySelector('[data-code]');
  expect(code).toBeInstanceOf(HTMLElement);
  return code as HTMLElement;
}

async function renderFileDiff(
  fileDiff: VirtualizedFileDiff<undefined>,
  root: HTMLElement
): Promise<{ additions: HTMLElement; deletions?: HTMLElement }> {
  const fileContainer = document.createElement('div');
  root.appendChild(fileContainer);
  fileDiff.render({
    fileDiff: parseDiffFromFile(
      { name: 'state.txt', contents: 'alpha\nbravo\n', lang: 'text' },
      { name: 'state.txt', contents: 'alpha\ncharlie\n', lang: 'text' }
    ),
    fileContainer,
    forceRender: true,
  });
  await waitFor(
    () =>
      fileContainer.shadowRoot?.querySelector(
        '[data-code]:not([data-deletions])'
      ) instanceof HTMLElement
  );
  const additions = fileContainer.shadowRoot?.querySelector(
    '[data-code]:not([data-deletions])'
  );
  const deletions = fileContainer.shadowRoot?.querySelector(
    '[data-code][data-deletions]'
  );
  expect(additions).toBeInstanceOf(HTMLElement);
  // jsdom lacks scrollTo. Let ScrollSyncManager copy the offset to the other
  // column before the test dispatches that column's own scroll event.
  for (const column of [additions, deletions]) {
    if (!(column instanceof HTMLElement)) continue;
    column.scrollTo = (options?: number | ScrollToOptions) => {
      column.scrollLeft =
        typeof options === 'number'
          ? options
          : (options?.left ?? column.scrollLeft);
    };
  }
  return {
    additions: additions as HTMLElement,
    deletions: deletions instanceof HTMLElement ? deletions : undefined,
  };
}

describe('virtualized editor viewport', () => {
  test('renders fresh parsed contents without deriving a filename cache key', async () => {
    const dom = installDom();
    const root = document.createElement('div');
    const virtualizer = createSimpleVirtualizer(root);
    const fileContainer = document.createElement('div');
    root.appendChild(fileContainer);
    const fileDiff = new VirtualizedFileDiff(
      {
        diffStyle: 'unified',
        disableFileHeader: true,
        theme: DEFAULT_THEMES,
      },
      virtualizer
    );
    const firstDiff = parseDiffFromFile(
      { name: 'same.txt', contents: 'base\n', lang: 'text' },
      { name: 'same.txt', contents: 'first marker\n', lang: 'text' }
    );
    const secondDiff = parseDiffFromFile(
      { name: 'same.txt', contents: 'base\n', lang: 'text' },
      { name: 'same.txt', contents: 'second marker\n', lang: 'text' }
    );

    try {
      expect(firstDiff.cacheKey).toBeUndefined();
      expect(secondDiff.cacheKey).toBeUndefined();

      fileDiff.render({ fileDiff: firstDiff, fileContainer });
      await waitFor(
        () =>
          fileContainer.shadowRoot?.textContent?.includes('first marker') ===
          true
      );
      expect(fileContainer.shadowRoot?.textContent).toContain('first marker');

      fileDiff.render({ fileDiff: secondDiff, fileContainer });
      await waitFor(
        () =>
          fileContainer.shadowRoot?.textContent?.includes('second marker') ===
          true
      );

      expect(fileContainer.shadowRoot?.textContent).toContain('second marker');
      expect(fileContainer.shadowRoot?.textContent).not.toContain(
        'first marker'
      );
      expect(firstDiff.cacheKey).toBeUndefined();
      expect(secondDiff.cacheKey).toBeUndefined();
    } finally {
      fileDiff.cleanUp();
      dom.cleanup();
    }
  });

  test('uses the simple Virtualizer root', () => {
    const dom = installDom();
    const root = document.createElement('div');
    const virtualizer = {
      type: 'simple',
      getRoot: () => root,
    } as never;
    const file = new VirtualizedFile({}, virtualizer);
    const fileDiff = new VirtualizedFileDiff({}, virtualizer);

    try {
      expect(file.getEditorViewport()).toBe(root);
      expect(fileDiff.getEditorViewport()).toBe(root);
    } finally {
      file.cleanUp();
      fileDiff.cleanUp();
      dom.cleanup();
    }
  });

  test('uses the advanced CodeView container', () => {
    const dom = installDom();
    const root = document.createElement('div');
    const codeView = {
      type: 'advanced',
      getContainerElement: () => root,
    } as never;
    const file = new VirtualizedFile({}, codeView);
    const fileDiff = new VirtualizedFileDiff({}, codeView);

    try {
      expect(file.getEditorViewport()).toBe(root);
      expect(fileDiff.getEditorViewport()).toBe(root);
    } finally {
      file.cleanUp();
      fileDiff.cleanUp();
      dom.cleanup();
    }
  });

  test('reads and restores File horizontal state from the code scroller', async () => {
    const dom = installDom();
    const root = document.createElement('div');
    root.scrollLeft = 900;
    const virtualizer = createSimpleVirtualizer(root);
    const file = new VirtualizedFile(
      {
        disableFileHeader: true,
        theme: DEFAULT_THEMES,
        useTokenTransformer: true,
      },
      virtualizer
    );

    try {
      const code = await renderFile(file, root);
      code.scrollLeft = 60;
      dispatchScroll(code);

      expect(file.getCodeScrollLeft()).toBe(60);
      file.setCodeScrollLeft(61);
      expect(code.scrollLeft).toBe(61);

      let recyclePosition: number | undefined;
      const editor = new Editor('file');
      const cleanUp = editor.cleanUp.bind(editor);
      editor.cleanUp = (reason) => {
        recyclePosition = file.getCodeScrollLeft();
        cleanUp(reason);
      };
      file.__attachEditor(editor);
      code.scrollLeft = 62;
      dispatchScroll(code);
      file.cleanUp(true);
      expect(recyclePosition).toBe(62);
    } finally {
      file.cleanUp();
      dom.cleanup();
    }
  });

  test('hydrates horizontal state without moving the shared viewport', async () => {
    const dom = installDom();
    const root = document.createElement('div');
    const virtualizer = createSimpleVirtualizer(root);
    const file = new VirtualizedFile(
      {
        disableFileHeader: true,
        theme: DEFAULT_THEMES,
        useTokenTransformer: true,
      },
      virtualizer
    );
    const editor = new Editor('file', {
      initialState: {
        type: 'file',
        document: new TextDocument<'file', undefined>(
          'state.txt',
          'alpha\nbravo\n',
          'text'
        ),
        fileInfo: { name: 'state.txt', lang: 'text' },
        editor: {
          selections: [
            {
              start: { line: 1, character: 3 },
              end: { line: 1, character: 3 },
              direction: 0,
            },
          ],
          view: { scrollLeft: 24, scrollTop: 48 },
        },
      },
    });

    try {
      const code = await renderFile(file, root);
      root.scrollTop = 12;
      editor.edit(file);
      await waitFor(() => code.scrollLeft === 24);

      expect(root.scrollTop).toBe(12);

      expect(editor.getViewState()).toEqual({
        selections: [
          {
            start: { line: 1, character: 3 },
            end: { line: 1, character: 3 },
            direction: 0,
          },
        ],
        view: { scrollLeft: 24 },
      });
    } finally {
      editor.cleanUp();
      file.cleanUp();
      dom.cleanup();
    }
  });

  test('broadcasts local state without shared vertical position', async () => {
    const dom = installDom();
    const root = document.createElement('div');
    const virtualizer = createSimpleVirtualizer(root);
    const editorEvents: EditorChangeEvent<'file', undefined, undefined>[] = [];
    const componentEvents: EditorChangeEvent<'file', undefined, undefined>[] =
      [];
    const completionEvents: FileEditCompleteEvent<undefined, undefined>[] = [];
    const componentStates: EditorViewState[] = [];
    const completionStates: EditorViewState[] = [];
    const file = new VirtualizedFile(
      {
        disableFileHeader: true,
        theme: DEFAULT_THEMES,
        useTokenTransformer: true,
        onEditChange(event) {
          componentEvents.push(event);
          componentStates.push(event.editor.getViewState());
        },
        onEditComplete(event) {
          completionEvents.push(event);
          completionStates.push(event.editor.getViewState());
          return 'reject';
        },
      },
      virtualizer
    );
    const editor = new Editor('file', {
      onChange(event) {
        editorEvents.push(event);
      },
    });

    try {
      const code = await renderFile(file, root);
      const finishSession = editor.edit(file);
      await waitFor(() => editor.getText() === 'alpha\nbravo\n');
      editor.setSelections([
        {
          start: { line: 0, character: 5 },
          end: { line: 0, character: 5 },
          direction: 'none',
        },
      ]);
      code.scrollLeft = 24;
      dispatchScroll(code);
      root.scrollTop = 48;

      editor.applyEdits([
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
          },
          newText: 'X',
        },
      ]);

      expect(editorEvents).toHaveLength(1);
      expect(componentEvents).toHaveLength(1);
      expect(componentEvents[0]).toBe(editorEvents[0]);
      expect(componentStates[0]).toEqual({
        selections: [
          {
            start: { line: 0, character: 6 },
            end: { line: 0, character: 6 },
            direction: 0,
          },
        ],
        view: { scrollLeft: 24 },
      });

      editor.setSelections([
        {
          start: { line: 1, character: 3 },
          end: { line: 1, character: 3 },
          direction: 'none',
        },
      ]);
      code.scrollLeft = 32;
      dispatchScroll(code);
      root.scrollTop = 64;
      finishSession();

      expect(completionEvents).toHaveLength(1);
      expect(completionStates[0]).toEqual({
        selections: [
          {
            start: { line: 1, character: 3 },
            end: { line: 1, character: 3 },
            direction: 0,
          },
        ],
        view: { scrollLeft: 32 },
      });
      expect(root.scrollTop).toBe(64);
      expect(Object.isFrozen(completionEvents[0])).toBe(true);
      expect(componentStates[0]?.selections?.[0]?.start.character).toBe(6);
    } finally {
      editor.cleanUp();
      file.cleanUp();
      dom.cleanup();
    }
  });

  for (const diffStyle of ['unified', 'split'] as const) {
    test(`reads ${diffStyle} FileDiff horizontal state from active code columns`, async () => {
      const dom = installDom();
      const root = document.createElement('div');
      root.scrollLeft = 900;
      const virtualizer = createSimpleVirtualizer(root);
      const fileDiff = new VirtualizedFileDiff(
        {
          diffStyle,
          disableFileHeader: true,
          theme: DEFAULT_THEMES,
        },
        virtualizer
      );

      try {
        const code = await renderFileDiff(fileDiff, root);
        code.additions.scrollLeft = 40;
        dispatchScroll(code.additions);
        if (code.deletions !== undefined) {
          expect(code.deletions.scrollLeft).toBe(40);
          code.deletions.scrollLeft = 60;
          dispatchScroll(code.deletions);
        }

        expect(fileDiff.getCodeScrollLeft()).toBe(
          diffStyle === 'split' ? 60 : 40
        );
      } finally {
        fileDiff.cleanUp();
        dom.cleanup();
      }
    });
  }

  test("keeps the widest split column's offset when the narrower one clamps", async () => {
    const dom = installDom();
    const root = document.createElement('div');
    const virtualizer = createSimpleVirtualizer(root);
    const fileDiff = new VirtualizedFileDiff(
      {
        diffStyle: 'split',
        disableFileHeader: true,
        theme: DEFAULT_THEMES,
      },
      virtualizer
    );

    try {
      const code = await renderFileDiff(fileDiff, root);
      expect(code.deletions).toBeDefined();
      // Scrolling the deletions column syncs the additions column, whose
      // shorter lines clamp it lower, and its scroll event lands last.
      code.deletions!.scrollLeft = 1000;
      dispatchScroll(code.deletions!);
      expect(code.additions.scrollLeft).toBe(1000);
      code.additions.scrollLeft = 374;
      dispatchScroll(code.additions);

      expect(fileDiff.getCodeScrollLeft()).toBe(1000);
    } finally {
      fileDiff.cleanUp();
      dom.cleanup();
    }
  });

  test('a restore past the content keeps the offset the column clamped to', async () => {
    const dom = installDom();
    const root = document.createElement('div');
    const virtualizer = createSimpleVirtualizer(root);
    const file = new VirtualizedFile(
      { disableFileHeader: true, theme: DEFAULT_THEMES },
      virtualizer
    );

    try {
      const code = await renderFile(file, root);
      // jsdom never clamps; a browser caps scrollLeft at the overflow.
      let scrollLeft = 0;
      Object.defineProperty(code, 'scrollLeft', {
        get: () => scrollLeft,
        set: (position: number) => {
          scrollLeft = Math.min(position, 120);
        },
      });

      file.setCodeScrollLeft(1000);

      expect(code.scrollLeft).toBe(120);
      expect(file.getCodeScrollLeft()).toBe(120);
    } finally {
      file.cleanUp();
      dom.cleanup();
    }
  });

  test('restores split FileDiff horizontal state to both code columns', async () => {
    const dom = installDom();
    const root = document.createElement('div');
    const virtualizer = createSimpleVirtualizer(root);
    const fileDiff = new VirtualizedFileDiff(
      {
        diffStyle: 'split',
        disableFileHeader: true,
        theme: DEFAULT_THEMES,
        useTokenTransformer: true,
      },
      virtualizer
    );

    try {
      const code = await renderFileDiff(fileDiff, root);
      expect(code.deletions).toBeDefined();

      fileDiff.setCodeScrollLeft(60);

      expect(code.additions.scrollLeft).toBe(60);
      expect(code.deletions?.scrollLeft).toBe(60);

      let recyclePosition: number | undefined;
      const editor = new Editor('file-diff');
      const cleanUp = editor.cleanUp.bind(editor);
      editor.cleanUp = (reason) => {
        recyclePosition = fileDiff.getCodeScrollLeft();
        cleanUp(reason);
      };
      fileDiff.__attachEditor(editor);
      code.deletions!.scrollLeft = 64;
      dispatchScroll(code.deletions!);
      expect(code.additions.scrollLeft).toBe(64);
      fileDiff.cleanUp(true);
      expect(recyclePosition).toBe(64);
    } finally {
      fileDiff.cleanUp();
      dom.cleanup();
    }
  });

  // jsdom measures nothing: every row is one line tall except the ones
  // holding "line 1" and "line 10", which wrap to two.
  const rectByText = function (this: HTMLElement) {
    const height =
      this.textContent === 'line 1' || this.textContent === 'line 10' ? 40 : 20;
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: height,
      width: 0,
      height,
      toJSON() {},
    };
  };
  test('typing in an added file keeps its diff measurements', async () => {
    const { cleanup } = installDom();
    const rectOf = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = rectByText;
    try {
      const root = document.createElement('div');
      document.body.appendChild(root);
      const fileDiff = new VirtualizedFileDiff<undefined>(
        { diffStyle: 'unified', overflow: 'wrap', useTokenTransformer: true },
        createSimpleVirtualizer(root)
      );
      const fileContainer = document.createElement('div');
      root.appendChild(fileContainer);
      const lines = Array.from({ length: 30 }, (_, line) => `line ${line}`);
      fileDiff.render({
        fileDiff: parseDiffFromFile(
          { name: 'new.txt', contents: '', lang: 'text' },
          { name: 'new.txt', contents: lines.join('\n'), lang: 'text' }
        ),
        fileContainer,
        forceRender: true,
      });
      const heightOf = (lineNumber: number) =>
        fileDiff.getLinePosition(lineNumber, 'additions')?.height;
      const editor = new Editor<'file-diff', undefined>('file-diff');
      editor.edit(fileDiff);
      await waitFor(() => editor.getText().startsWith('line 0'));
      await waitFor(
        () =>
          fileContainer.shadowRoot?.querySelector(
            '[data-content] > [data-line-index^="10,"]'
          )?.textContent === 'line 10'
      );
      await wait(0);
      fileDiff.reconcileHeights();
      expect(heightOf(11)).toBe(40);

      // The hunks are computed again for every keystroke in an added file,
      // but no row moved, so nothing measured is dropped.
      editor.applyEdits([
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
          },
          newText: 'x',
        },
      ]);
      expect(heightOf(11)).toBe(40);
      editor.cleanUp();
      fileDiff.cleanUp();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rectOf;
      cleanup();
    }
  });
});
