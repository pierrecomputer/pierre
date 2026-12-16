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

test('a cached worker bootstrap missing its isolation header falls back to a verified build', async ({
  page,
  request,
}) => {
  const bootstrap = /\/turbopack-worker-[^/]+\.js(?:\?|$)/;
  const response = page.waitForRequest(bootstrap);
  // Model an immutable response cached before the demo enabled isolation.
  await page.route(bootstrap, async (route) => {
    const original = await route.fetch();
    const headers = original.headers();
    delete headers['cross-origin-embedder-policy'];
    await route.fulfill({ response: original, headers });
  });
  await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
  const url = (await response).url();
  // A fresh prefetch must receive the header even without Sec-Fetch-Dest.
  const prefetched = await request.get(url);
  expect(prefetched.headers()['cross-origin-embedder-policy']).toBe(
    'credentialless'
  );
  await expect(page.locator('[data-loaded]')).toHaveAttribute(
    'data-loaded',
    '1592568'
  );
  await expect(page.getByText(/Main-thread index/)).toBeVisible();

  await page.unroute(bootstrap);
  await page.getByRole('button', { name: 'Replay' }).click();
  await expect(page.getByText(/Worker index/)).toBeVisible();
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

test('a failed compact request keeps deep preview focus and scroll until replay', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/aosp-compact.gz', async (route) => {
    await held;
    await route.fulfill({ status: 503, body: '' });
  });
  const pane = page.locator('[data-file-tree-virtualized-scroll]');
  const file = page
    .locator('button[data-item-path="art/runtime/gc/space/image_space.cc"]')
    .first();
  try {
    await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
    await pane.hover();
    await page.mouse.wheel(0, 38_400);
    await expect(file).toBeInViewport();
    await file.click();
    await expect(file).toBeFocused();
  } finally {
    release();
  }
  await expect(
    page.getByRole('alert').filter({ hasText: '503' })
  ).toBeVisible();
  await expect(file).toHaveAttribute('aria-selected', 'true');
  await expect(file).toBeFocused();
  expect(await pane.evaluate((element) => element.scrollTop)).toBe(38_400);
  await page.getByRole('button', { name: 'Replay' }).click();
  await expect(
    page.locator('[data-item-path="art/"]').first()
  ).toBeInViewport();
});

test('tab focus and keyboard expansion survive the compact handoff', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/_next/static/**/*.js*', async (route) => {
    await held;
    await route.continue();
  });
  const pane = page.locator('[data-file-tree-virtualized-scroll]');
  const first = pane.locator('button[data-item-path="art/"]').first();
  const child = pane
    .locator('button[data-item-path="art/adbconnection/"][role=treeitem]')
    .first();
  try {
    await page.goto('/trees-dev/streaming?engine=wasm&bulk=1', {
      waitUntil: 'commit',
    });
    await page.getByRole('button', { name: 'Replay', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(first).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(child).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(child).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(child).toBeFocused();
  } finally {
    release();
  }
  await expect(page.locator('[data-loaded]')).toHaveAttribute(
    'data-loaded',
    '1592568',
    { timeout: 90_000 }
  );
  await expect(child).toBeFocused();
  await expect(pane.locator('button[aria-selected=true]')).toHaveCount(0);
});

for (const [top, path] of [
  [0, 'art/adbconnection/'],
  [143, 'art/artd/'],
  [815, 'art/artd/tests/'],
] as const) {
  test(`a short scroll during a folder press still clicks ${path}`, async ({
    page,
  }) => {
    await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
    await expect(page.locator('[data-loaded]')).toHaveAttribute(
      'data-loaded',
      '1592568',
      { timeout: 90_000 }
    );
    const pane = page.locator('[data-file-tree-virtualized-scroll]');
    if (top > 0) {
      await pane.hover();
      await page.mouse.wheel(0, top);
      await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(top);
    }
    const folder = pane
      .locator(`button[data-item-path="${path}"][role=treeitem]`)
      .first();
    await expect(folder).toBeVisible();
    const box = await folder.boundingBox();
    if (box == null) throw new Error('Missing folder');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      await page.mouse.wheel(0, 3);
      await expect
        .poll(() => pane.evaluate((el) => el.scrollTop))
        .toBe(top + 3);
    } finally {
      await page.mouse.up();
    }
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await expect(folder).toHaveAttribute('aria-selected', 'true');
    await expect(folder).toBeFocused();
    await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(top + 3);
    await page.mouse.wheel(0, 240);
    await expect(
      pane.locator('[data-file-tree-sticky-row]').first()
    ).toBeVisible();
  });
}

