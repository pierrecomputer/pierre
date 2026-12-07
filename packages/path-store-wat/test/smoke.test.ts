import { PathStore as JsPathStore } from '@pierre/path-store';
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';

import { ArrayId, Engine } from '../lib/engine';
import { init, PathStore } from '../lib/store';
import { compileEngine } from './_engine';

const paths = [
  'alpha/docs/readme.md',
  'alpha/src/app.ts',
  'alpha/src/utils/math.ts',
  'alpha/todo.txt',
  'beta/archive/notes.txt',
  'beta/keep.txt',
  'gamma/logs/today.txt',
  'zeta.md',
];

beforeAll(() => {
  init(compileEngine());
});

// Inspect the real store's allocations without exposing the engine on PathStore.
function buildWithEngine(paths: string[]) {
  const ingest = spyOn(Engine.prototype, 'writeInputPaths');
  try {
    const store = new PathStore({
      preparedInput: JsPathStore.preparePresortedInput(paths),
    });
    const engine = ingest.mock.contexts[0];
    if (!(engine instanceof Engine)) {
      throw new Error('Expected the store to ingest paths.');
    }
    const spare = (id: ArrayId) => engine.capacity(id) - engine.length(id);
    return { engine, store, spare };
  } finally {
    ingest.mockRestore();
  }
}

