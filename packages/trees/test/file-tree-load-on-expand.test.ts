import { PathStore } from '@pierre/path-store';
import { describe, expect, spyOn, test } from 'bun:test';

import {
  type FileTreeChildPageResult,
  preparePresortedFileTreeInput,
} from '../src/index';
import { wasmEngine } from '../src/wasm';
import { loadFileTree } from './helpers/loadFileTree';

test('connecting, resetting and publishing a child page avoid full-tree reads', async () => {
  const FileTree = await loadFileTree();
  const options = {
    preparedInput: preparePresortedFileTreeInput([
      'src/',
      ...Array.from({ length: 1000 }, (_, i) => `file${i}`),
    ]),
    initialExpandedPaths: ['src/'],
    unloadedDirectories: ['src/'],
  };
  const model = new FileTree(options);
  const list = spyOn(PathStore.prototype, 'list');
  const project = spyOn(PathStore.prototype, 'getVisibleTreeProjectionData');
  try {
    model.loadOnExpand(() => Promise.resolve({ paths: ['src/a'] }));
    await Bun.sleep(0);
    model.resetPaths(options);
    await Bun.sleep(0);
    expect(model.getDirectoryLoadState('src/')).toBe('loaded');
    expect(list).not.toHaveBeenCalled();
    expect(project.mock.calls).toEqual([[512], [512], [512]]);
  } finally {
    list.mockRestore();
    project.mockRestore();
    model.cleanUp();
  }
});

