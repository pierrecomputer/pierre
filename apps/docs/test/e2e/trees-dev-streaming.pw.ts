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

// Hold the network while the real preview changes. Measure release through
// the first rendering opportunity after publication, including validation.
for (const bulk of [false, true]) {
  const mode = bulk ? 'compact' : 'progressive';
  test(`@diagnostic ${mode} AOSP publishes behind a selected, scrolled preview`, async ({
    page,
  }) => {
    test.skip(
      process.env.TREES_AOSP_BENCH !== '1',
      'Requires full AOSP fixtures'
    );
    test.setTimeout(90_000);
    const rate = Number(process.env.TREES_AOSP_CPU_RATE ?? 1);
    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      bulk ? '**/aosp-compact.gz' : '**/aosp-files.json.gz',
      async (route) => {
        await held;
        await route.continue();
      }
    );
    const pane = page.locator('[data-file-tree-virtualized-scroll]');
    const first = page
      .locator('button[data-item-path="art/adbconnection/adbconnection.cc"]')
      .first();
    try {
      await page.goto(
        '/trees-dev/streaming?engine=wasm' + (bulk ? '&bulk=1' : '')
      );
      await expect
        .poll(() => pane.evaluate((el) => el.scrollHeight))
        .toBeGreaterThan(1_000_000);
      await first.click();
      await expect(first).toHaveAttribute('aria-selected', 'true');
      await page.getByRole('button', { name: 'End', exact: true }).click();
      await expect(
        page.locator('[data-file-tree-stream-gap]')
      ).toBeInViewport();
      await page.evaluate(() => {
        performance.mark('release');
      });
    } finally {
      release();
    }
    const timing = await page.evaluate(async () => {
      const start = performance.getEntriesByName('release')[0].startTime;
      let previous = start,
        maxGap = 0;
      do {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve())
        );
        const now = performance.now();
        maxGap = Math.max(maxGap, now - previous);
        previous = now;
        if (now - start > 75000)
          throw new Error(document.body.innerText.slice(-1200));
      } while (
        document.querySelector('[data-loaded]')?.getAttribute('data-loaded') !==
          '1592568' ||
        document
          .querySelector('file-tree-container')
          ?.shadowRoot?.querySelector(
            '[data-item-path="trusty/vendor/google/aosp/pylintrc"]'
          ) == null
      );
      return { elapsed: previous - start, maxGap };
    });
    console.log(JSON.stringify({ mode, rate, ...timing }));
    await expect(
      page.locator('[data-item-path="trusty/vendor/google/aosp/pylintrc"]')
    ).toBeInViewport();
    await page.getByRole('button', { name: 'Top', exact: true }).click();
    await expect(first).toHaveAttribute('aria-selected', 'true');
    if (!bulk) return;
    const path = 'trusty/vendor/google/aosp/pylintrc';
    await page.getByRole('textbox', { name: 'File path contains' }).fill(path);
    await page.getByRole('button', { name: 'Find first file' }).click();
    await expect(page.locator('output')).toContainText(path);
    console.log('Cold lookup', await page.locator('output').innerText());
    await expect(
      page.locator('[data-item-path="trusty/vendor/google/aosp/pylintrc"]')
    ).toBeInViewport();
  });
}

test('@diagnostic compact AOSP keeps a folded preview and the current scroll position', async ({
  page,
}) => {
  test.skip(
    process.env.TREES_AOSP_BENCH !== '1',
    'Requires compact AOSP fixture'
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/aosp-compact.gz', async (route) => {
    await held;
    await route.continue();
  });
  const pane = page.locator('[data-file-tree-virtualized-scroll]');
  const folder = page
    .locator('button[data-item-path="art/adbconnection/"]:visible')
    .first();
  let top = 0;
  try {
    await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
    await expect
      .poll(() => pane.evaluate((el) => el.scrollHeight))
      .toBeGreaterThan(1_000_000);
    await folder.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await pane.evaluate((el) => {
      el.scrollTop = 3200;
    });
    top = await pane.evaluate((el) => el.scrollTop);
  } finally {
    release();
  }
  await expect(page.locator('[data-loaded]')).toHaveAttribute(
    'data-loaded',
    '1592568'
  );
  expect(await pane.evaluate((el) => el.scrollTop)).toBe(top);
  await page.getByRole('button', { name: 'Top', exact: true }).click();
  await expect(folder).toHaveAttribute('aria-expanded', 'false');
});

test('a mismatched compact revision releases the reserved range and keeps the preview', async ({
  page,
}) => {
  const { gzipSync } = await import('node:zlib');
  await page.route('**/aosp-compact.gz', (route) =>
    route.fulfill({ body: gzipSync(' .stale\n') })
  );
  await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
  await expect(
    page.getByRole('alert').filter({ hasText: 'revision differs' })
  ).toBeVisible();
  await expect(page.locator('[data-loaded]')).toHaveAttribute(
    'data-loaded',
    '1024'
  );
  await expect
    .poll(() =>
      page
        .locator('[data-file-tree-virtualized-scroll]')
        .evaluate((el) => el.scrollHeight)
    )
    .toBeLessThan(100_000);
});
