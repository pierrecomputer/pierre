import { beforeAll, describe, expect, spyOn, test } from 'bun:test';

import { ArrayId, Engine } from '../lib/engine';
import { init, PathStore } from '../lib/store';
import { compileEngine } from './_engine';

beforeAll(() => {
  init(compileEngine());
});

// Inspect the real store's array descriptor to detect a full hash build
// without timing assertions or a production diagnostics API.
function openStore(paths: readonly string[]) {
  const sync = spyOn(Engine.prototype, 'sync');
  try {
    const store = new PathStore({
      initialExpansion: 'open',
      preparedInput: PathStore.preparePresortedInput(paths),
    });
    const engine = sync.mock.contexts[0];
    if (!(engine instanceof Engine)) throw new Error('Missing Wasm engine');
    return { store, indexed: () => engine.base(ArrayId.chHash) !== 0 };
  } finally {
    sync.mockRestore();
  }
}

describe('Wasm lookups before the first structural edit', () => {
  test('repeated reads stay local, while distinct wide lookups switch to the hash', () => {
    const paths = Array.from({ length: 4096 }, (_, i) => 'dir/file' + i);
    const { store, indexed } = openStore(paths);
    expect(indexed()).toBe(false);
    for (let i = 0; i < 100; i++) {
      expect(store.getVisibleIndex(paths[0])).toBe(1);
      expect(store.getPathInfo(paths[0])?.path).toBe(paths[0]);
    }
    expect(indexed()).toBe(false);
    expect(store.getVisibleIndex(paths[1])).toBe(2);
    expect(indexed()).toBe(true);
    expect(store.getVisibleIndex(paths[0])).toBe(1);
  });

  test('uses exact names in caller order, including missing children and file parents', () => {
    const { store, indexed } = openStore([
      'b/雪\n\ud800',
      'b/aa',
      'a/other',
      ...Array.from({ length: 64 }, (_, i) => 'z/file' + i),
    ]);
    expect(store.getPathInfo('b/雪\n\ud800')?.path).toBe('b/雪\n\ud800');
    expect(store.getPathInfo('b/other')).toBeNull();
    expect(store.getPathInfo('b/aa/other')).toBeNull();
    expect(store.getPathInfo('a/other')?.path).toBe('a/other');
    store.collapse('b/');
    expect(store.getVisibleIndex('b/aa')).toBeNull();
    store.expand('b/');
    expect(store.getVisibleIndex('b/aa')).toBe(2);
    expect(indexed()).toBe(false);
  });

  test('removal establishes shadowing before unlinking the last sibling', () => {
    const { store, indexed } = openStore(['same/', 'same']);
    expect(store.getPathInfo('same')?.kind).toBe('file');
    expect(store.getPathInfo('same/')).toBeNull();
    expect(indexed()).toBe(false);
    store.remove('same');
    expect(indexed()).toBe(true);
    expect(store.getPathInfo('same/')).toBeNull();
    store.cleanup({ mode: 'stable' });
    expect(store.getPathInfo('same/')?.kind).toBe('directory');
  });

  test('edits and aggressive cleanup cannot reuse stale cached ids', () => {
    const { store, indexed } = openStore(['a', 'b']);
    expect(store.getPathInfo('b')?.path).toBe('b');
    expect(indexed()).toBe(false);
    store.move('b', 'c');
    expect(indexed()).toBe(true);
    store.add('b');
    store.cleanup({ mode: 'aggressive' });
    expect(store.getVisibleIndex('b')).toBe(1);
    expect(indexed()).toBe(false);
    store.add('new');
    expect(indexed()).toBe(true);
    expect(store.list()).toEqual(['a', 'b', 'c', 'new']);
  });
});
