import { expect, type Page, test } from '@playwright/test';

async function openFixture(page: Page) {
  await page.goto('/test/e2e/fixtures/file-tree-style-isolation.html');
  await page.waitForFunction(
    () => window.__fileTreeStyleIsolationReady === true
  );
}

test.describe('file-tree shadow style isolation', () => {
  test('a nonce authorizes tree styles through hydration and focus changes', async ({
    page,
  }) => {
    const entry = '@pierre/trees/ssr';
    const { preloadFileTree, serializeFileTreeSsrPayload } = (await import(
      entry
    )) as typeof import('../../src/ssr');
    const options = {
      paths: ['src/a.ts', 'src/b.ts', 'README.md'],
      initialExpandedPaths: ['src/'],
      initialSelectedPaths: ['src/a.ts'],
      unsafeCSS: '[data-item-path="src/a.ts"] { color: rgb(1, 2, 3); }',
    };
    const nonce = 'testNonce';
    const payload = preloadFileTree(options, { nonce });
    await page.route('**/style-csp.html', (route) =>
      route.fulfill({
        contentType: 'text/html',
        headers: {
          'Content-Security-Policy': `style-src 'nonce-${nonce}'; style-src-attr 'unsafe-inline'`,
        },
        body: `<!doctype html>
          <script>
            document.addEventListener('securitypolicyviolation', (event) => {
              document.documentElement.dataset.violation = event.effectiveDirective;
            });
          </script>
          ${serializeFileTreeSsrPayload(payload)}`,
      })
    );
    await page.goto('/style-csp.html');
    const file = page.locator('[data-item-path="src/a.ts"]');
    const guide = file.locator('[data-ancestor-path="src/"]');
    await expect(file).toHaveCSS('color', 'rgb(1, 2, 3)');
    await expect(guide).toHaveCSS('opacity', '1');

    await page.evaluate(async (options) => {
      const url = '/dist/index.js';
      const { FileTree } = (await import(url)) as typeof import('../../src');
      const fileTreeContainer = document.querySelector<HTMLElement>(
        'file-tree-container'
      )!;
      new FileTree(options).hydrate({ fileTreeContainer });
    }, options);
    // Leaving the folder removes the server guide. Returning creates a sheet.
    await page.locator('[data-item-path="README.md"]').focus();
    await expect(guide).toHaveCSS('opacity', '0');
    await file.focus();
    await expect(guide).toHaveCSS('opacity', '1');
    await expect(file).toHaveCSS('color', 'rgb(1, 2, 3)');
    await expect(page.locator('html')).not.toHaveAttribute('data-violation');
  });

  test('external id selector does not style shadow-root node with same id', async ({
    page,
  }) => {
    await openFixture(page);

    const colors = await page.evaluate(() => {
      const outside = document.querySelector(
        '[data-test-outside-duplicate-id]'
      );
      const host = document.getElementById('test-tree-host');
      const inside = host?.shadowRoot?.querySelector(
        '[data-test-shadow-dup-id]'
      );
      return {
        outside: outside != null ? getComputedStyle(outside).color : null,
        inside: inside != null ? getComputedStyle(inside).color : null,
      };
    });

    expect(colors.outside).toBe('rgb(0, 128, 0)');
    expect(colors.inside).not.toBe('rgb(0, 128, 0)');
  });

  test('file-tree internal selected-item styles do not leak to light DOM', async ({
    page,
  }) => {
    await openFixture(page);

    const styles = await page.evaluate(() => {
      const outside = document.querySelector('[data-test-outside-pseudo-item]');
      if (outside == null) {
        return null;
      }
      const computed = getComputedStyle(outside);
      return {
        backgroundColor: computed.backgroundColor,
        boxShadow: computed.boxShadow,
      };
    });

    expect(styles).not.toBeNull();
    expect(styles?.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(styles?.boxShadow).toBe('none');
  });

  test('the styling guide rule follows visual focus on marked files only', async ({
    page,
  }) => {
    await openFixture(page);
    const marked = page.getByRole('treeitem', { name: 'index.test.ts' });
    const selected = page.getByRole('treeitem', { name: 'index.ts' });
    const label = marked.locator('[data-item-section="content"]');
    await expect(marked).toHaveAttribute('data-item-type', 'file');
    await expect(label).toHaveCSS('font-style', 'normal');

    await marked.focus();
    await expect(label).toHaveCSS('font-style', 'italic');
    await expect(selected).toHaveAttribute('data-item-selected', 'true');

    await selected.focus();
    await expect(selected).toHaveAttribute('data-item-focused', 'true');
    await expect(selected).toHaveCSS('font-style', 'normal');
    await expect(label).toHaveCSS('font-style', 'normal');
  });

  test('css custom properties flow into the shadow root for theming', async ({
    page,
  }) => {
    await openFixture(page);

    const selectedBackground = await page.evaluate(() => {
      const host = document.getElementById('test-tree-host');
      const selected = host?.shadowRoot?.querySelector(
        '[data-test-selected-item]'
      );
      return selected != null
        ? getComputedStyle(selected).backgroundColor
        : null;
    });

    expect(selectedBackground).toBe('rgb(1, 2, 3)');
  });
});

declare global {
  interface Window {
    __fileTreeStyleIsolationReady?: boolean;
  }
}
