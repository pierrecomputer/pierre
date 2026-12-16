import { ArrayId, type Engine, FLAG_REMOVED, SEG_LEN_MASK } from './engine';

// A multi-component needle contains at least one entire folder name.
// Mark only the branches leading to that name. Walking those branches in
// child order still finds the first match after moves and sorted inserts.
async function branchesContaining(
  engine: Engine,
  folder: string,
  wait: () => Promise<void>
): Promise<Uint8Array> {
  engine.sync();
  const branches = new Uint8Array(engine.i32(ArrayId.dNode).length);
  const tested = new Uint8Array(engine.exports.segmentCount());
  const initial = folder.charCodeAt(0);
  const second = folder.charCodeAt(1);
  let index = 1;
  while (index < branches.length) {
    engine.sync();
    const nodes = engine.i32(ArrayId.dNode);
    const names = engine.i32(ArrayId.name);
    const meta = engine.i32(ArrayId.meta);
    const parents = engine.i32(ArrayId.parent);
    const directory = engine.i32(ArrayId.dir);
    const offsets = engine.i32(ArrayId.segOff);
    const bytes = engine.u8(ArrayId.segBytes);
    const lengths = engine.i32(ArrayId.segLen);
    const start = index;
    const deadline = performance.now() + 3;
    for (; index < branches.length; index++) {
      if (
        index !== start &&
        index % 1024 === 0 &&
        performance.now() >= deadline
      )
        break;
      let id = nodes[index];
      if ((meta[id] & FLAG_REMOVED) !== 0) continue;
      const name = names[id];
      // A different ASCII initial cannot match. Preserve normal Unicode
      // lowercase and escaped path handling for all other candidates.
      const offset = offsets[name];
      const first = bytes[offset];
      if (first < 128) {
        if ((first | 32) !== (initial | 32)) continue;
        // Reject common initials before decoding shared UTF-8. At this
        // point the first byte is one complete ASCII code point, so the
        // following byte starts a new character. Defer Unicode to JS.
        if (folder.length > 1) {
          if ((lengths[name] & SEG_LEN_MASK) < 2) continue;
          const next = bytes[offset + 1];
          if (next < 128 && (next | 32) !== (second | 32)) continue;
        }
      }
      if (tested[name] === 0)
        tested[name] =
          engine.segmentText(name).toLowerCase() === folder ? 2 : 1;
      if (tested[name] === 1) continue;
      while (id > 0 && branches[directory[id]] === 0) {
        branches[directory[id]] = 1;
        id = parents[id];
      }
    }
    if (index < branches.length) await wait();
  }
  return branches;
}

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
  const previousSlash = parentPart.lastIndexOf('/', slash - 1);
  let branches: Uint8Array | undefined;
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
        if (!frame.matched && !frame.eligible && branches?.[dir] === 0)
          continue;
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
    if (stack.length > 0) {
      await wait();
      // Keep early matches cheap. Prune only if a full time slice was spent.
      if (branches == null && previousSlash >= 0 && previousSlash + 1 < slash)
        branches = await branchesContaining(
          engine,
          query.slice(previousSlash + 1, slash),
          wait
        );
    }
  }
  return null;
}
