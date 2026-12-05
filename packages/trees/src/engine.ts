declare const FILE_TREE_ENGINE: unique symbol;

/**
 * Opaque store preference. The JavaScript store is the default.
 * Import `wasmEngine` from `@pierre/trees/wasm` to prefer WebAssembly for
 * large presorted prepared inputs.
 */
export interface FileTreeEngine {
  readonly [FILE_TREE_ENGINE]: true;
}
