import { expect, test } from '@playwright/test';

test('changing the engine query resets the demo during a folder load', async ({
  page,
}) => {
  await page.goto('/trees-dev/folder-loading?engine=wasm');
  const src = page.locator('button[data-type="item"][data-item-path="src/"]');
  await src.click();
  await expect(page.getByText('Page 2 paused')).toBeVisible();

  // Change the query without reloading the document, as the sidebar does.
  await page.evaluate(() =>
    window.history.replaceState(null, '', window.location.pathname)
  );
  await expect(page.getByText('0 requests', { exact: true })).toBeVisible();
  await expect(src).toHaveAttribute('aria-expanded', 'false');
  await src.click();
  await expect(page.getByText('Page 2 paused')).toBeVisible();
});

for (const engine of ['JS', 'Wasm']) {
  for (const workload of ['idle', 'streaming']) {
    test(`${engine} navigates a partial folder while ${workload}`, async ({
      page,
    }) => {
      const row = (path: string) =>
        page.locator(`button[data-type="item"][data-item-path="${path}"]`);
      if (engine === 'Wasm') {
        // A silent fallback would turn this into a second JS measurement.
        await page.addInitScript(() => {
          WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
            construct(target, args) {
              const instance = Reflect.construct(
                target,
                args
              ) as WebAssembly.Instance;
              if ('ingest' in instance.exports)
                performance.mark('trees:wasm-instance');
              return instance;
            },
          });
        });
      }
      await page.goto(
        '/trees-dev/folder-loading' + (engine === 'Wasm' ? '?engine=wasm' : '')
      );
      if (engine === 'Wasm') {
        await page.waitForFunction(
          () => performance.getEntriesByName('trees:wasm-instance').length > 0
        );
      }
      await expect(row('src/')).toBeVisible();

      // Time through the first rendering opportunity after DOM insertion/focus.
      // These are paint proxies, not compositor timestamps or CI thresholds.
      const timings = await page.evaluateHandle(() => {
        const stats = { pageMs: 0, keyMs: 0, longTasks: 0 };
        const root = document.querySelector('file-tree-container')!.shadowRoot!;
        const afterFrame = (fn: () => void) =>
          requestAnimationFrame(() => setTimeout(fn, 0));
        const rows = new MutationObserver(() => {
          if (root.querySelector('[data-item-path="src/main.ts"]') == null)
            return;
          rows.disconnect();
          const ready = performance.getEntriesByName(
            'trees:first-page-ready'
          )[0].startTime;
          afterFrame(() => {
            stats.pageMs = performance.now() - ready;
          });
        });
        rows.observe(root, { subtree: true, childList: true });
        root.addEventListener(
          'keydown',
          (event) => {
            const start = event.timeStamp;
            root.addEventListener(
              'focusin',
              () =>
                afterFrame(() => {
                  stats.keyMs = performance.now() - start;
                }),
              { once: true }
            );
          },
          { once: true, capture: true }
        );
        new PerformanceObserver((list) => {
          stats.longTasks += list.getEntries().length;
        }).observe({ type: 'longtask' });
        return stats;
      });

      const progress = page.locator('[data-streamed]');
      if (workload === 'streaming') {
        await page.getByRole('button', { name: 'Stream vendor/' }).click();
        await expect(progress).not.toHaveAttribute('data-streamed', '0');
      }
      await row('src/').click();
      await expect(page.getByText('Page 2 paused')).toBeVisible();
      await expect(row('src/')).toHaveAttribute('aria-busy', 'true');
      await row('src/').press('ArrowDown');
      await expect(row('src/lib/')).toBeFocused();
      await row('src/main.ts').click();
      await row('src/main.ts').press('ArrowLeft');
      await expect(row('src/')).toBeFocused();
      await row('src/').press('ArrowLeft');
      await expect(row('src/')).toHaveAttribute('aria-expanded', 'false');
      const anchor = await row('src/').boundingBox();
      // Deliver a transport reply without moving DOM focus out of the tree.
      await page
        .getByRole('button', { name: 'Release page' })
        .dispatchEvent('click');
      await expect(page.getByText('Complete', { exact: true })).toBeVisible();
      await expect(row('src/')).toBeFocused();
      await expect(row('src/')).toHaveAttribute('aria-expanded', 'false');
      expect((await row('src/').boundingBox())?.y).toBe(anchor?.y);
      await row('src/').press('ArrowRight');
      await expect(row('src/util.ts')).toBeVisible();
      await expect(row('src/main.ts')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByText('2 requests')).toBeVisible();
      if (workload === 'streaming')
        await expect(progress).toHaveAttribute('data-streamed', '16384');
      const stats = await timings.jsonValue();
      expect(stats.pageMs).toBeGreaterThan(0);
      expect(stats.keyMs).toBeGreaterThan(0);
      console.log(engine, workload, JSON.stringify(stats));
    });
  }
}
