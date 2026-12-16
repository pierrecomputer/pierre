import { expect, test } from 'bun:test';

import { preparePresortedFileTreeInput } from '../src';
import { wasmEngine } from '../src/wasm';
import { loadFileTree } from './helpers/loadFileTree';

const manifest = { version: 1, pathCount: 3, nodeCount: 5 } as const;
const listing = ' /a\n!.one\n /b\n!.two\n!.z🍂\n';
const encode = (s: string) => new TextEncoder().encode(s);
async function preview() {
  const FileTree = await loadFileTree();
  return new FileTree({
    engine: wasmEngine,
    preparedInput: preparePresortedFileTreeInput(['a/one', 'b/two']),
    initialExpansion: 'open',
    flattenEmptyDirectories: false,
  });
}

test('one atomic reset preserves preview focus, selection and toggles made during a load', async () => {
  const tree = await preview();
  const held = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let resets = 0;
  tree.onMutation('reset', () => {
    resets++;
  });
  const run = tree.loadCompactPaths(async function* () {
    for (const byte of encode(listing)) yield Uint8Array.of(byte);
    held.resolve();
    await resume.promise;
  }, manifest);
  await held.promise;
  expect(tree.getItem('b/z🍂')).toBeNull();
  const dir = tree.getItem('a/');
  if (dir != null && 'collapse' in dir) dir.collapse();
  tree.getItem('b/two')?.focus();
  tree.getItem('b/two')?.select();
  resume.resolve();
  expect(await run.done).toEqual({
    status: 'complete',
    committed: 1,
    lastPath: 'b/z🍂',
  });
  expect(tree.getFocusedPath()).toBe('b/two');
  expect(tree.getExpandedPaths()).toEqual(['b/']);
  expect(tree.getSelectedPaths()).toEqual(['b/two']);
  expect(resets).toBe(1);
  tree.cleanUp();
});

test('invalid or mismatched snapshots never replace the preview', async () => {
  const tree = await preview();
  for (const bytes of [
    encode(listing.slice(0, -1)),
    encode(listing.replace('one', 'old')),
    encode(listing.replace('z🍂', 'aaa')),
    encode(listing.replace('z🍂', 'two')),
    encode(listing.replace('z🍂', '\ue0001234')),
    encode(listing + ' .extra\n'),
    encode(listing.replace('!.z🍂', ' .a')),
    Uint8Array.of(32, 46, 255, 10),
  ]) {
    const run = tree.loadCompactPaths(async function* () {
      yield await Promise.resolve(bytes);
    }, manifest);
    expect((await run.done).status).toBe('error');
    expect(tree.getItem('a/one')).not.toBeNull();
    expect(tree.getItem('b/z🍂')).toBeNull();
  }
  tree.cleanUp();
});

test('edits, resets, folder loads and cleanup cancel a stalled source', async () => {
  for (const action of [
    'add',
    'remove',
    'move',
    'reset',
    'load',
    'destroy',
    'cancel',
  ]) {
    const tree = await preview();
    const entered = Promise.withResolvers<AbortSignal>();
    const resume = Promise.withResolvers<void>();
    const run = tree.loadCompactPaths(async function* ({ signal }) {
      entered.resolve(signal);
      await resume.promise;
      yield encode(listing);
    }, manifest);
    const signal = await entered.promise;
    expect(() =>
      tree.loadCompactPaths(() => {
        throw new Error();
      }, manifest)
    ).toThrow('already active');
    switch (action) {
      case 'add':
        tree.add('new');
        break;
      case 'remove':
        tree.remove('a/one');
        break;
      case 'move':
        tree.move('a/one', 'a/renamed');
        break;
      case 'load':
        tree.beginChildLoad('a');
        break;
      case 'reset':
        tree.resetPaths(['new']);
        break;
      case 'destroy':
        tree.cleanUp();
        break;
      default:
        run.cancel();
    }
    expect(signal.aborted).toBe(true);
    expect((await run.done).status).toBe('cancelled');
    resume.resolve();
    if (action === 'destroy') continue;
    expect(tree.getItem('b/z🍂')).toBeNull();
    if (action === 'add' || action === 'reset')
      expect(tree.getItem('new')).not.toBeNull();
    tree.cleanUp();
  }
});

