import { PathStore } from '@pierre/path-store';
import { buildSharedCompact, tryCreateStore } from '@pierre/path-store-wat';

import type { FileTreeEngine } from './engine';
import { createFileTreeEngine } from './model/engine';

/** Prefer WebAssembly for presorted prepared inputs. Fall back to JavaScript. */
export const wasmEngine: FileTreeEngine = createFileTreeEngine({
  createStore: (options, rootOrder) =>
    tryCreateStore(options, rootOrder?.names) ??
    new PathStore(options, rootOrder?.compare),
});

/** Entry point for a trusted, single-use module worker. */
export function compactWorker(
  source: (input: unknown) => AsyncIterable<Uint8Array>
): (event: MessageEvent) => Promise<void> {
  return async ({ data }) => {
    try {
      self.postMessage(
        await buildSharedCompact(data.request, () => source(data.input))
      );
    } catch (error) {
      self.postMessage(String(error));
    }
  };
}
