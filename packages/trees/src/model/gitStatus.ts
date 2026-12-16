import type { GitStatus, GitStatusEntry } from '../publicTypes';
import { getGitStatusSignature } from '../utils/getGitStatusSignature';
import { normalizeInputPath } from '../utils/normalizeInputPath';
import type { FileTreeGitStatusPatch } from './publicTypes';

export interface FileTreeGitStatusState {
  readonly changeCountByDirectoryPath: ReadonlyMap<string, number>;
  readonly directoriesWithChanges: ReadonlySet<string>;
  readonly ignoredDirectoryPaths: ReadonlySet<string>;
  readonly signature: string;
  readonly statusByPath: ReadonlyMap<string, GitStatus>;
}

// Siblings change the same directory counts. Reuse the ancestor keys within
// one update so each sibling doesn't allocate and hash every prefix again.
function getAncestorDirectoryPaths(
  path: string,
  ancestors: string[]
): readonly string[] {
  // The trailing slash marks a directory, which isn't its own ancestor.
  const last = path.length - (path.endsWith('/') ? 2 : 1);
  const parent = path.slice(0, path.lastIndexOf('/', last) + 1);
  if (parent === (ancestors[ancestors.length - 1] ?? '')) {
    return ancestors;
  }
  ancestors.length = 0;
  let start = 0;
  while (start < parent.length) {
    start = parent.indexOf('/', start) + 1;
    ancestors.push(parent.slice(0, start));
  }
  return ancestors;
}

function getCanonicalGitStatusPath(path: string, isDirectory: boolean): string {
  return isDirectory ? `${path}/` : path;
}

export function resolveFileTreeGitStatusState(
  entries: readonly GitStatusEntry[] | undefined,
  previous: FileTreeGitStatusState | null = null
): FileTreeGitStatusState | null {
  const signature = getGitStatusSignature(entries);
  if (signature === '0') {
    return null;
  }

  if (previous?.signature === signature) {
    return previous;
  }

  const ancestors: string[] = [];
  const statusByPath = new Map<string, GitStatus>();
  const directoriesWithChanges = new Set<string>();
  const ignoredDirectoryPaths = new Set<string>();
  const changeCountByDirectoryPath = new Map<string, number>();

  for (const entry of entries ?? []) {
    const resolved = resolveGitStatusEntry(entry);
    if (resolved == null) {
      continue;
    }

    setGitStatusPath({
      ancestors,
      canonicalPath: resolved.canonicalPath,
      changeCountByDirectoryPath,
      directoriesWithChanges,
      ignoredDirectoryPaths,
      isDirectory: resolved.isDirectory,
      status: entry.status,
      statusByPath,
    });
  }

  if (statusByPath.size === 0) {
    return null;
  }

  return {
    changeCountByDirectoryPath,
    directoriesWithChanges,
    ignoredDirectoryPaths,
    signature,
    statusByPath,
  };
}

export function applyFileTreeGitStatusPatch(
  previous: FileTreeGitStatusState | null,
  patch: FileTreeGitStatusPatch | undefined
): FileTreeGitStatusState | null {
  const removeEntries = patch?.remove ?? [];
  const setEntries = patch?.set ?? [];
  if (removeEntries.length === 0 && setEntries.length === 0) {
    return previous;
  }

  const ancestors: string[] = [];
  const statusByPath = new Map(previous?.statusByPath);
  const directoriesWithChanges = new Set(previous?.directoriesWithChanges);
  const ignoredDirectoryPaths = new Set(previous?.ignoredDirectoryPaths);
  const changeCountByDirectoryPath = new Map(
    previous?.changeCountByDirectoryPath
  );
  let changed = false;

  for (const path of removeEntries) {
    const resolved = resolveGitStatusPath(path);
    if (resolved == null) {
      continue;
    }

    changed =
      removeGitStatusPath({
        ancestors,
        canonicalPath: resolved.canonicalPath,
        changeCountByDirectoryPath,
        directoriesWithChanges,
        ignoredDirectoryPaths,
        statusByPath,
      }) || changed;
  }

  for (const entry of setEntries) {
    const resolved = resolveGitStatusEntry(entry);
    if (resolved == null) {
      continue;
    }

    changed =
      setGitStatusPath({
        ancestors,
        canonicalPath: resolved.canonicalPath,
        changeCountByDirectoryPath,
        directoriesWithChanges,
        ignoredDirectoryPaths,
        isDirectory: resolved.isDirectory,
        status: entry.status,
        statusByPath,
      }) || changed;
  }

  if (!changed) {
    return previous;
  }
  if (statusByPath.size === 0) {
    return null;
  }

  return {
    changeCountByDirectoryPath,
    directoriesWithChanges,
    ignoredDirectoryPaths,
    signature: getGitStatusStateSignature(statusByPath),
    statusByPath,
  };
}

