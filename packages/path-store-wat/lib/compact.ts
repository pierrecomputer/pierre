import { escapePath, unescapePath } from '@pierre/path-store';

import { ArrayId, type Engine, FLAG_DIR, FLAG_EXPLICIT } from './engine';

export interface CompactListing {
  version: 1;
  pathCount: number;
  nodeCount: number;
}

// Reject bad manifests before constructing a worker or opening the source.
export function validateListing(listing: CompactListing): void {
  const { pathCount, nodeCount, version } = listing;
  if (
    version !== 1 ||
    !Number.isSafeInteger(pathCount) ||
    pathCount <= 0 ||
    !Number.isSafeInteger(nodeCount) ||
    nodeCount < pathCount ||
    nodeCount > 4_000_000
  )
    throw new Error('Invalid compact listing manifest');
}

// Build in private memory. Never expose the stack or partially constructed
// child lists. The manifest counts canonical leaves and all non-root nodes.
export async function ingestCompact(
  engine: Engine,
  chunks: AsyncIterable<Uint8Array>,
  listing: CompactListing,
  wait: () => Promise<void>
): Promise<void> {
  const { pathCount, nodeCount } = listing;
  const ex = engine.exports;
  ex.reset();
  ex.storeInit(pathCount);
  let leaves = 0,
    received = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  function consume(bytes: Uint8Array) {
    // Validate the private bytes the engine will actually read.
    const ptr = ex.inputBegin(bytes.length);
    const view = new Uint8Array(ex.memory.buffer, ptr, bytes.length);
    view.set(bytes);
    const text = decoder.decode(
      view.buffer instanceof ArrayBuffer ? view : view.slice()
    );
    if (text.includes('\ue000')) {
      for (const record of text.split('\n'))
        if (escapePath(unescapePath(record)) !== record)
          throw new Error('Invalid compact path escape');
    }
    leaves += ex.preorder(ptr, bytes.length);
    if (leaves > pathCount || ex.activeNodeCount() > nodeCount)
      throw new Error('Compact listing exceeds declared counts');
  }

  // Keep only an unfinished record between chunks, including splits inside
  // a UTF-8 character. Use fixed scratch space even for byte-at-a-time input.
  const tail = new Uint8Array(16384 + 3);
  let used = 0,
    deadline = performance.now() + 3;
  for await (const chunk of chunks) {
    if (
      !(chunk instanceof Uint8Array) ||
      chunk.length === 0 ||
      chunk.length > 256 * 1024 ||
      (received += chunk.length) > 128 * 1024 * 1024
    )
      throw new Error('Invalid or oversized compact chunk');
    let start = 0;
    if (used > 0) {
      const lf = chunk.indexOf(10);
      start = lf < 0 ? chunk.length : lf + 1;
      tail.set(chunk.subarray(0, start), used);
      used += start;
      if (lf >= 0) {
        consume(tail.subarray(0, used));
        used = 0;
      }
    }
    if (start < chunk.length) {
      const end = chunk.lastIndexOf(10) + 1;
      if (end > start) consume(chunk.subarray(start, end));
      if (end < chunk.length) {
        tail.set(chunk.subarray(end));
        used = chunk.length - end;
      }
    }
    if (performance.now() >= deadline) {
      await wait();
      deadline = performance.now() + 3;
    }
  }
  if (used !== 0 || leaves !== pathCount || ex.activeNodeCount() !== nodeCount)
    throw new Error('Incomplete compact listing');
  await wait();
  await visitRanges(ex.nodeCount(), ex.indexDirs, wait);
  ex.allocateChildren();
  await wait();
  await visitRanges(ex.nodeCount(), ex.fillChildren, wait);
  ex.finishLinks();
  engine.sync();
  await validateChildren(engine, wait);
}

// The root is ID zero. Each pass walks every other node once, optionally
// in reverse so child counts are final when a parent is visited.
export async function visitRanges(
  end: number,
  visit: (start: number, end: number) => void,
  wait: () => Promise<void>,
  reverse = false
): Promise<void> {
  let deadline = performance.now() + 3;
  for (let first = 1; first < end; first += 32768) {
    const last = Math.min(end, first + 32768);
    if (reverse) visit(end - last + 1, end - first + 1);
    else visit(first, last);
    if (performance.now() >= deadline) {
      await wait();
      deadline = performance.now() + 3;
    }
  }
}

// Directory-first sorting separates a file and directory of the same name.
// Stamp interned name IDs per parent to detect those collisions as well.
// Check the time inside wide directories too.
async function validateChildren(engine: Engine, wait: () => Promise<void>) {
  const seen = new Uint32Array(engine.exports.segmentCount());
  const names = engine.i32(ArrayId.name);
  const pool = engine.i32(ArrayId.pool);
  const offsets = engine.i32(ArrayId.dChildBase);
  const counts = engine.i32(ArrayId.dChildCount);
  const dirs = engine.i32(ArrayId.dNode);
  const flags = engine.i32(ArrayId.meta);
  let checked = 0,
    deadline = performance.now() + 3;
  for (let d = 0; d < counts.length; d++) {
    if (d > 0 && ((flags[dirs[d]] & FLAG_EXPLICIT) !== 0) !== (counts[d] === 0))
      throw new Error('Only empty directories can be explicit compact entries');
    for (let j = 0; j < counts[d]; j++) {
      const at = offsets[d] + j,
        id = pool[at],
        name = names[id];
      if (
        seen[name] === d + 1 ||
        (j > 0 && engine.exports.compareSiblings(pool[at - 1], id) >= 0)
      )
        throw new Error('Duplicate or out-of-order compact entry');
      seen[name] = d + 1;
      if (++checked % 4096 === 0 && performance.now() >= deadline) {
        await wait();
        deadline = performance.now() + 3;
      }
    }
  }
}

// IDs follow preorder before the first mutation. Compare the bounded preview
// without calling list() on the replacement or populating its path cache.
export function verifyPrefix(
  engine: Engine,
  preview: readonly string[]
): string {
  const ex = engine.exports;
  const path = (id: number) => {
    ex.nodePath(id);
    engine.sync();
    return engine.outText();
  };
  let id = 1;
  for (const expected of preview) {
    while (
      (engine.i32(ArrayId.meta)[id] & (FLAG_DIR | FLAG_EXPLICIT)) ===
      FLAG_DIR
    )
      id++;
    if (id >= ex.nodeCount() || path(id++) !== expected)
      throw new Error('Compact listing differs from preview');
  }
  return path(ex.nodeCount() - 1);
}
