import { expect, test } from 'bun:test';

import { preparePresortedFileTreeInput } from '../src';
import { wasmEngine } from '../src/wasm';
import { loadFileTree, loadFileTreeController } from './helpers/loadFileTree';

test('pins roots through construction, edits and reset without pinning descendants', async () => {
  const FileTree = await loadFileTree();
  const tree = new FileTree({
    paths: ['a/x', 'src/app10', 'src/readme', 'src/app2'],
    rootOrder: ['readme', 'src'],
    initialExpandedPaths: ['src'],
    flattenEmptyDirectories: false,
  });
  const paths = () =>
    tree.getVisibleRows(0, tree.getVisibleCount()).map((row) => row.path);
  expect(paths()).toEqual([
    'src/',
    'src/app2',
    'src/app10',
    'src/readme',
    'a/',
  ]);
  tree.move('src/readme', 'readme');
  tree.batch([
    { type: 'add', path: 'src/app1' },
    { type: 'add', path: 'b/' },
  ]);
  expect(paths()).toEqual([
    'readme',
    'src/',
    'src/app1',
    'src/app2',
    'src/app10',
    'a/',
    'b/',
  ]);
  tree.resetPaths({
    preparedInput: preparePresortedFileTreeInput(['a/', 'src/', 'readme']),
  });
  expect(paths()).toEqual(['readme', 'src/', 'a/']);
  tree.cleanUp();
});

test('preserves default input order for streams and uses JS for pinned roots', async () => {
  const Controller = await loadFileTreeController();
  const tree = new Controller({
    engine: wasmEngine,
    preparedInput: preparePresortedFileTreeInput(['docs/']),
    rootOrder: ['src'],
    initialExpansion: 'open',
  });
  expect(tree.getActiveEngine()).toBe('js');
  const result = await tree.streamPaths(async function* () {
    yield ['a/file'];
    yield await Promise.resolve(['src/file']);
  }).done;
  expect(result.status).toBe('complete');
  expect(tree.getVisibleRows(0, 5).map((row) => row.path)).toEqual([
    'src/',
    'src/file',
    'a/',
    'a/file',
    'docs/',
  ]);
  tree.destroy();
});

test('focus recovery and custom sort respect root priority', async () => {
  const Controller = await loadFileTreeController();
  const tree = new Controller({
    rootOrder: ['a', 'b'],
    paths: ['a/x', 'a/y', 'z/x'],
    sort: (left, right) => right.path.localeCompare(left.path),
    initialExpansion: 'open',
  });
  expect(tree.focusNearestPath('b/')).toBe('a/');
  tree.add('b/x');
  expect(tree.getVisibleRows(0, 7).map((row) => row.path)).toEqual([
    'a/',
    'a/y',
    'a/x',
    'b/',
    'b/x',
    'z/',
    'z/x',
  ]);
  tree.destroy();
});
