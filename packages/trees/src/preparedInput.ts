import {
  encodePresortedPathBytes,
  PathStore,
  preparePresortedPathBytes,
} from '@pierre/path-store';

import type { FileTreeSortComparator } from './model/publicTypes';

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

// Precomputes normalized tree input so FileTree can skip repeated parsing work.
export function prepareFileTreeInput(
  paths: readonly string[],
  options: {
    flattenEmptyDirectories?: boolean;
    sort?: 'default' | FileTreeSortComparator;
  } = {}
): FileTreePreparedInput {
  return PathStore.prepareInput(paths, options) as FileTreePreparedInput;
}

// Marks already-sorted input so FileTree can skip both sorting and reparsing work.
export function preparePresortedFileTreeInput(
  paths: readonly string[]
): FileTreePreparedInput {
  return PathStore.preparePresortedInput(paths) as FileTreePreparedInput;
}
