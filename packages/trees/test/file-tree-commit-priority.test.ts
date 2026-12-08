import { expect, test } from 'bun:test';

import {
  type FileTreeChildPageResult,
  preparePresortedFileTreeInput,
} from '../src';
import { ReadyCommits } from '../src/model/readyCommits';
import { wasmEngine } from '../src/wasm';
import { loadFileTree } from './helpers/loadFileTree';

test('promotes reopened rows, preserves FIFO and bounds foreground streaks', async () => {
  const open = new Set<string>();
  const queue = new ReadyCommits((path) => open.has(path));
  const order: string[] = [];
  const signal = new AbortController().signal;
  const turns = [undefined, 'hidden', 'a', 'b', 'c', 'd', 'e'].map((path) =>
    queue.wait(signal, path).then(() => order.push(path ?? 'stream'))
  );
  for (const path of ['a', 'b', 'c', 'd', 'e']) open.add(path);
  await Promise.all(turns);
  expect(order).toEqual(['a', 'b', 'c', 'd', 'stream', 'e', 'hidden']);
});

for (const engine of [undefined, wasmEngine]) {
  const name = engine == null ? 'JS' : 'Wasm';
  test(`${name} lets ready folders and the stream bypass a stalled listing`, async () => {
    const FileTree = await loadFileTree();
    const folders = ['a/', 'b/', 'c/', 'd/', 'e/', 'slow/'];
    const tree = new FileTree({
      engine,
      preparedInput: preparePresortedFileTreeInput(folders),
      unloadedDirectories: folders,
      initialExpandedPaths: folders,
    });
    const slow = Promise.withResolvers<FileTreeChildPageResult>();
    const commits: string[] = [];
    tree.onMutation('batch', (event) => {
      const edit = event.events[0];
      if (edit.operation === 'add') commits.push(edit.path);
    });
    tree.loadOnExpand((path) =>
      path === 'slow/'
        ? slow.promise
        : Promise.resolve({ paths: [path + 'item'] })
    );
    const run = tree.streamPaths(async function* () {
      yield await Promise.resolve(
        Array.from({ length: 256 }, (_, i) => 'file' + i)
      );
    });
    expect((await run.done).status).toBe('complete');
    expect(commits).toEqual([
      'a/item',
      'b/item',
      'c/item',
      'd/item',
      'file0',
      'e/item',
      'file128',
    ]);
    tree.cleanUp();
    slow.resolve({ paths: ['slow/late'] });
  });
  test(`${name} ignores already queued pages on reset`, async () => {
    const FileTree = await loadFileTree();
    const tree = new FileTree({
      engine,
      preparedInput: preparePresortedFileTreeInput(['src/']),
      initialExpandedPaths: ['src/'],
      unloadedDirectories: ['src/'],
    });
    const ready = Promise.withResolvers<void>();
    const run = tree.streamPaths(async function* () {
      yield await Promise.resolve(['stale']);
    });
    tree.loadOnExpand(() => {
      ready.resolve();
      return Promise.resolve({ paths: ['src/late'] });
    });
    await ready.promise;
    await Promise.resolve();
    tree.resetPaths({ preparedInput: preparePresortedFileTreeInput(['src/']) });
    expect((await run.done).status).toBe('cancelled');
    await Bun.sleep(2);
    expect(tree.getItem('src/late')).toBeNull();
    expect(tree.getItem('stale')).toBeNull();
    tree.cleanUp();
  });
}
