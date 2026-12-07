import { expect, type Page, test } from '@playwright/test';

const fromStart = [2, 3, 4, 5, 6];
const fromEnd = [11, 12, 13, 14, 15];
const middle = [...fromStart, 7, 8, 9, 10, ...fromEnd];
const expandedRows = '[data-content] [data-line-type="context-expanded"]';
const loadingLabel = '[data-separator-loading] [data-unmodified-lines]';
const status = '[data-separator-status][role="status"]';
const actions = [
  { name: 'up', selector: '[data-expand-up]', lines: fromStart },
  { name: 'down', selector: '[data-expand-down]', lines: fromEnd },
  {
    name: 'both',
    selector: '[data-expand-both]',
    lines: middle,
  },
  {
    name: 'label',
    selector: '[data-unmodified-lines]',
    lines: [...fromStart, ...fromEnd],
  },
];

// The gutter contains the visible controls. The content column has hidden
// copies of the same separators.
async function openDiff(page: Page, query: string, full = false) {
  await page.goto(
    `/test/e2e/fixtures/partial-diff.html?${query}${full ? '&full' : ''}`
  );
  const gaps = page.locator('[data-gutter] [data-expand-index]');
  await expect(gaps.locator('[data-unmodified-lines]')).toHaveText([
    '14 unmodified lines',
    full ? '6 unmodified lines' : 'More unchanged context may be available',
  ]);
  const expanded = page.locator(expandedRows);
  await expect(expanded).toHaveCount(0);
  return {
    gap: gaps.first(),
    separator: gaps.first().locator('[data-separator-wrapper]'),
    calls: page.locator('output'),
    expanded,
  };
}

