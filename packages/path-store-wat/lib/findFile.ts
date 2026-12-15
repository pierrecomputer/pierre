import { ArrayId, type Engine } from './engine';

// Traverse live child lists in canonical order, including closed folders.
// Cache the basename test once per interned name. For a query spanning '/',
// only the directory suffix preceding the last slash can match across the
// file boundary. An earlier match in the parent covers every descendant.
export async function findFileId(
  engine: Engine,
  query: string,
  wait: () => Promise<void>
): Promise<number | null> {
  const slash = query.lastIndexOf('/');
  const parentPart = query.slice(0, slash + 1);
  const tail = query.slice(slash + 1);
  const matches = new Uint8Array(engine.exports.segmentCount());
  const stack = [
    { dir: 0, index: 0, prefix: '', matched: false, eligible: slash < 0 },
  ];
  while (stack.length > 0) {
    // Viewport reads can grow linear memory while the scan is suspended.
    engine.sync();
    const pool = engine.i32(ArrayId.pool);
    const offset = engine.i32(ArrayId.dChildBase);
    const count = engine.i32(ArrayId.dChildCount);
    const directory = engine.i32(ArrayId.dir);
    const names = engine.i32(ArrayId.name);
    const deadline = performance.now() + 3;
    let steps = 0;
    while (stack.length > 0) {
      if (++steps % 512 === 0 && performance.now() >= deadline) break;
      const frame = stack[stack.length - 1];
      if (frame.index >= count[frame.dir]) {
        stack.pop();
        continue;
      }
      const id = pool[offset[frame.dir] + frame.index++];
      const dir = directory[id],
        name = names[id];
      if (dir >= 0) {
        const segment = engine.segmentText(name).toLowerCase() + '/';
        const prefix = slash < 0 ? segment : frame.prefix + segment;
        stack.push({
          dir,
          index: 0,
          prefix,
          matched: frame.matched || prefix.includes(query),
          eligible: slash < 0 || prefix.endsWith(parentPart),
        });
      } else if (frame.matched) {
        return id;
      } else if (frame.eligible) {
        if (matches[name] === 0) {
          const text = engine.segmentText(name).toLowerCase();
          matches[name] = (
            slash < 0 ? text.includes(tail) : text.startsWith(tail)
          )
            ? 2
            : 1;
        }
        if (matches[name] === 2) return id;
      }
    }
    if (stack.length > 0) await wait();
  }
  return null;
}
