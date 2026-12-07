import type { PathStoreOperation } from './public-types';

type ChildKind = 'file' | 'directory' | 'implicit-directory';

// After scope checks, direct siblings can only conflict by name. Look up the
// bare path so a trailing slash cannot hide an existing file. Return false
// when the patch needs the general subtree preflight.
export function validateDirectChildAdds(
  directoryPath: string,
  operations: readonly PathStoreOperation[],
  lookup: (path: string) => ChildKind | null
): boolean {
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
