import {
  comparePreparedPaths,
  encodePresortedPathBytes,
  prepareInput,
  preparePresortedInput,
  preparePresortedPathBytes,
} from '@pierre/path-store';

import type { FileTreeSortComparator } from './model/publicTypes';

export type {
  FileTreeSortComparator,
  FileTreeSortEntry,
} from './model/publicTypes';

/** Compare entries in the default tree order: folders first, then natural names at each depth. */
export const compareFileTreeEntries: FileTreeSortComparator =
  comparePreparedPaths;

declare const FILE_TREE_PREPARED_INPUT: unique symbol;

// Opaque handle returned by the helper functions below so callers do not hand-roll
// shapes that skip the preparation work PathStore expects.
export interface FileTreePreparedInput {
  readonly [FILE_TREE_PREPARED_INPUT]: true;
  readonly paths: readonly string[];
}

/** A transferable, presorted path list. Version 1 uses LF-terminated escaped UTF-8. */
export interface FileTreePathBytes {
  readonly version: 1;
  readonly pathCount: number;
  readonly data: ArrayBuffer;
}

/** Encode once at the source. Paths must already be in default tree order. */
export function encodePresortedFileTreePaths(
  paths: readonly string[]
): FileTreePathBytes {
  return encodePresortedPathBytes(paths);
}

/** Validate and copy the payload. Opt into transfer to detach the source buffer. */
export function preparePresortedFileTreeBytes(
  input: FileTreePathBytes,
  options: { transfer?: boolean } = {}
): FileTreePreparedInput {
  return preparePresortedPathBytes(
    input,
    options.transfer === true
  ) as FileTreePreparedInput;
}

/** Prepare and sort raw paths for reuse on construction or reset. */
export function prepareFileTreeInput(
  paths: readonly string[],
  options: {
    flattenEmptyDirectories?: boolean;
    sort?: 'default' | FileTreeSortComparator;
  } = {}
): FileTreePreparedInput {
  return prepareInput(paths, options) as FileTreePreparedInput;
}

/** Trust the supplied tree order. This helper does not sort or verify ordering. */
export function preparePresortedFileTreeInput(
  paths: readonly string[]
): FileTreePreparedInput {
  return preparePresortedInput(paths) as FileTreePreparedInput;
}
