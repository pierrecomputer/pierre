import { expect, test } from '@playwright/test';

for (const engine of ['js', 'wasm']) {
  test(`${engine} AOSP preview works before any downloaded rows arrive`, async ({
    page,
  }) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/aosp-files.json.gz', async (route) => {
      await held;
      await route.fulfill({ status: 503, body: '' });
    });
    try {
      await page.goto('/trees-dev/streaming?engine=' + engine);
      const pane = page.locator('[data-file-tree-virtualized-scroll]');
      await expect(page.locator('file-tree-container')).toHaveAttribute(
        'data-file-tree-engine',
        engine
      );
      await expect
        .poll(() => pane.evaluate((el) => el.scrollHeight))
        .toBeGreaterThan(1_000_000);
      const first = page
        .locator('button[data-item-path="art/adbconnection/adbconnection.cc"]')
        .first();
      await first.click();
      await expect(first).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('ArrowDown');
      await expect(
        page.locator('[data-item-path="art/adbconnection/adbconnection.h"]')
      ).toBeFocused();
      await pane.hover();
      await page.mouse.wheel(0, 3200);
      await expect
        .poll(() => pane.evaluate((el) => el.scrollTop))
        .toBeGreaterThan(1000);
      await expect(page.locator('[data-loaded]')).toHaveAttribute(
        'data-loaded',
        '1024'
      );
      await expect(page.locator('[data-waits]')).toHaveAttribute(
        'data-waits',
        '0'
      );
      await page.getByRole('button', { name: 'End', exact: true }).click();
      await expect(
        page.locator('[data-file-tree-stream-gap]')
      ).toBeInViewport();
      await expect(page.locator('[data-waits]')).toHaveAttribute(
        'data-waits',
        '1'
      );
      await page.getByRole('button', { name: 'Top', exact: true }).click();
      await expect(first).toBeInViewport();
    } finally {
      release();
    }
    await expect(
      page.getByRole('alert').filter({ hasText: '503' })
    ).toBeVisible();
    await expect
      .poll(() =>
        page
          .locator('[data-file-tree-virtualized-scroll]')
          .evaluate((el) => el.scrollHeight)
      )
      .toBeLessThan(100_000);
  });
}

// Opt in with the hydrated Git LFS asset. Keep machine-dependent timings
// diagnostic and verify that the real final file is reachable.
for (const engine of ['js', 'wasm']) {
  test(`@diagnostic ${engine} sustained scrolling and a far jump during AOSP ingestion`, async ({
    page,
  }) => {
    test.skip(
      process.env.TREES_AOSP_BENCH !== '1',
      'Requires full AOSP fixture'
    );
    test.setTimeout(120_000);
    const cpuRate = Number(process.env.TREES_AOSP_CPU_RATE ?? 1);
    const client = await page.context().newCDPSession(page);
    await client.send('Performance.enable');
    await client.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
    const taskTime = async () =>
      (await client.send('Performance.getMetrics')).metrics.find(
        (m) => m.name === 'TaskDuration'
      )!.value;
    await page.goto('/trees-dev/streaming?engine=' + engine);
    await expect(page.locator('file-tree-container')).toHaveAttribute(
      'data-file-tree-engine',
      engine
    );
    const pane = page.locator('[data-file-tree-virtualized-scroll]');
    await expect
      .poll(() => pane.evaluate((el) => el.scrollHeight))
      .toBeGreaterThan(1_000_000);
    // Scroll well beyond the preview at 15,000 px/s. Check the visible
    // range each frame without waiting for all of the data to arrive.
    const measure = async () => {
      const before = await taskTime();
      const samples = await pane.evaluate(async (el) => {
        let misses = 0;
        const frames: number[] = [];
        const start = performance.now();
        let previous = start;
        while (previous - start < 3_000) {
          await new Promise<void>((r) => requestAnimationFrame(() => r()));
          const now = performance.now();
          frames.push(now - previous);
          previous = now;
          if (
            el.querySelector('[data-file-tree-stream-gap]') != null ||
            el.querySelector('[data-item-path]') == null
          )
            misses++;
          el.scrollTop = (now - start) * 15;
        }
        frames.sort((a, b) => a - b);
        return {
          misses,
          frames: frames.length,
          p95: frames[Math.floor(frames.length * 0.95)],
          p99: frames[Math.floor(frames.length * 0.99)],
          top: el.scrollTop,
        };
      });
      return {
        ...samples,
        busyMs: Math.round(((await taskTime()) - before) * 1000),
      };
    };
    const scroll = await measure();
    const loaded = page.locator('[data-loaded]');
    const atJump = await loaded.getAttribute('data-loaded');
    await page.getByRole('button', { name: 'Halfway' }).click();
    await expect(loaded).toHaveAttribute('data-loaded', '1592568', {
      timeout: 90_000,
    });
    const stats = await loaded.evaluate((el) => el.parentElement?.innerText);
    await page.getByRole('button', { name: 'Top', exact: true }).click();
    await expect(
      page
        .locator('[data-item-path="art/adbconnection/adbconnection.cc"]')
        .first()
    ).toBeInViewport();
    const complete = await measure();
    console.log(
      JSON.stringify({ engine, cpuRate, scroll, complete, atJump, stats })
    );
    await page.getByRole('button', { name: 'End', exact: true }).click();
    await expect(
      page.locator('[data-item-path="trusty/vendor/google/aosp/pylintrc"]')
    ).toBeInViewport();
  });
}
