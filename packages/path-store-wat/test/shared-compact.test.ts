import { expect, test } from 'bun:test';

import { encodePreorder } from '../lib/encodeCompact';
import { PathStore } from '../lib/store';
import { handoffEngine, sharedEngine, transformWat } from '../scripts/build';
import { compileEngine } from './_engine';

const compiled = new WebAssembly.Module(
  sharedEngine(
    handoffEngine(
      transformWat(new URL('../src/path-store.wat', import.meta.url)).code
    )
  )
);
const paths = ['one/a', 'two/folder/', 'two/z🍂'];
const listing = { pathCount: 3, nodeCount: 5, version: 1 } as const;

async function* chunks(input: string[]) {
  for (const byte of encodePreorder(input))
    yield await Promise.resolve(Uint8Array.of(byte));
}

function stage(input: string[]) {
  const preview = new PathStore({
    module: compileEngine(),
    paths: paths.slice(0, 1),
    initialExpansion: 'open',
    flattenEmptyDirectories: false,
  });
  return preview.stageCompact(
    chunks([]),
    listing,
    { initialExpansion: 'open' },
    async () => {},
    async (request) =>
      PathStore.buildShared(
        compiled,
        new WebAssembly.Memory({ initial: 4, maximum: 32767, shared: true }),
        request,
        chunks(input)
      )
  );
}

test('adopt a shared model, then expand, collapse and edit on its sole owner', async () => {
  const { store, lastPath } = await stage(paths);
  expect(store.list()).toEqual(paths);
  expect(lastPath).toBe(paths[2]);
  expect(store.getVisibleCount()).toBe(5);
  store.collapse('two/');
  expect(store.getVisibleCount()).toBe(3);
  store.expand('two/');
  store.add('two/zz🌟');
  expect(store.getVisibleCount()).toBe(6);
  expect(store.list()).toEqual(PathStore.preparePaths([...paths, 'two/zz🌟']));
});

test('worker order validation and main preview validation both gate publication', async () => {
  const failure = async (input: string[]) => {
    try {
      await stage(input);
      return '';
    } catch (error) {
      return String(error);
    }
  };
  expect(await failure(['one/a', 'two/b', 'two/a'])).toContain('out-of-order');
  expect(await failure(['one/b', 'two/a', 'two/c'])).toContain(
    'differs from preview'
  );
});

test('adopted stores can stage another load without a worker', async () => {
  const { store } = await stage(paths);
  const next = await store.stageCompact(
    chunks(paths),
    listing,
    { initialExpansion: 'open' },
    async () => {}
  );
  expect(next.store.list()).toEqual(paths);
});
