import { describe, expect, test } from 'bun:test';

import {
  encodePresortedFileTreePaths,
  prepareFileTreeInput,
  preparePresortedFileTreeBytes,
  preparePresortedFileTreeInput,
} from '../src/index';
import { wasmEngine } from '../src/wasm';
import { loadFileTreeController } from './helpers/loadFileTree';

describe('transferable presorted tree input', () => {
  test('explicit empty directory segments survive either presorted representation', async () => {
    const Controller = await loadFileTreeController();
    const paths = ['/', '/file', 'a//', 'a//child'];
    for (const preparedInput of [
      preparePresortedFileTreeInput(paths),
      preparePresortedFileTreeBytes(encodePresortedFileTreePaths(paths)),
    ]) {
      for (const engine of [undefined, wasmEngine]) {
        const tree = new Controller({
          preparedInput,
          engine,
          initialExpansion: 'open',
          flattenEmptyDirectories: false,
        });
        try {
          expect(tree.getVisibleRows(0, 10).map((row) => row.path)).toEqual([
            '/',
            '/file',
            'a/',
            'a//',
            'a//child',
          ]);
        } finally {
          tree.destroy();
        }
      }
    }
  });

  test('Wasm builds, mutates and resets without reading either string field', async () => {
    const Controller = await loadFileTreeController();
    const paths = prepareFileTreeInput([
      'src/a\nb',
      'src/\ud800',
      'src/\ue000000a',
      'src/\ufeffé',
      'empty/',
      'readme',
    ]).paths;
    const encoded = encodePresortedFileTreePaths(paths);
    const received = structuredClone(encoded, { transfer: [encoded.data] });
    const preparedInput = preparePresortedFileTreeBytes(received, {
      transfer: true,
    });
    expect(received.data.byteLength).toBe(0);
    for (const field of ['paths', 'presortedPaths']) {
      Object.defineProperty(preparedInput, field, {
        get() {
          throw new Error('Unexpected string materialization');
        },
      });
    }
    const options = { initialExpandedPaths: ['src/'] };
    const js = new Controller({ ...options, paths });
    const wasm = new Controller({
      ...options,
      preparedInput,
      engine: wasmEngine,
    });
    try {
      expect(wasm.getVisibleRows(0, 20)).toEqual(js.getVisibleRows(0, 20));
      wasm.move('src/a\nb', 'src/moved');
      expect(wasm.getItem('src/moved')?.getPath()).toBe('src/moved');
      const counts: number[] = [];
      wasm.onMutation('reset', (event) => counts.push(event.pathCountAfter));
      wasm.resetPaths({ ...options, preparedInput });
      expect(counts).toEqual([paths.length]);
      expect(wasm.getVisibleRows(0, 20)).toEqual(js.getVisibleRows(0, 20));
    } finally {
      js.destroy();
      wasm.destroy();
    }
  });

  test('copying by default preserves JS fallback, serialization and dual-input checks', async () => {
    const Controller = await loadFileTreeController();
    const paths = ['empty/', 'src/é', 'file'];
    const encoded = encodePresortedFileTreePaths(paths);
    const preparedInput = preparePresortedFileTreeBytes(encoded);
    new Uint8Array(encoded.data).fill(0);
    expect(preparedInput.paths).toEqual(paths);
    expect(preparedInput.paths).toBe(preparedInput.paths);
    for (const engine of [undefined, wasmEngine]) {
      const tree = new Controller({ engine, preparedInput });
      try {
        expect(tree.getItem('src/é')?.getPath()).toBe('src/é');
        tree.resetPaths(paths, { preparedInput });
        expect(() => tree.resetPaths(['stale'], { preparedInput })).toThrow(
          'different path lists'
        );
        tree.resetPaths({ preparedInput: structuredClone(preparedInput) });
        expect(tree.getItem('empty/')?.getPath()).toBe('empty/');
      } finally {
        tree.destroy();
      }
    }
  });

  test('a duplicate across byte chunks leaves the active store intact', async () => {
    const Controller = await loadFileTreeController();
    const duplicate = 'd/' + 'x'.repeat(256 * 1024);
    const preparedInput = preparePresortedFileTreeBytes(
      encodePresortedFileTreePaths([duplicate, duplicate])
    );
    for (const engine of [undefined, wasmEngine]) {
      const tree = new Controller({ engine, paths: ['seed'] });
      try {
        expect(() => tree.resetPaths({ preparedInput })).toThrow(
          'Duplicate path'
        );
        expect(tree.getItem('seed')?.getPath()).toBe('seed');
      } finally {
        tree.destroy();
      }
    }
  });

  test('invalid input is rejected before transferring ownership', () => {
    const payload = encodePresortedFileTreePaths(['x']);
    expect(() =>
      preparePresortedFileTreeBytes(
        { ...payload, pathCount: 2 },
        { transfer: true }
      )
    ).toThrow();
    expect(payload.data.byteLength).toBe(2);
  });
});
