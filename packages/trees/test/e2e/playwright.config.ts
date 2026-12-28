import {
  defineConfig,
  devices,
  type PlaywrightTestConfig,
} from '@playwright/test';

import { loadWorktreeEnv } from '../../../../scripts/load-worktree-env.mjs';

// Pull `PIERRE_PORT_OFFSET` from `.env.worktree` when Playwright is launched
// outside a moon task (e.g. `pnpm exec playwright test` from the package root).
loadWorktreeEnv();

const portOffset = Number(process.env.PIERRE_PORT_OFFSET ?? 0);
const e2ePort = 4173 + portOffset;
const e2eBaseUrl = `http://127.0.0.1:${e2ePort}`;
const e2eOutputDir = `/tmp/pierre-trees-playwright-results${portOffset > 0 ? `-${portOffset}` : ''}`;

const config: PlaywrightTestConfig = defineConfig({
  testDir: '.',
  testMatch: ['**/*.pw.ts'],
  outputDir: e2eOutputDir,
  fullyParallel: true,
  reporter: 'list',
  timeout: 30_000,
  // Two retries in CI absorb the rare HTML5-drag flake when mousemove events
  // race with the browser's dragover handoff under parallel worker pressure.
  // Local runs keep retries off so flakes stay visible during development.
  retries: process.env.CI ? 2 : 0,
  expect: {
    timeout: 5_000,
  },
  use: {
    baseURL: e2eBaseUrl,
    headless: true,
    viewport: { width: 1200, height: 800 },
  },
  webServer: {
    // Run the installed Vite directly so the browser image needs no Moon setup.
    command: 'node ../../node_modules/vite/bin/vite.js --config vite.config.ts',
    env: { FILE_TREE_E2E_PORT: String(e2ePort), PIERRE_E2E_PREBUNDLE: '1' },
    url: `${e2eBaseUrl}/test/e2e/fixtures/file-tree-style-isolation.html`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    ...(process.env.TREES_CROSS_BROWSER === '1'
      ? (['webkit', 'firefox'] as const).map((browserName) => ({
          name: browserName,
          use: { browserName },
          // Include the shared suites plus individual portable tests in
          // suites that also use Chromium-only APIs.
          grep: [
            /file-tree-(git-status|large-scroll|mutations|rename|search|stream|style-isolation|wasm)\.pw\.ts/,
            /@cross-browser/,
          ],
        }))
      : []),
  ],
});

export default config;
