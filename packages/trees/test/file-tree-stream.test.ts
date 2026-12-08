import { describe, expect, test } from 'bun:test';

import { preparePresortedFileTreeInput } from '../src';
import { wasmEngine } from '../src/wasm';
import { loadFileTree } from './helpers/loadFileTree';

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
      expect(() =>
        tree.streamPaths(async function* () {
          yield [];
        })
      ).toThrow('already active');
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
      const result = await tree.streamPaths(async function* () {
        yield ['src/f2'];
        yield ['src/f10', 'src/f3'];
      }).done;
      expect(result).toMatchObject({
        status: 'error',
        committed: 1,
        lastPath: 'src/f2',
      });
      expect(tree.getItem('src/f10')).toBeNull();
      const resumed = await tree.streamPaths(
        async function* ({ after }) {
          expect(after).toBe('src/f2');
          yield ['src/f3', 'src/f10'];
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
        const run = tree.streamPaths(async function* () {
          yield paths;
        });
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
