import { describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';

import {
  applyFileTreeGitStatusPatch,
  resolveFileTreeGitStatusState,
} from '../src/model/gitStatus';
import type { FileTreeRowDecoration } from '../src/model/publicTypes';
import { preparePresortedFileTreeInput } from '../src/preparedInput';
import type { GitStatusEntry } from '../src/publicTypes';
import { serializeFileTreeSsrPayload } from '../src/ssr';
import { wasmEngine } from '../src/wasm';
import { flushDom, installDom } from './helpers/dom';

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

function getItemButton(
  shadowRoot: ShadowRoot | null | undefined,
  dom: JSDOM,
  path: string
): HTMLButtonElement {
  const button = shadowRoot?.querySelector(`[data-item-path="${path}"]`);
  if (!(button instanceof dom.window.HTMLButtonElement)) {
    throw new Error(`missing button for ${path}`);
  }

  return button;
}

function getDecorationLabel(button: HTMLButtonElement): string | null {
  return (
    button
      .querySelector('[data-item-section="decoration"]')
      ?.textContent?.trim() ?? null
  );
}

function getGitDot(button: HTMLButtonElement): Element | null {
  return button.querySelector(
    '[data-item-section="git"] [data-icon-name="file-tree-icon-dot"]'
  );
}

function getGitLabel(button: HTMLButtonElement): string | null {
  return (
    button
      .querySelector('[data-item-section="git"] > span')
      ?.textContent?.trim() ?? null
  );
}

describe('file-tree git status', () => {
  test('later directory statuses clear stale ignored inheritance', () => {
    const state = resolveFileTreeGitStatusState([
      { path: 'src/', status: 'ignored' },
      { path: 'src/', status: 'modified' },
    ]);

    expect(state).not.toBeNull();
    expect(state?.statusByPath.get('src/')).toBe('modified');
    expect(state?.ignoredDirectoryPaths.has('src/')).toBe(false);
  });

  test('counts siblings under their own parents across replacements and patches', () => {
    const entries: GitStatusEntry[] = [
      { path: 'lib/a/one', status: 'added' },
      { path: '/lib//a/two', status: 'modified' },
      { path: 'lib/b/three', status: 'added' },
      { path: 'lib/b/four/', status: 'modified' },
      { path: 'lib/b/four/five', status: 'added' },
      { path: 'root', status: 'modified' },
      { path: 'lib/a/two', status: 'ignored' },
      { path: '', status: 'added' },
      { path: '///', status: 'added' },
    ];
    const state = resolveFileTreeGitStatusState(entries);
    expect(resolveFileTreeGitStatusState(entries, state)).toBe(state);
    expect(state?.statusByPath.size).toBe(6);
    expect(state?.changeCountByDirectoryPath).toEqual(
      new Map([
        ['lib/', 4],
        ['lib/a/', 1],
        ['lib/b/', 3],
        ['lib/b/four/', 1],
      ])
    );

    const patched = applyFileTreeGitStatusPatch(state, {
      remove: ['lib/b/three', '/lib/b//four//', 'lib/a/one'],
      set: [
        { path: 'lib/a/two', status: 'modified' },
        { path: 'lib/b/four/five', status: 'ignored' },
      ],
    });
    expect(patched?.changeCountByDirectoryPath).toEqual(
      new Map([
        ['lib/', 1],
        ['lib/a/', 1],
      ])
    );
    expect(patched?.directoriesWithChanges).toEqual(
      new Set(['lib/', 'lib/a/'])
    );
  });

  test('incremental patches update only changed status entries', () => {
    const initialState = resolveFileTreeGitStatusState([
      { path: 'src/index.ts', status: 'modified' },
      { path: 'src/components/Button.tsx', status: 'added' },
    ]);
    if (initialState == null) {
      throw new Error('expected initial git status state');
    }

    const noOpState = applyFileTreeGitStatusPatch(initialState, {
      set: [{ path: 'src/index.ts', status: 'modified' }],
    });
    expect(noOpState).toBe(initialState);

    const oneRemovedState = applyFileTreeGitStatusPatch(initialState, {
      remove: ['src/index.ts'],
    });
    if (oneRemovedState == null) {
      throw new Error('expected remaining git status state');
    }

    expect(oneRemovedState.statusByPath.has('src/index.ts')).toBe(false);
    expect(oneRemovedState.statusByPath.get('src/components/Button.tsx')).toBe(
      'added'
    );
    expect(oneRemovedState.directoriesWithChanges.has('src/')).toBe(true);
    expect(oneRemovedState.directoriesWithChanges.has('src/components/')).toBe(
      true
    );

    const emptyState = applyFileTreeGitStatusPatch(oneRemovedState, {
      remove: ['src/components/Button.tsx'],
    });
    expect(emptyState).toBeNull();
  });

  test('only non-ignored descendants count toward folder markers', () => {
    let state = resolveFileTreeGitStatusState([
      { path: 'src/a', status: 'ignored' },
      { path: 'src/b', status: 'ignored' },
    ]);
    expect(state?.directoriesWithChanges.has('src/')).toBe(false);
    state = applyFileTreeGitStatusPatch(state, {
      set: [{ path: 'src/a', status: 'modified' }],
    });
    expect(state?.directoriesWithChanges.has('src/')).toBe(true);
    state = applyFileTreeGitStatusPatch(state, { remove: ['src/b'] });
    expect(state?.directoriesWithChanges.has('src/')).toBe(true);
    state = applyFileTreeGitStatusPatch(state, {
      set: [{ path: 'src/a', status: 'ignored' }],
    });
    expect(state?.directoriesWithChanges.has('src/')).toBe(false);
  });

  test.each(['js', 'wasm'])(
    '%s folder listings and moves leave Git status keyed by the supplied paths',
    async (engine) => {
      const { cleanup, dom } = installDom();
      const { FileTree } = await import('../src/render/FileTree');
      const tree = new FileTree({
        engine: engine === 'wasm' ? wasmEngine : undefined,
        preparedInput: preparePresortedFileTreeInput(['src/']),
        unloadedDirectories: ['src/'],
        flattenEmptyDirectories: false,
      });
      try {
        const containerWrapper = dom.window.document.createElement('div');
        dom.window.document.body.appendChild(containerWrapper);
        tree.render({ containerWrapper });
        expect(tree.getFileTreeContainer()?.dataset.fileTreeEngine).toBe(
          engine
        );
        const item = (path: string) =>
          getItemButton(tree.getFileTreeContainer()?.shadowRoot, dom, path);
        const status = (path: string) =>
          item(path).getAttribute('data-item-git-status');
        tree.setGitStatus([{ path: 'src/a', status: 'modified' }]);
        await flushDom();
        expect(tree.getItem('src/a')).toBeNull();
        expect(getGitDot(item('src/'))).not.toBeNull();
        tree.setExpandedPaths(['src/']);
        tree.replaceChildren('src/', { paths: ['src/a'] });
        tree.replaceChildren(null, { paths: ['src/', 'README.md'] });
        await flushDom();
        expect(status('src/a')).toBe('modified');
        tree.move('src/a', 'src/b');
        tree.replaceChildren('src/', { paths: ['src/a', 'src/b'] });
        await flushDom();
        expect(status('src/a')).toBe('modified');
        expect(status('src/b')).toBeNull();
        tree.replaceChildren('src/', { paths: ['src/b'] });
        tree.setExpandedPaths([]);
        await flushDom();
        expect(getGitDot(item('src/'))).not.toBeNull();
        tree.applyGitStatusPatch({ remove: ['src/a'] });
        await flushDom();
        expect(getGitDot(item('src/'))).toBeNull();
      } finally {
        tree.cleanUp();
        cleanup();
      }
    }
  );

  test('flattened rows inherit ignored intermediate folders and refresh on replacement', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const tree = new FileTree({
        paths: ['src/gen/types/a', 'src/gen/types/b'],
        initialExpansion: 'open',
        flattenEmptyDirectories: true,
        gitStatus: [
          { path: 'src/gen/', status: 'ignored' },
          { path: 'src/gen/types/b', status: 'modified' },
        ],
      });
      tree.render({ containerWrapper: mount });
      await flushDom();
      const item = (path: string) =>
        getItemButton(tree.getFileTreeContainer()?.shadowRoot, dom, path);
      const status = (path: string) =>
        item(path).getAttribute('data-item-git-status');
      const folder = () => item('src/gen/types/');
      expect(status('src/gen/types/')).toBe('ignored');
      expect(status('src/gen/types/a')).toBe('ignored');
      expect(status('src/gen/types/b')).toBe('modified');

      folder().click();
      await flushDom();
      expect(folder().getAttribute('aria-expanded')).toBe('false');
      expect(status('src/gen/types/')).toBe('ignored');
      expect(getGitDot(folder())).not.toBeNull();

      tree.setGitStatus([
        { path: 'src/gen/', status: 'ignored' },
        { path: 'src/gen/types/b', status: 'ignored' },
      ]);
      await flushDom();
      expect(status('src/gen/types/')).toBe('ignored');
      expect(getGitDot(folder())).toBeNull();

      folder().click();
      tree.setGitStatus([{ path: 'other/', status: 'ignored' }]);
      await flushDom();
      expect(status('src/gen/types/')).toBeNull();
      expect(status('src/gen/types/a')).toBeNull();
      tree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('incremental patches update ignored directory status inheritance', () => {
    const initialState = resolveFileTreeGitStatusState([
      { path: 'src/', status: 'ignored' },
    ]);
    if (initialState == null) {
      throw new Error('expected initial git status state');
    }

    expect(initialState.ignoredDirectoryPaths.has('src/')).toBe(true);

    const modifiedState = applyFileTreeGitStatusPatch(initialState, {
      set: [{ path: 'src/', status: 'modified' }],
    });
    if (modifiedState == null) {
      throw new Error('expected modified git status state');
    }

    expect(modifiedState.statusByPath.get('src/')).toBe('modified');
    expect(modifiedState.ignoredDirectoryPaths.has('src/')).toBe(false);
    expect(modifiedState.directoriesWithChanges.has('src/')).toBe(false);

    const emptyState = applyFileTreeGitStatusPatch(modifiedState, {
      remove: ['src/'],
    });
    expect(emptyState).toBeNull();
  });

  test('renders markers for all supported file git statuses and folder change attrs', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const fileTree = new FileTree({
        flattenEmptyDirectories: false,
        gitStatus: [
          { path: 'README.md', status: 'untracked' },
          { path: 'package.json', status: 'renamed' },
          { path: 'src/index.ts', status: 'modified' },
          { path: 'src/components/Button.tsx', status: 'added' },
          { path: 'src/components/Card.tsx', status: 'ignored' },
          { path: 'test/index.test.ts', status: 'deleted' },
        ],
        initialExpansion: 'open',
        paths: FILES,
        initialVisibleRowCount: 180 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const readmeButton = getItemButton(shadowRoot, dom, 'README.md');
      const packageButton = getItemButton(shadowRoot, dom, 'package.json');
      const indexButton = getItemButton(shadowRoot, dom, 'src/index.ts');
      const addedButton = getItemButton(
        shadowRoot,
        dom,
        'src/components/Button.tsx'
      );
      const ignoredButton = getItemButton(
        shadowRoot,
        dom,
        'src/components/Card.tsx'
      );
      const deletedButton = getItemButton(
        shadowRoot,
        dom,
        'test/index.test.ts'
      );
      const srcFolder = getItemButton(shadowRoot, dom, 'src/');

      expect(readmeButton.getAttribute('data-item-git-status')).toBe(
        'untracked'
      );
      expect(getGitLabel(readmeButton)).toBe('U');
      expect(packageButton.getAttribute('data-item-git-status')).toBe(
        'renamed'
      );
      expect(getGitLabel(packageButton)).toBe('R');
      expect(indexButton.getAttribute('data-item-git-status')).toBe('modified');
      expect(getGitLabel(indexButton)).toBe('M');
      expect(addedButton.getAttribute('data-item-git-status')).toBe('added');
      expect(getGitLabel(addedButton)).toBe('A');
      expect(ignoredButton.getAttribute('data-item-git-status')).toBe(
        'ignored'
      );
      expect(getGitLabel(ignoredButton)).toBeNull();
      expect(deletedButton.getAttribute('data-item-git-status')).toBe(
        'deleted'
      );
      expect(getGitLabel(deletedButton)).toBe('D');

      expect(srcFolder.getAttribute('data-item-contains-git-change')).toBe(
        'true'
      );
      expect(srcFolder.hasAttribute('data-item-git-status')).toBe(false);
      expect(
        srcFolder.querySelector(
          '[data-item-section="git"] [data-icon-name="file-tree-icon-dot"]'
        )
      ).not.toBeNull();

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('renders explicit ignored directory statuses without a descendant dot', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const fileTree = new FileTree({
        flattenEmptyDirectories: false,
        gitStatus: [{ path: 'src/', status: 'ignored' }],
        initialExpansion: 'open',
        paths: FILES,
        initialVisibleRowCount: 180 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const srcFolder = getItemButton(shadowRoot, dom, 'src/');
      expect(srcFolder.getAttribute('data-item-git-status')).toBe('ignored');
      expect(
        srcFolder.getAttribute('data-item-contains-git-change')
      ).toBeNull();
      expect(getGitLabel(srcFolder)).toBeNull();
      expect(
        srcFolder.querySelector(
          '[data-item-section="git"] [data-icon-name="file-tree-icon-dot"]'
        )
      ).toBeNull();

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('ignored directories tint descendants unless a child has its own status', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const fileTree = new FileTree({
        flattenEmptyDirectories: false,
        gitStatus: [
          { path: 'src/', status: 'ignored' },
          { path: 'src/index.ts', status: 'modified' },
        ],
        initialExpansion: 'open',
        paths: FILES,
        initialVisibleRowCount: 180 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const srcFolder = getItemButton(shadowRoot, dom, 'src/');
      const cardButton = getItemButton(
        shadowRoot,
        dom,
        'src/components/Card.tsx'
      );
      const workerButton = getItemButton(
        shadowRoot,
        dom,
        'src/utils/worker.ts'
      );
      const indexButton = getItemButton(shadowRoot, dom, 'src/index.ts');

      expect(srcFolder.getAttribute('data-item-git-status')).toBe('ignored');
      expect(getGitDot(srcFolder)).not.toBeNull();
      expect(cardButton.getAttribute('data-item-git-status')).toBe('ignored');
      expect(getGitLabel(cardButton)).toBeNull();
      expect(workerButton.getAttribute('aria-label')).toBe(
        'worker.ts, Git status: ignored'
      );
      expect(workerButton.getAttribute('data-item-git-status')).toBe('ignored');
      expect(getGitLabel(workerButton)).toBeNull();
      expect(indexButton.getAttribute('data-item-git-status')).toBe('modified');
      expect(getGitLabel(indexButton)).toBe('M');

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('unknown leaf paths still mark known ancestor folders as changed', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const fileTree = new FileTree({
        flattenEmptyDirectories: false,
        gitStatus: [{ path: 'src/new-file.ts', status: 'added' }],
        initialExpansion: 'open',
        paths: FILES,
        initialVisibleRowCount: 180 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const srcFolder = getItemButton(shadowRoot, dom, 'src/');
      expect(srcFolder.getAttribute('data-item-contains-git-change')).toBe(
        'true'
      );
      expect(
        srcFolder.querySelector(
          '[data-item-section="git"] [data-icon-name="file-tree-icon-dot"]'
        )
      ).not.toBeNull();

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('flattened rows mark the rendered terminal directory instead of inventing a file status', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const fileTree = new FileTree({
        flattenEmptyDirectories: true,
        gitStatus: [{ path: 'src/lib/util.ts', status: 'modified' }],
        initialExpandedPaths: ['src/'],
        paths: ['src/lib/util.ts'],
        initialVisibleRowCount: 120 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const flattenedFolder = getItemButton(shadowRoot, dom, 'src/lib/');

      expect(
        flattenedFolder.getAttribute('data-item-contains-git-change')
      ).toBe('true');
      expect(flattenedFolder.hasAttribute('data-item-git-status')).toBe(false);
      expect(
        flattenedFolder.querySelector(
          '[data-item-section="git"] [data-icon-name="file-tree-icon-dot"]'
        )
      ).not.toBeNull();

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('folder change dots keep the legacy 6px size and respect dot icon remaps', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const fileTree = new FileTree({
        flattenEmptyDirectories: false,
        gitStatus: [{ path: 'src/index.ts', status: 'modified' }],
        icons: {
          remap: {
            'file-tree-icon-dot': 'pst-test-dot',
          },
          spriteSheet:
            '<svg data-icon-sprite aria-hidden="true" width="0" height="0"><symbol id="pst-test-dot" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="currentColor" /></symbol></svg>',
        },
        initialExpansion: 'open',
        paths: FILES,
        initialVisibleRowCount: 180 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const srcFolder = getItemButton(shadowRoot, dom, 'src/');
      const dotIcon = srcFolder.querySelector(
        '[data-item-section="git"] [data-icon-name="file-tree-icon-dot"]'
      );
      expect(dotIcon?.getAttribute('width')).toBe('6');
      expect(dotIcon?.getAttribute('height')).toBe('6');
      expect(dotIcon?.querySelector('use')?.getAttribute('href')).toBe(
        '#pst-test-dot'
      );

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('setGitStatus refreshes decorations even when the caller reuses the same array reference', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const runtimeStatuses: GitStatusEntry[] = [
        { path: 'src/index.ts', status: 'modified' },
      ];
      const fileTree = new FileTree({
        flattenEmptyDirectories: false,
        gitStatus: runtimeStatuses,
        initialExpansion: 'open',
        paths: FILES,
        initialVisibleRowCount: 180 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const host = fileTree.getFileTreeContainer();
      const shadowRoot = host?.shadowRoot;
      const wrapperBefore = shadowRoot?.querySelector(
        '[data-file-tree-virtualized-wrapper="true"]'
      );
      expect(
        getItemButton(shadowRoot, dom, 'src/index.ts').getAttribute(
          'data-item-git-status'
        )
      ).toBe('modified');

      runtimeStatuses[0] = { path: 'README.md', status: 'added' };
      fileTree.setGitStatus(runtimeStatuses);
      await flushDom();

      expect(
        shadowRoot
          ?.querySelector('[data-item-path="src/index.ts"]')
          ?.getAttribute('data-item-git-status')
      ).toBeNull();
      expect(
        getItemButton(shadowRoot, dom, 'README.md').getAttribute(
          'data-item-git-status'
        )
      ).toBe('added');
      expect(
        shadowRoot?.querySelector('[data-file-tree-virtualized-wrapper="true"]')
      ).toBe(wrapperBefore);

      fileTree.setGitStatus(undefined);
      await flushDom();

      expect(shadowRoot?.querySelector('[data-item-git-status]')).toBeNull();
      expect(
        shadowRoot?.querySelector('[data-item-contains-git-change="true"]')
      ).toBeNull();

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('applyGitStatusPatch refreshes decorations without replacing the tree wrapper', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const fileTree = new FileTree({
        flattenEmptyDirectories: false,
        initialExpansion: 'open',
        paths: FILES,
        initialVisibleRowCount: 180 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const wrapperBefore = shadowRoot?.querySelector(
        '[data-file-tree-virtualized-wrapper="true"]'
      );

      fileTree.applyGitStatusPatch({
        set: [
          { path: 'src/index.ts', status: 'modified' },
          { path: 'src/components/Button.tsx', status: 'added' },
        ],
      });
      await flushDom();

      expect(
        getItemButton(shadowRoot, dom, 'src/index.ts').getAttribute(
          'data-item-git-status'
        )
      ).toBe('modified');
      expect(
        getItemButton(
          shadowRoot,
          dom,
          'src/components/Button.tsx'
        ).getAttribute('data-item-git-status')
      ).toBe('added');
      expect(
        getItemButton(shadowRoot, dom, 'src/').getAttribute(
          'data-item-contains-git-change'
        )
      ).toBe('true');

      fileTree.applyGitStatusPatch({ remove: ['src/index.ts'] });
      await flushDom();

      expect(
        getItemButton(shadowRoot, dom, 'src/index.ts').getAttribute(
          'data-item-git-status'
        )
      ).toBeNull();
      expect(
        getItemButton(shadowRoot, dom, 'src/').getAttribute(
          'data-item-contains-git-change'
        )
      ).toBe('true');

      fileTree.applyGitStatusPatch({ remove: ['src/components/Button.tsx'] });
      await flushDom();

      expect(shadowRoot?.querySelector('[data-item-git-status]')).toBeNull();
      expect(
        getItemButton(shadowRoot, dom, 'src/').getAttribute(
          'data-item-contains-git-change'
        )
      ).toBeNull();
      expect(
        shadowRoot?.querySelector('[data-file-tree-virtualized-wrapper="true"]')
      ).toBe(wrapperBefore);

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('custom row decorations and git status render in separate lanes', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const fileTree = new FileTree({
        flattenEmptyDirectories: false,
        gitStatus: [{ path: 'src/index.ts', status: 'modified' }],
        initialExpansion: 'open',
        paths: FILES,
        renderRowDecoration: ({ item }) =>
          item.path === 'src/index.ts'
            ? { text: 'TS', title: 'TypeScript file' }
            : null,
        initialVisibleRowCount: 180 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const indexButton = getItemButton(shadowRoot, dom, 'src/index.ts');
      expect(indexButton.getAttribute('data-item-git-status')).toBe('modified');
      expect(getDecorationLabel(indexButton)).toBe('TS');
      expect(getGitLabel(indexButton)).toBe('M');
      expect(
        indexButton.querySelector('[data-item-section="decoration"]')
      ).not.toBeNull();
      expect(
        indexButton.querySelector('[data-item-section="git"]')
      ).not.toBeNull();

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('preload and hydrate preserve git-status attrs without duplicating the SSR wrapper', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree, preloadFileTree } =
        await import('../src/render/FileTree');
      const options = {
        flattenEmptyDirectories: false,
        gitStatus: [{ path: 'src/index.ts', status: 'renamed' as const }],
        id: 'pst-git-status-ssr',
        initialExpansion: 'open' as const,
        paths: FILES,
        initialVisibleRowCount: 180 / 30,
      };
      const payload = preloadFileTree(options);

      expect(payload.shadowHtml).toContain('data-item-git-status="renamed"');
      expect(payload.shadowHtml).toContain(
        'data-item-contains-git-change="true"'
      );

      const mount = dom.window.document.createElement('div');
      mount.innerHTML = serializeFileTreeSsrPayload(payload, 'dom');
      dom.window.document.body.appendChild(mount);

      const host = mount.querySelector('file-tree-container');
      if (!(host instanceof dom.window.HTMLElement)) {
        throw new Error('expected SSR host');
      }

      const fileTree = new FileTree(options);
      fileTree.hydrate({ fileTreeContainer: host });
      await flushDom();

      const shadowRoot = host.shadowRoot;
      expect(
        shadowRoot?.querySelectorAll(
          '[data-file-tree-virtualized-wrapper="true"]'
        ).length
      ).toBe(1);
      expect(
        getItemButton(shadowRoot, dom, 'src/index.ts').getAttribute(
          'data-item-git-status'
        )
      ).toBe('renamed');
      expect(
        getItemButton(shadowRoot, dom, 'src/').getAttribute(
          'data-item-contains-git-change'
        )
      ).toBe('true');

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });
  test('row accessible names include custom decorations and git status', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree } = await import('../src/render/FileTree');
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const fileTree = new FileTree({
        flattenEmptyDirectories: false,
        gitStatus: [{ path: 'src/index.ts', status: 'modified' }],
        initialExpansion: 'open',
        paths: FILES,
        renderRowDecoration: ({ item }) => {
          if (item.path === 'README.md') {
            return { text: '+12 -3', title: '12 added, 3 removed' };
          }
          if (item.path === 'package.json') {
            // No title: the visible text is the only thing to announce.
            return { text: '2' };
          }
          if (item.path === 'test/index.test.ts') {
            // Icon without a title: nothing meaningful to announce.
            return { icon: 'file-tree-icon-dot' };
          }
          return null;
        },
        initialVisibleRowCount: 360 / 30,
      });

      fileTree.render({ containerWrapper: mount });
      await flushDom();

      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      const getAriaLabel = (path: string) =>
        getItemButton(shadowRoot, dom, path).getAttribute('aria-label');

      expect(getAriaLabel('README.md')).toBe('README.md, 12 added, 3 removed');
      expect(getAriaLabel('package.json')).toBe('package.json, 2');
      expect(getAriaLabel('src/index.ts')).toBe(
        'index.ts, Git status: modified'
      );
      expect(getAriaLabel('src/')).toBe('src, Contains git status items');
      expect(getAriaLabel('test/index.test.ts')).toBe('index.test.ts');
      expect(getAriaLabel('src/utils/worker.ts')).toBe('worker.ts');

      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('leading decoration icons survive hydration and update with the text', async () => {
    const { cleanup, dom } = installDom();
    try {
      const { FileTree, preloadFileTree } =
        await import('../src/render/FileTree');
      let decoration: FileTreeRowDecoration = {
        leadingIcon: { name: 'file-tree-icon-dot', width: 12 },
        parts: [{ text: '3' }, { text: '+2', color: 'green' }],
        text: '3 +2',
        title: '3 comments, 2 additions',
      };
      const options = {
        icons: {
          remap: {
            'file-tree-icon-dot': { name: 'bubble', width: 20, height: 14 },
          },
        },
        paths: ['a.txt'],
        renderRowDecoration: () => decoration,
      };
      const payload = preloadFileTree(options);
      expect(payload.shadowHtml).toContain('href="#bubble"');
      expect(payload.shadowHtml).toContain(
        'aria-label="a.txt, 3 comments, 2 additions"'
      );

      const mount = dom.window.document.createElement('div');
      mount.innerHTML = serializeFileTreeSsrPayload(payload, 'dom');
      dom.window.document.body.appendChild(mount);
      const host = mount.querySelector('file-tree-container');
      if (!(host instanceof dom.window.HTMLElement)) {
        throw new Error('expected SSR host');
      }
      const fileTree = new FileTree(options);
      fileTree.hydrate({ fileTreeContainer: host });
      await flushDom();

      const row = getItemButton(host.shadowRoot, dom, 'a.txt');
      const badge = row.querySelector(
        '[data-item-section="decoration"] > span'
      );
      const icon = badge?.firstElementChild;
      expect(icon?.querySelector('use')?.getAttribute('href')).toBe('#bubble');
      expect(icon?.getAttribute('width')).toBe('12');
      expect(icon?.getAttribute('height')).toBe('14');
      expect(icon?.getAttribute('aria-hidden')).toBe('true');
      expect(badge?.textContent).toBe('3+2');
      expect(
        badge?.querySelector('span:last-child')?.getAttribute('style')
      ).toContain('green');
      expect(badge?.getAttribute('aria-hidden')).toBe('true');
      expect(row.getAttribute('aria-label')).toBe(
        'a.txt, 3 comments, 2 additions'
      );

      decoration = { text: 'Approved', leadingIcon: 'check' };
      fileTree.render({ fileTreeContainer: host });
      await flushDom();
      expect(badge?.querySelector('use')?.getAttribute('href')).toBe('#check');
      expect(badge?.textContent).toBe('Approved');
      expect(row.getAttribute('aria-label')).toBe('a.txt, Approved');

      decoration = { parts: [{ text: 'Pending' }], text: '', title: ' ' };
      fileTree.render({ fileTreeContainer: host });
      await flushDom();
      expect(badge?.querySelector('svg')).toBeNull();
      expect(badge?.textContent).toBe('Pending');
      expect(badge?.hasAttribute('aria-hidden')).toBe(false);
      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('collapsed ignored folders announce changed descendants separately', async () => {
    const { preloadFileTree } = await import('../src/render/FileTree');
    const payload = preloadFileTree({
      flattenEmptyDirectories: true,
      gitStatus: [
        { path: 'src/gen/types/', status: 'ignored' },
        { path: 'src/gen/types/b', status: 'modified' },
        { path: 'dist/', status: 'ignored' },
      ],
      id: 'pst-git-status-mixed-aria-label',
      initialExpansion: 'closed',
      labels: {
        gitStatusTitles: { ignored: 'Ignoré' },
        containsGitStatusTitle: 'Contient des modifications',
      },
      paths: ['src/gen/types/a', 'src/gen/types/b', 'dist/c'],
    });

    expect(payload.shadowHtml).toContain(
      'aria-label="src/gen/types, Ignoré, Contient des modifications"'
    );
    expect(payload.shadowHtml).toContain('aria-label="dist, Ignoré"');
  });

  test('preloadFileTree renders git status into row accessible names', async () => {
    const { preloadFileTree } = await import('../src/render/FileTree');
    const payload = preloadFileTree({
      flattenEmptyDirectories: false,
      gitStatus: [{ path: 'src/index.ts', status: 'added' }],
      id: 'pst-git-status-ssr-aria-label',
      initialExpansion: 'open',
      paths: FILES,
      initialVisibleRowCount: 180 / 30,
    });

    expect(payload.shadowHtml).toContain(
      'aria-label="index.ts, Git status: added"'
    );
  });
});
