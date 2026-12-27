import { comparePreparedPaths, parseInputPath } from '@pierre/path-store';

import type { CompactBuilder, CompactHeap, FileTreeStore } from './engine';
import type {
  FileTreeCompactOptions,
  FileTreeCompactSource,
  FileTreePathSource,
  FileTreePathStream,
  FileTreePathStreamResult,
} from './publicTypes';

const COMMIT_PATHS = 128;
const CHUNK_PATHS = 4096;
const CHUNK_CHARACTERS = 256 * 1024;

// Own only one bounded source chunk. Copy it before yielding so changes to
// the producer's array cannot invalidate validation or the resume cursor.
function readChunk(value: readonly string[]): string[] {
  if (!Array.isArray(value) || value.length > CHUNK_PATHS) {
    throw new Error('Expected a chunk of at most 4096 paths');
  }
  let remaining = CHUNK_CHARACTERS;
  const paths: string[] = [];
  for (const path of value) {
    if (typeof path !== 'string' || path.length > remaining)
      throw new Error('Invalid or oversized path chunk');
    remaining -= path.length;
    paths.push(path);
  }
  return paths;
}

// Ordinary batches can retain earlier writes on failure. Preflight each
// commit against the live store and names created by this commit.
function publish(store: FileTreeStore, paths: string[], after?: string): void {
  let previous = after == null ? undefined : parseInputPath(after);
  const names = new Map<string, 'directory' | 'file'>();
  for (const path of paths) {
    const entry = parseInputPath(path);
    if (entry.segments.length > 256 || entry.segments.includes(''))
      throw new Error(`Invalid stream path: "${path}"`);
    if (previous != null && comparePreparedPaths(previous, entry) >= 0)
      throw new Error(`Out-of-order stream path: "${path}"`);
    previous = entry;
    let prefix = '';
    for (const [i, segment] of entry.segments.entries()) {
      prefix += segment;
      const leaf = i === entry.segments.length - 1;
      const existing = names.get(prefix) ?? store.getPathInfo(prefix)?.kind;
      if (existing === 'file' || (leaf && existing != null))
        throw new Error(`Conflicting stream path: "${path}"`);
      names.set(prefix, leaf && !entry.isDirectory ? 'file' : 'directory');
      prefix += '/';
    }
  }
  store.batch(paths.map((path) => ({ type: 'add', path })));
}

// Cancellation must also settle when next() never resolves. Remove the
// abort listener after every pull instead of retaining one per source chunk.
async function pull<T>(iterator: AsyncIterator<T>, signal: AbortSignal) {
  let stop!: () => void;
  try {
    return await new Promise<IteratorResult<T>>((resolve, reject) => {
      stop = () => resolve({ done: true, value: undefined });
      signal.addEventListener('abort', stop, { once: true });
      void Promise.resolve(iterator.next()).then(resolve, reject);
    });
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

// Cancel a blocked producer without waiting for next() or return(). The
// caller aborts the source signal on failure so a worker can release a pull.
export async function* compactChunks(
  source: FileTreeCompactSource,
  signal: AbortSignal
): AsyncGenerator<Uint8Array> {
  signal.throwIfAborted();
  const iterator = source({ signal })[Symbol.asyncIterator]();
  let complete = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const item = await pull(iterator, signal);
      signal.throwIfAborted();
      if (item == null || item.done === true) {
        complete = true;
        return;
      }
      yield item.value;
    }
  } finally {
    if (!complete)
      void Promise.resolve()
        .then(() => iterator.return?.())
        .catch(() => {});
  }
}

export function startPathStream(
  store: FileTreeStore,
  source: FileTreePathSource,
  after: string | undefined,
  wait: (signal: AbortSignal) => Promise<void>,
  batch: (commit: () => void) => void,
  release: () => void
): FileTreePathStream {
  const abort = new AbortController();
  const { signal } = abort;
  let settled = false;
  let lastPath = after;
  let committed = 0;

  // Defer calling the source until the controller has registered the run.
  const done = Promise.resolve().then(
    async (): Promise<FileTreePathStreamResult> => {
      let iterator: AsyncIterator<readonly string[]> | undefined;
      try {
        if (after != null && store.getPathInfo(after)?.path !== after)
          throw new Error('Resume path is absent from this tree');
        if (!signal.aborted)
          iterator = source({ after, signal })[Symbol.asyncIterator]();
        while (iterator != null && !signal.aborted) {
          const item = await pull(iterator, signal);
          if (signal.aborted) break;
          if (item.done === true)
            return { status: 'complete', committed, lastPath };
          const chunk = readChunk(item.value);
          // Yield even for empty chunks from an immediately ready source.
          for (
            let offset = 0;
            offset < Math.max(1, chunk.length);
            offset += COMMIT_PATHS
          ) {
            await wait(signal);
            if (signal.aborted || chunk.length === 0) break;
            const page = chunk.slice(offset, offset + COMMIT_PATHS);
            // The outer batch delays notifications until the inner ordered
            // writes and their checkpoint agree. A throwing subscriber can
            // stop the run, but cannot roll those writes back.
            batch(() => {
              publish(store, page, lastPath);
              committed += page.length;
              lastPath = page[page.length - 1];
            });
          }
        }
      } catch (error) {
        if (!signal.aborted) {
          abort.abort();
          return { status: 'error', error, committed, lastPath };
        }
      } finally {
        settled = true;
        release();
        if (signal.aborted && iterator != null) {
          // Best effort. A stalled async generator can also block return().
          void Promise.resolve()
            .then(() => iterator?.return?.())
            .catch(() => {});
        }
      }
      return { status: 'cancelled', committed, lastPath };
    }
  );
  return {
    done,
    cancel() {
      if (settled || signal.aborted) return;
      release();
      abort.abort();
    },
  };
}

// A worker is dedicated to one build. Terminate it before reading the
// result so there can never be concurrent writers to the shared heap.
export function compactBuilder(
  workerOptions: FileTreeCompactOptions['worker'],
  signal: AbortSignal
): CompactBuilder | undefined {
  if (
    workerOptions == null ||
    !globalThis.crossOriginIsolated ||
    typeof SharedArrayBuffer === 'undefined'
  )
    return;
  return async (request: unknown) => {
    signal.throwIfAborted();
    let worker: Worker;
    try {
      worker = workerOptions.create();
    } catch (error) {
      // Some browsers reject a blocked bootstrap in the constructor.
      if (error instanceof DOMException && error.name === 'SecurityError')
        return null;
      throw error;
    }
    let stop!: () => void;
    try {
      signal.throwIfAborted();
      return await new Promise<CompactHeap | null>((resolve, reject) => {
        stop = () => reject(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        worker.onmessage = ({ data }) => {
          if (typeof data === 'string') reject(new Error(data));
          else if (
            data === null ||
            (data?.memory != null && data.module != null)
          )
            resolve(data);
          else reject(new Error('Invalid compact worker result'));
        };
        worker.onerror = (event) => {
          // A blocked worker script dispatches a plain Event before it can
          // read the source. Use the ordinary builder in that case only.
          if (event instanceof ErrorEvent)
            reject(new Error(`Compact worker crashed: ${event.message}`));
          else resolve(null);
        };
        worker.onmessageerror = () =>
          reject(new Error('Could not receive the compact worker result'));
        worker.postMessage({ request, input: workerOptions.input });
      });
    } finally {
      worker.terminate();
      signal.removeEventListener('abort', stop);
    }
  };
}