for (const view of ['FileDiff', 'CodeView']) {
  test(`${view} ignores other expansion clicks until the first load finishes`, async ({
    page,
  }) => {
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    const { gap, separator, calls, expanded } = await openDiff(
      page,
      `view=${view}`
    );
    const trailing = page.locator(
      '[data-gutter] [data-separator-last] [data-expand-up]'
    );
    // Freeze the timer so even the last click of the first round is before 200 ms.
    await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
    await separator.locator('[data-expand-up]').click();
    await expect(calls).toHaveText('1');
    for (const elapsed of [0, 250]) {
      await page.clock.runFor(elapsed);
      await separator.locator('[data-expand-up]').click();
      await separator.locator('[data-expand-down]').click();
      await separator.locator('[data-unmodified-lines]').click();
      await trailing.click({ modifiers: ['Shift'] });
      await expect(calls).toHaveText('1');
      await expect(expanded).toHaveCount(0);
    }
    await expect(gap).toHaveAttribute('data-separator-loading', '');
    await page.clock.resume();
    await page.getByRole('button', { name: 'Resolve load' }).click();
    await expect(expanded).toHaveText(fromStart.map((line) => `line ${line}`));
    await expect(page.locator('[data-separator-loading]')).toHaveCount(0);

    await separator.locator('[data-expand-down]').click();
    await expect(expanded).toHaveText(
      [...fromStart, ...fromEnd].map((line) => `line ${line}`)
    );
    await expect(calls).toHaveText('1');
  });

  test(`${view} shares the pending click across split columns`, async ({
    page,
  }) => {
    await page.goto(
      `/test/e2e/fixtures/partial-diff.html?view=${view}&split&bothSides`
    );
    const left = page.locator('[data-deletions] [data-gutter]');
    const right = page.locator('[data-additions] [data-gutter]');
    await right.locator('[data-expand-down]').click();
    await expect(page.locator('output')).toHaveText('1');
    await expect(right.locator(loadingLabel)).toHaveCSS(
      'animation-name',
      'separator-shimmer'
    );
    await expect(left.locator(loadingLabel)).toHaveCount(0);
    await expect(page.locator(status)).toHaveText('Loading lines…');
    await left.locator('[data-expand-up]').first().click();
    await page.getByRole('button', { name: 'Resolve load' }).click();
    for (const side of ['deletions', 'additions']) {
      await expect(page.locator(`[data-${side}] ${expandedRows}`)).toHaveText(
        fromEnd.map((line) => `line ${line}`)
      );
    }
    await expect(page.locator('output')).toHaveText('1');
  });

  test(`${view} honors Shift on the first click and unlocks the trailing gap`, async ({
    page,
  }) => {
    const { separator, calls, expanded } = await openDiff(page, `view=${view}`);
    await separator
      .locator('[data-expand-down]')
      .click({ modifiers: ['Shift'] });
    await page.getByRole('button', { name: 'Resolve load' }).click();
    await expect(expanded).toHaveText(middle.map((line) => `line ${line}`));
    await page
      .locator('[data-gutter] [data-separator-last] [data-expand-up]')
      .click();
    await expect(expanded).toHaveText(
      [...middle, 17, 18, 19, 20, 21].map((line) => `line ${line}`)
    );
    await expect(calls).toHaveText('1');
  });

  for (const { name, selector, lines } of actions) {
    const query = `view=${view}${name === 'both' ? '&single' : ''}`;

    test(`${view} ${name} reveals the same lines after fast and slow loads as a full diff`, async ({
      page,
    }) => {
      await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
      for (const mode of ['full', 'fast', 'slow']) {
        const full = mode === 'full';
        const { separator, calls, expanded } = await openDiff(
          page,
          query,
          full
        );
        if (!full) {
          await page.clock.pauseAt(
            new Date(
              mode === 'fast' ? '2026-01-01T00:01:00Z' : '2026-01-01T00:02:00Z'
            )
          );
        }
        await separator.locator(selector).click();
        if (!full) {
          await expect(calls).toHaveText('1');
          await expect(expanded).toHaveCount(0);
          await page.clock.runFor(mode === 'fast' ? 100 : 250);
          await expect(page.locator(loadingLabel)).toHaveCount(
            mode === 'fast' ? 0 : 1
          );
          await page.getByRole('button', { name: 'Resolve load' }).click();
          await page.clock.resume();
        }
        await expect(expanded).toHaveText(lines.map((line) => `line ${line}`));
        await expect(page.locator(`${loadingLabel}, ${status}`)).toHaveCount(0);
        await expect(calls).toHaveText(full ? '0' : '1');
      }
    });

    test(`${view} ${name} delays loading feedback and clears the error on retry`, async ({
      page,
    }) => {
      await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
      const { gap, separator, calls, expanded } = await openDiff(page, query);
      const bounds = await separator.boundingBox();
      const target = separator.locator(selector);
      const label = separator.locator('[data-unmodified-lines]');
      await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
      await target.click();
      await expect(calls).toHaveText('1');
      const reject = page.getByRole('button', { name: 'Reject load' });
      await reject.focus();
      await page.clock.runFor(199);
      await expect(label).toHaveText('14 unmodified lines');
      await expect(page.locator('[data-separator-loading]')).toHaveCount(0);
      await expect(page.locator(status)).toBeEmpty();
      await page.clock.runFor(1);
      await expect(gap).toHaveAttribute('data-separator-loading', '');
      await expect(page.locator('[data-separator-loading]')).toHaveCount(1);
      await expect(
        separator.locator('[data-separator-content] svg')
      ).toHaveCount(0);
      await expect(reject).toBeFocused();
      await expect(label).toHaveCSS('animation-name', 'separator-shimmer');
      await expect(page.locator(status)).toHaveText('Loading lines…');
      await expect(label).toHaveText('Loading lines…');
      const icons = separator.locator('[data-expand-button] [data-icon]');
      await expect(icons).toHaveCount(name === 'both' ? 1 : 2);
      for (const icon of await icons.all()) {
        await expect(icon).toBeVisible();
      }
      expect(await separator.boundingBox()).toEqual(bounds);
      await expect(expanded).toHaveCount(0);

      const failure = page.waitForEvent(
        'console',
        (message) =>
          message.type() === 'error' &&
          message.text().includes('Fixture load failed')
      );
      await reject.click();
      await failure;
      await expect(reject).toBeFocused();
      await expect(page.locator('[data-separator-loading]')).toHaveCount(0);
      await expect(gap).toHaveAttribute('data-separator-error', '');
      await expect(label).toHaveCSS('animation-name', 'none');
      await expect(
        separator.locator('[data-separator-content] svg')
      ).toHaveCount(0);
      await expect(label).toHaveText('Failed to load lines');
      await expect(page.locator(status)).toHaveText('Failed to load lines');
      expect(await separator.boundingBox()).toEqual(bounds);
      await expect(expanded).toHaveCount(0);
      await expect(calls).toHaveText('1');

      await separator.locator(selector).click();
      await expect(calls).toHaveText('2');
      await expect(label).toHaveText('14 unmodified lines');
      await expect(page.locator('[data-separator-error]')).toHaveCount(0);
      await page.clock.runFor(2000);
      await expect(gap).toHaveAttribute('data-separator-loading', '');
      await expect(label).toHaveCSS('animation-name', 'separator-shimmer');
      await page.getByRole('button', { name: 'Resolve load' }).click();
      await page.clock.resume();
      await expect(expanded).toHaveText(lines.map((line) => `line ${line}`));
      await expect(page.locator(`${loadingLabel}, ${status}`)).toHaveCount(0);
      await expect(calls).toHaveText('2');
    });
  }

  test(`${view} retries in the opposite direction after a fast failure`, async ({
    page,
  }) => {
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    const { gap, separator, calls, expanded } = await openDiff(
      page,
      `view=${view}`
    );
    // Reject before CodeView applies the first expansion on its next frame.
    await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
    await separator.locator('[data-expand-up]').click();
    await page.getByRole('button', { name: 'Reject load' }).click();
    await expect(gap).toHaveAttribute('data-separator-error', '');
    await separator.locator('[data-expand-down]').click();
    await expect(calls).toHaveText('2');
    await page.getByRole('button', { name: 'Resolve load' }).click();
    await page.clock.resume();
    await expect(expanded).toHaveText(fromEnd.map((line) => `line ${line}`));
  });

  test(`${view} can expand a second file while the first is loading`, async ({
    page,
  }) => {
    await page.goto(`/test/e2e/fixtures/partial-diff.html?view=${view}&second`);
    const files = page.locator('diffs-container');
    await expect(files).toHaveCount(2);
    const first = files.first();
    const second = files.last();
    const calls = page.locator('output');

    await first.locator('[data-gutter] [data-expand-up]').first().click();
    await expect(calls).toHaveText('1');
    await second.locator('[data-gutter] [data-expand-down]').click();
    await expect(second.locator(expandedRows)).toHaveText(
      fromEnd.map((line) => `line ${line}`)
    );
    await expect(first.locator(expandedRows)).toHaveCount(0);
    await expect(calls).toHaveText('2');

    await page.getByRole('button', { name: 'Resolve load' }).click();
    await expect(first.locator(expandedRows)).toHaveText(
      fromStart.map((line) => `line ${line}`)
    );
    await expect(calls).toHaveText('2');
  });
}