test('bounded lookup includes collapsed files, handles path boundaries and rejects stale results', async () => {
  const tree = await preview();
  tree.setExpandedPaths([]);
  const { signal } = new AbortController();
  const find = (query: string) => tree.findFirstFile(query, signal);
  expect(await find('B/T')).toBe('b/two');
  expect(await find('B\\T')).toBe('b/two');
  expect(await find('A/')).toBe('a/one');
  expect(await find('wo')).toBe('b/two');
  expect(await find('one/two')).toBeNull();
  expect(tree.getExpandedPaths()).toEqual([]);
  const pending = find('two');
  tree.add('b/three');
  expect(await pending.catch((e) => String(e))).toContain('changed');
  expect(await find('three')).toBe('b/three');
  const abort = new AbortController();
  abort.abort();
  expect(
    await tree.findFirstFile('two', abort.signal).catch((e) => String(e))
  ).toContain('Abort');
  tree.cleanUp();
});

test('closed defaults, explicit empty folders and escaped records survive staging', async () => {
  const FileTree = await loadFileTree();
  const tree = new FileTree({
    engine: wasmEngine,
    preparedInput: preparePresortedFileTreeInput(['a/']),
    initialExpandedPaths: ['b/'],
  });
  const run = tree.loadCompactPaths(async function* () {
    yield await Promise.resolve(
      encode(' +a\n /b\n!.line\ue000000abreak\n /c\n!.other\n')
    );
  }, manifest);
  expect((await run.done).status).toBe('complete');
  expect(tree.getItem('a/')?.isDirectory()).toBe(true);
  expect(tree.getItem('b/line\nbreak')).not.toBeNull();
  expect(tree.getExpandedPaths()).toEqual(['b/']);
  expect(
    await tree.findFirstFile('c/other', new AbortController().signal)
  ).toBe('c/other');
  tree.cleanUp();
});

test('invalid manifests and unsupported previews leave the preview alone without pulling input', async () => {
  const FileTree = await loadFileTree();
  const js = new FileTree({ paths: ['seed'] });
  const tree = await preview();
  let pulled = false;
  const source = () => {
    pulled = true;
    throw new Error('unexpected pull');
  };
  expect((await js.loadCompactPaths(source, manifest).done).status).toBe(
    'error'
  );
  for (const nodeCount of [1, NaN, 4_000_001]) {
    expect(
      (await tree.loadCompactPaths(source, { ...manifest, nodeCount }).done)
        .status
    ).toBe('error');
  }
  const ordered = new FileTree({
    engine: wasmEngine,
    preparedInput: preparePresortedFileTreeInput(['a/one', 'b/two']),
    rootOrder: ['b'],
  });
  expect((await ordered.loadCompactPaths(source, manifest).done).status).toBe(
    'error'
  );
  expect(ordered.getVisibleRows(0, 0)[0].path).toBe('b/');
  ordered.cleanUp();
  expect(pulled).toBe(false);
  tree.cleanUp();
  js.cleanUp();
});

// The root, directory and final child fall into different forward and
// reverse index ranges. Compare distant rows and a subsequent mutation.
test('resumed index passes match a synchronous wide tree', async () => {
  const FileTree = await loadFileTree();
  const names = Array.from({ length: 70000 }, (_, i) => 'f' + i);
  const make = (files: readonly string[]) =>
    new FileTree({
      engine: wasmEngine,
      initialExpansion: 'open',
      preparedInput: preparePresortedFileTreeInput(
        files.map((name) => 'root/' + name)
      ),
    });
  const tree = make(names.slice(0, 1));
  const sync = make(names);
  const bytes = encode(
    ' /root\n' + names.map((name) => '!.' + name + '\n').join('')
  );
  const run = tree.loadCompactPaths(
    async function* () {
      for (let i = 0; i < bytes.length; i += 16000)
        yield await Promise.resolve(bytes.subarray(i, i + 16000));
    },
    { version: 1, pathCount: names.length, nodeCount: names.length + 1 }
  );
  expect((await run.done).status).toBe('complete');
  for (const model of [sync, tree]) model.add('root/f70000');
  expect(tree.getVisibleCount()).toBe(sync.getVisibleCount());
  for (const start of [0, 32766, 65535, 69998]) {
    expect(tree.getVisibleRows(start, start + 3)).toEqual(
      sync.getVisibleRows(start, start + 3)
    );
  }
  sync.cleanUp();
  tree.cleanUp();
});