for (const engine of [undefined, wasmEngine]) {
  describe(engine == null ? 'JS load on expand' : 'Wasm load on expand', () => {
    const options = {
      engine,
      preparedInput: preparePresortedFileTreeInput(['src/', 'tmp/']),
      unloadedDirectories: ['src/', 'tmp/'],
      flattenEmptyDirectories: false,
    };

    test('loads an initially open folder once, and retries at the first uncommitted cursor', async () => {
      const FileTree = await loadFileTree();
      const model = new FileTree({
        ...options,
        initialExpandedPaths: ['src/'],
      });
      const calls: (string | undefined)[] = [];
      const second = Promise.withResolvers<FileTreeChildPageResult>();
      const started = Promise.withResolvers<void>();
      const connection = model.loadOnExpand(async (path, { cursor }) => {
        calls.push(cursor);
        if (cursor == null) return { paths: [path + 'a'], nextCursor: 'more' };
        started.resolve();
        if (calls.length === 2) return second.promise;
        return { paths: [path + 'b'] };
      });
      await started.promise;
      model.setExpandedPaths([]);
      model.setExpandedPaths(['src']);
      await Promise.resolve();
      expect(calls).toEqual([undefined, 'more']);
      second.reject(new Error('offline'));
      await Bun.sleep(0);
      expect(model.getDirectoryLoadState('src')).toBe('error');
      expect(model.getItem('src/a')).not.toBeNull();
      connection.retry('src');
      connection.retry('src');
      await Bun.sleep(0);
      expect(calls).toEqual([undefined, 'more', 'more']);
      expect(model.getDirectoryLoadState('src')).toBe('loaded');
      expect(model.getItem('src/b')).not.toBeNull();
      model.cleanUp();
    });

    test('a move during page notification resumes after the committed children', async () => {
      const FileTree = await loadFileTree();
      const model = new FileTree({
        ...options,
        initialExpandedPaths: ['src/'],
      });
      const calls: [string, string | undefined][] = [];
      model.onMutation('batch', () => {
        if (model.getItem('src/a') != null) model.move('src/', 'lib/');
      });
      const connection = model.loadOnExpand((path, { cursor }) => {
        calls.push([path, cursor]);
        return Promise.resolve(
          cursor == null
            ? { paths: [path + 'a'], nextCursor: 'next' }
            : { paths: [path + 'b'] }
        );
      });
      await Bun.sleep(0);
      connection.retry('lib/');
      await Bun.sleep(0);
      expect(calls).toEqual([
        ['src/', undefined],
        ['lib/', 'next'],
      ]);
      expect(model.getDirectoryLoadState('lib/')).toBe('loaded');
      expect(model.getItem('lib/a')).not.toBeNull();
      expect(model.getItem('lib/b')).not.toBeNull();
      model.cleanUp();
    });

    test('a final page is loaded before subscribers move the folder', async () => {
      const FileTree = await loadFileTree();
      const model = new FileTree({
        ...options,
        initialExpandedPaths: ['src/'],
      });
      model.onMutation('batch', () => model.move('src/', 'lib/'));
      model.loadOnExpand(() => Promise.resolve({ paths: ['src/a'] }));
      await Bun.sleep(0);
      expect(model.getDirectoryLoadState('lib/')).toBe('loaded');
      expect(model.getItem('lib/a')).not.toBeNull();
      model.cleanUp();
    });

    for (const reopen of [
      'restore',
      'flattened row',
      'flattened ancestor',
      'restored flattened row',
    ]) {
      test(`retries a partial listing via ${reopen}`, async () => {
        const FileTree = await loadFileTree();
        const flattened = reopen !== 'restore';
        const model = new FileTree({
          ...options,
          flattenEmptyDirectories: flattened,
          initialExpandedPaths: ['src/'],
        });
        const failed = Promise.withResolvers<void>();
        const calls: [string, string | undefined][] = [];
        model.loadOnExpand((path, { cursor }) => {
          calls.push([path, cursor]);
          if (cursor == null)
            return Promise.resolve({
              paths: ['src/lib/'],
              nextCursor: 'second',
            });
          if (calls.length === 2) {
            failed.resolve();
            return Promise.reject(new Error('offline'));
          }
          return Promise.resolve({ paths: ['src/b.ts'] });
        });
        await failed.promise;
        await Bun.sleep(0);
        expect(model.getVisibleRows(0, 0)[0]).toMatchObject({
          path: flattened ? 'src/lib/' : 'src/',
          loadState: 'error',
        });

        if (reopen === 'restore' || reopen === 'restored flattened row') {
          model.setExpandedPaths([]);
          model.setExpandedPaths([flattened ? 'src/lib/' : 'src/']);
        } else {
          const path = reopen === 'flattened row' ? 'src/lib/' : 'src/';
          const folder = model.getItem(path);
          if (folder == null || !('expand' in folder)) throw new Error(path);
          folder.collapse();
          folder.expand();
        }
        await Bun.sleep(0);
        expect(calls).toEqual([
          ['src/', undefined],
          ['src/', 'second'],
          ['src/', 'second'],
        ]);
        expect(model.getDirectoryLoadState('src/')).toBe('loaded');
        expect(model.getItem('src/b.ts')).not.toBeNull();
        model.cleanUp();
      });
    }

    test('restores missing descendants as pages arrive, without search fetches or callback echoes', async () => {
      const FileTree = await loadFileTree();
      const changes: string[] = [];
      const model = new FileTree({
        ...options,
        onExpandedChange: (path) => changes.push(path),
      });
      const requests: string[] = [];
      const connection = model.loadOnExpand((path) => {
        requests.push(path);
        return Promise.resolve(
          path === 'src/'
            ? { paths: ['src/lib/'], unloadedDirectories: ['src/lib/'] }
            : { paths: [path + 'index.ts'] }
        );
      });
      model.setSearch('tmp');
      model.setExpandedPaths(['src', 'src/lib']);
      await Bun.sleep(0);
      expect(requests).toEqual([]);
      model.closeSearch();
      await Bun.sleep(0);
      expect(requests).toEqual(['src/', 'src/lib/']);
      expect(model.getExpandedPaths()).toEqual(['src/', 'src/lib/']);
      expect(model.getVisibleRows(0, 5).map((row) => row.path)).toContain(
        'src/lib/index.ts'
      );
      expect(changes).toEqual([]);
      connection.dispose();
      model.cleanUp();
    });

    for (const batched of [false, true]) {
      test(`restores implicit ancestors after a delayed ${batched ? 'batch' : 'add'}`, async () => {
        const FileTree = await loadFileTree();
        const changes: string[] = [];
        const requests: string[] = [];
        const model = new FileTree({
          ...options,
          preparedInput: preparePresortedFileTreeInput(['README.md']),
          unloadedDirectories: [],
          onExpandedChange: (path) => changes.push(path),
        });
        model.loadOnExpand((path) => {
          requests.push(path);
          return Promise.resolve({ paths: [] });
        });
        const open = ['src/', 'src/lib/'];
        model.setExpandedPaths(batched ? [...open].reverse() : open);
        await Promise.resolve();
        const path = batched ? 'src/lib/generated/' : 'src/lib/file.ts';
        if (batched) {
          model.batch([
            { type: 'add', path: 'src-old/other.ts' },
            { type: 'add', path },
          ]);
        } else {
          model.add(path);
        }
        await Promise.resolve();
        expect(model.getExpandedPaths()).toEqual(open);
        expect(model.getVisibleRows(0, 5).map((row) => row.path)).toContain(
          path
        );
        expect(changes).toEqual([]);
        expect(requests).toEqual([]);
        model.cleanUp();
      });
    }

    test('marking folders unloaded during search respects saved expansion', async () => {
      const FileTree = await loadFileTree();
      const model = new FileTree({
        ...options,
        unloadedDirectories: [],
        initialExpandedPaths: ['src/'],
      });
      const requests: string[] = [];
      model.loadOnExpand((path) => {
        requests.push(path);
        return Promise.resolve({ paths: [path + 'a.ts'] });
      });

      model.setSearch('tmp');
      expect(model.getVisibleRows(0, 0)[0]).toMatchObject({
        path: 'tmp/',
        isExpanded: true,
      });
      model.markDirectoryUnloaded('src/');
      model.markDirectoryUnloaded('tmp/');
      await Bun.sleep(0);
      expect(requests).toEqual([]);

      model.closeSearch();
      await Bun.sleep(0);
      expect(requests).toEqual(['src/']);
      expect(model.getDirectoryLoadState('src/')).toBe('loaded');
      expect(model.getDirectoryLoadState('tmp/')).toBe('unloaded');
      expect(model.getExpandedPaths()).toEqual(['src/']);
      model.cleanUp();
    });

    for (const searching of [false, true]) {
      test(`loads a newly published default-open child${searching ? ' after search ends' : ''}`, async () => {
        const FileTree = await loadFileTree();
        const model = new FileTree({
          ...options,
          initialExpansion: 'open',
          unloadedDirectories: ['src/'],
        });
        const page = Promise.withResolvers<FileTreeChildPageResult>();
        const requests: string[] = [];
        model.loadOnExpand(async (path) => {
          requests.push(path);
          if (path === 'src/') return page.promise;
          return { paths: [path + 'a.ts'] };
        });
        await Promise.resolve();
        if (searching) model.setSearch('lib');
        page.resolve({
          paths: ['src/lib/'],
          unloadedDirectories: ['src/lib/'],
        });
        await Bun.sleep(0);
        if (searching) {
          expect(requests).toEqual(['src/']);
          model.closeSearch();
          await Bun.sleep(0);
        }
        expect(requests).toEqual(['src/', 'src/lib/']);
        expect(model.getDirectoryLoadState('src/lib/')).toBe('loaded');
        model.cleanUp();
      });
    }

    for (const initialExpansion of ['closed', 'open'] as const) {
      test(`late flattened child respects collapse with ${initialExpansion} defaults`, async () => {
        const FileTree = await loadFileTree();
        const model = new FileTree({
          ...options,
          initialExpansion,
          flattenEmptyDirectories: true,
        });
        const page = Promise.withResolvers<FileTreeChildPageResult>();
        const requests: string[] = [];
        model.loadOnExpand(async (path) => {
          requests.push(path);
          if (path === 'src/') return page.promise;
          return { paths: [path + 'a.ts'] };
        });
        model.setExpandedPaths(['src/', 'src/lib/']);
        await Promise.resolve();
        const parent = model.getItem('src/');
        if (parent == null || !('collapse' in parent)) throw new Error('src/');
        parent.collapse();
        page.resolve({
          paths: ['src/lib/'],
          unloadedDirectories: ['src/lib/'],
        });
        await Bun.sleep(0);
        expect(requests).toEqual(['src/']);
        expect(model.getVisibleRows(0, 0)[0]).toMatchObject({
          path: 'src/lib/',
          isExpanded: false,
          loadState: 'unloaded',
        });
        parent.expand();
        await Bun.sleep(0);
        expect(requests).toEqual(['src/', 'src/lib/']);
        expect(model.getItem('src/lib/a.ts')).not.toBeNull();
        model.cleanUp();
      });
    }

    test('a flattened first child keeps its focus when page two adds a sibling', async () => {
      const FileTree = await loadFileTree();
      const model = new FileTree({ ...options, flattenEmptyDirectories: true });
      const next = Promise.withResolvers<FileTreeChildPageResult>();
      const started = Promise.withResolvers<void>();
      model.loadOnExpand(async (_path, { cursor }) => {
        if (cursor == null)
          return { paths: ['src/lib/'], nextCursor: 'second' };
        started.resolve();
        return next.promise;
      });
      model.setExpandedPaths(['src/']);
      await started.promise;
      expect(model.getVisibleRows(0, 0)[0]).toMatchObject({
        path: 'src/lib/',
        isFlattened: true,
        loadState: 'loading',
      });
      model.getItem('src/lib/')?.focus();
      next.resolve({ paths: ['src/b.ts'] });
      await Bun.sleep(0);
      expect(model.getFocusedPath()).toBe('src/lib/');
      expect(model.getVisibleRows(0, 2).map((row) => row.path)).toEqual([
        'src/',
        'src/lib/',
        'src/b.ts',
      ]);
      model.cleanUp();
    });

    test('moving a hidden open branch restores pending descendants at the new address', async () => {
      const FileTree = await loadFileTree();
      const model = new FileTree({
        ...options,
        preparedInput: preparePresortedFileTreeInput(['src/lib/']),
        unloadedDirectories: ['src/lib/'],
      });
      const requests: string[] = [];
      model.loadOnExpand((path) => {
        requests.push(path);
        return Promise.resolve(
          path === 'lib/'
            ? { paths: ['lib/sub/'], unloadedDirectories: ['lib/sub/'] }
            : { paths: [path + 'file'] }
        );
      });
      model.setExpandedPaths(['src/lib/', 'src/lib/sub/']);
      await Promise.resolve();
      expect(requests).toEqual([]);

      model.move('src/lib/', 'lib/');
      await Bun.sleep(0);
      expect(requests).toEqual(['lib/', 'lib/sub/']);
      expect(model.getItem('lib/sub/file')).not.toBeNull();
      model.cleanUp();
    });

    test('disconnecting while restoring expansion prevents the request', async () => {
      const FileTree = await loadFileTree();
      const model = new FileTree(options);
      const connection = model.loadOnExpand((path) =>
        Promise.resolve({ paths: [path + 'late'] })
      );
      model.setExpandedPaths(['docs/']);
      model.subscribe(() => {
        if (model.getExpandedPaths().includes('docs/')) connection.dispose();
      });
      model.replaceChildren(null, {
        paths: ['src/', 'tmp/', 'docs/'],
        unloadedDirectories: ['docs/'],
      });
      await Bun.sleep(0);
      expect(model.getDirectoryLoadState('docs/')).toBe('unloaded');
      expect(model.getItem('docs/late')).toBeNull();
      model.cleanUp();
    });

    test('disconnecting during the loading notification prevents the request', async () => {
      const FileTree = await loadFileTree();
      const model = new FileTree({
        ...options,
        initialExpandedPaths: ['src/'],
      });
      let calls = 0;
      const connection = model.loadOnExpand(() => {
        calls++;
        return Promise.resolve({ paths: ['src/late'] });
      });
      model.subscribe(() => {
        if (model.getDirectoryLoadState('src/') === 'loading')
          connection.dispose();
      });
      await Bun.sleep(0);
      expect(calls).toBe(0);
      expect(model.getItem('src/late')).toBeNull();
      expect(model.getDirectoryLoadState('src/')).toBe('error');
      model.cleanUp();
    });

    test('reset and disconnect reject replies even if the source ignores abort', async () => {
      const FileTree = await loadFileTree();
      const model = new FileTree(options);
      const reply = Promise.withResolvers<FileTreeChildPageResult>();
      const signals: AbortSignal[] = [];
      const connection = model.loadOnExpand((_path, { signal }) => {
        signals.push(signal);
        return reply.promise;
      });
      model.setExpandedPaths(['src']);
      await Promise.resolve();
      model.resetPaths({ ...options, initialExpandedPaths: ['src'] });
      await Promise.resolve();
      expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
      connection.dispose();
      reply.resolve({ paths: ['src/late'] });
      await Bun.sleep(0);
      expect(signals[1]?.aborted).toBe(true);
      expect(model.getItem('src/late')).toBeNull();
      model.cleanUp();
    });
  });
}