for (const type of ['line-info', 'line-info-basic']) {
  test(`${type} keeps feedback inside a narrow split pane and restores the localized count`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 600 });
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const basic = type === 'line-info-basic';
    await page.goto(
      `/test/e2e/fixtures/partial-diff.html?view=FileDiff&split${basic ? '&basic&wrap' : ''}`
    );
    const row = page
      .locator(`[data-deletions] [data-gutter] [data-separator="${type}"]`)
      .first();
    const label = row.locator('[data-unmodified-lines]');
    await expect(label).toHaveText('14 unmodified lines');
    await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
    await label.click();
    await page.clock.runFor(200);
    await expect(label).toBeInViewport();
    await expect(label).toHaveText('Loading lines…');
    await expect(label).toHaveCSS('animation-name', 'none');
    await expect(label).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    const translate = page.getByRole('button', { name: 'Translate' });
    if (basic) {
      await translate.click();
      await expect(label).toHaveText('Chargement des lignes');
      await expect(page.locator(status)).toHaveText('Chargement des lignes');
    }
    await page.getByRole('button', { name: 'Reject load' }).click();
    if (!basic) {
      await expect(label).toHaveText('Failed to load lines');
      await translate.click();
    }
    await expect(label).toHaveText('Échec du chargement');
    await expect(page.locator(status)).toHaveText('Échec du chargement');
    await page.clock.runFor(1999);
    await expect(label).toHaveText('Échec du chargement');
    await page.clock.runFor(1);
    await expect(label).toHaveText('14 lignes inchangées');
    await expect(page.locator(status)).toHaveCount(0);

    const trailing = page.locator(
      '[data-deletions] [data-gutter] [data-separator-last]'
    );
    // The center of the long trailing label can be past the split divider.
    await trailing
      .locator('[data-unmodified-lines]')
      .click({ position: { x: 8, y: 8 } });
    await page.clock.runFor(200);
    await expect(trailing.locator('[data-unmodified-lines]')).toHaveText(
      'Chargement des lignes'
    );
    await expect(page.locator(status)).toHaveText('Chargement des lignes');
  });
}

