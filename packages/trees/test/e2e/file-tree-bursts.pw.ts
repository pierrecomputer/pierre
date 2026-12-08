import { expect, test } from '@playwright/test';

// Run serially with --workers=1 --repeat-each=5 for comparable timings.
// Timing ends after the next rendering opportunity and is a paint proxy.
for (const engine of ['js', 'wasm']) {
  for (const order of ['tail', 'scattered']) {
    test(`@diagnostic ${engine} ${order} bursts during search and expansion`, async ({
      page,
    }) => {
      await page.route('**/bursts.html', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><div style="height:300px" id="mount"></div>',
        })
      );
      await page.goto('/bursts.html');
      const fixture = await page.evaluateHandle(
        async ({ engine, order }) => {
          const url = '/dist/index.js';
          const wasmUrl = '/dist/wasm.js';
          const { FileTree, preparePresortedFileTreeInput } = (await import(
            url
          )) as typeof import('../../src');
          const { wasmEngine } = (await import(
            wasmUrl
          )) as typeof import('../../src/wasm');
          const path = (n: number) =>
            'src/f' + String(n).padStart(6, '0') + '.ts';
          const count = 100_000;
          const tree = new FileTree({
            engine: engine === 'wasm' ? wasmEngine : undefined,
            preparedInput: preparePresortedFileTreeInput([
              'remote/',
              ...Array.from({ length: count }, (_, i) => path(2 * i)),
            ]),
            initialExpandedPaths: ['src/'],
            unloadedDirectories: ['remote/'],
            search: true,
          });
          tree.render({ containerWrapper: document.getElementById('mount')! });
          let requests = 0;
          tree.loadOnExpand(() => {
            requests++;
            return Promise.resolve({ paths: ['remote/page.ts'] });
          });
          tree.openSearch('f1000');
          const groups = Array.from({ length: 32 }, (_, p) =>
            Array.from({ length: 128 }, (_, i) => {
              const j = 128 * p + i;
              return {
                type: 'add' as const,
                path: path(
                  order === 'tail'
                    ? 2 * count + j
                    : 2 * ((j * 7919) % count) + 1
                ),
              };
            })
          );
          const root = tree.getFileTreeContainer()!.shadowRoot!;
          let offset = 0;
          let result: Promise<{ frameMs: number; commits: number[] }>;

          // Start the burst at the input event so fast machines cannot finish
          // it before Playwright sends the key. Yield one task per commit.
          function arm(type: string, length: number) {
            result = new Promise((resolve, reject) => {
              root.addEventListener(
                type,
                (event) => {
                  const frame = new Promise<number>((done) =>
                    requestAnimationFrame(() =>
                      setTimeout(
                        () => done(performance.now() - event.timeStamp),
                        0
                      )
                    )
                  );
                  async function burst() {
                    const commits: number[] = [];
                    for (let i = 0; i < length; i++) {
                      await new Promise<void>((done) => setTimeout(done, 0));
                      const start = performance.now();
                      tree.batch(groups[offset++]);
                      commits.push(performance.now() - start);
                    }
                    return { frameMs: await frame, commits };
                  }
                  void burst().then(resolve, reject);
                },
                { once: true, capture: true }
              );
            });
          }
          return { arm, finish: () => result, tree, requests: () => requests };
        },
        { engine, order }
      );
      await expect(page.locator('file-tree-container')).toHaveAttribute(
        'data-file-tree-engine',
        engine
      );
      const input = page.locator('[data-file-tree-search-input]');
      await fixture.evaluate((f) => f.arm('input', 8));
      await input.press('End');
      await input.press('0');
      const typing = await fixture.evaluate((f) => f.finish());
      await expect(input).toHaveValue('f10000');
      const before = await fixture.evaluate((f) => f.tree.getFocusedPath());
      await fixture.evaluate((f) => f.arm('keydown', 8));
      await input.press('ArrowDown');
      const navigation = await fixture.evaluate((f) => f.finish());
      await expect(input).toBeFocused();
      expect(await fixture.evaluate((f) => f.tree.getFocusedPath())).not.toBe(
        before
      );
      await fixture.evaluate((f) => {
        f.tree.closeSearch();
        f.tree.getItem('remote/')?.focus();
        f.arm('click', 16);
      });
      await page.locator('[data-item-path="remote/"]').click();
      const open = await fixture.evaluate((f) => f.finish());
      await expect(
        page.locator('[data-item-path="remote/page.ts"]')
      ).toBeVisible();
      expect(await fixture.evaluate((f) => f.requests())).toBe(1);
      expect(await fixture.evaluate((f) => f.tree.getVisibleCount())).toBe(
        104099
      );
      console.log(JSON.stringify({ engine, order, typing, navigation, open }));
    });
  }
}