for (const [top, path, destination] of [
  [146, 'art/artd/', 143],
  [3, 'art/', 0],
  [3, 'art/adbconnection/', 0],
  [24, 'art/', 0],
  [24, 'art/adbconnection/', 0],
  [160, 'art/', 0],
  [160, 'art/artd/', 133],
] as const) {
  test(`a reverse wheel keeps the pressed sticky folder active at ${path} from ${top}`, async ({
    page,
  }) => {
    await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
    await expect(page.locator('[data-loaded]')).toHaveAttribute(
      'data-loaded',
      '1592568',
      { timeout: 90_000 }
    );
    const pane = page.locator('[data-file-tree-virtualized-scroll]');
    await pane.hover();
    await page.mouse.wheel(0, top);
    await expect
      .poll(() => pane.evaluate((element) => element.scrollTop))
      .toBe(top);
    const folder = pane.locator(`button[data-item-path="${path}"]`);
    await folder.and(page.locator('[data-file-tree-sticky-row]')).hover();
    await page.mouse.down();
    try {
      await page.mouse.wheel(0, destination - top);
      await expect
        .poll(() => pane.evaluate((element) => element.scrollTop))
        .toBe(destination);
      if (top !== 146) {
        // Hold beyond the transient reveal and hover suppression timers.
        await page.waitForTimeout(430);
      }
    } finally {
      await page.mouse.up();
    }
    const flow = folder.and(page.locator('[role=treeitem]'));
    await expect(flow).toBeFocused();
    await expect(flow).toHaveAttribute('aria-selected', 'true');
    await expect(flow).toHaveAttribute('aria-expanded', 'false');
    // The canonical row is fully visible, at zero or just below its sticky
    // parents. Revealing it must preserve the wheel destination.
    await expect
      .poll(() => pane.evaluate((element) => element.scrollTop))
      .toBe(destination);
  });
}

for (const [top, path, destination] of [
  [0, 'art/', 24],
  [0, 'art/adbconnection/', 24],
  [0, 'art/', 160],
  [0, 'art/', 2400],
  [133, 'art/artd/', 160],
] as const) {
  test(`the flow button survives pinning ${path} from ${top} to ${destination}`, async ({
    page,
  }) => {
    await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
    await expect(page.locator('[data-loaded]')).toHaveAttribute(
      'data-loaded',
      '1592568',
      { timeout: 90_000 }
    );
    const pane = page.locator('[data-file-tree-virtualized-scroll]');
    if (top > 0) {
      await pane.hover();
      await page.mouse.wheel(0, top);
      await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(top);
    }
    const folder = pane.locator(
      `button[data-item-path="${path}"][role=treeitem]`
    );
    const box = await folder.boundingBox();
    if (box == null) throw new Error('Missing flow folder');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      await page.mouse.wheel(0, destination - top);
      await expect
        .poll(() => pane.evaluate((el) => el.scrollTop))
        .toBe(destination);
      await page.waitForTimeout(430);
    } finally {
      await page.mouse.up();
    }
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await expect(folder).toHaveAttribute('aria-selected', 'true');
    await expect(folder).toBeFocused();
  });
}

