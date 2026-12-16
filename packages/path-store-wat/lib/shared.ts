import base64 from './path-store.wasm.shared.wasm.mjs';
import { PathStore, type SharedRequest, type SharedResult } from './store';

// Test feature support before touching the network. A failure after the
// first read (including a revision mismatch) must never publish or retry.
export async function buildSharedCompact(
  request: SharedRequest,
  source: () => AsyncIterable<Uint8Array>
): Promise<SharedResult | null> {
  let compiled: WebAssembly.Module;
  let memory: WebAssembly.Memory;
  try {
    compiled = new WebAssembly.Module(
      Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    );
    memory = new WebAssembly.Memory({
      initial: 4,
      maximum: 32767,
      shared: true,
    });
  } catch {
    return null;
  }
  return PathStore.buildShared(compiled, memory, request, source());
}
