import { expect, test } from '@playwright/test';

test('a nonce authorizes server styles and client rendering needs no new style elements', async ({
  page,
}) => {
  const entry = '@pierre/diffs/ssr';
  const { preloadFile } = (await import(
    entry
  )) as typeof import('../../src/ssr');
  const file = { name: 'index.ts', contents: 'const answer = 42;\n' };
  const options = {
    themeType: 'light',
    unsafeCSS: '[data-line] { outline: 1px solid rgb(1, 2, 3); }',
  } as const;
  const nonce = 'testNonce';
  const { prerenderedHTML } = await preloadFile({ file, options, nonce });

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
        <diffs-container><template shadowrootmode="open">${prerenderedHTML}</template></diffs-container>`,
    })
  );
  await page.goto('/style-csp.html');
  const hosts = page.locator('diffs-container');
  await expect(hosts.first()).toHaveCSS('color-scheme', 'light');
  await expect(hosts.first().locator('[data-line="1"]')).toHaveCSS(
    'outline-color',
    'rgb(1, 2, 3)'
  );

  await page.evaluate(
    async ({ file, options }) => {
      const url = '/dist/index.js';
      const { File } = (await import(url)) as typeof import('../../src');
      const fileContainer =
        document.querySelector<HTMLElement>('diffs-container')!;
      new File(options).hydrate({ file, fileContainer });
      new File(options).render({ file, containerWrapper: document.body });
    },
    { file, options }
  );
  await expect(hosts.first().locator('pre')).not.toHaveAttribute(
    'data-dehydrated'
  );
  await expect(hosts.nth(1)).toHaveCSS('color-scheme', 'light');
  await expect(hosts.nth(1).locator('[data-line="1"]')).toHaveCSS(
    'outline-color',
    'rgb(1, 2, 3)'
  );
  await expect(page.locator('html')).not.toHaveAttribute('data-violation');
});