for (const [path, start, delta] of [
  ['art/adbconnection/', 0, 160],
  ['art/adbconnection/', 24, 3200],
  ['art/adbconnection/Android.bp', 0, 38400],
] as const) {
  test(`a held press on ${path} survives a round trip from ${start}`, async ({
    page,
  }) => {
    await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
    await expect(page.locator('[data-loaded]')).toHaveAttribute(
      'data-loaded',
      '1592568',
      { timeout: 45_000 }
    );
    const pane = page.locator('[data-file-tree-virtualized-scroll]');
    async function wheel(dy: number, expected: number) {
      await page.mouse.wheel(0, dy);
      await expect
        .poll(() => pane.evaluate((el) => el.scrollTop))
        .toBe(expected);
    }
    await pane.hover();
    if (start > 0) await wheel(start, start);
    const selector =
      start === 0 ? '[role=treeitem]' : '[data-file-tree-sticky-row]';
    const item = pane.locator(
      'button[data-item-path="' + path + '"]' + selector
    );
    await item.hover();
    await page.mouse.down();
    try {
      await wheel(delta, start + delta);
      await wheel(-delta, start);
    } finally {
      await page.mouse.up();
    }
    const selected = pane.locator(
      'button[data-item-path="' + path + '"][aria-selected=true]'
    );
    await expect(selected).toBeFocused();
    if (path.endsWith('/'))
      await expect(selected).toHaveAttribute('aria-expanded', 'false');
  });
}

test('a pushed child cannot intercept release over a pressed parent', async ({
  page,
}) => {
  await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
  await expect(page.locator('[data-loaded]')).toHaveAttribute(
    'data-loaded',
    '1592568',
    { timeout: 45000 }
  );
  const pane = page.locator('[data-file-tree-virtualized-scroll]');
  const row = pane.locator('button[role=treeitem][data-item-path="art/"]');
  await row.hover();
  await page.mouse.down();
  try {
    let top = 0;
    for (const dy of [160, -80, 80, -24]) {
      top += dy;
      await page.mouse.wheel(0, dy);
      await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(top);
    }
    await expect
      .poll(() =>
        pane.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const root = el.getRootNode() as ShadowRoot;
          return root
            .elementFromPoint(box.left + box.width / 2, box.top + 12)
            ?.closest('button')?.dataset.itemPath;
        })
      )
      .toBe('art/');
  } finally {
    await page.mouse.up();
  }
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(row).toBeFocused();
  await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(0);
});

test('scrollbar jumps keep rows pinned before the scroll handler and through publication', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/aosp-compact.gz', async (route) => {
    await held;
    await route.continue();
  });
  const pane = page.locator('[data-file-tree-virtualized-scroll]');
  async function checkCoverage(publishing = false) {
    // Read layout in the same task as the scroll. Waiting for an animation
    // frame first lets JS hide a broken compositor-side sticky boundary.
    const holes = await pane.evaluate(async (el, publishing) => {
      const missing: string[] = [];
      function check(phase: string) {
        const box = el.getBoundingClientRect();
        const bottom = box.top + el.clientHeight;
        const rows = [...el.querySelectorAll('button[data-item-path]')]
          .filter((row) => {
            const style = getComputedStyle(row);
            return style.visibility === 'visible' && style.opacity !== '0';
          })
          .map((row) => row.getBoundingClientRect())
          .sort((a, b) => a.top - b.top);
        let edge = box.top;
        for (const row of rows) {
          if (row.top > edge + 0.5) break;
          edge = Math.max(edge, row.bottom);
        }
        if (!el.isConnected || el.clientHeight === 0 || edge < bottom - 0.5)
          missing.push(`${phase} at ${el.scrollTop}: ${bottom - edge}px`);
      }
      if (publishing) {
        while (document.querySelector('[data-loaded="1592568"]') == null) {
          check('waiting for publication');
          await new Promise(requestAnimationFrame);
        }
        check('published');
        return missing;
      }
      const max = el.scrollHeight - el.clientHeight;
      for (const top of [4007, 0, max / 2, 3099, max, 0, max]) {
        el.scrollTop = top;
        check('before scroll event');
        await new Promise(requestAnimationFrame);
        check('first frame');
        await new Promise(requestAnimationFrame);
        check('after scroll event');
      }
      return missing;
    }, publishing);
    expect(holes).toEqual([]);
  }
  try {
    await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
    await checkCoverage();
    await expect(pane.locator('[data-file-tree-stream-gap]')).toBeInViewport();
    await expect(
      pane.locator('[data-file-tree-virtualized-rows]')
    ).toHaveAttribute('aria-disabled', 'true');
    await pane.click({ position: { x: 150, y: 100 } });
    await expect(pane.locator('[aria-selected="true"]')).toHaveCount(0);
  } finally {
    release();
  }
  await checkCoverage(true);
  const last = pane.locator(
    '[data-item-path="trusty/vendor/google/aosp/pylintrc"]'
  );
  await expect(last).toBeInViewport();
  await checkCoverage();
  await expect(last).toBeInViewport();
  await last.click();
  await expect(last).toHaveAttribute('aria-selected', 'true');
});