test('CodeView restores the loading label without repeating the announcement after scrolling', async ({
  page,
}) => {
  const { separator } = await openDiff(page, 'view=CodeView&scroll');
  await separator.locator('[data-expand-down]').click();
  await expect(page.locator(status)).toHaveText('Loading lines…');
  const viewport = page.locator('main');
  await viewport.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(separator).toHaveCount(0);
  await viewport.evaluate((el) => (el.scrollTop = 0));
  const label = separator.locator('[data-unmodified-lines]');
  await expect(label).toHaveText('Loading lines…');
  await expect(label).toHaveCSS('animation-name', 'separator-shimmer');
  await expect(page.locator(status)).toBeEmpty();
  await page.getByRole('button', { name: 'Reject load' }).click();
  await expect(page.locator(status)).toHaveText('Failed to load lines');
});

test('CodeView announces an offscreen failure only on the first return', async ({
  page,
}) => {
  const { separator } = await openDiff(page, 'view=CodeView&scroll');
  await separator.locator('[data-expand-down]').click();
  await expect(page.locator(status)).toHaveText('Loading lines…');

  const viewport = page.locator('main');
  for (const firstReturn of [true, false]) {
    await viewport.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(page.locator(status)).toHaveCount(0);
    if (firstReturn) {
      await page.getByRole('button', { name: 'Reject load' }).click();
    }
    await viewport.evaluate((el) => (el.scrollTop = 0));
    await expect(separator.locator('[data-unmodified-lines]')).toHaveText(
      'Failed to load lines'
    );
    // Let any queued announcement run before checking for a duplicate.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    );
    await expect(page.locator(status)).toHaveText(
      firstReturn ? 'Failed to load lines' : ''
    );
  }
});

test('removing a pending CodeView item clears feedback before a late failure', async ({
  page,
}) => {
  await page.goto('/test/e2e/fixtures/partial-diff.html?view=CodeView&second');
  await page.locator('[data-gutter] [data-expand-up]').first().click();
  await expect(page.locator(loadingLabel)).toBeVisible();
  await page.getByRole('button', { name: 'Remove first file' }).click();
  await expect(page.locator('diffs-container')).toHaveCount(1);
  await page.getByRole('button', { name: 'Reject load' }).click();
  await expect(
    page.locator(`${loadingLabel}, ${status}, [data-separator-error]`)
  ).toHaveCount(0);
});
