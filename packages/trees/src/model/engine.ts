import {
  PathStore,
  type PathStoreConstructorOptions,
  type PathStoreOperation,
} from '@pierre/path-store';

import type { FileTreeEngine } from '../engine';

export type FileTreeStore = StoreMethods & { readonly engineKind?: 'wasm' };

// Derive signatures from the JS store. An engine only needs to implement
// the methods the controller actually calls.
type StoreMethods = Pick<
  PathStore,
  | 'add'
  | 'collapse'
  | 'expand'
  | 'getPathCount'
  | 'getPathInfo'
  | 'getVisibleCount'
  | 'getVisibleIndex'
  | 'getVisibleRowContext'
  | 'getVisibleSlice'
  | 'getVisibleTreeProjectionData'
  | 'isExpanded'
  | 'list'
  | 'move'
  | 'on'
  | 'remove'
> & {
  // Trees passes operations, never a callback tied to a concrete store.
  batch(operations: readonly PathStoreOperation[]): void;
};

/** What a `FileTreeEngine` really is behind its opaque public type. */
export interface FileTreeEngineImpl {
  createStore(options: PathStoreConstructorOptions): FileTreeStore;
}

const defaultEngine: FileTreeEngineImpl = {
  createStore: (options) => new PathStore(options),
};

/** Brand an implementation as the opaque engine value consumers pass around. */
export function createFileTreeEngine(impl: FileTreeEngineImpl): FileTreeEngine {
  // The brand is a type-level marker only; the runtime value is the impl.
  return impl as unknown as FileTreeEngine;
}

export function resolveFileTreeEngine(
  engine: FileTreeEngine | undefined
): FileTreeEngineImpl {
  return engine == null
    ? defaultEngine
    : (engine as unknown as FileTreeEngineImpl);
}
