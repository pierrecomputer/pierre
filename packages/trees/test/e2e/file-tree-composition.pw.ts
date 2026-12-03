import { expect, type Locator, type Page, test } from '@playwright/test';

declare global {
  interface Window {
    __fileTreeCompositionFixtureReady?: boolean;
  }
}

async function pressFocusedRowKey(page: Page, key: string): Promise<void> {
  await page.evaluate((nextKey) => {
    const host = document.querySelector('file-tree-container');
    const shadowRoot = host?.shadowRoot;
    const focusedItem =
      (shadowRoot?.activeElement as HTMLButtonElement | null) ??
      (shadowRoot?.querySelector(
        'button[data-type="item"][data-item-focused="true"]'
      ) as HTMLButtonElement | null);

    if (!(focusedItem instanceof HTMLButtonElement)) {
      throw new Error(
        `Expected focused file-tree row before pressing ${nextKey}`
      );
    }

    focusedItem.dispatchEvent(
      new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: nextKey,
      })
    );
  }, key);
}

// The row owns the accessible name. The visible text should occur once,
// with no hidden copies or independently named truncation fragments.
async function expectSingleRowLabel(row: Locator, name: string): Promise<void> {
  await expect(row).toHaveAccessibleName(name);
  const label = row.locator('[data-item-section="content"]');
  await expect(label).toHaveText(name);
  await expect(
    row.locator(
      ':is([data-item-section="content"], [data-item-section="content"] *):is([aria-hidden="true"], [hidden], [inert], [aria-label], [aria-labelledby])'
    )
  ).toHaveCount(0);
}

