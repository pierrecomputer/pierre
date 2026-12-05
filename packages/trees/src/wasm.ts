import { PathStore } from '@pierre/path-store';
import { tryCreateStore } from '@pierre/path-store-wat';

import type { FileTreeEngine } from './engine';
import { createFileTreeEngine } from './model/engine';

/** Prefer WebAssembly for presorted prepared inputs. Fall back to JavaScript. */
export const wasmEngine: FileTreeEngine = createFileTreeEngine({
  createStore: (options) => tryCreateStore(options) ?? new PathStore(options),
});