test('one wheel sequence crossing the tree inset keeps every step', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/aosp-compact.gz', async (route) => {
    await held;
    await route.continue();
  });
  const pane = page.locator('[data-file-tree-virtualized-scroll]');
  await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
  let top = 0;
  async function crossInset() {
    const rect = await pane.boundingBox();
    if (rect == null) throw new Error('Missing scroll pane');
    for (let i = 0; i < 16; i++) {
      const dy = i < 8 ? 158 : -99;
      await page.mouse.move(
        rect.x + (i % 2 === 0 ? 1 : rect.width / 2),
        rect.y + rect.height / 2
      );
      await page.mouse.wheel(0, dy);
      top += dy;
    }
    await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(top);
  }
  try {
    await crossInset();
  } finally {
    release();
  }
  await expect(page.locator('[data-loaded]')).toHaveAttribute(
    'data-loaded',
    '1592568',
    { timeout: 45_000 }
  );
  await crossInset();
});

test('a second failed load keeps the next root visible after folding on Replay', async ({
  page,
}) => {
  let release!: () => void;
  let attempt = 0;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/aosp-compact.gz', async (route) => {
    if (++attempt === 2) await held;
    await route.fulfill({ status: 503, body: '' });
  });
  await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
  const error = page.getByRole('alert').filter({ hasText: '503' });
  await expect(error).toBeVisible();
  const art = page.locator('button[data-item-path="art/"][role=treeitem]');
  const bionic = page.locator(
    'button[data-item-path="bionic/"][role=treeitem]'
  );
  try {
    await page.getByRole('button', { name: 'Replay' }).click();
    await expect(error).toBeHidden();
    await art.click();
    await expect(bionic).toBeInViewport();
  } finally {
    release();
  }
  await expect(error).toBeVisible();
  await expect(art).toBeFocused();
  await expect(art).toHaveAttribute('aria-expanded', 'false');
  await expect(bionic).toBeInViewport();
});

test('a temporary sticky folder retains a held press even without a scroll event', async ({
  page,
}) => {
  await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
  await page.locator('[data-loaded="1592568"]').waitFor({ timeout: 60000 });
  const pane = page.locator('[data-file-tree-virtualized-scroll]');
  const box = await pane.boundingBox();
  if (box == null) throw new Error('Missing compact tree viewport');
  const x = box.x + 100;
  const y = box.y + 12;
  for (const releaseElsewhere of [true, false]) {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -71);
    await page.mouse.down();
    // Hold beyond the 200ms speculative reveal, without moving the tree.
    await page.waitForTimeout(300);
    if (releaseElsewhere) await page.mouse.move(x, y + 24);
    await page.mouse.up();
    const row = pane.locator('button[data-item-path="art/"][role=treeitem]');
    await expect(row).toHaveAttribute(
      'aria-expanded',
      String(releaseElsewhere)
    );
    if (!releaseElsewhere) {
      await expect(row).toHaveAttribute('aria-selected', 'true');
      await expect(row).toBeFocused();
    }
    expect(await pane.evaluate((el) => el.scrollTop)).toBe(0);
  }
});

