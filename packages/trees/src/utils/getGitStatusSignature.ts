import type { GitStatusEntry } from '../publicTypes';

/**
 * Produces a stable cache key for a git status array.
 */
export const getGitStatusSignature = (
  entries: readonly GitStatusEntry[] | undefined
): string => {
  if (entries == null || entries.length === 0) {
    return '0';
  }

  let signature = `${entries.length}`;
  for (const entry of entries) {
    signature += `\0${entry.path}\0${entry.status}`;
  }
  return signature;
};
