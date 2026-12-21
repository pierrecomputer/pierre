import { expect, test } from '@playwright/test';

test('a file rendered into an iframe adopts sheets from the iframe document', async ({
  page,
}) => {
  await page.goto('/test/e2e/fixtures/index.html');
  await page.evaluate(async () => {
    const entry = '/dist/index.js';
    const api: typeof import('../../src') = await import(entry);
    await api.preloadHighlighter({
      themes: api.getThemes(api.DEFAULT_THEMES),
      langs: [],
    });
    const frame = document.createElement('iframe');
    frame.srcdoc = '<!doctype html><div id="file"></div>';
    await new Promise<void>((resolve) => {
      frame.onload = () => resolve();
      document.body.appendChild(frame);
    });
    const file = new api.File({
      disableErrorHandling: true,
      disableFileHeader: true,
      themeType: 'light',
      unsafeCSS: '[data-line] { outline: 1px solid rgb(1, 2, 3); }',
    });
    file.render({
      fileContainer: frame.contentDocument!.getElementById('file')!,
      deferManagers: true,
      file: { name: 'hello.txt', contents: 'Hello\n' },
    });
  });

  const frame = page.frameLocator('iframe');
  const host = frame.locator('#file');
  await expect(host).toHaveCSS('color-scheme', 'light');
  expect(
    await host.evaluate(
      (element) => element.shadowRoot?.adoptedStyleSheets.length
    )
  ).toBe(2);
  await expect(frame.locator('[data-line="1"]')).toHaveCSS(
    'outline-color',
    'rgb(1, 2, 3)'
  );
});
