export const normalizeSearchQuery = (value: string): string => {
  const trimmedValue = value.trim();
  if (trimmedValue.length === 0) {
    return '';
  }

  const normalizedSeparators = trimmedValue.includes('\\')
    ? trimmedValue.replaceAll('\\', '/')
    : trimmedValue;
  return normalizedSeparators.toLowerCase();
};

// Find a filtered position using current store indexes. The raw indexes
// themselves can shift whenever a sibling or a whole folder arrives.
export function searchInsertionIndex(
  paths: readonly string[],
  rawIndex: number,
  indexOf: (path: string) => number,
  low = 0
): number {
  let high = paths.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (indexOf(paths[mid]) < rawIndex) low = mid + 1;
    else high = mid;
  }
  return low;
}

// Adding files preserves the relative order of old matches. Find each
// insertion point in the current store without resolving every old row.
// Both callers own their arrays, so ordered batches can append in place.
export function mergeSearchPaths(
  previous: string[],
  added: string[],
  indexOf: (path: string) => number,
  positions?: Map<string, number>
): string[] {
  if (added.length === 0) return previous;
  const entries = added
    .map((path) => ({ path, index: indexOf(path) }))
    .sort((a, b) => a.index - b.index);
  const last =
    previous.length === 0 ? -1 : indexOf(previous[previous.length - 1]);
  if (entries[0].index > last) {
    for (const { path } of entries) {
      positions?.set(path, previous.length);
      previous.push(path);
    }
    return previous;
  }

  const merged = new Array<string>(previous.length + entries.length);
  let cursor = 0;
  let out = 0;
  for (const entry of entries) {
    const end = searchInsertionIndex(previous, entry.index, indexOf, cursor);
    while (cursor < end) merged[out++] = previous[cursor++];
    positions?.set(entry.path, out);
    merged[out++] = entry.path;
  }
  while (cursor < previous.length) merged[out++] = previous[cursor++];
  return merged;
}
