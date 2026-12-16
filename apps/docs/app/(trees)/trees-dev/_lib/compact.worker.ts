import { compactWorker } from '@pierre/trees/wasm';

import { readCompactPages } from './compactPages';

self.onmessage = compactWorker(async function* (revision) {
  if (typeof revision !== 'string') throw new Error('Missing AOSP revision');
  const response = await fetch('/trees-dev/aosp-compact.gz');
  if (!response.ok || response.body == null)
    throw new Error(`AOSP download failed (${response.status})`);
  const bytes = response.body.pipeThrough(new DecompressionStream('gzip'));
  for await (const page of readCompactPages(bytes, revision))
    yield new Uint8Array(page);
});
