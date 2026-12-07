import { describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';

import { flushDom, installDom } from './helpers/dom';
import { loadFileTree, loadFileTreeController } from './helpers/loadFileTree';

const FILES = [
  'README.md',
  'package.json',
  'src/index.ts',
  'src/components/Button.tsx',
  'src/components/Card.tsx',
  'src/utils/worker.ts',
  'src/utils/stream.ts',
  'test/index.test.ts',
] as const;

const SEARCH_NAV_FILES = [
  ...FILES,
  'src/utils/worker/index.ts',
  'src/utils/worker/deprecated/old-worker.ts',
] as const;

const LARGE_VISIBLE_FILES = Array.from(
  { length: 700 },
  (_unused, index) => `file-${String(index).padStart(4, '0')}.ts`
);

function pressKey(
  target: Element,
  dom: JSDOM,
  key: string,
  init: KeyboardEventInit = {}
): void {
  target.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key,
      ...init,
    })
  );
}

function setInputValue(
  input: HTMLInputElement,
  dom: JSDOM,
  value: string
): void {
  input.value = value;
  input.dispatchEvent(
    new dom.window.Event('input', {
      bubbles: true,
      cancelable: true,
    })
  );
}

function getVisiblePaths(
  controller: import('../src/model/FileTreeController').FileTreeController
): string[] {
  return controller
    .getVisibleRows(0, controller.getVisibleCount())
    .map((row) => row.path);
}

