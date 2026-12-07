import { describe, expect, test } from 'bun:test';

import {
  type FileTreeMutationEvent,
  preparePresortedFileTreeInput,
} from '../src/index';
import { wasmEngine } from '../src/wasm';
import { flushDom, installDom } from './helpers/dom';
import { loadFileTree } from './helpers/loadFileTree';
import { getItemButton } from './helpers/renderHarness';

for (const engine of [undefined, wasmEngine]) {
  describe(engine != null ? 'Wasm child loads' : 'JS child loads', () => {
    const options = {
      engine,
      preparedInput: preparePresortedFileTreeInput(['src/']),
      unloadedDirectories: ['src/'],
      initialExpansion: 'open' as const,
      flattenEmptyDirectories: false,
    };

    test('publishes one observable batch per page and preserves partial children on failure', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      const events: FileTreeMutationEvent[] = [];
      tree.onMutation('*', (event) => {
        events.push(event);
        expect(tree.getDirectoryLoadState('src/lib/')).toBe('unloaded');
      });
      expect(tree.getVisibleRows(0, 0)[0]).toMatchObject({
        hasChildren: true,
        loadState: 'unloaded',
      });
      const load = tree.beginChildLoad('src');
      expect(tree.beginChildLoad('src/')).toBe(load);
      expect(
        load.append({
          paths: ['src/b', 'src/lib/'],
          unloadedDirectories: ['src/lib/'],
        })
      ).toBe(true);
      expect(tree.getVisibleCount()).toBe(3);
      expect(events).toMatchObject([
        {
          operation: 'batch',
          events: [
            { operation: 'add', path: 'src/b' },
            { operation: 'add', path: 'src/lib/' },
          ],
        },
      ]);
      for (const path of [
        'elsewhere',
        'src/deep/item',
        'src/',
        'src/b',
        'src/a',
      ]) {
        expect(() => load.append({ paths: ['src/a', path] })).toThrow();
        expect(tree.getItem('src/a')).toBeNull();
      }
      expect(() =>
        load.append({ paths: ['src/a'], unloadedDirectories: ['src/lib/'] })
      ).toThrow();
      expect(events).toHaveLength(1);
      expect(load.fail()).toBe(true);
      const retry = tree.beginChildLoad('src/');
      expect(load.append({ paths: ['src/late'] })).toBe(false);
      expect(load.fail()).toBe(false);
      expect(retry.append({ paths: ['src/a'] })).toBe(true);
      expect(retry.complete()).toBe(true);
      expect(tree.getVisibleCount()).toBe(4);
      expect(events).toHaveLength(2);
      tree.cleanUp();
    });

    test('invalidates handles on move, re-creation, reset and teardown', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      const old = tree.beginChildLoad('src/');
      tree.move('src/', 'lib/');
      expect(old.signal.aborted).toBe(true);
      expect(tree.getDirectoryLoadState('lib/')).toBe('error');
      const moved = tree.beginChildLoad('lib/');
      tree.batch([
        { type: 'remove', path: 'lib/' },
        { type: 'add', path: 'lib/' },
      ]);
      expect(moved.signal.aborted).toBe(true);
      const removed = tree.beginChildLoad('lib/');
      tree.resetPaths({
        preparedInput: options.preparedInput,
        unloadedDirectories: ['src/'],
      });
      expect(removed.signal.aborted).toBe(true);
      const fresh = tree.beginChildLoad('src/');
      expect(old.append({ paths: ['src/late'] })).toBe(false);
      expect(removed.complete()).toBe(false);
      tree.cleanUp();
      expect(fresh.signal.aborted).toBe(true);
      expect(fresh.fail()).toBe(false);
    });

    test('renders busy and error states and clears them on loaded-empty', async () => {
      const { dom, cleanup } = installDom();
      try {
        const FileTree = await loadFileTree();
        const tree = new FileTree(options);
        const containerWrapper = dom.window.document.createElement('div');
        dom.window.document.body.appendChild(containerWrapper);
        tree.render({ containerWrapper });
        const row = () =>
          getItemButton(tree.getFileTreeContainer()?.shadowRoot, dom, 'src/');
        const load = tree.beginChildLoad('src/');
        await flushDom();
        expect(row().getAttribute('aria-busy')).toBe('true');
        load.fail();
        await flushDom();
        expect(row().getAttribute('aria-label')).toContain('Load failed');
        tree.beginChildLoad('src/').complete();
        await flushDom();
        expect(row().hasAttribute('aria-busy')).toBe(false);
        expect(tree.getVisibleRows(0, 0)[0]?.hasChildren).toBe(false);
        tree.cleanUp();
      } finally {
        cleanup();
      }
    });
  });
}
