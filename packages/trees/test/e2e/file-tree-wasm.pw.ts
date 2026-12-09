import { expect, test } from '@playwright/test';

// Use a real document policy. CDP-evaluated scripts can bypass CSP checks.
for (const mode of ['allowed', 'blocked', 'missing'] as const) {
  test(`Wasm preference survives reset with WebAssembly ${mode}`, async ({
    page,
  }) => {
    await page.route('**/wasm-test.html', (route) =>
      route.fulfill({
        contentType: 'text/html',
        headers:
          mode === 'blocked'
            ? { 'Content-Security-Policy': "script-src 'self' 'unsafe-inline'" }
            : {},
        body: `<!doctype html>
        <div id="mount" style="height:200px"></div>
        <script type="module">
          let attempts = 0;
          let instances = 0;
          if ('${mode}' === 'missing') {
            window.WebAssembly = window.atob = window.TextEncoder = window.TextDecoder = undefined;
          } else {
            WebAssembly.Module = new Proxy(WebAssembly.Module, {
              construct(target, args) { attempts++; return new target(...args); }
            });
            WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
              // A policy can block compilation or instantiation. Count only
              // instances that were constructed successfully.
              construct(target, args) {
                const instance = new target(...args);
                instances++;
                return instance;
              }
            });
          }
          const { FileTree, preparePresortedFileTreeBytes, preparePresortedFileTreeInput } = await import('/dist/index.js');
          const { wasmEngine } = await import('/dist/wasm.js');
          const tree = new FileTree({ engine: wasmEngine, paths: ['seed'] });
          tree.render({ containerWrapper: document.getElementById('mount') });
          document.body.dataset.before = attempts;
          document.body.dataset.seedEngine = tree.getFileTreeContainer().dataset.fileTreeEngine;
          for (const path of ['first', 'second']) {
            tree.resetPaths({ preparedInput: preparePresortedFileTreeInput([path]) });
          }
          // A pre-encoded payload still works if all encoding APIs are missing.
          const data = Uint8Array.of(0xc3, 0xa9, 10).buffer;
          const preparedInput = preparePresortedFileTreeBytes(
            { version: 1, pathCount: 1, data }, { transfer: true }
          );
          tree.resetPaths({ preparedInput });
          tree.add('after');
          document.body.dataset.attempts = attempts;
          document.body.dataset.instances = instances;
        </script>`,
      })
    );
    await page.goto('/wasm-test.html');
    const body = page.locator('body');
    await expect(body).toHaveAttribute('data-before', '0');
    await expect(body).toHaveAttribute('data-seed-engine', 'js');
    await expect(page.locator('file-tree-container')).toHaveAttribute(
      'data-file-tree-engine',
      mode === 'allowed' ? 'wasm' : 'js'
    );
    await expect(body).toHaveAttribute(
      'data-attempts',
      mode === 'missing' ? '0' : '1'
    );
    await expect(body).toHaveAttribute(
      'data-instances',
      mode === 'allowed' ? '3' : '0'
    );
    await expect(page.locator('[data-item-path="é"]')).toBeVisible();
    await expect(page.locator('[data-item-path="after"]')).toBeVisible();
  });
}
