import {
  PathStore,
  type PathStoreConstructorOptions,
  type PathStoreOperation,
} from '@pierre/path-store';

import type { FileTreeEngine } from '../engine';
import type { FileTreeCompactOptions } from './publicTypes';

export interface CompactHeap {
  module: WebAssembly.Module;
  memory: WebAssembly.Memory;
}
export type CompactBuilder = (request: unknown) => Promise<CompactHeap | null>;

export type FileTreeStore = StoreMethods & {
  readonly engineKind?: 'wasm';
  findFirstFile?(
    query: string,
    wait: () => Promise<void>
  ): Promise<string | null>;
  stageCompact?(
    chunks: AsyncIterable<Uint8Array>,
    listing: FileTreeCompactOptions,
    options: PathStoreConstructorOptions,
    wait: () => Promise<void>,
    build?: CompactBuilder
  ): Promise<{ store: FileTreeStore; lastPath: string }>;
};

// Derive signatures from the JS store. An engine only needs to implement
// the methods the controller actually calls.
type StoreMethods = Pick<
  PathStore,
  | 'add'
  | 'applyChildPatch'
  | 'beginChildLoad'
  | 'completeChildLoad'
  | 'failChildLoad'
  | 'getDirectoryLoadState'
  | 'getUnloadedDirectories'
  | 'markDirectoryUnloaded'
  | 'collapse'
  | 'expand'
  | 'getExpandedDirectoryPaths'
  | 'getFlattenedTerminalPath'
  | 'getPathCount'
  | 'getPathInfo'
  | 'getVisibleCount'
  | 'getVisibleIndex'
  | 'getVisibleRowContext'
  | 'getVisibleSlice'
  | 'getVisibleTreeProjectionData'
  | 'isExpanded'
  | 'list'
  | 'listChildren'
  | 'move'
  | 'on'
  | 'remove'
> & {
  // Page publication can group store calls without taking an engine-specific argument.
  batch(operations: readonly PathStoreOperation[] | (() => void)): void;
};

export interface RootOrder {
  names: readonly string[];
  compare(left: string, right: string): number;
}

/** What a `FileTreeEngine` really is behind its opaque public type. */
export interface FileTreeEngineImpl {
  createStore(
    options: PathStoreConstructorOptions,
    rootOrder?: RootOrder
  ): FileTreeStore;
}

const defaultEngine: FileTreeEngineImpl = {
  createStore: (options, rootOrder) =>
    new PathStore(options, rootOrder?.compare),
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
