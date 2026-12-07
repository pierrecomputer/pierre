import type { PathStoreOperation, PathStoreOptions } from './public-types';

type ChildKind = 'file' | 'directory' | 'implicit-directory';

// After scope checks, direct siblings can only conflict by name. Look up the
// bare path so a trailing slash cannot hide an existing file. Return false
// when the patch needs the general subtree preflight.
export function validateChildPage(
  directoryPath: string,
  operations: readonly PathStoreOperation[],
  sort: PathStoreOptions['sort'],
  lookup: (path: string) => ChildKind | null
): boolean {
  // A temporary subtree accepts out-of-scope paths as new roots, so even
  // patches that need replay must pass the full scope check first.
  for (const operation of operations) {
    assertOperationTargetsDirectory(directoryPath, operation);
  }
  if (sort !== 'default') return false;

  const added = new Map<string, ChildKind>();
  for (const operation of operations) {
    if (operation.type !== 'add') {
      return false;
    }
    const { path } = operation;
    const directory = path.endsWith('/');
    const bare = directory ? path.slice(0, -1) : path;
    if (
      bare.length <= directoryPath.length ||
      bare.indexOf('/', directoryPath.length) !== -1
    ) {
      return false;
    }
    const existing = added.get(bare) ?? lookup(bare);
    if (directory && existing === 'file') {
      throw new Error(
        `Cannot create a directory that collides with an existing file: "${bare.slice(directoryPath.length)}"`
      );
    }
    if (existing != null && !(directory && existing === 'implicit-directory')) {
      throw new Error(`Path already exists: "${path}"`);
    }
    added.set(bare, directory ? 'directory' : 'file');
  }
  return true;
}

function assertOperationTargetsDirectory(
  directoryPath: string,
  operation: PathStoreOperation
): void {
  switch (operation.type) {
    case 'add':
    case 'remove':
      if (
        !operation.path.startsWith(directoryPath) ||
        operation.path === directoryPath
      ) {
        throw new Error(
          `Child patch operation must stay within ${directoryPath}: "${operation.path}"`
        );
      }
      break;
    case 'move':
      if (
        !operation.from.startsWith(directoryPath) ||
        !operation.to.startsWith(directoryPath) ||
        operation.from === directoryPath ||
        operation.to === directoryPath
      ) {
        throw new Error(
          `Child patch move must stay within ${directoryPath}: "${operation.from}" -> "${operation.to}"`
        );
      }
      break;
  }
}
