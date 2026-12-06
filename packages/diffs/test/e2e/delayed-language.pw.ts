import { expect, test } from '@playwright/test';

for (const backend of ['shiki-js', 'highlights']) {
  for (const outcome of ['resolve', 'reject']) {
    test(`${backend} shows text while the grammar loads and after it ${outcome}s`, async ({
      page,
    }) => {
      await page.goto(`/test/e2e/fixtures/delayed-language.html?${backend}`);
      const views = page.locator('section');
      const rows = page.locator('[data-line]');
      const checkRows = async () => {
        await expect(rows).toHaveCount(9);
        for (const view of await views.all()) {
          await expect(
            view.locator('[data-line][data-selected-line]')
          ).toHaveText('true');
          await expect(
            view.locator('[data-line-type="change-deletion"][data-line]')
          ).toHaveText('false');
          await expect(
            view.locator('[data-line-type="change-addition"][data-line]')
          ).toHaveText('true');
        }
        await expect(page.locator('output')).toHaveText('1');
      };
      await checkRows();
      const color = (el: Element) =>
        getComputedStyle(el.querySelector('span') ?? el).color;
      const plain = await rows.first().evaluate(color);
      for (const view of await views.all())
        await view.evaluate((el) => el.scrollTo(0, 10));

      if (outcome === 'reject') {
        const error = page.waitForEvent('console', (message) =>
          message.text().includes('Language unavailable')
        );
        await page.locator('#reject').click();
        await error;
      } else {
        await page.locator('#resolve').click();
        for (const row of await rows.all())
          await expect.poll(() => row.evaluate(color)).not.toBe(plain);
      }
      await checkRows();
      for (const view of await views.all())
        await expect(view).toHaveJSProperty('scrollTop', 10);
    });
  }
}
