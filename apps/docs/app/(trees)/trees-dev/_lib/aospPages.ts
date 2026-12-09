export const AOSP_PAGE_SIZE = 1024;

// The generated JSON begins with one compact string array. Consume it as
// bytes arrive and stop before the redundant allExpandedPaths array.
export async function* readAospPages(input: ReadableStream<string>) {
  const prefix = '{"paths":[';
  const entry = /"((?:[^"\\]|\\.)*)"([,\]])/y;
  const reader = input.getReader();
  let started = false;
  let pending = '';
  let paths: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Incomplete AOSP listing');
      pending += value;
      if (!started) {
        if (pending.length < prefix.length) continue;
        if (!pending.startsWith(prefix)) throw new Error('Invalid AOSP header');
        pending = pending.slice(prefix.length);
        started = true;
      }
      let pos = 0;
      while (pos < pending.length) {
        entry.lastIndex = pos;
        const match = entry.exec(pending);
        if (match == null) break;
        pos = entry.lastIndex;
        const path: string = match[1].includes('\\')
          ? JSON.parse(match[0].slice(0, -1))
          : match[1];
        paths.push(path);
        if (paths.length === AOSP_PAGE_SIZE || match[2] === ']') {
          yield paths;
          paths = [];
        }
        if (match[2] === ']') return;
      }
      pending = pending.slice(pos);
      if (pending.length > 4096) throw new Error('Invalid AOSP path');
    }
  } finally {
    await reader.cancel();
  }
}
