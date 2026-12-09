import type { AospSeed } from './aospStream';

// Pull one page ahead so decoding overlaps FileTree commits. The worker
// cannot queue the full listing while a slower browser catches up.
export async function* streamAosp(
  seed: AospSeed,
  signal: AbortSignal,
  committed: (files: number) => void
) {
  const worker = new Worker(new URL('./aosp.worker.ts', import.meta.url), {
    type: 'module',
  });
  let finish: ((page: string[] | string | null) => void) | undefined;
  let failure: Error | undefined;
  const read = () =>
    new Promise<string[] | string | null>((resolve) => {
      finish = resolve;
      worker.postMessage(null);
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
    let files = 0;
    let next = read();
    while (!signal.aborted) {
      const page = await next;
      if (failure != null) throw failure;
      if (typeof page === 'string') throw new Error(page);
      if (page == null) break;
      if (files + page.length > seed.files)
        throw new Error('AOSP listing exceeds the preview count');
      next = read();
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
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
