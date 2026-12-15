import { escapePath } from '@pierre/path-store';

// Emit each directory once. The fixture has already been sorted in tree
// order, so an explicit directory precedes any descendants.
export function encodePreorder(paths: readonly string[]): Uint8Array {
  const lines: string[] = [];
  let parents: string[] = [];
  for (const path of paths) {
    const dir = path.endsWith('/');
    const parts = (dir ? path.slice(0, -1) : path).split('/');
    if (parts.includes('') || parts.length > 95)
      throw new Error('Unsupported fixture path');
    let depth = 0;
    while (depth < parts.length - 1 && parents[depth] === parts[depth]) depth++;
    for (; depth < parts.length; depth++) {
      const kind = depth < parts.length - 1 ? '/' : dir ? '+' : '.';
      lines.push(
        String.fromCharCode(32 + depth) + kind + escapePath(parts[depth]) + '\n'
      );
    }
    if (!dir) parts.pop();
    parents = parts;
  }
  return new TextEncoder().encode(lines.join(''));
}

// Only the unfinished record crosses reads. The common case sends the
// complete prefix directly to the reusable Wasm input block.
export async function records(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  consume: (bytes: Uint8Array) => void
): Promise<void> {
  let tail: Uint8Array | undefined;
  for await (const chunk of chunks) {
    let start = 0;
    if (tail != null) {
      const next = chunk.indexOf(10);
      start = next < 0 ? chunk.length : next + 1;
      const joined = new Uint8Array(tail.length + start);
      joined.set(tail);
      joined.set(chunk.subarray(0, start), tail.length);
      if (next < 0) {
        tail = joined;
        continue;
      }
      consume(joined);
      tail = undefined;
    }
    const end = chunk.lastIndexOf(10) + 1;
    if (end > start) consume(chunk.subarray(start, end));
    if (end < chunk.length) tail = chunk.slice(end);
  }
  if (tail != null) throw new Error('Truncated fixture');
}

// Split the largest remaining group near its midpoint, but never cut a
// root subtree. Local flattening and visible counts then compose exactly.
export function partition(paths: readonly string[]): (readonly string[])[] {
  const boundaries = [0];
  let last: string | undefined;
  for (let i = 0; i < paths.length; i++) {
    const root = paths[i].split('/', 1)[0];
    if (i > 0 && root !== last) boundaries.push(i);
    last = root;
  }
  boundaries.push(paths.length);
  const cuts = [0, boundaries.length - 1];
  while (cuts.length < 5) {
    let size = 0,
      where = 0;
    for (let i = 1; i < cuts.length; i++) {
      const span = boundaries[cuts[i]] - boundaries[cuts[i - 1]];
      if (cuts[i] - cuts[i - 1] > 1 && span > size) {
        size = span;
        where = i;
      }
    }
    if (where === 0) break;
    const mid = boundaries[cuts[where - 1]] + size / 2;
    let pivot = cuts[where - 1] + 1;
    for (let i = pivot + 1; i < cuts[where]; i++) {
      if (Math.abs(boundaries[i] - mid) < Math.abs(boundaries[pivot] - mid))
        pivot = i;
    }
    cuts.splice(where, 0, pivot);
  }
  return cuts
    .slice(1)
    .map((cut, i) => paths.slice(boundaries[cuts[i]], boundaries[cut]));
}
