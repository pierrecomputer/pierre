import { createStoreFactory, type StoreFactory } from './factory';
import base64 from './path-store.wasm.mjs';

export const tryCreateStore: StoreFactory = createStoreFactory(() => {
  if (typeof atob !== 'function') {
    return null;
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new WebAssembly.Module(bytes);
});

export { buildSharedCompact } from './shared';
