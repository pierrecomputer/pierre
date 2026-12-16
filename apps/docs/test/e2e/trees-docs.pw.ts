import { expect, test } from '@playwright/test';

for (const width of [390, 1400]) {
  test(`filters the Trees references independently at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto('/docs');
    const options = page.getByRole('searchbox', {
      name: 'Search tree options',
    });
    const styles = page.getByRole('searchbox', {
      name: 'Search CSS overrides',
    });
    const option = page
      .getByRole('row')
      .filter({ hasText: 'flattenedSegmentsTruncation' });
    const style = page
      .getByRole('row')
      .filter({ hasText: '--trees-selected-focused-border-color-override' });
    await expect(option).toBeVisible();
    await expect(style).toBeVisible();
    await options.fill('stickyfolders');
    await expect(option).toBeHidden();
    await expect(
      page.getByRole('row').filter({ hasText: 'stickyFolders' })
    ).toBeVisible();
    await expect(style).toBeVisible();
    await styles.fill('scrollbar');
    await expect(style).toBeHidden();
    await expect(
      page
        .getByRole('row')
        .filter({ hasText: '--trees-scrollbar-thumb-override' })
    ).toBeVisible();
    await options.clear();
    await styles.clear();
    await expect(option).toBeVisible();
    await expect(style).toBeVisible();
    for (const row of [option, style]) {
      const overflow = await row
        .locator('td')
        .evaluateAll((cells) =>
          cells
            .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
            .map((cell) => cell.textContent)
        );
      expect(overflow).toEqual([]);
    }
  });
}
