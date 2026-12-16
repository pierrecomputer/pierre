import { readAospPages } from './aospPages';
import { readCompactPages } from './compactPages';
import { AOSP_UPGRADE_DATA_URL } from './workloadMeta';

async function* download(revision: string | null) {
  const response = await fetch(
    revision == null ? AOSP_UPGRADE_DATA_URL : '/trees-dev/aosp-compact.gz'
  );
  if (!response.ok || response.body == null)
    throw new Error(`AOSP download failed (${response.status})`);
  const bytes = response.body.pipeThrough(new DecompressionStream('gzip'));
  if (revision != null) yield* readCompactPages(bytes, revision);
  else
    yield* readAospPages(
      bytes.pipeThrough(new TextDecoderStream('utf-8', { fatal: true }))
    );
}

let pages: ReturnType<typeof download> | undefined;
self.onmessage = async ({ data }: MessageEvent<string | null>) => {
  try {
    pages ??= download(data);
    const { value } = await pages.next();
    if (value instanceof ArrayBuffer)
      self.postMessage(value, { transfer: [value] });
    else self.postMessage(value ?? null);
  } catch (error) {
    self.postMessage(String(error));
  }
};
