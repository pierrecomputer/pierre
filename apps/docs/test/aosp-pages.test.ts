import { expect, test } from 'bun:test';

import { readAospPages } from '../app/(trees)/trees-dev/_lib/aospPages';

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
