import { readFileSync } from 'node:fs';

const engine = readFileSync(
  new URL('../dist/path-store.wasm', import.meta.url)
);

/** Give each caller a fresh module compiled from the optimized package bytes. */
export function compileEngine(): WebAssembly.Module {
  return new WebAssembly.Module(engine);
}
