import { PathStore } from '@pierre/path-store';
import { expect, spyOn, test } from 'bun:test';

import { preparePresortedFileTreeInput } from '../src';
import { wasmEngine } from '../src/wasm';
import { loadFileTree } from './helpers/loadFileTree';

for (const engine of [undefined, wasmEngine]) {
  for (const fileTreeSearchMode of [
    'hide-non-matches',
    'expand-matches',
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
