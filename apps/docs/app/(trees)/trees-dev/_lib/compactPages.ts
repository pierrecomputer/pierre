export const COMPACT_PAGE_BYTES = 256 * 1024;

// Use the same decompression and revision check when the browser cannot
// start the shared worker and the main thread has to build the index.
export async function* downloadCompact(revision: string, signal?: AbortSignal) {
  const response = await fetch('/trees-dev/aosp-compact.gz', { signal });
  if (!response.ok || response.body == null)
    throw new Error(`AOSP download failed (${response.status})`);
  const bytes = response.body.pipeThrough(new DecompressionStream('gzip'));
  for await (const page of readCompactPages(bytes, revision))
    yield new Uint8Array(page);
}

// Transfer fixed-size pages independent of the network and gzip framing.
// Only the hashes remain here after the buffer is detached. End of stream
// is a commit signal, so never report it before verifying the revision.
export async function* readCompactPages(
  input: ReadableStream<Uint8Array>,
  revision: string
) {
  const reader = input.getReader();
  const hashes: ArrayBuffer[] = [];
  let buffer = new Uint8Array(COMPACT_PAGE_BYTES),
    used = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let at = 0;
      while (at < value.length) {
        const take = Math.min(buffer.length - used, value.length - at);
        buffer.set(value.subarray(at, at + take), used);
        used += take;
        at += take;
        if (used === buffer.length) {
          hashes.push(await crypto.subtle.digest('SHA-256', buffer));
          yield buffer.buffer;
          buffer = new Uint8Array(COMPACT_PAGE_BYTES);
          used = 0;
        }
      }
    }
    if (used > 0) {
      const last = buffer.slice(0, used);
      hashes.push(await crypto.subtle.digest('SHA-256', last));
      yield last.buffer;
    }
    const digest = await crypto.subtle.digest(
      'SHA-256',
      await new Blob(hashes).arrayBuffer()
    );
    const hex = Array.from(new Uint8Array(digest), (n) =>
      n.toString(16).padStart(2, '0')
    ).join('');
    if (hex !== revision)
      throw new Error('AOSP listing revision differs from preview');
  } finally {
    await reader.cancel();
  }
}
