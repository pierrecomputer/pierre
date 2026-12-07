import { expect, type Page, test } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const switchName = 'Prefer WebAssembly';

// Check every host, including demos that mount multiple independent models.
async function expectEngine(page: Page, engine: 'js' | 'wasm') {
  const hosts = page.locator('main file-tree-container:visible');
  await expect(
    hosts.first().locator('[data-item-path]:visible').first()
  ).toBeVisible();
  await expect
    .poll(async () =>
      hosts.evaluateAll((elements) => [
        ...new Set(
          elements.map((element) =>
            element.getAttribute('data-file-tree-engine')
          )
        ),
      ])
    )
    .toEqual([engine]);
}

// New demo pages should exercise both engines without maintaining a second
// list of routes here. Keep the main demo small for the browser suite.
const demos = join(__dirname, '../../app/(trees)/trees-dev');
const routes = readdirSync(demos)
  .filter((name) => existsSync(join(demos, name, 'page.tsx')))
  .map((name) => '/' + name);
for (const slug of ['?workload=demo-small&expansion=collapsed', ...routes]) {
  test(`switches all trees on /trees-dev${slug}`, async ({ page }) => {
    await page.addInitScript(() => {
      WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
        construct(target, args) {
          const instance = Reflect.construct(
            target,
            args
          ) as WebAssembly.Instance;
          if ('ingest' in instance.exports) performance.mark('trees-instance');
          return instance;
        },
      });
    });
    const instanceCount = () =>
      page.evaluate(
        () => performance.getEntriesByName('trees-instance').length
      );
    await page.goto('/trees-dev' + slug);
    const initial = page.url();
    const toggle = page.getByRole('switch', { name: switchName });
    const rows = () =>
      page
        .locator('main file-tree-container:visible')
        .evaluateAll((hosts) =>
          hosts.map((host) =>
            Array.from(
              host.shadowRoot!.querySelectorAll(
                'button[data-type="item"][data-item-path]'
              ),
              (row) => row.getAttribute('data-item-path')
            ).slice(0, 5)
          )
        );
    await expectEngine(page, 'js');
    const initialRows = await rows();
    expect(initialRows.every((paths) => paths.length > 0)).toBe(true);
    expect(await instanceCount()).toBe(0);
    await toggle.click();
    await expectEngine(page, 'wasm');
    await expect.poll(rows).toEqual(initialRows);
    await expect(page.getByText('Running WebAssembly')).toBeVisible();
    const count = await instanceCount();
    expect(count).toBeGreaterThan(0);
    await toggle.click();
    await expectEngine(page, 'js');
    await expect(page.getByText('Running JavaScript')).toBeVisible();
    expect(await instanceCount()).toBe(count);
    await expect(page).toHaveURL(initial);
  });
}

test('keeps the preference through navigation and reload until reset', async ({
  page,
}) => {
  await page.goto('/trees-dev/react?engine=wasm');
  await expectEngine(page, 'wasm');
  await page.getByRole('link', { name: 'Density', exact: true }).click();
  await expect(page).toHaveURL(/density\?engine=wasm$/);
  await expectEngine(page, 'wasm');
  await page.reload();
  await expectEngine(page, 'wasm');
  await page.getByRole('button', { name: 'Reset to Defaults' }).click();
  await expectEngine(page, 'js');
  await expect(
    page.getByRole('switch', { name: switchName })
  ).not.toBeChecked();
});

test('reports an actual fallback separately from the preference', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'WebAssembly', { value: undefined });
  });
  await page.goto('/trees-dev/react?engine=wasm');
  await expectEngine(page, 'js');
  await expect(page.getByRole('switch', { name: switchName })).toBeChecked();
  await expect(page.getByText('JavaScript fallback')).toBeVisible();
  await expect(page.getByText('Running WebAssembly')).toBeHidden();
});
