import { getPreparedPathBytes, PathStore } from '@pierre/path-store';

import type { FileTreePreparedInput } from '../preparedInput';
import type { FileTreeControllerOptions } from './publicTypes';

function haveMatchingPaths(
  currentPaths: readonly string[],
  preparedPaths: readonly string[]
): boolean {
  if (currentPaths === preparedPaths) {
    return true;
  }

  if (currentPaths.length !== preparedPaths.length) {
    return false;
  }

  for (let index = 0; index < currentPaths.length; index += 1) {
    if (currentPaths[index] !== preparedPaths[index]) {
      return false;
    }
  }

  return true;
}

// Keeps raw path lists and prepared input aligned so callers cannot silently
// reuse stale prepared data after the tree source changes.
export function resolveFileTreeInput(
  options: Pick<FileTreeControllerOptions, 'paths' | 'preparedInput'>,
  context: 'constructor' | 'resetPaths',
  sort: FileTreeControllerOptions['sort']
): {
  paths: readonly string[] | undefined;
  pathCount: number;
  preparedInput: FileTreePreparedInput | undefined;
} {
  const { paths, preparedInput } = options;
  if (preparedInput == null) {
    if (paths == null) {
      throw new Error('FileTree requires paths or preparedInput');
    }

    return {
      paths,
      pathCount: paths.length,
      preparedInput: undefined,
    };
  }

  if (paths == null) {
    // Reading .paths on a byte-backed handle decodes the entire list.
    // The selected engine can decide whether it needs those strings.
    return {
      paths: undefined,
      pathCount:
        getPreparedPathBytes(preparedInput)?.pathCount ??
        preparedInput.paths.length,
      preparedInput,
    };
  }

  const preparedPaths = preparedInput.paths;
  const comparablePaths = PathStore.preparePaths(
    paths,
    sort == null ? {} : { sort }
  );
  if (!haveMatchingPaths(comparablePaths, preparedPaths)) {
    throw new Error(
      `FileTree ${context} received paths and preparedInput for different path lists`
    );
  }

  return {
    paths: preparedPaths,
    pathCount: preparedPaths.length,
    preparedInput,
  };
}
