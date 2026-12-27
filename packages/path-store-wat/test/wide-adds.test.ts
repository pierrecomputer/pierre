import type { PathStoreEvent, PathStoreOperation } from '@pierre/path-store';
import { beforeAll, describe, expect, test } from 'bun:test';

import { init, PathStore } from '../lib/store';
import { compileEngine } from './_engine';

beforeAll(() => {
  init(compileEngine());
});

function add(path: string): PathStoreOperation {
  return { path, type: 'add' };
}

describe('Wasm wide directory additions', () => {
  test('appends maintain visible sums across chunk growth, removal and reuse', () => {
    const store = new PathStore({ initialExpansion: 'open' });
    for (let i = 0; i < 1025; i++) {
      store.add(`wide/dir${i}/leaf`);
    }
    store.collapse('wide/dir128/');
    expect(store.getVisibleIndex('wide/dir1024/leaf')).toBe(2049);
    store.remove('wide/dir1024/', { recursive: true });
    for (let i = 1024; i <= 1056; i++) {
      store.add(`wide/dir${i}/leaf`);
    }
    expect(store.getVisibleIndex('wide/dir1056/leaf')).toBe(2113);
    expect(store.getVisibleSlice(2113, 2113)[0]?.path).toBe(
      'wide/dir1056/leaf'
    );
  });

  test('preserves pinned roots through wide batch merges and both cleanup modes', () => {
    const paths = Array.from({ length: 256 }, (_, i) => 'file' + i);
    const store = new PathStore({ paths, presorted: true }, [
      'missing',
      'file250',
      'late',
    ]);
    expect(store.getVisibleIndex('file250')).toBe(0);
    store.batch([add('dir/file'), add('late'), add('abc')]);
    const expected = [
      'file250',
      'late',
      'dir/file',
      'abc',
      ...paths.filter((path) => path !== 'file250'),
    ];
    expect(store.list()).toEqual(expected);
    for (const mode of ['stable', 'aggressive'] as const) {
      store.cleanup({ mode });
      expect(store.list()).toEqual(expected);
      store.add('missing');
      expect(store.getVisibleIndex('missing')).toBe(0);
      expect(store.getVisibleIndex('file249')).toBe(254);
      store.remove('missing');
    }
  });

  test('merging multiple wide directories preserves eager IDs, rows and events', () => {
    const paths = Array.from({ length: 256 }, (_, i) => `wide/file${2 * i}`);
    const options = {
      initialExpansion: 'open' as const,
      preparedInput: PathStore.preparePresortedInput(paths),
    };
    const eager = new PathStore(options);
    const batched = new PathStore(options);
    const operations: PathStoreOperation[] = [];
    for (let i = 255; i >= 0; i--) {
      operations.push(add(`wide/file${2 * i + 1}`), add(`other/dir${i}/leaf`));
    }
    operations.push(
      add('other/dir7/second'),
      { type: 'move', from: 'other/dir7/', to: 'wide/dir7/' },
      add('wide/aaa'),
      { type: 'remove', path: 'wide/file10' },
      add('wide/file10')
    );
    const events: PathStoreEvent[] = [];
    eager.on('*', (event) => events.push(event));
    eager.batch(() => {
      for (const operation of operations) {
        if (operation.type === 'add') eager.add(operation.path);
        else if (operation.type === 'move')
          eager.move(operation.from, operation.to);
        else eager.remove(operation.path);
      }
    });
    const actual: PathStoreEvent[] = [];
    batched.on('*', (event) => actual.push(event));
    batched.on('batch', () => expect(batched.list()).toEqual(eager.list()));
    batched.batch(operations);
    expect(actual).toEqual(events);
    const rows = eager.getVisibleSlice(0, eager.getVisibleCount() - 1);
    expect(batched.getVisibleSlice(0, batched.getVisibleCount() - 1)).toEqual(
      rows
    );
    for (const [index, row] of rows.entries()) {
      expect(batched.getVisibleIndex(row.path)).toBe(index);
    }
  });

  test('failed batches keep earlier additions ordered without notification', () => {
    const paths = Array.from({ length: 257 }, (_, i) => `wide/file${i}`);
    const store = new PathStore({ initialExpansion: 'open' });
    const events: PathStoreEvent[] = [];
    store.on('*', (event) => events.push(event));
    expect(() =>
      store.batch([...paths.map(add).reverse(), add(paths[0])])
    ).toThrow('Path already exists');
    expect(events).toEqual([]);
    expect(store.list()).toEqual(paths);
    expect(store.getVisibleIndex(paths[128])).toBe(129);
    store.add('wide/aaa');
    expect(store.getVisibleIndex(paths[128])).toBe(130);
  });

  test('callback batches expose each insertion in order', () => {
    const store = new PathStore({ initialExpansion: 'open' });
    store.batch(() => {
      for (let i = 256; i >= 0; i--) {
        const path = `wide/file${i}`;
        store.add(path);
        expect(store.getVisibleIndex(path)).toBe(1);
      }
    });
  });

  test('custom sorting keeps equal siblings in insertion order', () => {
    const store = new PathStore({
      sort: (a, b) => a.basename.length - b.basename.length,
    });
    const paths = Array.from({ length: 257 }, (_, i) => `wide/file${256 - i}`);
    store.batch(paths.map(add));
    expect(store.list()).toEqual(paths.sort((a, b) => a.length - b.length));
  });

  test('child patches are ordered before notification', () => {
    const store = new PathStore({ paths: ['wide/'], initialExpansion: 'open' });
    store.markDirectoryUnloaded('wide/');
    const attempt = store.beginChildLoad('wide/');
    const paths = Array.from({ length: 257 }, (_, i) => `wide/file${i}`);
    store.on('apply-child-patch', () => {
      expect(store.list()).toEqual(paths);
      expect(store.getVisibleIndex(paths[256])).toBe(257);
    });
    expect(
      store.applyChildPatch(attempt, { operations: paths.map(add).reverse() })
    ).toBe(true);
  });
});
