import { beforeAll, describe, expect, test } from 'bun:test';

import { init, PathStore } from '../lib/store';
import { compileEngine } from './_engine';

// Import the JS implementation directly so the conformance suite's mocked
// index module cannot turn a parity check into a Wasm-to-Wasm comparison.
const storeUrl = new URL('../../path-store/src/store.ts', import.meta.url);
const { PathStore: JsPathStore } = (await import(
  storeUrl.href
)) as typeof import('@pierre/path-store');

beforeAll(() => {
  init(compileEngine());
});

const names = [
  'one\ntwo',
  'a\0b',
  '\ufeffname',
  'name',
  '\ud800',
  '\udfff',
  '\ufffd',
  '\ue000d800',
  '\ue000000a',
  '\ue000\ue000',
  '😀',
  'Å2',
  'å2',
  'Å10',
];

describe('Wasm path identity', () => {
  test('preserves every code unit in lists, rows, lookups and expanded paths', () => {
    const dir = '\ufeffone\ntwo\ud800/';
    const paths = JsPathStore.preparePaths(names.map((name) => dir + name));
    const options = { initialExpandedPaths: [dir], paths, presorted: true };
    const js = new JsPathStore(options);
    const wasm = new PathStore(options);
    expect(wasm.list()).toEqual(paths);
    expect(wasm.getVisibleTreeProjectionData().paths).toEqual([dir, ...paths]);
    expect(wasm.getVisibleSlice(0, paths.length + 1)).toEqual(
      js.getVisibleSlice(0, paths.length + 1)
    );
    expect(wasm.isExpanded(dir)).toBe(true);
    for (const path of paths) {
      expect(wasm.getPathInfo(path)).toEqual(js.getPathInfo(path));
      expect(wasm.getVisibleIndex(path)).toBe(js.getVisibleIndex(path));
    }
  });

  test('flattened segment lookup respects hidden rows and leaves exact lookup unchanged', () => {
    const options = {
      paths: ['root/a/b/c/', 'root/file'],
      flattenEmptyDirectories: true,
      initialExpansion: 'closed' as const,
    };
    for (const store of [new JsPathStore(options), new PathStore(options)]) {
      expect(store.getVisibleIndex('root/a/', true)).toBeNull();
      store.expand('root/');
      expect(store.getVisibleIndex('root/a/')).toBeNull();
      expect(store.getVisibleIndex('root/a/', true)).toBe(1);
      expect(store.getVisibleIndex('root/a/b/', true)).toBe(1);
      expect(store.getVisibleIndex('root/a/b/c/')).toBe(1);
      expect(store.getVisibleIndex('root/missing/', true)).toBeNull();
    }
  });

  test('keeps exceptional paths distinct and sorted during mutation', () => {
    const options = { paths: ['plain'], initialExpansion: 'open' as const };
    const js = new JsPathStore(options);
    const wasm = new PathStore(options);
    for (const store of [js, wasm]) {
      store.add('\n/');
      store.batch(names.map((path) => ({ type: 'add', path: '\n/' + path })));
      store.move('plain', '\n/\ud800\ud800');
      store.remove('\n/\udfff');
    }
    expect(wasm.list()).toEqual(js.list());
    expect(wasm.getVisibleTreeProjectionData().paths).toEqual(
      js.getVisibleTreeProjectionData().paths
    );
    expect(wasm.getPathInfo('\n/\udfff')).toBeNull();
    expect(wasm.getPathInfo('\n/\ufffd')?.path).toBe('\n/\ufffd');
  });

  test('resolves the last same-name sibling across removal and rehash', () => {
    const preparedInput = JsPathStore.preparePresortedInput(['same/', 'same']);
    const js = new JsPathStore({ preparedInput });
    const wasm = new PathStore({ preparedInput });
    expect(wasm.getPathInfo('same')).toEqual(js.getPathInfo('same'));
    expect(wasm.getPathInfo('same/')).toEqual(js.getPathInfo('same/'));
    for (const store of [js, wasm]) {
      store.remove('same');
      for (let index = 0; index < 256; index++) {
        store.add('file' + index);
      }
    }
    expect(wasm.getPathInfo('same')).toEqual(js.getPathInfo('same'));
    expect(wasm.list()).toEqual(js.list());
  });

  test('retains empty segments after interning more names', () => {
    const paths = ['a//b'];
    const js = new JsPathStore({ paths });
    const wasm = new PathStore({ paths });
    for (let index = 0; index < 256; index++) {
      js.add('file' + index);
      wasm.add('file' + index);
    }
    expect(wasm.getPathInfo('a//b')).toEqual(js.getPathInfo('a//b'));
  });

  test('distinguishes absolute and relative paths when adding and moving files', () => {
    const options = {
      initialExpansion: 'open' as const,
      preparedInput: JsPathStore.preparePresortedInput(['file']),
    };
    const js = new JsPathStore(options);
    const wasm = new PathStore(options);
    for (const store of [js, wasm]) {
      store.add('/file');
      expect(store.list()).toEqual(['/file', 'file']);
      store.add('/');
      store.add('//nested');
      store.move('file', '/other');
      store.move('/file', 'relative');
    }
    expect(wasm.list()).toEqual(js.list());
    expect(wasm.getVisibleSlice(0, 10)).toEqual(js.getVisibleSlice(0, 10));
    expect(wasm.getPathInfo('/other')?.path).toBe('/other');
  });

  test('distinguishes a final empty record from no input', () => {
    for (const paths of [[], [''], ['dir/file', '']]) {
      const preparedInput = PathStore.preparePresortedInput(paths);
      const wasm = new PathStore({ preparedInput });
      expect(wasm.list()).toEqual(paths);
      expect(wasm.getVisibleTreeProjectionData().paths).toEqual(
        new JsPathStore({ preparedInput }).getVisibleTreeProjectionData().paths
      );
    }
  });
});

