import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';

import { ArrayId, Engine } from '../../lib/engine';
import { PathStore } from '../../lib/store';
import { transformWat, wat2wasm } from '../../scripts/build';
import { encodePreorder, partition, records } from './format';

const source = new URL('../../src/path-store.wat', import.meta.url);
const wasm = new WebAssembly.Module(
  wat2wasm(source.pathname, transformWat(source).code)
);

function* fragmented(bytes: Uint8Array, size: number) {
  for (let i = 0; i < bytes.length; i += size)
    yield bytes.subarray(i, i + size);
}

// No comparison callbacks are needed for a trusted presorted build.
async function ingest(bytes: Uint8Array, size: number) {
  const unexpected = (): never => {
    throw new Error('Unexpected host callback');
  };
  const engine = new Engine(wasm, {
    compareNodes: unexpected,
    compareSegments: unexpected,
    compareSegmentBytes: unexpected,
    deferChildOrder: unexpected,
  });
  const ex = engine.exports as Engine['exports'] & {
    preorder(ptr: number, len: number): number;
  };
  ex.reset();
  ex.storeInit(8);
  let count = 0;
  await records(fragmented(bytes, size), (chunk) => {
    const ptr = ex.inputBegin(chunk.length);
    new Uint8Array(ex.memory.buffer, ptr, chunk.length).set(chunk);
    count += ex.preorder(ptr, chunk.length);
  });
  ex.finishIngest();
  ex.configure(1, 1, 0);
  ex.initCounts();
  ex.compact();
  ex.listPaths(0);
  engine.sync();
  return {
    count,
    paths: engine.lines(ArrayId.out),
    visible: ex.visibleCount(),
  };
}

test('preorder preserves explicit/implicit folders and escaped names across arbitrary byte splits', async () => {
  const paths = [
    'a/',
    'a/leaf/',
    'a/line\nbreak',
    'b/nested/🍂',
    'c/\ud800\ue000',
    'last',
  ];
  const bytes = encodePreorder(paths);
  const reference = new PathStore({
    module: wasm,
    preparedInput: PathStore.preparePresortedInput(paths),
    initialExpansion: 'open',
  });
  for (const size of [1, 2, 3, 5, 7, 32, bytes.length]) {
    expect(await ingest(bytes, size)).toEqual({
      count: paths.length,
      paths: reference.list(),
      visible: reference.getVisibleCount(),
    });
  }
});

test('rejects missing parents, malformed names and truncated records', async () => {
  for (const text of [
    '!.file\n',
    ' .file\n!.child\n',
    ' .a/b\n',
    ' .\n',
    ' .tail',
    ' ?name\n',
  ]) {
    await rejects(ingest(new TextEncoder().encode(text), 3));
  }
});

test('shard boundaries keep entire roots together', () => {
  const paths = ['a/1', 'a/2', 'b/1', 'c/1', 'c/2', 'c/3', 'd/1', 'e'];
  const shards = partition(paths);
  expect(shards).toHaveLength(4);
  expect(shards.flat()).toEqual(paths);
  for (let i = 1; i < shards.length; i++) {
    expect(shards[i][0].split('/')[0]).not.toBe(
      shards[i - 1].at(-1)!.split('/')[0]
    );
  }
  expect(partition(paths.slice(0, 2))).toHaveLength(1);
});
