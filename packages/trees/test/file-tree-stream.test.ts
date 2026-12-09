import { describe, expect, test } from 'bun:test';

import { preparePresortedFileTreeInput } from '../src';
import { wasmEngine } from '../src/wasm';
import { loadFileTree } from './helpers/loadFileTree';

// Feed fixed chunks through the same async iterator contract as a remote source.
async function* chunks(...pages: string[][]) {
  for (const page of pages) yield await Promise.resolve(page);
}

for (const engine of [undefined, wasmEngine]) {
  describe(engine == null ? 'JS streaming' : 'Wasm streaming', () => {
    const options = {
      engine,
      preparedInput: preparePresortedFileTreeInput(['seed']),
      initialExpansion: 'open' as const,
    };
    test('publishes bounded readable commits before pulling the next chunk', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      const paths = [
        'empty/',
        ...Array.from({ length: 300 }, (_, i) => 'src/file' + i),
      ];
      const sizes: number[] = [];
      tree.onMutation('batch', (event) => sizes.push(event.events.length));
      const stalled = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const run = tree.streamPaths(async function* () {
        yield paths;
        stalled.resolve();
        await resume.promise;
        yield ['tail'];
      });
      expect(() => tree.streamPaths(() => chunks())).toThrow('already active');
      await stalled.promise;
      expect(sizes).toEqual([128, 128, 45]);
      tree.getItem('src/file200')?.focus();
      tree.getItem('src/file200')?.select();
      resume.resolve();
      expect(await run.done).toEqual({
        status: 'complete',
        committed: 302,
        lastPath: 'tail',
      });
      const reference = new FileTree({
        ...options,
        preparedInput: preparePresortedFileTreeInput([
          ...paths,
          'seed',
          'tail',
        ]),
      });
      reference.getItem('src/file200')?.focus();
      reference.getItem('src/file200')?.select();
      expect(tree.getVisibleRows(0, 400)).toEqual(
        reference.getVisibleRows(0, 400)
      );
      reference.cleanUp();
      tree.cleanUp();
    });
    test('failed commits keep their checkpoint and resume in natural order', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      const result = await tree.streamPaths(() =>
        chunks(['src/f2'], ['src/f10', 'src/f3'])
      ).done;
      expect(result).toMatchObject({
        status: 'error',
        committed: 1,
        lastPath: 'src/f2',
      });
      expect(tree.getItem('src/f10')).toBeNull();
      const resumed = await tree.streamPaths(
        ({ after }) => {
          expect(after).toBe('src/f2');
          return chunks(['src/f3', 'src/f10']);
        },
        { after: result.lastPath }
      ).done;
      expect(resumed).toEqual({
        status: 'complete',
        committed: 2,
        lastPath: 'src/f10',
      });
      tree.cleanUp();
    });
    test('invalid paths, collisions and oversized chunks publish no partial batch', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      for (const paths of [
        ['a', 'seed'],
        ['a', 'a'],
        ['a/child', 'a'],
        ['a/', 'a'],
        ['a/', 'seed/child'],
        ['a//b'],
        [''],
        ['a'.repeat(262145)],
        Array<string>(4097).fill('a'),
      ]) {
        const run = tree.streamPaths(() => chunks(paths));
        expect(await run.done).toMatchObject({ status: 'error', committed: 0 });
        expect(tree.getVisibleCount()).toBe(1);
      }
      tree.cleanUp();
    });
    test('rechecks concurrent additions and reports producer failures at the last commit', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      const outcome = await tree.streamPaths(async function* () {
        yield ['a'];
        await Promise.resolve();
        tree.add('c');
        yield ['b', 'c'];
      }).done;
      expect(outcome).toMatchObject({
        status: 'error',
        committed: 1,
        lastPath: 'a',
      });
      expect(tree.getItem('b')).toBeNull();
      const error = new Error('offline');
      const retry = tree.streamPaths(
        async function* () {
          yield ['b'];
          await Promise.resolve();
          throw error;
        },
        { after: outcome.lastPath }
      );
      expect(await retry.done).toEqual({
        status: 'error',
        error,
        committed: 1,
        lastPath: 'b',
      });
      tree.cleanUp();
    });

    test('resumes past a committed batch even when a subscriber throws', async () => {
      const FileTree = await loadFileTree();
      const tree = new FileTree(options);
      const error = new Error('subscriber failed');
      const batches: number[] = [];
      const unsubscribe = tree.onMutation('batch', (event) => {
        batches.push(event.events.length);
        if (batches.length === 2) throw error;
      });
      const paths = Array.from({ length: 300 }, (_, i) => 'src/f' + i);
      async function* source({ after }: { after?: string }) {
        yield await Promise.resolve(
          paths.slice(after == null ? 0 : paths.indexOf(after) + 1)
        );
      }
      const result = await tree.streamPaths(source).done;
      unsubscribe();
      expect(batches).toEqual([128, 128]);
      expect(result).toEqual({
        status: 'error',
        error,
        committed: 256,
        lastPath: paths[255],
      });
      expect(tree.getItem(paths[255])).not.toBeNull();
      expect(tree.getItem(paths[256])).toBeNull();
      expect(
        await tree.streamPaths(source, { after: result.lastPath }).done
      ).toEqual({
        status: 'complete',
        committed: 44,
        lastPath: paths[299],
      });
      tree.cleanUp();
    });

    for (const action of ['cancel', 'reset', 'remove', 'move', 'destroy']) {
      test(`${action} settles even when the producer ignores abort`, async () => {
        const FileTree = await loadFileTree();
        const tree = new FileTree(options);
        const paused = Promise.withResolvers<AbortSignal>();
        const late = Promise.withResolvers<void>();
        const run = tree.streamPaths(async function* ({ signal }) {
          yield ['a'];
          paused.resolve(signal);
          await late.promise;
          yield ['late'];
        });
        const signal = await paused.promise;
        if (action === 'reset') tree.resetPaths(options);
        else if (action === 'remove')
          tree.batch([{ type: 'remove', path: 'seed' }]);
        else if (action === 'move') tree.move('seed', 'other');
        else if (action === 'destroy') tree.cleanUp();
        else run.cancel();
        expect(signal.aborted).toBe(true);
        expect(await run.done).toEqual({
          status: 'cancelled',
          committed: 1,
          lastPath: 'a',
        });
        late.resolve();
        await Bun.sleep(0);
        if (action !== 'destroy') {
          expect(tree.getItem('late')).toBeNull();
          tree.cleanUp();
        }
      });
    }
  });
}
