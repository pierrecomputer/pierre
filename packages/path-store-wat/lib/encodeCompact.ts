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