describe('batched Wasm ingestion', () => {
  test('a mixed WebKit batch restarts after the previous ASCII batch', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { vendor: 'Apple Computer, Inc.' },
    });
    try {
      const paths = Array.from({ length: 1025 }, (_, i) => 'src/a' + i);
      paths.push('src/b\n\ud800', 'src/é');
      const preparedInput = PathStore.preparePresortedInput(paths);
      expect(new PathStore({ preparedInput }).list()).toEqual(paths);
    } finally {
      if (original != null) {
        Object.defineProperty(globalThis, 'navigator', original);
      } else {
        Reflect.deleteProperty(globalThis, 'navigator');
      }
    }
  });

  test('keeps the shared directory across batches when the input block grows', () => {
    const paths = Array.from({ length: 1024 }, (_, i) => 'shared/a' + i);
    paths.push('shared/b' + 'b'.repeat(100_000));
    const store = new PathStore({
      paths,
      presorted: true,
      initialExpansion: 'open',
    });
    expect(store.list()).toEqual(paths);
    expect(store.getVisibleCount()).toBe(paths.length + 1);
    expect(store.getVisibleIndex(paths[1024])).toBe(1025);
  });

  test('checks duplicates and sorting across batches with the original name in the error', () => {
    const paths = Array.from({ length: 1023 }, (_, i) => 'a' + i);
    const last = 'z\n\ud800\0end';
    paths.push(last);
    expect(
      () => new PathStore({ paths: [...paths, last], presorted: true })
    ).toThrow('Duplicate path: "' + last + '"');
    expect(
      () => new PathStore({ paths: [...paths, 'a'], presorted: true })
    ).toThrow('Builder input must be sorted');
  });

  test('expands directories across batches and leaves later additions closed', () => {
    const dirs = Array.from({ length: 1050 }, (_, i) => 'dir' + i + '/');
    const preparedInput = PathStore.preparePresortedInput(
      dirs.map((dir) => dir + 'file')
    );
    const store = new PathStore({ preparedInput, initialExpandedPaths: dirs });
    expect(store.getVisibleCount()).toBe(2 * dirs.length);
    store.add('later/file');
    expect(store.isExpanded('later/')).toBe(false);
  });
});
