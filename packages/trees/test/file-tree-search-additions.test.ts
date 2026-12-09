import { PathStore } from '@pierre/path-store';
import { expect, spyOn, test } from 'bun:test';

import { preparePresortedFileTreeInput } from '../src';
import { wasmEngine } from '../src/wasm';
import { loadFileTree } from './helpers/loadFileTree';

test('an empty search keeps reset and selection reveal bounded', async () => {
  const FileTree = await loadFileTree();
  const preparedInput = preparePresortedFileTreeInput([
    'src/selected',
    ...Array.from({ length: 1024 }, (_, i) => 'row' + i),
  ]);
  const list = spyOn(PathStore.prototype, 'list');
  const project = spyOn(PathStore.prototype, 'getVisibleTreeProjectionData');
  const tree = new FileTree({ preparedInput });
  try {
    tree.openSearch();
    tree.resetPaths({ preparedInput });
    tree.getItem('src/selected')?.select();
    tree.closeSearch();
    expect(tree.getVisibleCount()).toBe(1026);
    expect(list).not.toHaveBeenCalled();
    expect(project.mock.calls.every(([limit]) => limit === 512)).toBe(true);
  } finally {
    list.mockRestore();
    project.mockRestore();
    tree.cleanUp();
  }
});

for (const engine of [undefined, wasmEngine]) {
  test(`${engine == null ? 'JS' : 'Wasm'} keeps directory search incremental and matches in listing order`, async () => {
    const FileTree = await loadFileTree();
    const tree = new FileTree({
      engine,
      flattenEmptyDirectories: true,
      preparedInput: preparePresortedFileTreeInput([
        'src/empty/',
        ...Array.from({ length: 600 }, (_, i) => 'src/f' + i),
      ]),
    });
    tree.setSearch('src');
    const snapshot = tree.getSearchMatchingPaths();
    const list = spyOn(PathStore.prototype, 'list');
    const projection = spyOn(
      PathStore.prototype,
      'getVisibleTreeProjectionData'
    );
    try {
      tree.add('src/f600');
      tree.batch([
        { type: 'add', path: 'src/pkg/lib/a' },
        { type: 'add', path: 'not-matched' },
      ]);
      tree.add('src/pkg/b');
      expect(snapshot.length).toBe(602);
      expect(tree.getSearchMatchingPaths().slice(-4)).toEqual([
        'src/f600',
        'src/',
        'src/pkg/',
        'src/pkg/lib/',
      ]);
      expect(list).not.toHaveBeenCalled();
      expect(projection.mock.calls.every(([limit]) => limit === 512)).toBe(
        true
      );
    } finally {
      list.mockRestore();
      projection.mockRestore();
    }

    const matches = tree.getSearchMatchingPaths();
    const visible = tree.getVisibleRows(0, tree.getVisibleCount() - 1);
    tree.setSearch('other');
    tree.setSearch('src');
    expect(tree.getSearchMatchingPaths()).toEqual(matches);
    expect(tree.getVisibleRows(0, tree.getVisibleCount() - 1)).toEqual(visible);
    // Once it has a child, the empty directory moves to the implicit matches.
    tree.add('src/empty/file');
    expect(tree.getSearchMatchingPaths()[0]).toBe('src/empty/file');
    expect(tree.getSearchMatchingPaths().slice(-4)).toEqual([
      'src/',
      'src/empty/',
      'src/pkg/',
      'src/pkg/lib/',
    ]);
    tree.add('src/f601');
    const closeList = spyOn(PathStore.prototype, 'list');
    try {
      tree.closeSearch();
      expect(closeList).not.toHaveBeenCalled();
    } finally {
      closeList.mockRestore();
    }
    expect(tree.getExpandedPaths()).toEqual([]);
    tree.cleanUp();
  });

  for (const fileTreeSearchMode of [
    'hide-non-matches',
    'expand-matches',
    'collapse-non-matches',
  ] as const) {
    test(`${engine != null ? 'Wasm' : 'JS'} merges broad ${fileTreeSearchMode} matches across new folders`, async () => {
      const FileTree = await loadFileTree();
      const options = {
        engine,
        fileTreeSearchMode,
        initialExpansion: 'open' as const,
        flattenEmptyDirectories: true,
        preparedInput: preparePresortedFileTreeInput([
          'a/b/first.ts',
          ...Array.from({ length: 1024 }, (_, i) => 'src/f' + i * 2 + '.ts'),
        ]),
      };
      const tree = new FileTree(options);
      const reference = new FileTree(options);
      tree.setSearch('.t');
      const old = tree.getSearchMatchingPaths();
      const list = spyOn(PathStore.prototype, 'list');
      const project = spyOn(
        PathStore.prototype,
        'getVisibleTreeProjectionData'
      );
      const edits = [
        'a/c/other.txt',
        'pkg/mod/',
        'pkg/mod/new.ts',
        'hidden/file',
        'src/f33.ts',
        'src/f9.ts',
      ].map((path) => ({ type: 'add' as const, path }));
      try {
        tree.setSearch('.ts');
        tree.batch(edits);
        tree.add('z/last.ts');
        expect(old.length).toBe(1025);
        expect(
          tree.getVisibleRows(
            tree.getVisibleCount() - 1,
            tree.getVisibleCount() - 1
          )[0].path
        ).toBe('z/last.ts');
        expect(list).not.toHaveBeenCalled();
        if (engine == null) expect(project.mock.calls).toEqual([[512], [512]]);
      } finally {
        list.mockRestore();
        project.mockRestore();
      }
      // Preserve the same pre-search expansion when checking the reference.
      reference.setSearch('.ts');
      reference.batch(edits);
      reference.add('z/last.ts');
      reference.setSearch('other');
      reference.setSearch('.ts');
      expect(tree.getSearchMatchingPaths()).toEqual(
        reference.getSearchMatchingPaths()
      );
      expect(tree.getVisibleCount()).toBe(reference.getVisibleCount());
      for (let i = 0; i < tree.getVisibleCount(); i += 20) {
        expect(tree.getVisibleRows(i, i + 19)).toEqual(
          reference.getVisibleRows(i, i + 19)
        );
      }
      tree.getItem('src/f2046.ts')?.focus();
      expect(tree.getFocusedPath()).toBe('src/f2046.ts');
      tree.add('src/f2045.ts');
      expect(tree.getFocusedPath()).toBe('src/f2046.ts');
      tree.add('matched.ts/child');
      expect(tree.getSearchMatchingPaths()).toContain('matched.ts/');
      tree.closeSearch();
      reference.closeSearch();
      expect(tree.getExpandedPaths()).toEqual(reference.getExpandedPaths());
      tree.cleanUp();
      reference.cleanUp();
    });

    test(`${engine != null ? 'Wasm' : 'JS'} updates selective ${fileTreeSearchMode} matches without a full scan`, async () => {
      const FileTree = await loadFileTree();
      const options = {
        engine,
        fileTreeSearchMode,
        preparedInput: preparePresortedFileTreeInput([
          'a/b/',
          ...Array.from({ length: 2000 }, (_, i) => 'src/file' + i),
          'src/target2',
        ]),
      };
      const tree = new FileTree(options);
      const reference = new FileTree(options);
      tree.setSearch('TARGET');
      const edits = ['src/target1', 'src/file2000', 'a/b/target'].map(
        (path) => ({ type: 'add' as const, path })
      );
      const list = spyOn(PathStore.prototype, 'list');
      const project = spyOn(
        PathStore.prototype,
        'getVisibleTreeProjectionData'
      );
      try {
        tree.batch(edits);
        tree.add('src/other');
        expect(tree.getFocusedPath()).toBe('src/target2');
        const last = tree.getVisibleCount() - 1;
        expect(tree.getVisibleRows(last, last)[0].path).toBe('src/target2');
        expect(list).not.toHaveBeenCalled();
        if (engine == null) expect(project.mock.calls).toEqual([[512], [512]]);
      } finally {
        list.mockRestore();
        project.mockRestore();
      }
      reference.batch(edits);
      reference.add('src/other');
      reference.setSearch('TARGET');
      reference.getItem('src/target2')?.focus();
      expect(tree.getSearchMatchingPaths()).toEqual(
        reference.getSearchMatchingPaths()
      );
      expect(tree.getVisibleCount()).toBe(reference.getVisibleCount());
      for (const i of [0, tree.getVisibleCount() - 2])
        expect(tree.getVisibleRows(i, i + 1)).toEqual(
          reference.getVisibleRows(i, i + 1)
        );
      tree.add('target-dir/new');
      tree.remove('src/target1');
      expect(tree.getSearchMatchingPaths()).toContain('target-dir/');
      expect(tree.getSearchMatchingPaths()).not.toContain('src/target1');
      tree.closeSearch();
      expect(tree.getExpandedPaths()).toEqual([]);
      tree.cleanUp();
      reference.cleanUp();
    });
  }
}
