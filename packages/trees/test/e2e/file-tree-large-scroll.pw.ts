import { expect, test } from '@playwright/test';

test('scrollbar, local scrolling and path navigation reach beyond the browser height limit', async ({
  page,
}) => {
  await page.route('**/large.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="mount" style="height:600px"></div>',
    })
  );
  await page.goto('/large.html');
  const tree = await page.evaluateHandle(async () => {
    const url = '/dist/index.js';
    const { FileTree, preparePresortedFileTreeInput } = (await import(
      url
    )) as typeof import('../../src');
    // Tall rows exercise a 40-million pixel layout with a small fixture.
    const tree = new FileTree({
      preparedInput: preparePresortedFileTreeInput(
        Array.from({ length: 200_000 }, (_, i) => 'src/f' + i)
      ),
      initialExpansion: 'open',
      itemHeight: 200,
    });
    tree.render({ containerWrapper: document.getElementById('mount')! });
    return tree;
  });
  const pane = page.locator('[data-file-tree-virtualized-scroll]');
  const row = (index: number) =>
    page.locator(`[data-item-path="src/f${index}"]`);
  await pane.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(row(199999)).toBeInViewport();
  await pane.evaluate((el) => {
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  });
  await expect(row(99999)).toBeInViewport();
  await tree.evaluate((tree) =>
    tree.scrollToPath('src/f180000', { offset: 'top' })
  );
  await expect(row(180000)).toBeInViewport();
  const top = await row(180000).evaluate(
    (el) => el.getBoundingClientRect().top
  );
  await pane.evaluate((el) => {
    el.scrollTop += 100;
  });
  await expect
    .poll(() => row(180000).evaluate((el) => el.getBoundingClientRect().top))
    .toBeCloseTo(top - 100, 0);
  await tree.evaluate((tree) => tree.setExpandedPaths([]));
  await expect(page.locator('[data-item-path="src/"]')).toBeInViewport();
  await tree.evaluate((tree) => tree.cleanUp());
});
