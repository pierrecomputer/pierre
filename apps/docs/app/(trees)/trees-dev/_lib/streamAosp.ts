import type { AospSeed } from './aospStream';
import { downloadCompact } from './compactPages';

// Pull one page ahead so decoding overlaps FileTree commits. The worker
// cannot queue the full listing while a slower browser catches up.
async function* pages(signal: AbortSignal, revision: string | null) {
  if (signal.aborted) return;
  const worker = new Worker(new URL('./aosp.worker.ts', import.meta.url), {
    type: 'module',
  });
  let finish:
    | ((page: ArrayBuffer | string[] | string | null) => void)
    | undefined;
  let failure: Error | undefined;
  const read = () =>
    new Promise<ArrayBuffer | string[] | string | null>((resolve) => {
      finish = resolve;
      worker.postMessage(revision);
    });
  worker.onmessage = (event) => finish?.(event.data);
  // A lookahead reply may already have settled while Trees commits the
  // current page. Remember the error so we never pull from a dead worker.
  worker.onerror = worker.onmessageerror = () => {
    failure = new Error('Could not read AOSP worker data');
    finish?.(null);
  };
  const stop = () => {
    worker.terminate();
    finish?.(null);
  };
  signal.addEventListener('abort', stop);
  try {
    let next = read();
    while (!signal.aborted) {
      const page = await next;
      if (failure != null) throw failure;
      if (typeof page === 'string') throw new Error(page);
      if (page == null) break;
      next = read();
      yield page;
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

export async function* compactAosp(seed: AospSeed, signal: AbortSignal) {
  // Reaching this fallback on an isolated page means the shared builder
  // was unavailable. A second worker would reuse the same bootstrap URL.
  if (globalThis.crossOriginIsolated) {
    yield* downloadCompact(seed.compactRevision, signal);
    return;
  }
  for await (const page of pages(signal, seed.compactRevision)) {
    if (!(page instanceof ArrayBuffer))
      throw new Error('Expected compact page');
    yield new Uint8Array(page);
  }
}

export async function* streamAosp(
  seed: Omit<AospSeed, 'compactRevision'>,
  signal: AbortSignal,
  committed: (files: number) => void
) {
  let files = 0;
  for await (const page of pages(signal, null)) {
    if (!Array.isArray(page)) throw new Error('Expected path page');
    if (files + page.length > seed.files)
      throw new Error('AOSP listing exceeds the preview count');
    if (files === 0) {
      if (
        page.length !== seed.paths.length ||
        page.some((path, i) => path !== seed.paths[i])
      )
        throw new Error('AOSP preview and download differ');
    } else {
      yield page;
    }
    files += page.length;
    committed(files);
  }
  if (!signal.aborted && files !== seed.files)
    throw new Error('AOSP listing and preview counts differ');
}

export function createCompactWorker() {
  return new Worker(new URL('./compact.worker.ts', import.meta.url), {
    type: 'module',
  });
}
