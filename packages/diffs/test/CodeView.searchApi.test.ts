import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';

import type { SearchPanelContext, SearchPanelState } from '../src';
import { CodeView, type CodeViewOptions } from '../src/components/CodeView';
import { Editor } from '../src/editor/editor';
import {
  disposeHighlighter,
  getSharedHighlighter,
} from '../src/highlighter/shared_highlighter';
import type { SearchPanelSlot } from '../src/search/SearchPanelSlot';
import {
  dispatchEscape,
  dispatchFindAgain,
  dispatchPrimaryFind,
  fillReplace,
  fillSearch,
  getEditorContent,
  getSearchInput,
  getSearchPanelHost,
  getSearchPanelRoot,
  getSearchState,
  makeSearchScrollContents,
  replaceFromPanel,
} from './codeViewSearchHarness';
import {
  createRoot,
  installDom,
  renderItems,
  wait,
  waitFor,
} from './domHarness';

beforeAll(async () => {
  await getSharedHighlighter({
    themes: ['pierre-dark', 'pierre-light'],
    langs: ['typescript'],
    preferredHighlighter: 'shiki-js',
  });
});

afterAll(async () => {
  await disposeHighlighter();
});

describe('CodeView search API', () => {
  test('a custom panel searches and replaces regex captures in the focused file', async () => {
    const dom = installDom();
    const input = document.createElement('input');
    const states: SearchPanelState[] = [];
    let search: SearchPanelContext | undefined;
    const viewer = new CodeView({
      useTokenTransformer: true,
      createEditor: (type, options, key) => new Editor(type, options, key),
      searchOptions: {
        renderSearchPanel(context) {
          search = context;
          context.setState({
            text: 'item(\\d)',
            regex: true,
            replaceText: 'row$1',
          });
          return {
            element: input,
            update: (state) => states.push(state),
            focus: () => input.focus(),
          };
        },
      },
    });
    try {
      const root = createRoot();
      viewer.setup(root);
      await renderItems(viewer, [
        {
          id: 'a',
          type: 'file',
          edit: true,
          file: { name: 'a.txt', contents: 'item1 item2' },
        },
        {
          id: 'b',
          type: 'file',
          edit: true,
          file: { name: 'b.txt', contents: 'item3' },
        },
      ]);
      const content = getEditorContent(viewer, 'a');
      content.focus();
      // The editor needs a visible caret to reclaim focus from the panel.
      viewer.getEditor('a')!.setSelections([
        {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 0 },
          direction: 'forward',
        },
      ]);
      dispatchPrimaryFind(content);
      expect(document.activeElement).toBe(input);
      expect(input.assignedSlot?.name).toBe('search-panel');
      expect(states.at(-1)?.searching).toBe(true);
      await waitFor(() => states.at(-1)?.searching === false);
      expect(states.at(-1)).toMatchObject({
        regex: true,
        canReplace: true,
        matchCount: 2,
        currentMatchIndex: 0,
      });

      search!.navigate('next');
      expect(states.at(-1)?.currentMatchIndex).toBe(1);
      search!.replaceAll();
      expect(viewer.getEditor('a')?.getText()).toBe('row1 row2');
      expect(viewer.getEditor('b')?.getText()).toBe('item3');
      dispatchEscape(input);
      expect(viewer.isSearchOpen()).toBe(false);
      expect(input.isConnected).toBe(false);
      const editorRoot = content.getRootNode() as ShadowRoot;
      await waitFor(() => editorRoot.activeElement === content);
      expect(editorRoot.activeElement).toBe(content);
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('opens a find-only panel from the primary find shortcut', async () => {
    const dom = installDom();
    const viewer = new CodeView();
    try {
      const root = createRoot();
      viewer.setup(root);

      const event = dispatchPrimaryFind(root, true);
      await wait(0);

      const panel = getSearchPanelHost(root);
      const panelRoot = getSearchPanelRoot(root);
      const grid = panelRoot.querySelector<HTMLElement>('[data-search-grid]');
      const input =
        panelRoot.querySelector<HTMLInputElement>('input[data-search]');

      expect(event.defaultPrevented).toBe(true);
      expect(panel).not.toBeNull();
      expect(panel.dataset.searchPanelOverlay).toBe('');
      expect(grid?.dataset.mode).toBe('find');
      expect(panelRoot.querySelector('input[data-replace]')).not.toBeNull();
      expect(
        panelRoot.querySelector<HTMLButtonElement>('[data-replace-toggle]')!
          .hidden
      ).toBe(true);
      expect(input).not.toBeNull();
      expect(panelRoot.activeElement).toBe(input ?? null);

      for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
        const event = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
          composed: true,
          ...composing,
        });
        input?.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(root.querySelector('[data-search-panel]')).toBe(panel);
      }

      const escapeEvent = dispatchEscape(root);

      expect(escapeEvent.defaultPrevented).toBe(true);
      expect(root.querySelector('[data-search-panel]')).toBeNull();

      dispatchPrimaryFind(root);
      await wait(0);
      expect(root.querySelector('[data-search-panel]')).not.toBeNull();
      const reopenedPanel = getSearchPanelHost(root);
      const removeListener = spyOn(reopenedPanel, 'removeEventListener');
      getSearchPanelRoot(root)
        .querySelector<HTMLButtonElement>('[aria-label="Close"]')!
        .click();
      expect(reopenedPanel.isConnected).toBe(false);
      expect(removeListener).toHaveBeenCalledWith(
        'focusout',
        expect.any(Function)
      );
      removeListener.mockRestore();
      dispatchPrimaryFind(root);
      await wait(0);

      viewer.cleanUp();
      expect(root.querySelector('[data-search-panel]')).toBeNull();
      expect(dispatchPrimaryFind(root).defaultPrevented).toBe(false);
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('leaves the find shortcut to the host while shortcuts are disabled', async () => {
    const dom = installDom();
    const createEditor: CodeViewOptions<
      undefined,
      undefined
    >['createEditor'] = (type, options, key) => new Editor(type, options, key);
    const viewer = new CodeView({
      useTokenTransformer: true,
      createEditor,
      searchOptions: { disableShortcuts: true },
    });
    try {
      const root = createRoot();
      root.tabIndex = 0;
      viewer.setup(root);
      await renderItems(viewer, [
        {
          id: 'a',
          type: 'file',
          edit: true,
          file: { name: 'a.txt', contents: 'target target' },
        },
      ]);
      const content = getEditorContent(viewer, 'a');
      const itemRoot = viewer.getRenderedItems()[0].element.shadowRoot!;

      // Neither CodeView nor the editor it created answers the find keys, so
      // a window-level binding (or the browser) gets them.
      content.focus();
      for (const altKey of [false, true]) {
        const event = dispatchPrimaryFind(content, altKey);
        await wait(0);
        expect(event.defaultPrevented).toBe(false);
        expect(root.querySelector('[data-search-panel]')).toBeNull();
        expect(itemRoot.querySelector('[data-search-panel]')).toBeNull();
      }
      root.focus();
      expect(dispatchPrimaryFind(root).defaultPrevented).toBe(false);
      expect(root.querySelector('[data-search-panel]')).toBeNull();

      // The binding follows setOptions without a re-render.
      viewer.setOptions({
        createEditor,
        searchOptions: { disableShortcuts: false },
      });
      expect(dispatchPrimaryFind(root).defaultPrevented).toBe(true);
      await wait(0);
      fillSearch(root, 'target');
      expect(getSearchState(viewer).matches).toHaveLength(2);

      // Disabling again only drops the open shortcut: find-again and Escape
      // still drive the open panel.
      viewer.setOptions({
        createEditor,
        searchOptions: { disableShortcuts: true },
      });
      expect(dispatchFindAgain(root).defaultPrevented).toBe(true);
      expect(getSearchState(viewer).current?.startCharacter).toBe(7);
      expect(dispatchEscape(root).defaultPrevented).toBe(true);
      expect(root.querySelector('[data-search-panel]')).toBeNull();
      expect(dispatchPrimaryFind(root).defaultPrevented).toBe(false);
      expect(root.querySelector('[data-search-panel]')).toBeNull();
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test.each([
    { reason: 'read-only', edit: false, collapsed: false, scope: 'focused' },
    { reason: 'collapsed', edit: true, collapsed: true, scope: 'focused' },
    { reason: 'explicit all', edit: true, collapsed: false, scope: 'all' },
  ] as const)(
    'keeps single-item search global for $reason',
    async ({ edit, collapsed, scope }) => {
      const dom = installDom();
      const viewer = new CodeView({
        useTokenTransformer: true,
        createEditor: (type, options, key) => new Editor(type, options, key),
      });
      try {
        const root = createRoot();
        root.tabIndex = 0;
        viewer.setup(root);
        await renderItems(viewer, [
          {
            id: 'a',
            type: 'file',
            edit,
            collapsed,
            file: { name: 'a.txt', contents: 'target' },
          },
        ]);
        viewer.openSearch({ scope });
        expect(getSearchState(viewer).scope).toBeUndefined();
        root.focus();
        getSearchInput(root).focus();
        expect(getSearchState(viewer).scope).toBeUndefined();
      } finally {
        viewer.cleanUp();
        dom.cleanup();
      }
    }
  );

  test('opens, scopes, navigates, and closes search programmatically', async () => {
    const dom = installDom();
    const viewer = new CodeView({
      useTokenTransformer: true,
      createEditor: (type, options, key) => new Editor(type, options, key),
    });
    try {
      const root = createRoot();
      root.tabIndex = 0;
      // Before setup there is nowhere to mount a panel.
      viewer.openSearch({ query: 'target' });
      expect(viewer.isSearchOpen()).toBe(false);
      viewer.setup(root);
      expect(viewer.isSearchOpen()).toBe(false);
      viewer.navigateSearch('next');
      await renderItems(viewer, [
        {
          id: 'a',
          type: 'file',
          edit: true,
          file: { name: 'a.txt', contents: 'target target' },
        },
        {
          id: 'read',
          type: 'file',
          file: { name: 'read.txt', contents: 'target read' },
        },
      ]);

      // Nothing focused: the default scope is every item, so the replace
      // request is ignored and the seeded query searches on open. Navigation
      // right after opening steps from that query's results.
      viewer.openSearch({ query: 'target' });
      viewer.navigateSearch('next');
      expect(viewer.isSearchOpen()).toBe(true);
      const input = getSearchInput(root);
      const grid =
        getSearchPanelRoot(root).querySelector<HTMLElement>(
          '[data-search-grid]'
        )!;
      expect(getSearchPanelRoot(root).activeElement).toBe(input);
      expect(input.value).toBe('target');
      expect(grid.dataset.mode).toBe('find');
      expect(getSearchState(viewer).scope).toBeUndefined();
      expect(getSearchState(viewer).matches).toHaveLength(3);
      expect(getSearchState(viewer).current).toMatchObject({
        itemId: 'a',
        startCharacter: 7,
      });

      viewer.navigateSearch('previous');
      expect(getSearchState(viewer).current).toMatchObject({
        itemId: 'a',
        startCharacter: 0,
      });
      viewer.navigateSearch('previous');
      expect(getSearchState(viewer).current).toMatchObject({
        itemId: 'read',
      });

      // An explicit item scope sticks only for an expanded edit-mode item,
      // and navigation right after a scope change steps through that scope.
      viewer.openSearch({ scope: { itemId: 'a' } });
      viewer.navigateSearch('next');
      expect(getSearchState(viewer).scope).toEqual({ itemId: 'a' });
      expect(getSearchState(viewer).matches).toHaveLength(2);
      expect(getSearchState(viewer).current).toMatchObject({ itemId: 'a' });
      expect(grid.dataset.mode).toBe('replace');
      viewer.openSearch({ scope: { itemId: 'read' } });
      expect(getSearchState(viewer).scope).toBeUndefined();
      expect(grid.dataset.mode).toBe('find');
      viewer.openSearch({ scope: { itemId: 'missing' } });
      expect(getSearchState(viewer).scope).toBeUndefined();

      // The default scope follows the focused editor, and the panel keeps it
      // once focus moves into the panel.
      getEditorContent(viewer, 'a').focus();
      viewer.openSearch({ mode: 'find' });
      expect(getSearchState(viewer).scope).toEqual({ itemId: 'a' });
      expect(grid.dataset.mode).toBe('find');
      expect(getSearchPanelRoot(root).activeElement).toBe(input);
      viewer.openSearch({ query: 'read' });
      expect(getSearchState(viewer).scope).toEqual({ itemId: 'a' });
      expect(input.value).toBe('read');
      expect(getSearchState(viewer).matches).toHaveLength(0);
      viewer.openSearch({ scope: 'all' });
      await wait(0);
      expect(getSearchState(viewer).scope).toBeUndefined();
      expect(getSearchState(viewer).matches).toHaveLength(1);
      expect(getSearchState(viewer).matches[0]).toMatchObject({
        itemId: 'read',
      });

      viewer.closeSearch();
      expect(viewer.isSearchOpen()).toBe(false);
      expect(root.querySelector('[data-search-panel]')).toBeNull();
      expect(getSearchState(viewer).matches).toHaveLength(0);
      viewer.navigateSearch('next');
      viewer.closeSearch();
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('rebinds replace when a scoped offscreen edit item mounts', async () => {
    const dom = installDom();
    const viewer = new CodeView({
      useTokenTransformer: true,
      createEditor: (type, options, key) => new Editor(type, options, key),
    });
    try {
      const root = createRoot();
      viewer.setup(root);
      const filler = Array.from({ length: 400 }, (_, i) => `line ${i}`).join(
        '\n'
      );
      await renderItems(viewer, [
        {
          id: 'top',
          type: 'file',
          file: { name: 'top.txt', contents: filler },
        },
        {
          id: 'far',
          type: 'file',
          edit: true,
          file: { name: 'far.txt', contents: 'target far' },
        },
      ]);
      expect(viewer.getEditor('far')).toBeUndefined();

      viewer.openSearch({ scope: { itemId: 'far' }, query: 'target' });
      await wait(0);
      const grid =
        getSearchPanelRoot(root).querySelector<HTMLElement>(
          '[data-search-grid]'
        )!;
      expect(getSearchState(viewer).scope).toEqual({ itemId: 'far' });
      expect(getSearchState(viewer).matches).toHaveLength(1);
      expect(grid.dataset.mode).toBe('find');

      viewer.scrollTo({ type: 'item', id: 'far', behavior: 'instant' });
      await waitFor(() => viewer.getEditor('far') != null);
      await waitFor(
        () =>
          grid.dataset.mode === 'replace' &&
          grid.querySelector<HTMLButtonElement>('button[title="Replace"]')
            ?.disabled === false
      );
      expect(getSearchState(viewer).scope).toEqual({ itemId: 'far' });
      expect(getSearchState(viewer).matches).toHaveLength(1);
      fillReplace(root, 'done');
      replaceFromPanel(root);
      expect(viewer.getEditor('far')?.getEditState()?.document.getText()).toBe(
        'done far'
      );
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('reports search state on open, every change, and close', async () => {
    const dom = installDom();
    const states: (SearchPanelState | undefined)[] = [];
    const viewer = new CodeView({
      useTokenTransformer: true,
      createEditor: (type, options, key) => new Editor(type, options, key),
      onSearchStateChange: (state) => states.push(state),
    });
    const last = () => states.at(-1);
    try {
      const root = createRoot();
      root.tabIndex = 0;
      viewer.setup(root);
      await renderItems(viewer, [
        {
          id: 'a',
          type: 'file',
          edit: true,
          file: { name: 'a.txt', contents: 'target target' },
        },
        {
          id: 'read',
          type: 'file',
          file: { name: 'read.txt', contents: 'target read' },
        },
      ]);

      // A panel opened with a query has not searched yet, so its zero count
      // is not final.
      viewer.openSearch({ query: 'target' });
      expect(last()).toMatchObject({
        text: 'target',
        matchCount: 0,
        searching: true,
        canReplace: false,
        mode: 'find',
      });
      await wait(0);
      expect(last()).toMatchObject({
        matchCount: 3,
        searching: false,
        currentMatchIndex: 0,
      });

      viewer.navigateSearch('next');
      expect(last()).toMatchObject({ currentMatchIndex: 1 });

      fillSearch(root, 'tar');
      expect(last()).toMatchObject({ text: 'tar', matchCount: 3 });
      fillReplace(root, 'x');
      expect(last()).toMatchObject({ replaceText: 'x' });
      getSearchPanelRoot(root)
        .querySelector<HTMLButtonElement>('button[title="Match Case"]')!
        .click();
      expect(last()).toMatchObject({ caseSensitive: true });

      // Switching scope discards the old count before the deferred refresh.
      const beforeScope = states.length;
      getEditorContent(viewer, 'a').focus();
      viewer.openSearch();
      expect(last()).toMatchObject({
        searching: true,
        matchCount: 0,
        currentMatchIndex: undefined,
      });
      await wait(0);
      expect(states.length).toBeGreaterThan(beforeScope);
      expect(last()).toMatchObject({ searching: false, matchCount: 2 });
      for (const state of states.slice(beforeScope)) {
        expect(state).toMatchObject({
          canReplace: true,
          mode: 'replace',
          matchCount: state?.searching === true ? 0 : 2,
        });
      }

      viewer.closeSearch();
      expect(last()).toBeUndefined();
      expect(states.filter((state) => state == null)).toHaveLength(1);
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('reports a panel opened without a query as not searching', async () => {
    const dom = installDom();
    const states: (SearchPanelState | undefined)[] = [];
    const viewer = new CodeView({
      onSearchStateChange: (state) => states.push(state),
    });
    try {
      const root = createRoot();
      viewer.setup(root);
      await renderItems(viewer, [
        { id: 'a', type: 'file', file: { name: 'a.txt', contents: 'target' } },
      ]);

      viewer.openSearch({ query: '' });
      expect(states.at(-1)).toMatchObject({
        text: '',
        matchCount: 0,
        searching: false,
      });
      await wait(0);
      expect(states.at(-1)).toMatchObject({
        text: '',
        matchCount: 0,
        searching: false,
      });
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('searches for the opening query while the view is out of the document', async () => {
    const dom = installDom();
    const states: (SearchPanelState | undefined)[] = [];
    const viewer = new CodeView({
      onSearchStateChange: (state) => states.push(state),
    });
    try {
      const root = createRoot();
      const { parentNode } = root;
      viewer.setup(root);
      await renderItems(viewer, [
        { id: 'a', type: 'file', file: { name: 'a.txt', contents: 'target' } },
      ]);

      root.remove();
      viewer.openSearch({ query: 'target' });
      expect(states.at(-1)).toMatchObject({ matchCount: 0, searching: true });
      await wait(0);
      expect(states.at(-1)).toMatchObject({ matchCount: 1, searching: false });

      parentNode?.append(root);
      viewer.render(true);
      await wait(0);
      expect(viewer.isSearchOpen()).toBe(true);
      expect(states.at(-1)).toMatchObject({ matchCount: 1, searching: false });
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('does not step to a match once the state callback closed the panel', async () => {
    const dom = installDom();
    let collapsedChanges = 0;
    const viewer = new CodeView({
      onSearchStateChange: (state) => {
        if (state?.matchCount === 2) {
          viewer.closeSearch();
        }
      },
      onItemCollapsedChange: () => {
        collapsedChanges++;
      },
    });
    try {
      const root = createRoot();
      viewer.setup(root);
      await renderItems(viewer, [
        {
          id: 'a',
          type: 'file',
          file: { name: 'a.txt', contents: 'target a' },
        },
        {
          id: 'b',
          type: 'file',
          collapsed: true,
          file: { name: 'b.txt', contents: 'target b' },
        },
      ]);

      // The step runs the panel's first search, whose results close the
      // panel. Stepping on would open the collapsed file for its match.
      viewer.openSearch({ query: 'target' });
      viewer.navigateSearch('next');
      await wait(0);
      expect(viewer.isSearchOpen()).toBe(false);
      expect(collapsedChanges).toBe(0);
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('survives closing from inside the state callback', async () => {
    const dom = installDom();
    const states: (SearchPanelState | undefined)[] = [];
    const viewer = new CodeView({
      onSearchStateChange: (state) => {
        states.push(state);
        if (state?.text === 'close me') {
          viewer.closeSearch();
        }
      },
    });
    try {
      const root = createRoot();
      viewer.setup(root);
      await renderItems(viewer, [
        { id: 'a', type: 'file', file: { name: 'a.txt', contents: 'target' } },
      ]);

      // Closing from the opening emission leaves nothing behind.
      viewer.openSearch({ query: 'close me' });
      expect(viewer.isSearchOpen()).toBe(false);
      expect(root.querySelector('[data-search-panel]')).toBeNull();
      expect(states.at(-1)).toBeUndefined();

      // Closing from a query change on an open panel does not throw, and no
      // state is reported after the close.
      viewer.openSearch({ query: 'target' });
      expect(viewer.isSearchOpen()).toBe(true);
      viewer.openSearch({ query: 'close me' });
      expect(viewer.isSearchOpen()).toBe(false);
      expect(root.querySelector('[data-search-panel]')).toBeNull();
      expect(states.at(-1)).toBeUndefined();
      await wait(0);
      expect(states.at(-1)).toBeUndefined();
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('applies matching defaults to a fresh panel only', async () => {
    const dom = installDom();
    const viewer = new CodeView({
      searchOptions: { defaults: { caseSensitive: true, regex: true } },
    });
    const caseToggle = () =>
      getSearchPanelRoot(root).querySelector<HTMLButtonElement>(
        'button[title="Match Case"]'
      )!;
    const root = createRoot();
    try {
      viewer.setup(root);
      await renderItems(viewer, [
        {
          id: 'a',
          type: 'file',
          file: { name: 'a.txt', contents: 'target Target t.rget' },
        },
      ]);

      viewer.openSearch({ query: 't.rget' });
      await wait(0);
      expect(caseToggle().ariaPressed).toBe('true');
      expect(getSearchState(viewer).matches).toHaveLength(2);

      // The user's own toggles survive reopening the live panel.
      caseToggle().click();
      expect(getSearchState(viewer).matches).toHaveLength(3);
      viewer.openSearch();
      expect(caseToggle().ariaPressed).toBe('false');
      expect(getSearchState(viewer).matches).toHaveLength(3);

      // A fresh panel starts from the defaults again.
      viewer.closeSearch();
      viewer.openSearch({ query: 't.rget' });
      await wait(0);
      expect(caseToggle().ariaPressed).toBe('true');
      expect(getSearchState(viewer).matches).toHaveLength(2);
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('seeds the query from the scoped editor selection', async () => {
    const dom = installDom();
    const viewer = new CodeView({
      useTokenTransformer: true,
      createEditor: (type, options, key) => new Editor(type, options, key),
    });
    try {
      const root = createRoot();
      root.tabIndex = 0;
      viewer.setup(root);
      await renderItems(viewer, [
        {
          id: 'a',
          type: 'file',
          edit: true,
          file: { name: 'a.txt', contents: 'alpha beta\ngamma' },
        },
      ]);
      const content = getEditorContent(viewer, 'a');
      const editor = viewer.getEditor('a')!;
      const select = (
        start: { line: number; character: number },
        end: { line: number; character: number }
      ) => {
        content.focus();
        editor.setSelections([{ start, end, direction: 'forward' }]);
      };

      // A collapsed caret opens on the word under it.
      select({ line: 0, character: 7 }, { line: 0, character: 7 });
      viewer.openSearch();
      await wait(0);
      expect(getSearchInput(root).value).toBe('beta');
      expect(getSearchState(viewer).matches).toHaveLength(1);
      // Reopening keeps the panel's query.
      select({ line: 0, character: 1 }, { line: 0, character: 1 });
      viewer.openSearch();
      expect(getSearchInput(root).value).toBe('beta');
      viewer.closeSearch();

      // A single-line selection opens on its text; a multi-line one opens empty.
      select({ line: 0, character: 0 }, { line: 0, character: 3 });
      viewer.openSearch();
      expect(getSearchInput(root).value).toBe('alp');
      viewer.closeSearch();
      select({ line: 0, character: 6 }, { line: 1, character: 2 });
      viewer.openSearch();
      expect(getSearchInput(root).value).toBe('');
      viewer.closeSearch();

      // Searching every item opens empty regardless of the selection.
      select({ line: 0, character: 7 }, { line: 0, character: 7 });
      viewer.openSearch({ scope: 'all' });
      expect(getSearchInput(root).value).toBe('');
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  // The panel's own stylesheet is an inlined CSS import that bun's test loader
  // does not expose as text, so its layering is covered by the e2e suites.
  test('opens when the highlight properties are already registered', () => {
    const dom = installDom();
    const { registerProperty } = window.CSS;
    // A second copy of the library, or a hot reload, finds the document's
    // properties registered already and the browser refuses to re-register.
    window.CSS.registerProperty = () => {
      throw new DOMException('already registered', 'InvalidModificationError');
    };
    const viewer = new CodeView();
    try {
      const root = createRoot();
      viewer.setup(root);
      viewer.openSearch({ query: 'target' });
      expect(viewer.isSearchOpen()).toBe(true);
      expect(root.querySelector('[data-search-panel]')).not.toBeNull();
    } finally {
      window.CSS.registerProperty = registerProperty;
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('updates the open panel when an empty CodeView renders a new theme', async () => {
    const dom = installDom();
    const viewer = new CodeView({ theme: 'pierre-dark' });
    try {
      const root = createRoot();
      viewer.setup(root);
      viewer.openSearch();
      const panelRoot = getSearchPanelRoot(root);
      const themeStyle = panelRoot.querySelector<HTMLStyleElement>(
        'style[data-theme-css]'
      );
      expect(themeStyle?.textContent).toContain('--diffs-bg:#0a0a0a;');

      viewer.setOptions({ theme: 'pierre-light' });
      expect(themeStyle?.textContent).toContain('--diffs-bg:#0a0a0a;');
      await waitFor(
        () => themeStyle?.textContent?.includes('--diffs-bg:#ffffff;') === true
      );
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('applies the host unsafeCSS inside the panel after its own styles', () => {
    const dom = installDom();
    const unsafeCSS = 'input[data-search] { color: rgb(1, 2, 3); }';
    const viewer = new CodeView({ unsafeCSS });
    try {
      const root = createRoot();
      viewer.setup(root);
      viewer.openSearch();
      const styles = Array.from(
        getSearchPanelRoot(root).querySelectorAll('style')
      );
      expect(styles).toHaveLength(3);
      expect(styles[0].hasAttribute('data-unsafe-css')).toBe(false);
      expect(styles[1].hasAttribute('data-theme-css')).toBe(true);
      expect(styles[2].hasAttribute('data-unsafe-css')).toBe(true);
      expect(styles[2].textContent).toContain('@layer unsafe {');
      expect(styles[2].textContent).toContain(unsafeCSS);
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('scrolls to matches instantly by default', async () => {
    const dom = installDom();
    const viewer = new CodeView();
    const getScrollAnimation = () =>
      (viewer as unknown as { scrollAnimation: unknown }).scrollAnimation;
    try {
      const root = createRoot();
      viewer.setup(root);
      // The second match is a few viewports away, close enough that a
      // 'smooth-auto' scroll would animate.
      await renderItems(viewer, [
        {
          id: 'file-a',
          type: 'file',
          file: {
            name: 'file-a.ts',
            contents: Array.from({ length: 300 }, (_, index) =>
              index === 0 || index === 199 ? 'target' : `line ${index + 1}`
            ).join('\n'),
          },
        },
      ]);
      viewer.openSearch({ query: 'target' });
      viewer.navigateSearch('next');
      expect(getSearchState(viewer).current?.lineNumber).toBe(200);
      expect(getScrollAnimation()).toBeUndefined();
      viewer.render(true);
      expect(root.scrollTop).toBeGreaterThan(0);
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('scrolls to matches with the configured behavior', async () => {
    const dom = installDom();
    const viewer = new CodeView({
      searchOptions: { scrollBehavior: 'smooth' },
    });
    const getScrollAnimation = () =>
      (viewer as unknown as { scrollAnimation: unknown }).scrollAnimation;
    const { matchMedia } = window;
    try {
      const root = createRoot();
      viewer.setup(root);
      await renderItems(viewer, [
        {
          id: 'file-a',
          type: 'file',
          file: { name: 'file-a.ts', contents: makeSearchScrollContents() },
        },
      ]);
      viewer.openSearch({ query: 'target' });
      viewer.navigateSearch('next');
      expect(getSearchState(viewer).current?.lineNumber).toBe(500);
      expect(getScrollAnimation()).toBeDefined();

      // The option applies live through setOptions.
      viewer.setOptions({ searchOptions: { scrollBehavior: 'instant' } });
      viewer.navigateSearch('previous');
      expect(getSearchState(viewer).current?.lineNumber).toBe(1);
      expect(getScrollAnimation()).toBeUndefined();
      viewer.render(true);
      expect(root.scrollTop).toBe(0);
      viewer.navigateSearch('next');
      expect(getScrollAnimation()).toBeUndefined();
      viewer.render(true);
      expect(root.scrollTop).toBeGreaterThan(0);

      // A reduced-motion preference overrides a smooth request.
      viewer.setOptions({ searchOptions: { scrollBehavior: 'smooth' } });
      window.matchMedia = (query: string): MediaQueryList => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent: () => true,
      });
      viewer.navigateSearch('previous');
      expect(getSearchState(viewer).current?.lineNumber).toBe(1);
      expect(getScrollAnimation()).toBeUndefined();
    } finally {
      window.matchMedia = matchMedia;
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test.each(['Escape', 'the close button'] as const)(
    'returns focus to the root when a focused panel closes with %s',
    async (how) => {
      const dom = installDom();
      const viewer = new CodeView();
      try {
        const root = createRoot();
        viewer.setup(root);
        await renderItems(viewer, [
          {
            id: 'read',
            type: 'file',
            file: { name: 'read.txt', contents: 'target' },
          },
        ]);
        dispatchPrimaryFind(root);
        await wait(0);
        const input = getSearchInput(root);
        expect(getSearchPanelRoot(root).activeElement).toBe(input);

        if (how === 'Escape') {
          input.dispatchEvent(
            new window.KeyboardEvent('keydown', {
              key: 'Escape',
              bubbles: true,
              cancelable: true,
              composed: true,
            })
          );
        } else {
          getSearchPanelRoot(root)
            .querySelector<HTMLButtonElement>('[aria-label="Close"]')!
            .click();
        }

        expect(root.querySelector('[data-search-panel]')).toBeNull();
        expect(document.activeElement).toBe(root);
      } finally {
        viewer.cleanUp();
        dom.cleanup();
      }
    }
  );

  test('returns focus to the scoped editor when a focused panel closes', async () => {
    const dom = installDom();
    const viewer = new CodeView({
      useTokenTransformer: true,
      createEditor: (type, options, key) => new Editor(type, options, key),
    });
    try {
      const root = createRoot();
      viewer.setup(root);
      await renderItems(viewer, [
        {
          id: 'a',
          type: 'file',
          edit: true,
          file: { name: 'a.txt', contents: 'target' },
        },
      ]);
      const content = getEditorContent(viewer, 'a');
      const contentRoot = content.getRootNode() as ShadowRoot;
      content.focus();
      viewer.getEditor('a')!.setSelections([
        {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 0 },
          direction: 'forward',
        },
      ]);
      dispatchPrimaryFind(content);
      await wait(0);
      expect(getSearchState(viewer).scope).toEqual({ itemId: 'a' });
      expect(getSearchPanelRoot(root).activeElement).toBe(getSearchInput(root));
      expect(contentRoot.activeElement).toBeNull();

      viewer.closeSearch();
      await waitFor(() => contentRoot.activeElement === content);

      expect(contentRoot.activeElement).toBe(content);
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });

  test('leaves focus alone when the closing panel did not have it', async () => {
    const dom = installDom();
    const viewer = new CodeView();
    try {
      const root = createRoot();
      viewer.setup(root);
      dispatchPrimaryFind(root);
      await wait(0);
      const outside = document.createElement('button');
      document.body.append(outside);
      outside.focus();

      viewer.closeSearch();

      expect(root.querySelector('[data-search-panel]')).toBeNull();
      expect(document.activeElement).toBe(outside);
    } finally {
      viewer.cleanUp();
      dom.cleanup();
    }
  });
});

test('the slot coordinator publishes the Find destination only on open and close', async () => {
  const dom = installDom();
  const viewer = new CodeView({
    renderCodeViewHeader: () => document.createElement('span'),
    onSearchStateChange(state) {
      if (state?.text === 'cancel during mount') {
        viewer.closeSearch();
        viewer.openSearch({ query: 'reopened' });
      }
    },
  });
  const slots: (SearchPanelSlot | undefined)[] = [];
  viewer.setSlotCoordinator({
    hasHeaderRenderers: false,
    hasGutterRenderer: false,
    hasAnnotationRenderer: false,
    hasSearchPanelRenderer: true,
    onSnapshotChange(snapshot) {
      slots.push(snapshot?.searchPanel);
      if (snapshot?.searchPanel != null)
        expect(snapshot.searchPanel.element.isConnected).toBe(true);
    },
  });
  try {
    viewer.setup(createRoot());
    await renderItems(viewer, [
      { id: 'a', type: 'file', file: { name: 'a.txt', contents: 'bar bar' } },
    ]);
    slots.length = 0;
    viewer.openSearch({ query: 'foo' });
    const slot = slots[0]!;
    expect(slot.search.getSnapshot().text).toBe('foo');
    slot.search.setState({ text: 'bar' });
    slot.search.navigate('next');
    viewer.openSearch({ mode: 'find' });
    viewer.render(true);
    expect(slot.search.getSnapshot().matchCount).toBe(2);
    expect(slots).toHaveLength(1);
    slot.search.close();
    expect(slots).toHaveLength(2);
    expect(slots[1]).toBeUndefined();
    expect(slot.element.isConnected).toBe(false);
    viewer.openSearch({ query: 'cancel during mount' });
    expect(slots).toHaveLength(3);
    expect(slots[2]!.search.getSnapshot().text).toBe('reopened');
    expect(slots[2]!.search).not.toBe(slot.search);
    expect(slots[2]!.element).not.toBe(slot.element);
  } finally {
    viewer.cleanUp();
    dom.cleanup();
  }
});
