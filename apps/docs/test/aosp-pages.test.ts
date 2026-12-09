import { expect, test } from 'bun:test';

import { readAospPages } from '../app/(trees)/trees-dev/_lib/aospPages';
import { streamAosp } from '../app/(trees)/trees-dev/_lib/streamAosp';

function chunks(text: string) {
  return new ReadableStream<string>({
    start(controller) {
      for (let pos = 0; pos < text.length; pos += 7)
        controller.enqueue(text.slice(pos, pos + 7));
      controller.close();
    },
  });
}

test('streams the generated paths across chunk boundaries without needing the expansion array', async () => {
  const paths = Array.from({ length: 1025 }, (_, i) => `a/"☃",\\${i}`);
  const pages = readAospPages(chunks(JSON.stringify({ paths })));
  expect((await pages.next()).value).toEqual(paths.slice(0, 1024));
  expect((await pages.next()).value).toEqual(paths.slice(1024));
  expect((await pages.next()).done).toBe(true);
});

test('rejects truncated listings', () => {
  expect(readAospPages(chunks('{"paths":["unfinished')).next()).rejects.toThrow(
    'Incomplete'
  );
});

test('a worker error after a prefetched page stops the stream on its next pull', async () => {
  const OriginalWorker = globalThis.Worker;
  let stopped = false;
  let reads = 0;
  // The producer is suspended at yield while the lookahead reply arrives.
  const worker = {
    onmessage: (_event: { data: string[] }) => {},
    onerror: () => {},
    postMessage() {
      this.onmessage({ data: [String(reads++)] });
    },
    terminate() {
      stopped = true;
    },
  };
  globalThis.Worker = function () {
    return worker;
  } as unknown as typeof Worker;
  try {
    const seed = { paths: ['0'], files: 4, rows: 4, flattenedRows: 4 };
    const source = streamAosp(seed, new AbortController().signal, () => {});
    expect((await source.next()).value).toEqual(['1']);
    expect(reads).toBe(3);
    worker.onerror();
    expect(source.next()).rejects.toThrow('worker');
    expect(stopped).toBe(true);
  } finally {
    globalThis.Worker = OriginalWorker;
  }
});
