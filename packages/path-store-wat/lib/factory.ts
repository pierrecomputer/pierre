import { getPreparedInputPresortedPaths } from '@pierre/path-store';
import type { PathStoreConstructorOptions } from '@pierre/path-store';

import { initializeWasm, WasmUnavailableError } from './engine';
import { PathStore } from './store';

export type StoreFactory = (
  options: PathStoreConstructorOptions
) => PathStore | null;

// Tables use 32-bit byte offsets with several columns per node and room
// for growth. Decline very large reservations before allocating an instance.
const MAX_PATH_COUNT = 1 << 24;

function canUseWasm(options: PathStoreConstructorOptions): boolean {
  if (
    options.preparedInput == null ||
    (options.sort != null && options.sort !== 'default') ||
    (typeof options.initialExpansion === 'number' &&
      options.initialExpansion > 0x7ffffffd)
  ) {
    return false;
  }
  const paths = getPreparedInputPresortedPaths(options.preparedInput);
  return paths != null && paths.length > 0 && paths.length <= MAX_PATH_COUNT;
}

// Cache runtime availability and the compiled module, never a live store.
// A JS seed tree can therefore upgrade on a later presorted reset.
export function createStoreFactory(
  loadModule: () => WebAssembly.Module | null
): StoreFactory {
  let module: WebAssembly.Module | null | undefined;
  return (options) => {
    if (module === null || !canUseWasm(options)) {
      return null;
    }
    try {
      if (module === undefined) {
        if (
          typeof WebAssembly === 'undefined' ||
          typeof WebAssembly.Module !== 'function' ||
          typeof WebAssembly.Instance !== 'function' ||
          typeof TextEncoder === 'undefined' ||
          typeof TextEncoder.prototype.encodeInto !== 'function' ||
          typeof TextDecoder === 'undefined'
        ) {
          module = null;
          return null;
        }
        module = initializeWasm(loadModule);
      }
      return module === null ? null : new PathStore({ ...options, module });
    } catch (error) {
      if (!(error instanceof WasmUnavailableError)) {
        throw error;
      }
      module = null;
      return null;
    }
  };
}
