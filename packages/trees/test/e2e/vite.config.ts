import { resolve } from 'node:path';
import { defineConfig, type UserConfig } from 'vite';

const defaultPort = 9221;
const portFromEnv = Number(process.env.FILE_TREE_E2E_PORT);
const port = Number.isFinite(portFromEnv) ? portFromEnv : defaultPort;

// Prebundle the same dist entries for fresh Playwright contexts. The
// standalone server keeps watching individual modules for manual profiling.
const prebundle = process.env.PIERRE_E2E_PREBUNDLE === '1';
const entries: Record<string, string> = prebundle
  ? {
      '/dist/index.js': '@pierre/trees',
      '/dist/react/index.js': '@pierre/trees/react',
      '/dist/wasm.js': '@pierre/trees/wasm',
    }
  : {};

const config: UserConfig = defineConfig({
  publicDir: resolve(
    import.meta.dirname,
    '..',
    '..',
    '..',
    '..',
    'apps/docs/public'
  ),
  root: resolve(import.meta.dirname, '..', '..'),
  resolve: { alias: entries },
  optimizeDeps: {
    // Refresh the bundle even when a dist rebuild leaves the lockfile alone.
    force: prebundle,
    include: ['react', 'react/jsx-runtime', ...Object.values(entries)],
  },
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
  },
});

export default config;
