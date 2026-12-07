import { expect, type Page, test } from '@playwright/test';

const fromStart = [2, 3, 4, 5, 6];
const fromEnd = [11, 12, 13, 14, 15];
const middle = [...fromStart, 7, 8, 9, 10, ...fromEnd];
const expandedRows = '[data-content] [data-line-type="context-expanded"]';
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
    await expect(gap).toHaveAttribute('data-separator-loading', 'up');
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
    await page.goto(`/test/e2e/fixtures/partial-diff.html?view=${view}&split`);
    const left = page.locator('[data-deletions] [data-gutter]');
    const right = page.locator('[data-additions] [data-gutter]');
    await right.locator('[data-expand-down]').click();
    await expect(page.locator('output')).toHaveText('1');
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

    test(`${view} ${name} reveals the same lines after loading as a full diff`, async ({
      page,
    }) => {
      for (const full of [true, false]) {
        const { separator, calls, expanded } = await openDiff(
          page,
          query,
          full
        );
        await separator.locator(selector).click();
        if (!full) {
          await expect(calls).toHaveText('1');
          await expect(expanded).toHaveCount(0);
          await page.getByRole('button', { name: 'Resolve load' }).click();
        }
        await expect(expanded).toHaveText(lines.map((line) => `line ${line}`));
        await expect(calls).toHaveText(full ? '0' : '1');
      }
    });

    test(`${view} ${name} delays loading feedback and clears the error on retry`, async ({
      page,
    }) => {
      await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
      const { gap, separator, calls, expanded } = await openDiff(page, query);
      await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
      await separator.locator(selector).click();
      await expect(calls).toHaveText('1');
      await page.clock.runFor(199);
      await expect(page.locator('[data-separator-loading]')).toHaveCount(0);
      await page.clock.runFor(1);
      await expect(gap).toHaveAttribute('data-separator-loading', name);
      await expect(page.locator('[data-separator-loading]')).toHaveCount(1);
      await expect(expanded).toHaveCount(0);

      const failure = page.waitForEvent(
        'console',
        (message) =>
          message.type() === 'error' &&
          message.text().includes('Fixture load failed')
      );
      await page.getByRole('button', { name: 'Reject load' }).click();
      await failure;
      await expect(page.locator('[data-separator-loading]')).toHaveCount(0);
      await expect(gap).toHaveAttribute('data-separator-error', '');
      await expect(expanded).toHaveCount(0);
      await expect(calls).toHaveText('1');

      await separator.locator(selector).click();
      await expect(calls).toHaveText('2');
      await expect(page.locator('[data-separator-error]')).toHaveCount(0);
      await page.clock.runFor(2000);
      await expect(gap).toHaveAttribute('data-separator-loading', name);
    });
  }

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
