import { compactWorker } from '@pierre/trees/wasm';

import { downloadCompact } from './compactPages';

self.onmessage = compactWorker((revision) => {
  if (typeof revision !== 'string') throw new Error('Missing AOSP revision');
  return downloadCompact(revision);
});