test.describe('file-tree composition surfaces', () => {
  test('hovering a scrolled tree does not change the visible slice or scroll position', async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/file-tree-composition.html');
    await page.waitForFunction(
      () => window.__fileTreeCompositionFixtureReady === true
    );

    const measurement = await page.evaluate(async () => {
      const host = document.querySelector('file-tree-container');
      const shadowRoot = host?.shadowRoot;
      const scroll = shadowRoot?.querySelector(
        '[data-file-tree-virtualized-scroll="true"]'
      );
      if (!(scroll instanceof HTMLElement)) {
        return null;
      }

      const nextFrame = () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        });

      const pickPaths = [
        'src/lib/theme.ts',
        'src/lib/utils.ts',
        'src/index.ts',
        'README.md',
      ];
      const measure = () => ({
        rows: pickPaths.map((path) => {
          const row = shadowRoot?.querySelector(
            `button[data-item-path="${path}"]`
          );
          return row instanceof HTMLElement
            ? {
                path,
                top: row.getBoundingClientRect().top,
              }
            : {
                path,
                top: null,
              };
        }),
        scrollTop: scroll.scrollTop,
      });

      scroll.scrollTop = 60;
      await nextFrame();
      await nextFrame();

      const before = measure();
      const hoverRow = shadowRoot?.querySelector(
        'button[data-item-path="src/index.ts"]'
      );
      if (!(hoverRow instanceof HTMLElement)) {
        return { before, after: null };
      }

      hoverRow.dispatchEvent(
        new PointerEvent('pointerover', { bubbles: true, composed: true })
      );
      await nextFrame();
      await nextFrame();

      return {
        after: measure(),
        before,
      };
    });

    expect(measurement).not.toBeNull();
    expect(measurement?.after).not.toBeNull();
    expect(measurement?.after?.scrollTop).toBe(measurement?.before.scrollTop);
    expect(measurement?.after?.rows).toEqual(measurement?.before.rows);
  });

  test('moves the floating trigger when the active row changes', async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/file-tree-composition.html');
    await page.waitForFunction(
      () => window.__fileTreeCompositionFixtureReady === true
    );

    const firstRow = page.locator(
      'file-tree-container button[data-item-path="src/lib/theme.ts"]'
    );
    const secondRow = page.locator(
      'file-tree-container button[data-item-path="README.md"]'
    );
    const trigger = page.locator(
      'file-tree-container button[data-type="context-menu-trigger"][data-visible="true"]'
    );

    await firstRow.hover();
    const firstBox = await trigger.boundingBox();
    expect(firstBox).not.toBeNull();

    await secondRow.hover();
    const secondBox = await trigger.boundingBox();
    expect(secondBox).not.toBeNull();

    expect(secondBox?.y).toBeGreaterThan((firstBox?.y ?? 0) + 20);
  });

  test('clicking a focused row reveals the when-needed context-menu trigger without hover', async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/file-tree-composition.html');
    await page.waitForFunction(
      () => window.__fileTreeCompositionFixtureReady === true
    );

    const focusedRow = page.locator(
      'file-tree-container button[data-item-path="src/index.ts"]'
    );
    const trigger = page.locator(
      'file-tree-container button[data-type="context-menu-trigger"]'
    );

    await expect(trigger).toHaveAttribute('data-visible', 'false');

    await page.evaluate(() => {
      const host = document.querySelector('file-tree-container');
      const row = host?.shadowRoot?.querySelector(
        'button[data-item-path="src/index.ts"]'
      );
      if (!(row instanceof HTMLButtonElement)) {
        throw new Error('Expected src/index.ts row in file-tree fixture.');
      }

      row.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          composed: true,
        })
      );
    });

    await expect(focusedRow).toHaveAttribute('data-item-focused', 'true');
    await expect(focusedRow).toHaveAttribute('data-item-selected', 'true');
    await expect(focusedRow).not.toHaveAttribute(
      'data-item-context-hover',
      'true'
    );
    await expect(trigger).toHaveAttribute('data-visible', 'true');
    await expect(trigger).toBeVisible();

    const [rowBox, triggerBox] = await Promise.all([
      focusedRow.boundingBox(),
      trigger.boundingBox(),
    ]);
    if (rowBox == null || triggerBox == null) {
      throw new Error('Expected focused row and context-menu trigger boxes.');
    }

    const triggerCenterY = triggerBox.y + triggerBox.height / 2;
    expect(triggerCenterY).toBeGreaterThanOrEqual(rowBox.y);
    expect(triggerCenterY).toBeLessThanOrEqual(rowBox.y + rowBox.height);
  });

  for (const priority of ['end', 'start'] as const) {
    test(`native ellipsis preserves the ${priority} as the tree resizes`, async ({
      page,
    }) => {
      await page.goto(
        `/test/e2e/fixtures/file-tree-composition.html?priority=${priority}`
      );
      const mount = page.locator('[data-file-tree-composition-mount]');
      const name = 'useFileTreeKeyboardNavigation.test.tsx';
      const row = page.getByRole('treeitem', { name, exact: true });
      const label = row.locator('[data-item-section="content"]');
      const pair = label.locator('[data-truncate-priority]');
      await expectSingleRowLabel(row, name);
      await expect(pair).toHaveAttribute('data-truncate-priority', priority);
      await mount.evaluate((el) => {
        el.style.height = '500px';
        el.style.width = '240px';
        el.querySelector<HTMLElement>('file-tree-container')?.style.setProperty(
          '--trees-bg-muted-override',
          'rgba(0, 0, 0, 0.25)'
        );
      });
      await row.hover();
      await expect(row).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.25)');
      await mount.evaluate((el) => {
        el.style.zoom = '125%';
      });
      const checkOverflow = () =>
        pair.evaluate((el) =>
          Array.from(
            el.children,
            (child) => child.scrollWidth > child.clientWidth
          )
        );
      await expect
        .poll(checkOverflow)
        .toEqual([priority === 'end', priority === 'start']);
      for (const segment of await pair.locator(':scope > span').all()) {
        await expect(segment).toHaveCSS('text-overflow', 'ellipsis');
        await expect(segment).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      }

      await mount.evaluate((el) => {
        el.style.width = '125px';
      });
      await expect(pair).toHaveCSS('display', 'inline');
      await expectSingleRowLabel(row, name);
      const single = label.locator(':scope > span');
      await expect(single).toHaveCSS(
        'direction',
        priority === 'end' ? 'rtl' : 'ltr'
      );
      await expect(single).toHaveCSS('text-overflow', 'ellipsis');
      expect(
        await single.evaluate(
          (el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth
        )
      ).toBe(true);

      await mount.evaluate((el) => {
        el.style.width = '540px';
      });
      await expect(pair).toHaveCSS('display', 'flex');
      await expect.poll(checkOverflow).toEqual([false, false]);
    });
  }

  test('per-folder overflow falls back to one line before separators crowd out names', async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/file-tree-composition.html');
    const mount = page.locator('[data-file-tree-composition-mount]');
    const name = 'packages/components/Button';
    const row = page.getByRole('treeitem', { name, exact: true });
    const path = row.locator('[data-item-flattened-path]');
    const folders = path.locator('[data-item-flattened-subitems]');
    const segments = folders.locator('[data-item-flattened-subitem]');
    await expect(segments.first()).toHaveCSS('margin-inline-end', '2px');
    await expect(segments.last()).toHaveCSS('margin-inline-start', '2px');
    await mount.evaluate((el) => {
      el.style.width = '250px';
    });
    await expect(folders).toHaveCSS('display', 'flex');
    await expectSingleRowLabel(row, name);
    expect(
      await folders.evaluate((el) =>
        Array.from(el.children).some(
          (folder) => folder.scrollWidth > folder.clientWidth
        )
      )
    ).toBe(true);
    await mount.evaluate((el) => {
      el.style.width = '145px';
    });
    await expect(folders).toHaveCSS('display', 'inline');
    await expect(path).toHaveCSS('text-overflow', 'ellipsis');
    await expectSingleRowLabel(row, name);
  });

  test('keep-last shortens parents before the last folder and clips from the left in tight rows', async ({
    page,
  }) => {
    await page.goto(
      '/test/e2e/fixtures/file-tree-composition.html?folders=keep-last'
    );
    const mount = page.locator('[data-file-tree-composition-mount]');
    const name = 'components/templates/NavigationBar';
    const row = page.getByRole('treeitem', { name, exact: true });
    const path = row.locator('[data-item-flattened-path]');
    const folders = path.locator('[data-item-flattened-subitems]');
    const overflow = () =>
      folders.evaluate((el) =>
        Array.from(
          el.children,
          (folder) => folder.scrollWidth > folder.clientWidth
        )
      );
    const resize = (width: number) =>
      mount.evaluate((el, width) => {
        el.style.width = `${width}px`;
      }, width);

    await resize(270);
    await expectSingleRowLabel(row, name);
    await expect(folders).toHaveCSS('display', 'flex');
    await expect.poll(overflow).toEqual([true, true, false]);
    await resize(215);
    await expect.poll(overflow).toEqual([true, true, true]);

    await resize(165);
    await expect(folders).toHaveCSS('display', 'inline');
    await expect(path).toHaveCSS('direction', 'rtl');
    await expect(path).toHaveCSS('text-overflow', 'ellipsis');
    await expect(folders).toHaveCSS('direction', 'ltr');
    await row.press('F2');
    const input = row.getByRole('textbox', {
      name: `Rename ${name}`,
      exact: true,
    });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('NavigationBar');
    await expect(input).toBeInViewport({ ratio: 0.95 });
    await input.press('Escape');
    await expect(row).toBeFocused();
    await expectSingleRowLabel(row, name);

    await resize(520);
    await expect(folders).toHaveCSS('display', 'flex');
    await expect.poll(overflow).toEqual([false, false, false]);
  });

  test('whole-path truncation retains segment targets and a visible terminal rename input', async ({
    page,
  }) => {
    await page.goto(
      '/test/e2e/fixtures/file-tree-composition.html?folders=end'
    );
    const name = 'packages/components/Button';
    const row = page.getByRole('treeitem', { name, exact: true });
    await expectSingleRowLabel(row, name);
    const path = row.locator('[data-item-flattened-path]');
    const folders = path.locator('[data-item-flattened-subitems]');
    await page.locator('[data-file-tree-composition-mount]').evaluate((el) => {
      el.style.width = '220px';
    });
    await expect(folders).toHaveCSS('display', 'inline');
    await expect(path).toHaveCSS('text-overflow', 'ellipsis');
    expect(await path.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
      true
    );
    await expect(folders.locator('[data-item-flattened-subitem]')).toHaveCount(
      3
    );
    await row.press('F2');
    const input = folders.locator(
      '[data-item-flattened-subitem="packages/components/Button/"] input'
    );
    await expect(input).toBeFocused();
    await expect(input).toHaveAccessibleName(`Rename ${name}`);
    await expect(input).toHaveValue('Button');
    await expect(input).toBeInViewport({ ratio: 0.95 });
    await input.press('Escape');
    await expect(folders).toHaveCSS('display', 'inline');

    await page
      .getByRole('treeitem', { name: 'README.md' })
      .dragTo(folders.locator('[data-item-flattened-subitem="packages/"]'));
    await expect(
      page.locator('button[data-item-path="packages/README.md"]')
    ).toBeVisible();
  });

  test('keyboard navigation retargets the focused row trigger away from a stale hover', async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/file-tree-composition.html');
    await page.waitForFunction(
      () => window.__fileTreeCompositionFixtureReady === true
    );

    const sourceFocusRow = page.locator(
      'file-tree-container button[data-item-path="src/"]'
    );
    const focusedRow = page.locator(
      'file-tree-container button[data-item-path="src/lib/"]'
    );
    const hoveredRow = page.locator(
      'file-tree-container button[data-item-path="src/lib/utils.ts"]'
    );
    const trigger = page.locator(
      'file-tree-container button[data-type="context-menu-trigger"]'
    );

    await hoveredRow.hover();
    await expect(hoveredRow).toHaveAttribute('data-item-context-hover', 'true');

    await sourceFocusRow.focus();
    await expect(sourceFocusRow).toHaveAttribute('data-item-focused', 'true');

    await page.keyboard.press('ArrowDown');

    await expect(focusedRow).toHaveAttribute('data-item-focused', 'true');
    await expect(hoveredRow).toHaveAttribute('data-item-context-hover', 'true');
    await expect(trigger).toHaveAttribute('data-visible', 'true');

    await trigger.click();
    await expect(page.locator('[data-test-context-menu]')).toBeVisible();
    await expect(
      page.locator('[data-test-file-tree-menu="src/lib/"]')
    ).toHaveCount(1);
  });

  test('keeps the context-menu shell slotted in light DOM while anchoring from the shadow tree', async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/file-tree-composition.html');
    await page.waitForFunction(
      () => window.__fileTreeCompositionFixtureReady === true
    );

    await expect(
      page.locator('file-tree-container [slot="header"]')
    ).toHaveText('File tree header');

    const secondRow = page.locator(
      'file-tree-container button[data-item-path="src/index.ts"]'
    );
    await secondRow.click();
    await secondRow.click({ button: 'right' });

    await expect(page.locator('[data-test-file-tree-menu]')).toBeVisible();

    const shellState = await page.evaluate(() => {
      const host = document.querySelector('file-tree-container');
      const shadowRoot = host?.shadowRoot;
      const anchor = shadowRoot?.querySelector(
        '[data-type="context-menu-anchor"]'
      );
      return {
        anchorTop: anchor instanceof HTMLElement ? anchor.style.top : null,
        lightDomMenu: host?.querySelector('[slot="context-menu"]') != null,
        shadowDomMenu:
          shadowRoot?.querySelector('[slot="context-menu"]') != null,
      };
    });

    expect(shellState.lightDomMenu).toBe(true);
    expect(shellState.shadowDomMenu).toBe(false);
    expect(shellState.anchorTop).not.toBeNull();
    expect(shellState.anchorTop).not.toBe('0px');

    await page.locator('[data-test-file-tree-menu-close]').click();
    await expect(page.locator('[data-test-file-tree-menu]')).toHaveCount(0);
  });

  test('restores keyboard navigation after closing a mouse-opened context menu', async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/file-tree-composition.html');
    await page.waitForFunction(
      () => window.__fileTreeCompositionFixtureReady === true
    );

    const getFocusedPath = async (): Promise<string | null> =>
      page.evaluate(() => {
        const host = document.querySelector('file-tree-container');
        const focusedItem = host?.shadowRoot?.querySelector(
          'button[data-type="item"][data-item-focused="true"]'
        ) as HTMLButtonElement | null;
        return focusedItem?.dataset.itemPath ?? null;
      });

    const focusedRow = page.locator(
      'file-tree-container button[data-item-path="src/index.ts"]'
    );
    await expect(focusedRow).toBeVisible();
    await focusedRow.click();
    await focusedRow.focus();

    const focusedBeforeOpen = await getFocusedPath();
    if (focusedBeforeOpen == null) {
      throw new Error('Expected focused path before opening context menu');
    }

    await focusedRow.hover();

    const trigger = page.locator(
      'file-tree-container button[data-type="context-menu-trigger"][data-visible="true"]'
    );
    await expect(trigger).toBeVisible();
    await trigger.click();

    const menu = page.locator('[data-test-context-menu]');
    await expect(menu).toBeVisible();
    await expect(page.locator('[data-test-menu-delete]')).toBeFocused();

    await pressFocusedRowKey(page, 'ArrowDown');
    await expect.poll(getFocusedPath).toBe(focusedBeforeOpen);

    await page.locator('[data-test-menu-delete]').click();
    await expect(menu).toHaveCount(0);

    await expect
      .poll(() =>
        page.evaluate(() => {
          const host = document.querySelector('file-tree-container');
          const shadowRoot = host?.shadowRoot;
          return (
            shadowRoot?.activeElement instanceof HTMLElement &&
            shadowRoot.activeElement !== shadowRoot.host
          );
        })
      )
      .toBe(true);

    await pressFocusedRowKey(page, 'ArrowDown');
    await expect.poll(getFocusedPath).not.toBe(focusedBeforeOpen);
  });
});
