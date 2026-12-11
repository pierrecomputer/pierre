import { getVirtualizationWorkload } from '@pierre/tree-test-data';
import { describe, expect, test } from 'bun:test';

import { preparePresortedFileTreeInput } from '../src/index';
import {
  createFileTreeEngine,
  resolveFileTreeEngine,
} from '../src/model/engine';
import { FILE_TREE_RENAME_VIEW } from '../src/model/FileTreeController';
import { serializeFileTreeSsrPayload } from '../src/ssr';
import { wasmEngine } from '../src/wasm';
import { flushDom, installDom } from './helpers/dom';
import {
  loadFileTree,
  loadFileTreeController,
  loadPreloadFileTree,
} from './helpers/loadFileTree';
import { getSelectedItemPaths } from './helpers/renderHarness';

const workload = getVirtualizationWorkload('demo-small');

function rowSummary(
  rows: ReadonlyArray<{ depth: number; expanded?: boolean; path: string }>
): string[] {
  return rows.map((row) => `${row.depth}:${row.path}`);
}

describe('file-tree wasm engine', () => {
  test('saves and restores depth defaults and hidden flattened folders without listing files', async () => {
    const Controller = await loadFileTreeController();
    for (const engine of [undefined, wasmEngine]) {
      const tree = new Controller({
        engine: createFileTreeEngine({
          createStore(options) {
            const store = resolveFileTreeEngine(engine).createStore(options);
            store.list = () => {
              throw new Error('Expansion must not list files');
            };
            return store;
          },
        }),
        preparedInput: preparePresortedFileTreeInput([
          'docs/',
          'src/lib/deep/file',
          'src/test/file',
        ]),
        flattenEmptyDirectories: true,
        initialExpansion: 1,
      });
      try {
        expect(tree.getActiveEngine()).toBe(engine == null ? 'js' : 'wasm');
        expect(tree.getExpandedPaths()).toEqual(['docs/', 'src/']);
        tree.setExpandedPaths(['src/lib/deep', 'src/lib']);
        expect(tree.getExpandedPaths()).toEqual(['src/lib/', 'src/lib/deep/']);
        tree.move('src/lib/', 'docs/lib/');
        expect(tree.getExpandedPaths()).toEqual([
          'docs/lib/',
          'docs/lib/deep/',
        ]);
        tree.remove('docs/', { recursive: true });
        expect(tree.getExpandedPaths()).toEqual([]);
      } finally {
        tree.destroy();
      }
    }
  });

  test('inline rename keeps literal prefixes and rejects implicit directory collisions', async () => {
    const Controller = await loadFileTreeController();
    for (const engine of [undefined, wasmEngine]) {
      const errors: string[] = [];
      const tree = new Controller({
        engine,
        preparedInput: preparePresortedFileTreeInput(['src/file', 'a', 'f::a']),
        renaming: { onError: (error) => errors.push(error) },
      });
      try {
        expect(tree.getActiveEngine()).toBe(engine == null ? 'js' : 'wasm');
        const rename = tree[FILE_TREE_RENAME_VIEW]();
        tree.startRenaming('src/');
        rename.setValue('a');
        rename.commit();
        expect(tree.getItem('src/file')).not.toBeNull();

        tree.startRenaming('a');
        rename.setValue(' ');
        rename.commit();

        tree.startRenaming('f::a');
        rename.commit();

        tree.startRenaming('f::a');
        rename.setValue('src');
        rename.commit();
        expect(errors).toEqual([
          '"a" already exists.',
          'Name cannot be empty.',
          '"src" already exists.',
        ]);

        tree.startRenaming('f::a');
        rename.setValue('b');
        rename.commit();
        expect(tree.getItem('f::a')).toBeNull();
        expect(tree.getItem('a')?.getPath()).toBe('a');
        expect(tree.getItem('b')?.getPath()).toBe('b');
      } finally {
        tree.destroy();
      }
    }
  });

  for (const operation of ['construct', 'reset', 'add'] as const) {
    test(`${operation} preserves the row after a long uncached root path`, async () => {
      const Controller = await loadFileTreeController();
      const longName = 'a'.repeat(40);
      const paths = [longName, 'b'];
      const preparedInput = preparePresortedFileTreeInput(paths);
      const tree = new Controller({
        engine: wasmEngine,
        preparedInput:
          operation === 'construct'
            ? preparedInput
            : preparePresortedFileTreeInput(['b']),
      });
      try {
        if (operation === 'reset') {
          tree.resetPaths({ preparedInput });
        } else if (operation === 'add') {
          tree.add(longName);
        }
        expect(tree.getVisibleCount()).toBe(2);
        expect(tree.getVisibleRows(0, 2).map((row) => row.path)).toEqual(paths);
        expect(tree.getItem('b')?.getPath()).toBe('b');
      } finally {
        tree.destroy();
      }
    });
  }

  test('hydrates JS server rows with serialized input and a client engine', async () => {
    const { cleanup, dom } = installDom();
    try {
      const preload = await loadPreloadFileTree();
      const FileTree = await loadFileTree();
      const options = {
        initialExpansion: 'open' as const,
        initialSelectedPaths: ['src/nested/a.ts'],
        preparedInput: preparePresortedFileTreeInput(['src/nested/a.ts']),
      };
      const mount = dom.window.document.createElement('div');
      mount.innerHTML = serializeFileTreeSsrPayload(preload(options), 'dom');
      dom.window.document.body.appendChild(mount);
      const host = mount.querySelector<HTMLElement>('file-tree-container')!;
      const changes: [string, boolean][] = [];
      const tree = new FileTree({
        ...structuredClone(options),
        engine: wasmEngine,
        onExpandedChange: (path, expanded) => changes.push([path, expanded]),
      });
      tree.hydrate({ fileTreeContainer: host });
      await flushDom();
      expect(getSelectedItemPaths(host.shadowRoot, dom)).toEqual(
        options.initialSelectedPaths
      );
      const saved = tree.getExpandedPaths();
      expect(saved).toEqual(['src/', 'src/nested/']);
      const nested = tree.getItem('src/nested');
      if (nested == null || !('collapse' in nested)) {
        throw new Error('Expected a nested directory');
      }
      nested.collapse();
      expect(tree.getExpandedPaths()).toEqual(['src/']);
      tree.setExpandedPaths(saved);
      expect(tree.getExpandedPaths()).toEqual(saved);
      expect(changes).toEqual([['src/nested/', false]]);
      tree.cleanUp();
    } finally {
      cleanup();
    }
  });

  test('failed resets keep the active store and do not retry comparator errors', async () => {
    const Controller = await loadFileTreeController();
    const tree = new Controller({
      engine: wasmEngine,
      preparedInput: preparePresortedFileTreeInput(['old']),
    });
    expect(() =>
      tree.resetPaths({
        preparedInput: preparePresortedFileTreeInput(['dup', 'dup']),
      })
    ).toThrow('Duplicate path');
    expect(() =>
      tree.resetPaths(['other'], {
        preparedInput: preparePresortedFileTreeInput(['old']),
      })
    ).toThrow('different path lists');
    expect(tree.getItem('old')?.getPath()).toBe('old');
    tree.destroy();

    let calls = 0;
    expect(
      () =>
        new Controller({
          engine: wasmEngine,
          paths: ['a', 'b'],
          sort: () => {
            calls++;
            throw new Error('comparator failed');
          },
        })
    ).toThrow('comparator failed');
    expect(calls).toBe(1);
  });

  test('matches the default engine for rows, mutations, and expansion', async () => {
    const FileTreeController = await loadFileTreeController();
    const preparedInput = preparePresortedFileTreeInput(
      workload.presortedFiles
    );
    const controllers = [
      new FileTreeController({ initialExpansion: 'open', preparedInput }),
      new FileTreeController({
        engine: wasmEngine,
        initialExpansion: 'open',
        preparedInput,
      }),
    ];

    const [js, wasm] = controllers;
    expect(wasm.getVisibleCount()).toBe(js.getVisibleCount());
    expect(rowSummary(wasm.getVisibleRows(0, 50))).toEqual(
      rowSummary(js.getVisibleRows(0, 50))
    );

    for (const controller of controllers) {
      controller.batch([
        { path: 'alpha/src/new.ts', type: 'add' },
        { from: 'alpha/todo.txt', to: 'beta/todo.txt', type: 'move' },
        { path: 'gamma/', recursive: true, type: 'remove' },
      ]);
      const beta = controller.getItem('beta/');
      if (beta == null || !('collapse' in beta)) {
        throw new Error('beta/ should be a directory');
      }
      beta.collapse();
    }
    expect(wasm.getVisibleCount()).toBe(js.getVisibleCount());
    expect(rowSummary(wasm.getVisibleRows(0, 50))).toEqual(
      rowSummary(js.getVisibleRows(0, 50))
    );
    expect(wasm.getItem('beta/todo.txt')?.getPath()).toBe('beta/todo.txt');
    expect(js.getItem('beta/todo.txt')?.getPath()).toBe('beta/todo.txt');

    for (const controller of controllers) {
      controller.destroy();
    }
  });

  test('resets during search and navigates after an offscreen move in both engines', async () => {
    const Controller = await loadFileTreeController();
    const preparedInput = preparePresortedFileTreeInput([
      'src/live.ts',
      ...Array.from({ length: 700 }, (_, i) => `file${i}.ts`),
    ]);
    for (const engine of [undefined, wasmEngine]) {
      const tree = new Controller({ engine, paths: ['old.ts'] });
      try {
        tree.setSearch('file640');
        tree.resetPaths({
          preparedInput,
          initialExpandedPaths: ['src/gone/'],
        });
        expect(tree.getSearchMatchingPaths()).toEqual(['file640.ts']);
        tree.closeSearch();
        expect(tree.getVisibleCount()).toBe(701);
        tree.focusPath('file640.ts');
        tree.move('file640.ts', 'file640b.ts');
        expect(tree.getVisibleRows(641, 642)[0]?.path).toBe('file640b.ts');
        tree.focusNextItem();
        expect(tree.getFocusedPath()).toBe('file641.ts');
      } finally {
        tree.destroy();
      }
    }
  });

  test('renders and resets a FileTree through the wasm engine', async () => {
    const { cleanup, dom } = installDom();
    try {
      const FileTree = await loadFileTree();
      const mount = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(mount);
      const fileTree = new FileTree({
        engine: wasmEngine,
        initialExpansion: 'open',
        initialVisibleRowCount: 300 / 30,
        preparedInput: preparePresortedFileTreeInput(workload.presortedFiles),
      });
      fileTree.render({ containerWrapper: mount });
      await flushDom();
      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      expect(
        shadowRoot?.querySelector('[data-item-path="alpha/src/app.ts"]')
      ).not.toBeNull();

      fileTree.resetPaths(['docs/guide.md', 'src/index.ts'], {
        preparedInput: preparePresortedFileTreeInput([
          'docs/guide.md',
          'src/index.ts',
        ]),
      });
      await flushDom();
      expect(
        shadowRoot?.querySelector('[data-item-path="src/index.ts"]')
      ).not.toBeNull();
      expect(
        shadowRoot?.querySelector('[data-item-path="alpha/src/app.ts"]')
      ).toBeNull();
      fileTree.cleanUp();
    } finally {
      cleanup();
    }
  });
});
