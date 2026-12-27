import {
  getPreparedInputPresortedPaths,
  getPreparedPathBytes,
} from '@pierre/path-store';
import type { PathStoreConstructorOptions } from '@pierre/path-store';

import { initializeWasm, WasmUnavailableError } from './engine';
import { PathStore } from './store';

export type StoreFactory = (
  options: PathStoreConstructorOptions,
  rootOrder?: readonly string[]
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
  const count =
    getPreparedPathBytes(options.preparedInput)?.pathCount ??
    getPreparedInputPresortedPaths(options.preparedInput)?.length ??
    0;
  return count > 0 && count <= MAX_PATH_COUNT;
}

// Cache runtime availability and the compiled module, never a live store.
// A JS seed tree can therefore upgrade on a later presorted reset.
export function createStoreFactory(
  loadModule: () => WebAssembly.Module | null
): StoreFactory {
  let compiledModule: WebAssembly.Module | null | undefined;
  return (options, rootOrder) => {
    if (compiledModule === null || !canUseWasm(options)) {
      return null;
    }
    try {
      if (compiledModule === undefined) {
        if (
          typeof WebAssembly === 'undefined' ||
          typeof WebAssembly.Module !== 'function' ||
          typeof WebAssembly.Instance !== 'function' ||
          typeof TextEncoder === 'undefined' ||
          typeof TextEncoder.prototype.encodeInto !== 'function' ||
          typeof TextDecoder === 'undefined'
        ) {
          compiledModule = null;
          return null;
        }
        compiledModule = initializeWasm(loadModule);
      }
      return compiledModule === null
        ? null
        : new PathStore({ ...options, module: compiledModule }, rootOrder);
    } catch (error) {
      if (!(error instanceof WasmUnavailableError)) {
        throw error;
      }
      compiledModule = null;
      return null;
    }
  };
}
