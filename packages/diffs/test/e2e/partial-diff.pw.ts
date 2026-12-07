import { expect, type Page, test } from '@playwright/test';

const fromStart = [2, 3, 4, 5, 6];
const fromEnd = [11, 12, 13, 14, 15];
const actions = [
  { name: 'up', selector: '[data-expand-up]', lines: fromStart },
  { name: 'down', selector: '[data-expand-down]', lines: fromEnd },
  {
    name: 'both',
    selector: '[data-expand-both]',
    lines: [...fromStart, 7, 8, 9, 10, ...fromEnd],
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
  const expanded = page.locator(
    '[data-content] [data-line-type="context-expanded"]'
  );
  await expect(expanded).toHaveCount(0);
  return {
    separator: gaps.first().locator('[data-separator-wrapper]'),
    calls: page.locator('output'),
    expanded,
  };
}

for (const view of ['FileDiff', 'CodeView']) {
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

    test(`${view} ${name} currently shows no feedback while loading or on failure`, async ({
      page,
    }) => {
      await page.clock.install();
      const { separator, calls, expanded } = await openDiff(page, query);
      const before = await separator.screenshot();
      await separator.locator(selector).click();
      await expect(calls).toHaveText('1');
      // Keep hover styling out of the comparison and pass the spinner delay.
      await page.mouse.move(0, 0);
      await page.clock.runFor(250);
      expect((await separator.screenshot()).equals(before)).toBe(true);
      await expect(expanded).toHaveCount(0);

      const failure = page.waitForEvent(
        'console',
        (message) =>
          message.type() === 'error' &&
          message.text().includes('Fixture load failed')
      );
      await page.getByRole('button', { name: 'Reject load' }).click();
      await failure;
      expect((await separator.screenshot()).equals(before)).toBe(true);
      await expect(expanded).toHaveCount(0);
      await expect(calls).toHaveText('1');
    });
  }
}