describe('file-tree search', () => {
  test('saved expansion survives temporary search toggles, restore and directory moves', async () => {
    const FileTreeController = await loadFileTreeController();
    const changes: [string, boolean][] = [];
    const tree = new FileTreeController({
      paths: ['docs/a.md', 'src/main.ts', 'tmp/'],
      onExpandedChange: (path, open) => changes.push([path, open]),
    });
    tree.openSearch();
    tree.toggleMountedDirectoryFromInput('docs/');
    tree.setSearch('main');
    tree.toggleMountedDirectoryFromInput('src/');
    expect(tree.getExpandedPaths()).toEqual(['docs/']);
    tree.setExpandedPaths(['tmp']);
    tree.move('tmp/', 'backup/');
    expect(tree.getExpandedPaths()).toEqual(['backup/']);
    tree.closeSearch();
    expect(tree.getExpandedPaths()).toEqual(['backup/']);
    expect(changes).toEqual([['docs/', true]]);
    tree.destroy();
  });

  test('resets and mutations during search include matches beyond the initial window', async () => {
    const FileTreeController = await loadFileTreeController();
    const tree = new FileTreeController({ paths: ['old.ts'] });
    tree.setSearch('0699');
    tree.resetPaths(LARGE_VISIBLE_FILES);
    expect(getVisiblePaths(tree)).toEqual(['file-0699.ts']);
    expect(tree.getFocusedPath()).toBe('file-0699.ts');
    tree.add('z-0699.ts');
    expect(getVisiblePaths(tree)).toEqual(['file-0699.ts', 'z-0699.ts']);
    expect(tree.getFocusedPath()).toBe('file-0699.ts');
    tree.destroy();
  });

  test('reset refreshes matches and restores the new expansion on close', async () => {
    const FileTreeController = await loadFileTreeController();
    const { prepareFileTreeInput } = await import('../src/index');
    const tree = new FileTreeController({
      paths: ['docs/b.md'],
      fileTreeSearchMode: 'hide-non-matches',
      initialExpansion: 'closed',
    });
    tree.setSearch('md');
    tree.resetPaths(['docs/a.md', 'docs/b.md', 'src/app.ts']);
    expect(getVisiblePaths(tree)).toEqual(['docs/', 'docs/a.md', 'docs/b.md']);
    expect(tree.getFocusedPath()).toBe('docs/b.md');

    tree.resetPaths({
      preparedInput: prepareFileTreeInput(['next/c.md', 'src/app.ts']),
      initialExpandedPaths: ['src/'],
    });
    expect(getVisiblePaths(tree)).toEqual(['next/', 'next/c.md']);
    expect(tree.getFocusedPath()).toBe('next/c.md');
    tree.closeSearch();
    expect(getVisiblePaths(tree)).toEqual(['next/', 'src/', 'src/app.ts']);

    tree.setSearch('md');
    tree.resetPaths(['src/app.ts']);
    expect(tree.getSearchMatchingPaths()).toEqual([]);
    tree.destroy();
  });

  test('reset during an empty search keeps explicit and shared parent directories', async () => {
    const FileTreeController = await loadFileTreeController();
    const tree = new FileTreeController({
      paths: ['README.md'],
      initialExpansion: 'closed',
      flattenEmptyDirectories: false,
    });
    tree.openSearch();
    tree.resetPaths(
      [
        '/src/pkg/a.ts',
        '/src/pkg/b.ts',
        '/src/empty/',
        '/src/other/test.ts',
        'README.md',
      ],
      { initialExpandedPaths: ['/src/pkg/'] }
    );
    tree.setSearch('/');
    const directories = tree
      .getSearchMatchingPaths()
      .filter((path) => path.endsWith('/'));
    expect(directories).toEqual([
      '/src/empty/',
      '/',
      '/src/',
      '/src/other/',
      '/src/pkg/',
    ]);

    tree.closeSearch();
    const visible = getVisiblePaths(tree);
    expect(visible).toContain('/src/pkg/b.ts');
    expect(visible).not.toContain('/src/other/test.ts');
    tree.destroy();
  });

  test('expand-matches preserves existing expansion and keeps non-matches visible', async () => {
    const FileTreeController = await loadFileTreeController();

    const controller = new FileTreeController({
      fileTreeSearchMode: 'expand-matches',
      flattenEmptyDirectories: false,
      initialExpandedPaths: ['src/components/'],
      initialExpansion: 'closed',
      paths: FILES,
    });

    controller.setSearch('worker');
    const visiblePaths = getVisiblePaths(controller);

    expect(visiblePaths).toContain('README.md');
    expect(visiblePaths).toContain('package.json');
    expect(visiblePaths).toContain('src/utils/worker.ts');
    expect(visiblePaths).toContain('src/components/Button.tsx');

    controller.destroy();
  });

  test('collapse-non-matches expands only ancestors of matches', async () => {
    const FileTreeController = await loadFileTreeController();

    const controller = new FileTreeController({
      fileTreeSearchMode: 'collapse-non-matches',
      flattenEmptyDirectories: false,
      initialExpandedPaths: ['src/components/'],
      initialExpansion: 'closed',
      paths: FILES,
    });

    controller.setSearch('worker');
    const visiblePaths = getVisiblePaths(controller);

    expect(visiblePaths).toContain('src/');
    expect(visiblePaths).toContain('src/utils/');
    expect(visiblePaths).toContain('src/utils/worker.ts');
    expect(visiblePaths).not.toContain('src/components/Button.tsx');

    controller.destroy();
  });

  test('hide-non-matches filters visible rows to matches plus ancestors', async () => {
    const FileTreeController = await loadFileTreeController();

    const controller = new FileTreeController({
      fileTreeSearchMode: 'hide-non-matches',
      flattenEmptyDirectories: false,
      initialExpansion: 'open',
      paths: FILES,
    });

    controller.setSearch('worker');
    const visiblePaths = getVisiblePaths(controller);

    expect(visiblePaths).toContain('src/');
    expect(visiblePaths).toContain('src/utils/');
    expect(visiblePaths).toContain('src/utils/worker.ts');
    expect(visiblePaths).not.toContain('README.md');
    expect(visiblePaths).not.toContain('src/components/Button.tsx');

    controller.destroy();
  });

  test('built-in matcher uses case-insensitive full-path substring matching', async () => {
    const FileTreeController = await loadFileTreeController();

    const controller = new FileTreeController({
      fileTreeSearchMode: 'hide-non-matches',
      flattenEmptyDirectories: false,
      initialExpansion: 'open',
      paths: FILES,
    });

    controller.setSearch('SRC');
    const matchingPaths = controller.getSearchMatchingPaths();

    expect(matchingPaths).toEqual(
      expect.arrayContaining([
        'src/',
        'src/components/',
        'src/components/Button.tsx',
        'src/components/Card.tsx',
        'src/index.ts',
        'src/utils/',
        'src/utils/stream.ts',
        'src/utils/worker.ts',
      ])
    );
    expect(matchingPaths).not.toContain('README.md');
    expect(matchingPaths).not.toContain('test/index.test.ts');

    controller.destroy();
  });

  test('built-in matcher no longer treats subsequences as matches', async () => {
    const FileTreeController = await loadFileTreeController();

    const controller = new FileTreeController({
      fileTreeSearchMode: 'hide-non-matches',
      flattenEmptyDirectories: false,
      initialExpansion: 'open',
      paths: FILES,
    });

    controller.setSearch('srwk');

    expect(controller.getSearchMatchingPaths()).toEqual([]);

    controller.destroy();
  });

  test('focusNearestPath returns the correct visible path during filtered search', async () => {
    const FileTreeController = await loadFileTreeController();

    const controller = new FileTreeController({
      fileTreeSearchMode: 'hide-non-matches',
      flattenEmptyDirectories: false,
      initialExpansion: 'open',
      paths: FILES,
    });

    controller.setSearch('worker');

    expect(controller.resolveNearestVisiblePath('src/utils/worker.ts')).toBe(
      'src/utils/worker.ts'
    );
    expect(controller.focusNearestPath('src/utils/worker.ts')).toBe(
      'src/utils/worker.ts'
    );

    controller.destroy();
  });

  test('filtered visible rows fetch only the contiguous runs they need', async () => {
    const { PathStore } = await import('@pierre/path-store');
    const FileTreeController = await loadFileTreeController();

    const originalGetVisibleSlice = PathStore.prototype.getVisibleSlice;
    const requestedRanges: Array<[number, number]> = [];
    PathStore.prototype.getVisibleSlice = function getVisibleSlice(start, end) {
      requestedRanges.push([start, end]);
      return originalGetVisibleSlice.call(this, start, end);
    };

    try {
      const controller = new FileTreeController({
        fileTreeSearchMode: 'hide-non-matches',
        flattenEmptyDirectories: false,
        initialExpansion: 'open',
        paths: [
          'a/worker-a.ts',
          ...Array.from({ length: 24 }, (_unused, index) => {
            return `b/fill-${String(index)}.ts`;
          }),
          'm/worker-m.ts',
          ...Array.from({ length: 24 }, (_unused, index) => {
            return `n/fill-${String(index)}.ts`;
          }),
          'z/worker-z.ts',
        ],
      });

      controller.setSearch('worker');
      requestedRanges.length = 0;

      const visiblePaths = controller
        .getVisibleRows(0, 5)
        .map((row) => row.path);

      expect(visiblePaths).toEqual([
        'a/',
        'a/worker-a.ts',
        'm/',
        'm/worker-m.ts',
        'z/',
        'z/worker-z.ts',
      ]);
      expect(requestedRanges).toHaveLength(3);
      expect(requestedRanges.every(([start, end]) => end - start <= 1)).toBe(
        true
      );
      expect(requestedRanges[0]?.[0]).toBeLessThan(
        requestedRanges[1]?.[0] ?? 0
      );
      expect(requestedRanges[1]?.[0]).toBeLessThan(
        requestedRanges[2]?.[0] ?? 0
      );

      controller.destroy();
    } finally {
      PathStore.prototype.getVisibleSlice = originalGetVisibleSlice;
    }
  });

  test('closed-search visible count stays tied to the full store count before full projection expansion', async () => {
    const FileTreeController = await loadFileTreeController();

    const controller = new FileTreeController({
      flattenEmptyDirectories: false,
      initialExpansion: 'open',
      paths: LARGE_VISIBLE_FILES,
    });

    expect(controller.getVisibleCount()).toBe(LARGE_VISIBLE_FILES.length);
    expect(controller.getVisibleRows(520, 520)[0]?.path).toBe(
      LARGE_VISIBLE_FILES[520]
    );

    controller.destroy();
  });

  test('focusNextItem can cross the initial partial projection boundary', async () => {
    const FileTreeController = await loadFileTreeController();

    const controller = new FileTreeController({
      flattenEmptyDirectories: false,
      initialExpansion: 'open',
      paths: LARGE_VISIBLE_FILES,
    });

    for (let index = 0; index < 520; index += 1) {
      controller.focusNextItem();
    }

    expect(controller.getFocusedPath()).toBe(LARGE_VISIBLE_FILES[520]);

    controller.destroy();
  });

  test('onSearchChange fires for typed input, key-open seeding, and close but not initialSearchQuery', async () => {
    const FileTreeController = await loadFileTreeController();
    const calls: Array<string | null> = [];

    const controller = new FileTreeController({
      fileTreeSearchMode: 'hide-non-matches',
      flattenEmptyDirectories: false,
      initialExpansion: 'open',
      initialSearchQuery: 'worker',
      onSearchChange: (value) => {
        calls.push(value);
      },
      paths: FILES,
    });

    expect(calls).toEqual([]);

    controller.openSearch('R');
    controller.setSearch('read');
    controller.closeSearch();

    expect(calls).toEqual(['r', 'read', null]);

    controller.destroy();
  });

  test('search false hides the built-in input while programmatic search still works', async () => {
    const { cleanup, dom } = installDom();
    try {
      const FileTree = await loadFileTree();
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);

      const fileTree = new FileTree({
        fileTreeSearchMode: 'hide-non-matches',
        flattenEmptyDirectories: false,
        initialExpansion: 'open',
        paths: FILES,
        search: false,
        initialVisibleRowCount: 180 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      expect(
        shadowRoot?.querySelector('[data-file-tree-search-input]')
      ).toBeNull();

      fileTree.openSearch('worker');
      await flushDom();

      expect(
        shadowRoot?.querySelector('[data-item-path="src/utils/worker.ts"]')
      ).not.toBeNull();
      expect(
        shadowRoot?.querySelector('[data-item-path="README.md"]')
      ).toBeNull();

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('search false keeps the printable-key open hotkey disabled', async () => {
    const { cleanup, dom } = installDom();
    try {
      const FileTree = await loadFileTree();
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);

      const fileTree = new FileTree({
        fileTreeSearchMode: 'hide-non-matches',
        flattenEmptyDirectories: false,
        initialExpansion: 'open',
        paths: SEARCH_NAV_FILES,
        search: false,
        initialVisibleRowCount: 220 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const firstButton = shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-type="item"]'
      );
      expect(firstButton).not.toBeNull();

      firstButton?.focus();
      pressKey(firstButton as HTMLButtonElement, dom, 'w');
      await flushDom();

      expect(fileTree.isSearchOpen()).toBe(false);
      expect(fileTree.getSearchValue()).toBe('');
      expect(
        shadowRoot?.querySelector('[data-file-tree-search-input]')
      ).toBeNull();
      expect(
        shadowRoot?.querySelector('[data-item-path="README.md"]')
      ).not.toBeNull();

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('search keeps input focus while ArrowDown updates the focused match', async () => {
    const { cleanup, dom } = installDom();
    try {
      const FileTree = await loadFileTree();
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);

      const fileTree = new FileTree({
        fileTreeSearchMode: 'hide-non-matches',
        flattenEmptyDirectories: false,
        id: 'pst-search-focus-test',
        initialExpansion: 'open',
        paths: SEARCH_NAV_FILES,
        search: true,
        initialVisibleRowCount: 220 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const firstButton = shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-type="item"]'
      );
      expect(firstButton).not.toBeNull();

      firstButton?.focus();
      pressKey(firstButton as HTMLButtonElement, dom, 'w');
      await flushDom();

      const searchInput = shadowRoot?.querySelector<HTMLInputElement>(
        'input[data-file-tree-search-input]'
      );
      expect(searchInput).not.toBeNull();
      expect(searchInput?.value).toBe('w');
      expect(shadowRoot?.activeElement).toBe(searchInput);

      const initialFocusedRow = shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-item-focused="true"]'
      );
      const initialActiveDescendant =
        searchInput?.getAttribute('aria-activedescendant') ?? null;
      expect(initialActiveDescendant).not.toBeNull();
      expect(initialFocusedRow?.id).toBe(initialActiveDescendant ?? undefined);

      pressKey(searchInput as HTMLInputElement, dom, 'ArrowDown', {
        code: 'ArrowDown',
      });
      await flushDom();

      const nextFocusedRow = shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-item-focused="true"]'
      );
      const nextActiveDescendant =
        searchInput?.getAttribute('aria-activedescendant') ?? null;

      expect(shadowRoot?.activeElement).toBe(searchInput);
      expect(nextActiveDescendant).not.toBeNull();
      expect(nextFocusedRow?.id).toBe(nextActiveDescendant ?? undefined);
      expect(nextActiveDescendant).not.toBe(initialActiveDescendant);

      pressKey(searchInput as HTMLInputElement, dom, 'ArrowUp', {
        code: 'ArrowUp',
      });
      await flushDom();

      const previousFocusedRow = shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-item-focused="true"]'
      );
      const previousActiveDescendant =
        searchInput?.getAttribute('aria-activedescendant') ?? null;
      expect(shadowRoot?.activeElement).toBe(searchInput);
      expect(previousFocusedRow?.id).toBe(initialActiveDescendant ?? undefined);
      expect(previousActiveDescendant).toBe(initialActiveDescendant);

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('Enter selects the focused search match and keeps search open', async () => {
    const { cleanup, dom } = installDom();
    try {
      const FileTree = await loadFileTree();
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);

      const fileTree = new FileTree({
        fileTreeSearchMode: 'hide-non-matches',
        flattenEmptyDirectories: false,
        id: 'pst-search-submit-test',
        initialExpansion: 'open',
        paths: SEARCH_NAV_FILES,
        search: true,
        initialVisibleRowCount: 220 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const firstButton = shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-type="item"]'
      );
      const searchInput = shadowRoot?.querySelector<HTMLInputElement>(
        'input[data-file-tree-search-input]'
      );
      expect(firstButton).not.toBeNull();
      expect(searchInput).not.toBeNull();

      firstButton?.focus();
      pressKey(firstButton as HTMLButtonElement, dom, 'w');
      await flushDom();

      setInputValue(searchInput as HTMLInputElement, dom, 'worker');
      await flushDom();

      const focusedMatch = shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-item-focused="true"]'
      );
      const focusedPathBeforeSubmit =
        focusedMatch?.getAttribute('data-item-path') ?? null;
      expect(focusedPathBeforeSubmit).not.toBeNull();

      pressKey(searchInput as HTMLInputElement, dom, 'Enter', {
        code: 'Enter',
      });
      await flushDom();

      expect(fileTree.isSearchOpen()).toBe(true);
      expect(fileTree.getSearchValue()).toBe('worker');
      expect(fileTree.getSelectedPaths()).toEqual(
        focusedPathBeforeSubmit == null ? [] : [focusedPathBeforeSubmit]
      );
      const selectedRow = shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-item-selected="true"]'
      );
      expect(selectedRow?.getAttribute('data-item-path')).toBe(
        focusedPathBeforeSubmit
      );
      // Search stays open. Focus stays in the search input. Focus does not move
      // to the selected tree row.
      expect(shadowRoot?.activeElement).toBe(searchInput);

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('Enter after ArrowDown selects the navigated match and keeps search open', async () => {
    const { cleanup, dom } = installDom();
    try {
      const FileTree = await loadFileTree();
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);

      const manyWorkerFiles = [
        'README.md',
        ...Array.from({ length: 24 }, (_unused, index) => {
          return `src/utils/worker/match-${String(index)}.ts`;
        }),
      ];

      const fileTree = new FileTree({
        fileTreeSearchMode: 'hide-non-matches',
        flattenEmptyDirectories: false,
        id: 'pst-search-enter-race-test',
        initialExpansion: 'open',
        overscan: 0,
        paths: manyWorkerFiles,
        search: true,
        initialVisibleRowCount: 44 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const firstButton = shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-type="item"]'
      );
      const searchInput = shadowRoot?.querySelector<HTMLInputElement>(
        'input[data-file-tree-search-input]'
      );
      expect(firstButton).not.toBeNull();
      expect(searchInput).not.toBeNull();

      firstButton?.focus();
      pressKey(firstButton as HTMLButtonElement, dom, 'w');
      await flushDom();

      setInputValue(searchInput as HTMLInputElement, dom, 'worker');
      await flushDom();

      pressKey(searchInput as HTMLInputElement, dom, 'ArrowDown', {
        code: 'ArrowDown',
      });
      pressKey(searchInput as HTMLInputElement, dom, 'Enter', {
        code: 'Enter',
      });
      await flushDom();
      await flushDom();

      const selectedRow = shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-item-selected="true"]'
      );
      expect(fileTree.isSearchOpen()).toBe(true);
      expect(selectedRow).not.toBeNull();
      expect(selectedRow?.getAttribute('data-item-path')).toBe(
        'src/utils/worker/match-1.ts'
      );
      // Search stays open. Focus stays in the search input. Focus does not move
      // to the selected tree row.
      expect(shadowRoot?.activeElement).toBe(searchInput);

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('keep preserves an edited search on blur and allows explicit dismissal', async () => {
    const { cleanup, dom } = installDom();
    try {
      const FileTree = await loadFileTree();
      const mount = dom.window.document.createElement('div');
      const outside = dom.window.document.createElement('button');
      dom.window.document.body.append(mount, outside);
      const tree = new FileTree({
        paths: FILES,
        search: true,
        searchBlurBehavior: 'keep',
        fileTreeSearchMode: 'hide-non-matches',
      });
      tree.render({ containerWrapper: mount });
      tree.openSearch();
      await flushDom();
      const input = tree
        .getFileTreeContainer()
        ?.shadowRoot?.querySelector<HTMLInputElement>(
          '[data-file-tree-search-input]'
        );
      if (input == null) throw new Error('Missing search input');
      input.focus();
      setInputValue(input, dom, 'worker');
      outside.focus();
      await flushDom();
      expect(dom.window.document.activeElement).toBe(outside);
      expect(tree.isSearchOpen()).toBe(true);
      expect(tree.getSearchValue()).toBe('worker');
      input.focus();
      pressKey(input, dom, 'Escape');
      expect(tree.isSearchOpen()).toBe(false);
      tree.setSearch('worker');
      tree.closeSearch();
      expect(tree.isSearchOpen()).toBe(false);
      tree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('searchBlurBehavior retain keeps the initial query when the input blurs pre-interaction', async () => {
    const { cleanup, dom } = installDom();
    try {
      const FileTree = await loadFileTree();
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);

      const fileTree = new FileTree({
        fileTreeSearchMode: 'hide-non-matches',
        flattenEmptyDirectories: false,
        id: 'pst-search-retain-test',
        initialExpansion: 'open',
        initialSearchQuery: 'worker',
        paths: FILES,
        search: true,
        searchBlurBehavior: 'retain',
        initialVisibleRowCount: 220 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const searchInput = shadowRoot?.querySelector<HTMLInputElement>(
        'input[data-file-tree-search-input]'
      );
      expect(searchInput).not.toBeNull();
      expect(searchInput?.value).toBe('worker');
      expect(fileTree.isSearchOpen()).toBe(true);

      // Simulate a blur that happens before any user interaction (e.g. the
      // sibling tree mount cascade stealing focus). The query must survive.
      searchInput?.dispatchEvent(
        new dom.window.FocusEvent('blur', { bubbles: true })
      );
      await flushDom();

      expect(fileTree.isSearchOpen()).toBe(true);
      expect(fileTree.getSearchValue()).toBe('worker');

      // Once the user interacts (focus), a subsequent blur should close the
      // search the same way the default behavior does.
      searchInput?.dispatchEvent(
        new dom.window.FocusEvent('focus', { bubbles: true })
      );
      await flushDom();
      searchInput?.dispatchEvent(
        new dom.window.FocusEvent('blur', { bubbles: true })
      );
      await flushDom();

      expect(fileTree.isSearchOpen()).toBe(false);

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('searchFakeFocus renders a synthetic focus attribute that dismisses on interaction', async () => {
    const { cleanup, dom } = installDom();
    try {
      const FileTree = await loadFileTree();
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);

      const fileTree = new FileTree({
        fileTreeSearchMode: 'hide-non-matches',
        flattenEmptyDirectories: false,
        id: 'pst-search-fake-focus-test',
        initialExpansion: 'open',
        initialSearchQuery: 'worker',
        paths: FILES,
        search: true,
        searchBlurBehavior: 'retain',
        searchFakeFocus: true,
        initialVisibleRowCount: 220 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const searchInput = shadowRoot?.querySelector<HTMLInputElement>(
        'input[data-file-tree-search-input]'
      );
      expect(searchInput).not.toBeNull();
      expect(
        searchInput?.getAttribute('data-file-tree-search-input-fake-focus')
      ).toBe('true');

      // Pointer-down on the input dismisses the synthetic ring. JSDOM doesn't
      // ship a PointerEvent constructor, so dispatch a generic bubbling event
      // with the right type — Preact's synthetic handler binds by event name.
      searchInput?.dispatchEvent(
        new dom.window.Event('pointerdown', { bubbles: true })
      );
      await flushDom();

      expect(
        searchInput?.getAttribute('data-file-tree-search-input-fake-focus')
      ).toBeNull();

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });
});
