import { createStoreFactory, type StoreFactory } from './factory';
import wasmModule from './path-store.wasm';

export const tryCreateStore: StoreFactory = createStoreFactory(
  () => wasmModule
);

export { buildSharedCompact } from './shared';
