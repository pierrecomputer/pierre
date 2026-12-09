import { expect, test } from '@playwright/test';

for (const engine of ['js', 'wasm']) {
  test(`${engine} opens a ready folder between ordered stream commits`, async ({
    page,
  }) => {
    await page.route('**/stream.html', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><div id="mount" style="height:300px"></div>',
      })
    );
    await page.goto('/stream.html');
    const stats = await page.evaluate(async (engine) => {
      const url = '/dist/index.js';
      const wasm = '/dist/wasm.js';
      const { FileTree, preparePresortedFileTreeInput } = (await import(
        url
      )) as typeof import('../../src');
      const { wasmEngine } = (await import(
        wasm
      )) as typeof import('../../src/wasm');
      const options = {
        engine: engine === 'wasm' ? wasmEngine : undefined,
        initialExpandedPaths: ['src/'],
      };
      const paths = Array.from({ length: 384 }, (_, i) => 'src/item' + i);
      const tree = new FileTree({
        ...options,
        preparedInput: preparePresortedFileTreeInput(['remote/', 'src/']),
        unloadedDirectories: ['remote/'],
      });
      tree.render({ containerWrapper: document.getElementById('mount')! });
      const batches: string[] = [];
      tree.loadOnExpand(() => Promise.resolve({ paths: ['remote/page.ts'] }));
      tree.onMutation('batch', (event) => {
        const edit = event.events[0];
        if (edit.operation !== 'add') return;
        batches.push(edit.path);
        if (batches.length === 1) {
          // Make the next stream commit ready before the remote page.
          queueMicrotask(() => {
            const dir = tree.getItem('remote/');
            if (dir != null && 'expand' in dir) dir.expand();
          });
        }
      });
      const run = tree.streamPaths(async function* () {
        yield await Promise.resolve(paths);
      });
      const result = await run.done;
      return {
        engine: tree.getFileTreeContainer()!.dataset.fileTreeEngine,
        first: batches.slice(0, 3),
        result,
      };
    }, engine);
    expect(stats.engine).toBe(engine);
    expect(stats.first).toEqual(['src/item0', 'remote/page.ts', 'src/item128']);
    expect(stats.result).toEqual({
      status: 'complete',
      committed: 384,
      lastPath: 'src/item383',
    });
    await expect(
      page.locator('[data-item-path="remote/page.ts"]')
    ).toBeVisible();
  });
}

test('stream reservation is visual only and releases on cancellation and completion', async ({
  page,
}) => {
  await page.route('**/reserve.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="mount" style="height:300px"></div>',
    })
  );
  await page.goto('/reserve.html');
  const fixture = await page.evaluateHandle(async () => {
    const url = '/dist/index.js';
    const { FileTree } = (await import(url)) as typeof import('../../src');
    const tree = new FileTree({ paths: ['a'], search: true });
    tree.render({ containerWrapper: document.getElementById('mount')! });
    let resume!: () => void;
    const gate = new Promise<void>((r) => {
      resume = r;
    });
    function start(estimatedVisibleRowCount = 400) {
      return tree.streamPaths(
        async function* () {
          await gate;
          yield Array.from({ length: 399 }, (_, i) => 'b' + i);
        },
        { estimatedVisibleRowCount }
      );
    }
    return { tree, resume, start, run: start() };
  });
  const pane = page.locator('[data-file-tree-virtualized-scroll]');
  const gap = page.locator('[data-file-tree-stream-gap]');
  await expect.poll(() => pane.evaluate((el) => el.scrollHeight)).toBe(12_000);
  expect(await fixture.evaluate((f) => f.tree.getVisibleCount())).toBe(1);
  await fixture.evaluate((f) => f.tree.setSearch('a'));
  await expect(gap).toHaveCount(0);
  await fixture.evaluate((f) => f.tree.closeSearch());
  await expect(gap).toBeVisible();
  // Cancel and replace a run in the same task. The old completion must
  // leave the replacement's (much larger) reservation alone.
  await fixture.evaluate(async (f) => {
    const old = f.run;
    old.cancel();
    f.run = f.start(2_000_000);
    await old.done;
  });
  await expect
    .poll(() => pane.evaluate((el) => el.scrollHeight))
    .toBeGreaterThan(1_000_000);
  await pane.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(gap).toBeInViewport();
  await fixture.evaluate(async (f) => {
    f.run.cancel();
    await f.run.done;
  });
  await expect(gap).toHaveCount(0);
  await expect(page.locator('[data-item-path="a"]')).toBeInViewport();
  await fixture.evaluate((f) => {
    f.run = f.start();
  });
  await expect.poll(() => pane.evaluate((el) => el.scrollHeight)).toBe(12_000);
  await pane.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(gap).toBeInViewport();
  await fixture.evaluate(async (f) => {
    f.resume();
    await f.run.done;
  });
  await expect(gap).toHaveCount(0);
  await expect(page.locator('[data-item-path="b398"]')).toBeInViewport();
  await fixture.evaluate((f) => f.tree.cleanUp());
});