test('pressing a clipped file keeps the visible rows in place after publication', async ({
  page,
}) => {
  // A 512px pane clips a file at each offset, including the bottom
  // edge of the opening viewport. Other heights can land on a folder.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/trees-dev/streaming?engine=wasm&bulk=1');
  const pane = page.locator('[data-file-tree-virtualized-scroll]');
  await page.locator('[data-loaded="1592568"]').waitFor({ timeout: 60000 });
  const box = await pane.boundingBox();
  if (box == null) throw new Error('Missing compact tree viewport');
  const x = box.x + 100;
  const y = box.y + box.height - 3;
  await page.mouse.move(x, y);
  const offset = () => pane.evaluate((el) => el.scrollTop);
  for (const top of [0, 3200, 38400]) {
    if (top !== 0) await page.mouse.wheel(0, top - (await offset()));
    await expect.poll(offset).toBe(top);
    const path = await pane.evaluate(
      (el, { x, y }) => {
        const root = el.getRootNode() as ShadowRoot;
        return root.elementFromPoint(x, y)?.closest('button')?.dataset.itemPath;
      },
      { x, y }
    );
    expect(path).toBeTruthy();
    expect(path?.endsWith('/')).toBe(false);
    const file = pane.locator('button[data-item-path="' + path + '"]');
    const bounds = await file.boundingBox();
    if (bounds == null) throw new Error('Missing clipped file');
    expect(bounds.y + bounds.height).toBeGreaterThan(box.y + box.height);
    await page.mouse.down();
    await expect(file).toBeFocused();
    expect(await offset()).toBe(top);
    await page.mouse.up();
    await expect(file).toHaveAttribute('aria-selected', 'true');
    expect(await offset()).toBe(top);
  }
});

test('compact preview preserves the server hierarchy through recycling and publication', async ({
  browser,
  page,
  baseURL,
}) => {
  const url = '/trees-dev/streaming?engine=wasm&bulk=1';
  const selector = '[data-file-tree-virtualized-scroll]';
  const pane = page.locator(selector);
  // Measure the actual text and guide positions. Correct aria-level alone
  // did not prevent a flattened parent from appearing to the right of its files.
  function hierarchy(scroll: Element) {
    const folder = 'art/artd/binder/com/android/server/art/';
    return ['art/artd/binder/', folder, folder + 'ArtConstants.aidl'].map(
      (path) => {
        const row = scroll.querySelector(
          '[role="treeitem"][data-item-path="' + path + '"]'
        )!;
        const left = row.getBoundingClientRect().left;
        const label = document.createRange();
        label.selectNodeContents(
          document.createTreeWalker(row, NodeFilter.SHOW_TEXT).nextNode()!
        );
        return {
          x: label.getBoundingClientRect().left - left,
          icon: row.querySelector('use')?.getAttribute('href'),
          segments: [
            ...row.querySelectorAll('[data-item-flattened-subitem]'),
          ].map((el) => el.getAttribute('data-item-flattened-subitem')),
          guides: [...row.querySelectorAll('[data-ancestor-path]')].map(
            (el) => ({
              path: el.getAttribute('data-ancestor-path'),
              x: el.getBoundingClientRect().left - left,
              height: el.getBoundingClientRect().height,
            })
          ),
        };
      }
    );
  }
  const server = await browser.newPage({ baseURL, javaScriptEnabled: false });
  await server.goto(url);
  const expected = await server.locator(selector).evaluate(hierarchy);
  await server.close();
  expect(expected.map((row) => row.guides.length)).toEqual([2, 3, 4]);
  expect(expected[1].segments).toHaveLength(4);
  expect(expected[2].x).toBeGreaterThan(expected[1].x);

  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fullLoad = process.env.TREES_AOSP_BENCH === '1';
  await page.route('**/aosp-compact.gz', async (route) => {
    await held;
    if (fullLoad) await route.continue();
    else await route.fulfill({ status: 503, body: '' });
  });
  try {
    await page.goto(url);
    await expect
      .poll(() => pane.evaluate((el) => el.scrollHeight))
      .toBeGreaterThan(1_000_000);
    expect(await pane.evaluate(hierarchy)).toEqual(expected);
    const child = pane.locator('[data-item-path$="/ArtConstants.aidl"]');
    await pane.hover();
    await page.mouse.wheel(0, 3200);
    await expect(child).toHaveCount(0);
    await page.mouse.wheel(0, -3200);
    await expect(child).toBeInViewport();
    expect(await pane.evaluate(hierarchy)).toEqual(expected);
  } finally {
    release();
  }
  if (fullLoad) {
    await page.locator('[data-loaded="1592568"]').waitFor({ timeout: 60000 });
    expect(await pane.evaluate(hierarchy)).toEqual(expected);
  }
});