interface GitStatusPathResolution {
  canonicalPath: string;
  isDirectory: boolean;
}

function resolveGitStatusEntry(
  entry: GitStatusEntry
): GitStatusPathResolution | undefined {
  return resolveGitStatusPath(entry.path);
}

function resolveGitStatusPath(
  path: string
): GitStatusPathResolution | undefined {
  const normalizedPath = normalizeInputPath(path);
  if (normalizedPath == null) {
    return undefined;
  }

  return {
    canonicalPath: getCanonicalGitStatusPath(
      normalizedPath.path,
      normalizedPath.isDirectory
    ),
    isDirectory: normalizedPath.isDirectory,
  };
}

function removeGitStatusPath({
  ancestors,
  canonicalPath,
  changeCountByDirectoryPath,
  directoriesWithChanges,
  ignoredDirectoryPaths,
  statusByPath,
}: {
  ancestors: string[];
  canonicalPath: string;
  changeCountByDirectoryPath: Map<string, number>;
  directoriesWithChanges: Set<string>;
  ignoredDirectoryPaths: Set<string>;
  statusByPath: Map<string, GitStatus>;
}): boolean {
  const previousStatus = statusByPath.get(canonicalPath);
  if (previousStatus == null) {
    return false;
  }

  statusByPath.delete(canonicalPath);
  if (previousStatus === 'ignored') {
    ignoredDirectoryPaths.delete(canonicalPath);
    return true;
  }
  decrementAncestorChangeCounts(
    changeCountByDirectoryPath,
    directoriesWithChanges,
    getAncestorDirectoryPaths(canonicalPath, ancestors)
  );
  return true;
}

function setGitStatusPath({
  ancestors,
  canonicalPath,
  changeCountByDirectoryPath,
  directoriesWithChanges,
  ignoredDirectoryPaths,
  isDirectory,
  status,
  statusByPath,
}: {
  ancestors: string[];
  canonicalPath: string;
  changeCountByDirectoryPath: Map<string, number>;
  directoriesWithChanges: Set<string>;
  ignoredDirectoryPaths: Set<string>;
  isDirectory: boolean;
  status: GitStatus;
  statusByPath: Map<string, GitStatus>;
}): boolean {
  const previousStatus = statusByPath.get(canonicalPath);
  if (previousStatus === status) {
    return false;
  }

  const wasChange = previousStatus != null && previousStatus !== 'ignored';
  const isChange = status !== 'ignored';
  if (wasChange && !isChange) {
    decrementAncestorChangeCounts(
      changeCountByDirectoryPath,
      directoriesWithChanges,
      getAncestorDirectoryPaths(canonicalPath, ancestors)
    );
  } else if (!wasChange && isChange) {
    incrementAncestorChangeCounts(
      changeCountByDirectoryPath,
      directoriesWithChanges,
      getAncestorDirectoryPaths(canonicalPath, ancestors)
    );
  }

  statusByPath.set(canonicalPath, status);
  if (status === 'ignored' && isDirectory) {
    ignoredDirectoryPaths.add(canonicalPath);
  } else if (isDirectory) {
    ignoredDirectoryPaths.delete(canonicalPath);
  }
  return true;
}

function incrementAncestorChangeCounts(
  changeCountByDirectoryPath: Map<string, number>,
  directoriesWithChanges: Set<string>,
  ancestors: readonly string[]
): void {
  for (const ancestorPath of ancestors) {
    changeCountByDirectoryPath.set(
      ancestorPath,
      (changeCountByDirectoryPath.get(ancestorPath) ?? 0) + 1
    );
    directoriesWithChanges.add(ancestorPath);
  }
}

function decrementAncestorChangeCounts(
  changeCountByDirectoryPath: Map<string, number>,
  directoriesWithChanges: Set<string>,
  ancestors: readonly string[]
): void {
  for (const ancestorPath of ancestors) {
    const nextCount = (changeCountByDirectoryPath.get(ancestorPath) ?? 0) - 1;
    if (nextCount > 0) {
      changeCountByDirectoryPath.set(ancestorPath, nextCount);
    } else {
      changeCountByDirectoryPath.delete(ancestorPath);
      directoriesWithChanges.delete(ancestorPath);
    }
  }
}

function getGitStatusStateSignature(
  statusByPath: ReadonlyMap<string, GitStatus>
): string {
  let signature = `${statusByPath.size}`;
  for (const [path, status] of statusByPath) {
    signature += `\0${path}\0${status}`;
  }
  return signature;
}
