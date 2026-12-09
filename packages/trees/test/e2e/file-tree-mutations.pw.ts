import { expect, type Page, test } from '@playwright/test';

declare global {
  interface Window {
    __fileTreeMutationsFixtureReady?: boolean;
  }
}

// Dispatch the fixture's add action without moving or releasing the mouse.
async function insertDuringPress(page: Page, path: string) {
  await page.goto('/test/e2e/fixtures/file-tree-mutations.html');
  await page.waitForFunction(
    () => window.__fileTreeMutationsFixtureReady === true
  );

  const original = page.locator(`button[data-item-path="${path}"]`);
  const inserted = page.locator('button[data-item-path="src/demo-added.ts"]');
  await original.hover();
  await page.mouse.down();
  await page
    .locator('[data-file-tree-mutation-action="add-file"]')
    .dispatchEvent('click');
  await expect(inserted).toBeVisible();
  await page.mouse.up();
  return { original, inserted };
}

test.describe('file-tree mutation proof', () => {
  test('adds and batches mutation changes in the rendered tree', async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/file-tree-mutations.html');
    await page.waitForFunction(
      () => window.__fileTreeMutationsFixtureReady === true
    );

    await page.locator('[data-file-tree-mutation-action="add-file"]').click();
    await expect(
      page.locator(
        'file-tree-container button[data-item-path="src/demo-added.ts"]'
      )
    ).toBeVisible();
    await expect(page.locator('[data-file-tree-mutations-log]')).toContainText(
      'mutation:add'
    );

    await page.locator('[data-file-tree-mutation-action="batch"]').click();
    await expect(
      page.locator(
        'file-tree-container button[data-item-path="src/batch-folder/notes.md"]'
      )
    ).toBeVisible();
    await expect(page.locator('[data-file-tree-mutations-log]')).toContainText(
      'mutation:batch'
    );
  });

  test('inserting a file under a held pointer does not select it on release', async ({
    page,
  }) => {
    const { inserted } = await insertDuringPress(page, 'src/index.ts');
    await expect(inserted).toHaveAttribute('aria-selected', 'false');
    await inserted.click();
    await expect(inserted).toHaveAttribute('aria-selected', 'true');
  });

  test('inserting a file below a held pointer preserves the click', async ({
    page,
  }) => {
    const { original } = await insertDuringPress(page, 'src/lib/utils.ts');
    await expect(original).toHaveAttribute('aria-selected', 'true');
  });

  test('moves then resets the tree with the coarse reset path', async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/file-tree-mutations.html');
    await page.waitForFunction(
      () => window.__fileTreeMutationsFixtureReady === true
    );

    await page.locator('[data-file-tree-mutation-action="move"]').click();
    await expect(
      page.locator('file-tree-container button[data-item-path="src/README.md"]')
    ).toBeVisible();
    await expect(
      page.locator('file-tree-container button[data-item-path="README.md"]')
    ).toHaveCount(0);

    await page.locator('[data-file-tree-mutation-action="reset"]').click();
    await expect(
      page.locator('file-tree-container button[data-item-path="README.md"]')
    ).toBeVisible();
    await expect(
      page.locator('file-tree-container button[data-item-path="src/README.md"]')
    ).toHaveCount(0);
    await expect(page.locator('[data-file-tree-mutations-log]')).toContainText(
      'mutation:reset'
    );
  });

  test('deletes a row through the reused context-menu shell', async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/file-tree-mutations.html');
    await page.waitForFunction(
      () => window.__fileTreeMutationsFixtureReady === true
    );

    const indexRow = page.locator(
      'file-tree-container button[data-item-path="src/index.ts"]'
    );
    await indexRow.click();
    await indexRow.click({ button: 'right' });

    await expect(page.locator('[data-test-context-menu="true"]')).toBeVisible();
    await page.locator('[data-test-menu-delete="src/index.ts"]').click();

    await expect(
      page.locator('file-tree-container button[data-item-path="src/index.ts"]')
    ).toHaveCount(0);
    await expect(page.locator('[data-test-context-menu="true"]')).toHaveCount(
      0
    );
    await expect(page.locator('[data-file-tree-mutations-log]')).toContainText(
      'mutation:remove'
    );
  });
});
