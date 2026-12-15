import { describe, expect, spyOn, test } from 'bun:test';

import { PathStoreBuilder } from '../src/builder';
import { PathStore } from '../src/index';
import type { PathStoreOperation } from '../src/public-types';
import {
  collectWildcardEvents,
  createWideDirectoryPaths,
  getVisiblePaths,
} from './helpers/storeHarness';

function add(path: string): PathStoreOperation {
  return { type: 'add', path };
}

// Observe array reads on a real store, without a timing threshold or counters
// in production. A chunk scan, position repair or splice touches each sibling.
function measureSiblingReads(
  compareRootNames?: (left: string, right: string) => number
) {
  const finish = spyOn(PathStoreBuilder.prototype, 'finish');
  try {
    const store = new PathStore(
      { initialExpansion: 'open', paths: ['wide/'] },
      compareRootNames
    );
    const result = finish.mock.results[0];
    if (result.type !== 'return') throw new Error('Missing builder result');
    const { directories, rootId } = result.value;
    const parentId = directories.get(rootId)?.childIds[0];
    const index = parentId == null ? undefined : directories.get(parentId);
    if (index == null) throw new Error('Missing wide directory');
    let reads = 0;
    index.childIds = new Proxy(index.childIds, {
      get(target, key, receiver): unknown {
        reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    return { store, index, directories, reads: () => reads };
  } finally {
    finish.mockRestore();
  }
}

describe('wide directory additions', () => {
  test.each(['sorted', 'reverse'])(
    '%s batches avoid repeated sibling scans',
    (order) => {
      const { store, reads } = measureSiblingReads();
      const paths = Array.from({ length: 1024 }, (_, i) => `wide/dir${i}/`);
      const operations = paths.map(add);
      store.batch(order === 'reverse' ? operations.reverse() : operations);
      // Even one full scan per add would exceed 500,000 reads here.
      expect(reads()).toBeLessThan(64 * paths.length);
      expect(store.list()).toEqual(paths);
      expect(getVisiblePaths(store, 992, 1024)).toEqual(paths.slice(991));
    }
  );

  test('preserves pinned roots through wide batch merges and compaction', () => {
    const store = new PathStore(
      { paths: Array.from({ length: 150 }, (_, i) => 'file' + i) },
      (a, b) => Number(b === 'last') - Number(a === 'last')
    );
    store.batch([
      { type: 'add', path: 'last' },
      { type: 'add', path: 'dir/file' },
    ]);
    expect(store.getVisibleIndex('last')).toBe(0);
    const before = store.list();
    store.cleanup({ mode: 'aggressive' });
    expect(store.list()).toEqual(before);
    store.add('abc');
    expect(store.getVisibleIndex('last')).toBe(0);
    expect(store.getVisibleIndex('abc')).toBe(2);
  });

  test('ordering roots keeps the wide batch fast path inside a folder', () => {
    const { store, reads } = measureSiblingReads(() => {
      throw new Error('Should not compare descendants as roots');
    });
    const paths = Array.from({ length: 1024 }, (_, i) => `wide/file${i}`);
    store.batch(paths.map(add).reverse());
    expect(reads()).toBeLessThan(64 * paths.length);
    expect(store.list()).toEqual(paths);
  });

  test('empty added directories defer their lookup maps', () => {
    const { store, index, directories } = measureSiblingReads();
    store.add('wide/empty/');
    const empty = directories.get(index.childIds[0]);
    expect(empty?.childIdByNameId).toBeNull();
    expect(empty?.childPositionById).toBeNull();
    store.add('wide/empty/file');
    expect(store.getVisibleIndex('wide/empty/file')).toBe(1);
  });

  test('custom sorting keeps equal siblings in insertion order', () => {
    const store = new PathStore({
      sort: (a, b) => a.basename.length - b.basename.length,
    });
    const paths = createWideDirectoryPaths(257).reverse();
    store.batch(paths.map(add));
    expect(store.list()).toEqual(paths.sort((a, b) => a.length - b.length));
  });

  test('individual appends reuse chunk storage and count expanded subtrees', () => {
    const { store, index, reads } = measureSiblingReads();
    const buffers = new Set<ArrayBufferLike>();
    for (let i = 0; i < 1025; i++) {
      store.add(`wide/dir${i}/leaf`);
      if (index.childVisibleChunkSums != null) {
        buffers.add(index.childVisibleChunkSums.buffer);
      }
    }
    expect(reads()).toBeLessThan(64 * 1025);
    expect(buffers.size).toBeLessThanOrEqual(6);
    store.collapse('wide/dir128/');
    expect(store.getVisibleIndex('wide/dir1024/leaf')).toBe(2049);
    expect(getVisiblePaths(store, 2048, 2049)).toEqual([
      'wide/dir1024/',
      'wide/dir1024/leaf',
    ]);
  });

  test('interleaved adds, moves and removals match eager rows, IDs and events', () => {
    const paths = createWideDirectoryPaths(300).filter((_, i) => i % 2 === 1);
    const options = {
      initialExpansion: 'open' as const,
      flattenEmptyDirectories: true,
      preparedInput: PathStore.preparePresortedInput(paths),
    };
    const batched = new PathStore(options);
    const eager = new PathStore(options);
    const batchEvents = collectWildcardEvents(batched);
    const eagerEvents = collectWildcardEvents(eager);
    const operations: PathStoreOperation[] = [];
    for (let i = 299; i > 0; i -= 2) {
      operations.push(add(`wide/item${i}.ts`), add(`other/dir${i}/a/b`));
    }
    operations.push(
      add('other/dir1/extra'),
      { type: 'move', from: 'other/dir1/', to: 'wide/dir1/' },
      add('wide/a'),
      { type: 'remove', path: 'wide/item127.ts' },
      add('wide/item127.ts')
    );
    eager.batch(() => {
      for (const op of operations) {
        if (op.type === 'add') eager.add(op.path);
        else if (op.type === 'move') eager.move(op.from, op.to);
        else eager.remove(op.path);
      }
    });
    batched.on('batch', () => {
      expect(batched.list()).toEqual(eager.list());
    });
    batched.batch(operations);
    expect(batchEvents).toEqual(eagerEvents);
    const rows = eager.getVisibleSlice(0, eager.getVisibleCount() - 1);
    expect(batched.getVisibleSlice(0, batched.getVisibleCount() - 1)).toEqual(
      rows
    );
    for (const [index, row] of rows.entries()) {
      expect(batched.getVisibleIndex(row.path)).toBe(index);
      expect(batched.getVisibleSlice(index, index)[0]).toEqual(row);
    }
  });

  test('failure leaves earlier additions searchable and emits no batch', () => {
    const paths = createWideDirectoryPaths(257);
    const store = new PathStore({ initialExpansion: 'open' });
    const events = collectWildcardEvents(store);
    expect(() =>
      store.batch([...paths.map(add).reverse(), add(paths[0])])
    ).toThrow('Path already exists');
    expect(events).toEqual([]);
    expect(store.list()).toEqual(paths);
    expect(store.getVisibleIndex(paths[128])).toBe(129);
    store.remove(paths[0]);
    expect(getVisiblePaths(store, 256, 256)).toEqual([paths[256]]);
  });

  test('child patches are ordered before notification', () => {
    const store = new PathStore({ paths: ['wide/'], initialExpansion: 'open' });
    store.markDirectoryUnloaded('wide/');
    const attempt = store.beginChildLoad('wide/');
    const paths = createWideDirectoryPaths(257);
    store.on('apply-child-patch', () => {
      expect(store.list()).toEqual(paths);
      expect(store.getVisibleIndex(paths[256])).toBe(257);
    });
    expect(
      store.applyChildPatch(attempt, { operations: paths.map(add).reverse() })
    ).toBe(true);
  });
});