describe('wasm engine smoke', () => {
  // At 63 directories, the root, directories and leaf fill the node
  // tables exactly. At 62, one slot remains when construction compacts them.
  test.each([62, 63])(
    'preserves a %i-directory path through compaction and growth',
    (depth) => {
      const prefix = 'a/'.repeat(depth);
      const leaf = prefix + 'b';
      const options = {
        initialExpansion: 'open' as const,
        preparedInput: JsPathStore.preparePresortedInput([leaf]),
      };
      const js = new JsPathStore(options);
      const wasm = new PathStore(options);
      expect(wasm.getPathInfo(leaf)).toEqual(js.getPathInfo(leaf));
      expect(wasm.list()).toEqual(js.list());

      for (const store of [js, wasm]) {
        store.add(prefix + 'c/d');
      }
      expect(wasm.getVisibleSlice(0, depth + 3)).toEqual(
        js.getVisibleSlice(0, depth + 3)
      );
    }
  );

  test('keeps only 64 spare bytes per small table', () => {
    const { spare } = buildWithEngine(['a']);
    expect(spare(ArrayId.parent)).toBe(16);
    expect(spare(ArrayId.segBytes)).toBe(64);
  });

  test('retains bounded edit capacity through ingest and stable cleanup', () => {
    // Directory and node columns grow beyond 1 MiB. The segment columns
    // start with 64 extra slots and use 63 for the empty segment and leaves.
    const entries = Array.from(
      { length: 262144 },
      (_, i) => `dir${i}/f${i % 62}`
    );
    const { engine, store, spare } = buildWithEngine(entries);
    const lastPath = entries[entries.length - 1];
    const last = store.getPathInfo(lastPath);
    expect(last).not.toBeNull();
    expect(spare(ArrayId.parent)).toBe(4096);
    expect(spare(ArrayId.dNode)).toBe(4096);
    expect(spare(ArrayId.segOff)).toBe(1);
    expect(spare(ArrayId.segBytes)).toBe(65536);

    store.add('dir0/more');
    expect(spare(ArrayId.segOff)).toBe(0);
    store.cleanup();
    // Cleanup rebuilds segments and can keep more of their new allocation.
    // The node columns can only keep what remained after the add.
    expect(spare(ArrayId.parent)).toBe(4095);
    expect(spare(ArrayId.dNode)).toBe(4096);
    expect(spare(ArrayId.segOff)).toBe(4096);
    expect(spare(ArrayId.segBytes)).toBe(65536);

    const columns = Object.values(ArrayId).filter(
      (id) => id <= ArrayId.segBytes
    );
    const bases = columns.map((id) => engine.base(id));
    for (let i = 0; i < 1000; i++) {
      store.add(`dir0/new${i}/leaf`);
    }
    expect(columns.map((id) => engine.base(id))).toEqual(bases);
    expect(store.getPathInfo(lastPath)).toEqual(last);
    expect(store.getPathInfo('dir0/more')).not.toBeNull();
    expect(store.getPathInfo('dir0/new999/leaf')).not.toBeNull();
  });

  test('preserves flattened paths and row metadata across projection windows', () => {
    const paths = ['src/a/' + 'é'.repeat(32) + '/leaf', 'src/b', 'z'];
    const options = {
      initialExpansion: 'open' as const,
      flattenEmptyDirectories: true,
      preparedInput: JsPathStore.preparePresortedInput(paths),
    };
    const js = new JsPathStore(options);
    const wasm = new PathStore(options);
    const expected = js.getVisibleTreeProjectionData();
    const actual = wasm.getVisibleTreeProjectionData();
    expect(actual.paths).toEqual(expected.paths);
    expect(actual.posInSetByIndex).toEqual(expected.posInSetByIndex);
    expect(actual.setSizeByIndex).toEqual(expected.setSizeByIndex);
    for (let i = 0; i < expected.paths.length; i++) {
      expect(actual.getParentIndex(i)).toBe(expected.getParentIndex(i));
      expect(wasm.getVisibleSlice(i, i + 1)).toEqual(
        js.getVisibleSlice(i, i + 1)
      );
    }
  });

  test('matches the JS store rows for an open tree', () => {
    const js = new JsPathStore({ initialExpansion: 'open', paths });
    const wasm = new PathStore({ initialExpansion: 'open', paths });
    expect(wasm.getVisibleCount()).toBe(js.getVisibleCount());
    expect(wasm.getNodeCount()).toBe(js.getNodeCount());
    const strip = (
      rows: readonly {
        id: number;
        flattenedSegments?: readonly { nodeId: number }[];
      }[]
    ) =>
      rows.map((row) => ({
        ...row,
        flattenedSegments: row.flattenedSegments?.map(
          ({ nodeId: _nodeId, ...rest }) => rest
        ),
        id: undefined,
      }));
    expect(strip(wasm.getVisibleSlice(0, 100))).toEqual(
      strip(js.getVisibleSlice(0, 100))
    );
    expect(wasm.list()).toEqual(js.list());
  });

  test('matches the JS store for a closed tree with expand/collapse', () => {
    const js = new JsPathStore({ paths });
    const wasm = new PathStore({ paths });
    expect(wasm.getVisibleCount()).toBe(js.getVisibleCount());
    for (const store of [js, wasm]) {
      store.expand('alpha/');
      store.expand('alpha/src/');
    }
    expect(wasm.getVisibleCount()).toBe(js.getVisibleCount());
    expect(
      wasm
        .getVisibleSlice(0, 100)
        .map((row) => [row.path, row.depth, row.isExpanded])
    ).toEqual(
      js
        .getVisibleSlice(0, 100)
        .map((row) => [row.path, row.depth, row.isExpanded])
    );
    expect(wasm.getVisibleIndex('alpha/src/app.ts')).toBe(
      js.getVisibleIndex('alpha/src/app.ts')
    );
    expect(wasm.getPathInfo('alpha/src')).toEqual(js.getPathInfo('alpha/src'));
    const projection = wasm.getVisibleTreeProjectionData();
    const jsProjection = js.getVisibleTreeProjectionData();
    expect(projection.paths).toEqual(jsProjection.paths);
    expect(Array.from(projection.posInSetByIndex)).toEqual(
      Array.from(jsProjection.posInSetByIndex)
    );
    expect(Array.from(projection.setSizeByIndex)).toEqual(
      Array.from(jsProjection.setSizeByIndex)
    );
    for (let index = 0; index < projection.paths.length; index += 1) {
      expect(projection.getParentIndex(index)).toBe(
        jsProjection.getParentIndex(index)
      );
    }
  });

  test('mutations keep the canonical list in sync with the JS store', () => {
    const js = new JsPathStore({ initialExpansion: 'open', paths });
    const wasm = new PathStore({ initialExpansion: 'open', paths });
    for (const store of [js, wasm]) {
      store.add('alpha/src/new.ts');
      store.add('delta/x/y/z.txt');
      store.remove('beta/keep.txt');
      store.move('gamma/logs/today.txt', 'alpha/today.txt');
      store.move('alpha/src/', 'beta/');
      store.remove('alpha/docs/', { recursive: true });
    }
    expect(wasm.list()).toEqual(js.list());
    expect(wasm.getVisibleCount()).toBe(js.getVisibleCount());
    expect(
      wasm.getVisibleSlice(0, 100).map((row) => [row.path, row.depth, row.name])
    ).toEqual(
      js.getVisibleSlice(0, 100).map((row) => [row.path, row.depth, row.name])
    );
  });
});
