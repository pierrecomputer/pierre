import { init } from '../lib/core';
import { optimizeWasm, transformWat, wat2wasm } from '../scripts/build';

// The limit tests repeatedly reset the engine. Share its compiled code
// while init() still creates fresh instances and memory on demand.
let compiled: WebAssembly.Module | undefined;
export function loadWasm(): WebAssembly.Module {
  return (compiled ??= new WebAssembly.Module(
    optimizeWasm(
      wat2wasm(
        'patch.wat',
        transformWat(new URL('../src/patch.wat', import.meta.url))
      )
    )
  ));
}
init(loadWasm);

export * from '../lib/core';
export { mulberry32 } from '../benchmark/fixtures';
