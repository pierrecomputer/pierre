import { expect, test } from 'bun:test';

import {
  encodePresortedFileTreePaths,
  preparePresortedFileTreeBytes,
  preparePresortedFileTreeInput,
} from '../src/preparedInput';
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

test.each(['js', 'wasm'] as const)(
  'pins late roots in default-order streams on %s',
  async (kind) => {
    const Controller = await loadFileTreeController();
    const tree = new Controller({
      engine: kind === 'wasm' ? wasmEngine : undefined,
      preparedInput: preparePresortedFileTreeInput(['docs/']),
      rootOrder: ['src'],
      initialExpansion: 'open',
    });
    expect(tree.getActiveEngine()).toBe(kind);
    const result = await tree.streamPaths(async function* () {
      yield ['a/file'];
      yield await Promise.resolve(['src/file']);
    }).done;
    expect(result.status).toBe('complete');
    expect(tree.getActiveEngine()).toBe(kind);
    expect(tree.getVisibleRows(0, 5).map((row) => row.path)).toEqual([
      'src/',
      'src/file',
      'a/',
      'a/file',
      'docs/',
    ]);
    tree.destroy();
  }
);

test.each(['js', 'wasm'] as const)(
  'keeps root priority across moves and resets on %s',
  async (kind) => {
    const Controller = await loadFileTreeController();
    const tree = new Controller({
      engine: kind === 'wasm' ? wasmEngine : undefined,
      preparedInput: preparePresortedFileTreeBytes(
        encodePresortedFileTreePaths(['a/', 'src/app2', 'src/app10', 'src/é'])
      ),
      rootOrder: ['é', 'src', 'é'],
      initialExpansion: 'open',
    });
    const paths = () =>
      tree.getVisibleRows(0, tree.getVisibleCount()).map((row) => row.path);
    expect(tree.getActiveEngine()).toBe(kind);
    expect(paths()).toEqual(['src/', 'src/app2', 'src/app10', 'src/é', 'a/']);
    tree.move('src/é', 'é');
    expect(paths()).toEqual(['é', 'src/', 'src/app2', 'src/app10', 'a/']);
    tree.move('é', 'src/é');
    expect(paths()).toEqual(['src/', 'src/app2', 'src/app10', 'src/é', 'a/']);
    tree.resetPaths(['a/', 'src/', 'é']);
    expect(tree.getActiveEngine()).toBe('js');
    expect(paths()).toEqual(['é', 'src/', 'a/']);
    tree.resetPaths({
      preparedInput: preparePresortedFileTreeInput(['a/', 'src/', 'é']),
    });
    expect(tree.getActiveEngine()).toBe(kind);
    expect(paths()).toEqual(['é', 'src/', 'a/']);
    tree.destroy();
  }
);

test.each(['js', 'wasm'] as const)(
  'ranks the empty root name for absolute paths on %s',
  async (kind) => {
    const Controller = await loadFileTreeController();
    for (const rootOrder of [
      ['z', 'x'],
      ['z', '', 'x'],
    ]) {
      const tree = new Controller({
        engine: kind === 'wasm' ? wasmEngine : undefined,
        preparedInput: preparePresortedFileTreeInput(['/child', 'x', 'z']),
        rootOrder,
      });
      expect(tree.getActiveEngine()).toBe(kind);
      expect(tree.getVisibleRows(0, 3).map((row) => row.path)).toEqual(
        rootOrder.includes('') ? ['z', '/', 'x'] : ['z', 'x', '/']
      );
      tree.destroy();
    }
  }
);

test.each(['js', 'wasm'] as const)(
  'multi-item drops validate presorted paths with pinned roots on %s',
  async (kind) => {
    const Controller = await loadFileTreeController();
    const errors: string[] = [];
    const paths = ['a/one', 'a/two', 'src/two'];
    const tree = new Controller({
      ...(kind === 'wasm'
        ? {
            engine: wasmEngine,
            preparedInput: preparePresortedFileTreeInput(paths),
          }
        : { paths, presorted: true }),
      rootOrder: ['src'],
      initialExpansion: 'open',
      initialSelectedPaths: ['a/one', 'a/two'],
      dragAndDrop: { onDropError: (error) => errors.push(error) },
    });
    expect(tree.getActiveEngine()).toBe(kind);
    const drop = () => {
      tree.startDrag('a/one');
      tree.setDragTarget({
        kind: 'directory',
        directoryPath: 'src/',
        hoveredPath: 'src/',
        flattenedSegmentPath: null,
      });
      return tree.completeDrag();
    };
    expect(drop()).toBe(false);
    expect(errors).toEqual(['Destination already exists: "src/two"']);
    expect(tree.getItem('a/one')).not.toBeNull();
    tree.move('src/two', 'src/keep');
    expect(drop()).toBe(true);
    expect(tree.getItem('src/one')).not.toBeNull();
    expect(tree.getItem('src/two')).not.toBeNull();
    tree.destroy();
  }
);

test('focus recovery and custom sort respect root priority', async () => {
  const Controller = await loadFileTreeController();
  const tree = new Controller({
    engine: wasmEngine,
    rootOrder: ['a', 'b'],
    paths: ['a/x', 'a/y', 'z/x'],
    sort: (left, right) => right.path.localeCompare(left.path),
    initialExpansion: 'open',
  });
  expect(tree.getActiveEngine()).toBe('js');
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
