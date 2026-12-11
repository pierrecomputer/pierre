import { PathStore } from '@pierre/path-store';
import { describe, expect, spyOn, test } from 'bun:test';

import {
  type FileTreeChildPage,
  type FileTreeMutationEvent,
  preparePresortedFileTreeInput,
} from '../src/index';
import {
  createFileTreeEngine,
  type FileTreeStore,
  resolveFileTreeEngine,
} from '../src/model/engine';
import { wasmEngine } from '../src/wasm';
import { flushDom, installDom } from './helpers/dom';
import { loadFileTree } from './helpers/loadFileTree';
import { getItemButton } from './helpers/renderHarness';

for (const engine of [undefined, wasmEngine]) {
  describe(engine == null ? 'JS folder refresh' : 'Wasm folder refresh', () => {
    const options = {
      engine,
      flattenEmptyDirectories: false,
      preparedInput: preparePresortedFileTreeInput(['src/']),
    };

    test('a first listing extends search without revisiting unrelated selections', async () => {
      const FileTree = await loadFileTree();
      let store!: FileTreeStore;
      const tree = new FileTree({
        ...options,
        engine: createFileTreeEngine({
          createStore(input) {
            store = resolveFileTreeEngine(engine).createStore(input);
            return store;
          },
        }),
        preparedInput: preparePresortedFileTreeInput([
          'src/',
          ...Array.from({ length: 1000 }, (_, i) => 'file' + i),
          'target',
        ]),
        unloadedDirectories: ['src/'],
        initialSelectedPaths: ['file999'],
      });
      tree.setSearch('target');
      const list = spyOn(store, 'list');
      const project = spyOn(store, 'getVisibleTreeProjectionData');
      const lookup = spyOn(store, 'getPathInfo');
      try {
        tree.replaceChildren('src/', {
          paths: ['src/pkg/', 'src/target'],
          unloadedDirectories: ['src/pkg/'],
        });
        expect(list).not.toHaveBeenCalled();
        expect(project.mock.calls).toEqual([[512]]);
        expect(lookup).not.toHaveBeenCalledWith('file999');
        expect(tree.getSelectedPaths()).toEqual(['file999']);
        expect(tree.getSearchMatchingPaths()).toEqual(['src/target', 'target']);
        expect(tree.getVisibleRows(0, 3).map((row) => row.path)).toEqual([
          'src/',
          'src/target',
          'target',
        ]);
        expect(tree.getDirectoryLoadState('src/pkg/')).toBe('unloaded');
      } finally {
        lookup.mockRestore();
        project.mockRestore();
        list.mockRestore();
        tree.cleanUp();
      }
    });

    test('accepts repeated cache listings without losing nested state or publishing unchanged paths', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      tree.replaceChildren('src', { paths: ['src/lib/', 'src/old'] });
      tree.replaceChildren('src/lib', { paths: ['src/lib/selected'] });
      tree.setExpandedPaths(['src/', 'src/lib/']);
      tree.getItem('src/lib/selected')!.select();
      tree.focusPath('src/lib/selected');
      const changes: FileTreeMutationEvent[] = [];
      tree.onMutation('*', (event) => changes.push(event));
      let notifications = 0;
      tree.subscribe(() => notifications++);
      const before = notifications;
      const listing = {
        paths: ['src/new', 'src/lib/', 'src/docs/'],
        unloadedDirectories: ['src/lib/', 'src/docs/'],
      };
      tree.replaceChildren('src/', listing);
      tree.replaceChildren('src/', {
        ...listing,
        paths: [...listing.paths].reverse(),
      });
      tree.replaceChildren(null, {
        paths: ['src/'],
        unloadedDirectories: ['src/'],
      });
      expect(notifications - before).toBe(1);
      expect(changes).toMatchObject([
        {
          operation: 'batch',
          events: [
            { operation: 'remove', path: 'src/old' },
            { operation: 'add', path: 'src/new' },
            { operation: 'add', path: 'src/docs/' },
          ],
        },
      ]);
      expect(tree.getDirectoryLoadState('src/lib')).toBe('loaded');
      expect(tree.getDirectoryLoadState('src/docs')).toBe('unloaded');
      expect(tree.getExpandedPaths()).toEqual(['src/', 'src/lib/']);
      expect(tree.getFocusedPath()).toBe('src/lib/selected');
      expect(tree.getSelectedPaths()).toEqual(['src/lib/selected']);
      tree.cleanUp();
    });

    test('supersedes a paginated read but keeps reads within retained folders alive', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree({
        ...options,
        initialExpandedPaths: ['src'],
        unloadedDirectories: ['src/'],
      });
      const pending = Promise.withResolvers<FileTreeChildPage>();
      const started = Promise.withResolvers<AbortSignal>();
      tree.loadOnExpand(async (_, { cursor, signal }) => {
        if (!cursor)
          return { paths: ['src/keep/', 'src/drop/'], nextCursor: 'more' };
        started.resolve(signal);
        return pending.promise;
      });
      const signal = await started.promise;
      const keep = tree.beginChildLoad('src/keep');
      const drop = tree.beginChildLoad('src/drop');
      tree.replaceChildren('src', {
        paths: ['src/keep/'],
        unloadedDirectories: ['src/keep/'],
      });
      expect(signal.aborted).toBe(true);
      expect(drop.signal.aborted).toBe(true);
      expect(keep.signal.aborted).toBe(false);
      expect(keep.append({ paths: ['src/keep/file'] })).toBe(true);
      pending.resolve({ paths: ['src/stale'] });
      await Bun.sleep(0);
      expect(tree.getItem('src/stale')).toBeNull();
      expect(tree.getDirectoryLoadState('src')).toBe('loaded');
      tree.cleanUp();
    });

    test('validates the entire listing before removing anything or retiring requests', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      const handle = tree.beginChildLoad('src');
      handle.append({ paths: ['src/keep'] });
      for (const listing of [
        { paths: ['src/new', 'src/'] },
        { paths: ['other'] },
        { paths: ['src/deep/item'] },
        { paths: ['src/new', 'src/new/'] },
        { paths: ['src/new', 'src/new'] },
        { paths: [], unloadedDirectories: ['src/missing/'] },
        { paths: ['src/new'], unloadedDirectories: ['src/new'] },
        { paths: [], nextCursor: 'more' },
      ]) {
        expect(() => tree.replaceChildren('src', listing)).toThrow();
        expect(tree.getItem('src/keep')).not.toBeNull();
        expect(tree.getItem('src/new')).toBeNull();
        expect(handle.signal.aborted).toBe(false);
      }
      expect(() => tree.replaceChildren('missing/', { paths: [] })).toThrow();
      expect(() => tree.replaceChildren('src/keep', { paths: [] })).toThrow();
      tree.replaceChildren('src', { paths: [] });
      expect(handle.complete()).toBe(false);
      expect(tree.getDirectoryLoadState('src')).toBe('loaded');
      tree.cleanUp();
    });

    test('refreshes one section without changing another or refetching retained folders', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree({ ...options, initialExpansion: 'open' });
      const calls: string[] = [];
      tree.loadOnExpand((directory) => {
        calls.push(directory);
        return Promise.resolve({ paths: [directory + 'file'] });
      });
      tree.replaceChildren(null, { paths: ['All/', 'Changed/'] });
      tree.replaceChildren('Changed/', { paths: ['Changed/deleted'] });
      tree.replaceChildren('All/', { paths: ['All/src'] });
      const listing = {
        paths: ['All/src/'],
        unloadedDirectories: ['All/src/'],
      };
      tree.replaceChildren('All/', listing);
      await Bun.sleep(0);
      tree.replaceChildren('All/', listing);
      await Bun.sleep(0);
      expect(calls).toEqual(['All/src/']);
      expect(tree.getItem('Changed/deleted')).not.toBeNull();
      expect(tree.getItem('All/src/file')).not.toBeNull();
      tree.cleanUp();
    });

    test.each([
      { flatten: true, terminal: 'src/a/' },
      { flatten: true, terminal: 'src/a/deep/' },
      { flatten: false, terminal: 'src/a/' },
    ])(
      'keeps a closed row closed when a sibling disappears (%o)',
      async ({ flatten, terminal }) => {
        const FileTree = await loadFileTree();
        const file = terminal + 'file';
        const tree = new FileTree({
          engine,
          preparedInput: preparePresortedFileTreeInput([file, 'src/b/file']),
          initialExpansion: 'open',
          flattenEmptyDirectories: flatten,
        });
        const parent = tree.getItem('src/');
        if (parent == null || !('collapse' in parent))
          throw new Error('Missing src/');
        parent.collapse();
        tree.replaceChildren('src/', { paths: ['src/a/'] });
        expect(tree.getVisibleCount()).toBe(1);
        const row = tree.getVisibleRows(0, 0)[0];
        expect(row).toMatchObject({
          path: flatten ? terminal : 'src/',
          isExpanded: false,
        });
        const folder = tree.getItem(row.path);
        if (folder == null || !('expand' in folder)) throw new Error(row.path);
        folder.expand();
        expect(tree.getVisibleRows(0, 2).map((row) => row.path)).toContain(
          file
        );
        tree.cleanUp();
      }
    );

    test.each([false, true])(
      'refreshes a hidden folder without changing whether its row is open (%o)',
      async (open) => {
        const FileTree = await loadFileTree();
        const tree = new FileTree({
          engine,
          preparedInput: preparePresortedFileTreeInput([
            'outer/src/a/file',
            'outer/src/b/file',
            'outer/other',
          ]),
          initialExpansion: 'open',
          flattenEmptyDirectories: true,
        });
        const outer = tree.getItem('outer/');
        const src = tree.getItem('outer/src/');
        if (
          outer == null ||
          !('collapse' in outer) ||
          src == null ||
          !('collapse' in src)
        ) {
          throw new Error('Missing folders');
        }
        if (!open) src.collapse();
        outer.collapse();
        tree.replaceChildren('outer/src/', { paths: ['outer/src/a/'] });
        expect(tree.getVisibleCount()).toBe(1);
        outer.expand();
        expect(tree.getVisibleRows(1, 1)[0]).toMatchObject({
          path: 'outer/src/a/',
          isExpanded: open,
        });
        expect(tree.getVisibleCount()).toBe(open ? 4 : 3);
        expect(tree.getItem('outer/src/a/file')).not.toBeNull();
        tree.cleanUp();
      }
    );

    test('handles implicit folders, kind changes, and an empty root', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      tree.add('src/deep/file');
      tree.replaceChildren('src', { paths: ['src/deep/'] });
      expect(tree.getItem('src/deep/file')).not.toBeNull();
      tree.replaceChildren(null, { paths: ['src'] });
      expect(tree.getItem('src/deep/file')).toBeNull();
      tree.replaceChildren(null, {
        paths: ['src/'],
        unloadedDirectories: ['src/'],
      });
      expect(tree.getDirectoryLoadState('src')).toBe('unloaded');
      tree.replaceChildren(null, { paths: [] });
      expect(tree.getVisibleCount()).toBe(0);
      tree.cleanUp();
    });

    test('restores missing expansion across refreshed roots and lazy subfolders', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      const calls: string[] = [];
      tree.loadOnExpand((directory) => {
        calls.push(directory);
        return Promise.resolve(
          directory === 'docs/'
            ? { paths: ['docs/lib/'], unloadedDirectories: ['docs/lib/'] }
            : { paths: ['docs/lib/.codex-loading'] }
        );
      });
      tree.setExpandedPaths(['docs/', 'docs/lib/']);
      tree.replaceChildren(null, {
        paths: ['src/', 'docs/'],
        unloadedDirectories: ['docs/'],
      });
      await Bun.sleep(0);
      expect(calls).toEqual(['docs/', 'docs/lib/']);
      expect(tree.getItem('docs/lib/.codex-loading')).not.toBeNull();
      tree.cleanUp();
    });
  });
}

