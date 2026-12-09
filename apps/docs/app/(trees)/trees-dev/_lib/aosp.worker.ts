import { readAospPages } from './aospPages';
import { AOSP_UPGRADE_DATA_URL } from './workloadMeta';

async function* download() {
  const response = await fetch(AOSP_UPGRADE_DATA_URL);
  if (!response.ok || response.body == null)
    throw new Error(`AOSP download failed (${response.status})`);
  yield* readAospPages(
    response.body
      .pipeThrough(new DecompressionStream('gzip'))
      .pipeThrough(new TextDecoderStream('utf-8', { fatal: true }))
  );
}

const pages = download();
self.onmessage = async () => {
  try {
    const result = await pages.next();
    self.postMessage(result.value ?? null);
  } catch (error) {
    self.postMessage(String(error));
  }
};