test('a cached listing replaces inline loading without a placeholder or a remount', async () => {
  const { dom, cleanup } = installDom();
  const FileTree = await loadFileTree();
  const tree = new FileTree({ paths: [], flattenEmptyDirectories: false });
  try {
    const containerWrapper = dom.window.document.createElement('div');
    dom.window.document.body.appendChild(containerWrapper);
    tree.render({ containerWrapper });
    const host = tree.getFileTreeContainer();
    const folder = () => getItemButton(host?.shadowRoot, dom, 'src/');
    tree.replaceChildren(null, {
      paths: ['src/'],
      unloadedDirectories: ['src/'],
    });
    tree.setExpandedPaths(['src/']);
    tree.beginChildLoad('src/');
    await flushDom();
    expect(folder().getAttribute('aria-busy')).toBe('true');
    expect(tree.getVisibleCount()).toBe(1);
    tree.replaceChildren('src/', { paths: ['src/active.ts'] });
    await flushDom();
    expect(tree.getFileTreeContainer()).toBe(host);
    expect(folder().hasAttribute('aria-busy')).toBe(false);
    expect(tree.getVisibleCount()).toBe(2);
    expect(getItemButton(host?.shadowRoot, dom, 'src/active.ts')).toBeDefined();
  } finally {
    tree.cleanUp();
    cleanup();
  }
});

test('refreshing a root with a populated subtree does not list descendants', async () => {
  const FileTree = await loadFileTree();
  const tree = new FileTree({ paths: ['src/deep/file'] });
  const list = spyOn(PathStore.prototype, 'list');
  try {
    tree.replaceChildren(null, { paths: ['src/', 'README.md'] });
    expect(list).not.toHaveBeenCalled();
  } finally {
    list.mockRestore();
    tree.cleanUp();
  }
});
