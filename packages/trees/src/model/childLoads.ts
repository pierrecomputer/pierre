import type { PathStoreEvent, PathStoreLoadAttempt } from '@pierre/path-store';

import type { FileTreeStore } from './engine';
import { remapPathThroughMutation } from './mutationEvents';
import type { FileTreeChildLoad, FileTreeChildPage } from './publicTypes';

// Check the page boundary and hints before writing. The store preflights
// duplicate names and file/directory conflicts for the entire patch.
function appendPage(
  store: FileTreeStore,
  attempt: PathStoreLoadAttempt,
  parent: string,
  page: FileTreeChildPage
): boolean {
  const unloaded = new Set(page.unloadedDirectories);
  const operations = page.paths.map((path) => {
    const name = path.slice(parent.length, path.endsWith('/') ? -1 : undefined);
    if (!path.startsWith(parent) || name === '' || name.includes('/')) {
      throw new Error(`Expected a direct child of "${parent}": "${path}"`);
    }
    if (path.endsWith('/')) {
      if (store.getPathInfo(path) != null) {
        throw new Error(`Child directory already exists: "${path}"`);
      }
      unloaded.delete(path);
    }
    return { type: 'add' as const, path };
  });
  if (unloaded.size > 0) {
    throw new Error(
      'Unloaded directories must be directory entries in this page'
    );
  }
  if (operations.length === 0) return true;

  let applied = false;
  store.batch(() => {
    applied = store.applyChildPatch(attempt, { operations });
    if (applied) {
      for (const path of page.unloadedDirectories ?? []) {
        store.markDirectoryUnloaded(path);
      }
      // A sole directory can replace the parent as the flattened row's
      // terminal. Carry a collapse across that change before notifying anyone.
      const child = page.paths[0];
      if (
        page.paths.length === 1 &&
        child.endsWith('/') &&
        !store.isExpanded(parent) &&
        store.isExpanded(child)
      ) {
        const index = store.getVisibleIndex(child);
        if (index != null && index === store.getVisibleIndex(parent, true)) {
          store.collapse(child);
        }
      }
    }
  });
  return applied;
}

// Unwrap the private batches used to register a handle or publish a page.
// Public mutation subscribers see only the ordered edits from that page.
export function unwrapLoadBatch(event: PathStoreEvent): PathStoreEvent {
  if (event.operation !== 'batch') return event;
  const first = event.events[0];
  if (first?.operation === 'begin-child-load') return first;
  if (first?.operation === 'apply-child-patch') {
    return { ...event, events: first.childEvents };
  }
  return event;
}

interface ActiveLoad {
  abort: AbortController;
  handle: FileTreeChildLoad;
  attempt: PathStoreLoadAttempt;
}

// Scope handles to a live store and a single attempt. Reset can reuse node
// and attempt IDs, so the store's checks alone cannot reject all late replies.
export class ChildLoads {
  readonly #active = new Map<string, ActiveLoad>();

  public begin(store: FileTreeStore, path: string): FileTreeChildLoad {
    const current = this.#active.get(path);
    if (current != null) return current.handle;

    const abort = new AbortController();
    const active = () => this.#active.get(path)?.abort === abort;
    const handle: FileTreeChildLoad = {
      signal: abort.signal,
      append: (page) => active() && appendPage(store, attempt, path, page),
      complete: () => {
        if (!active()) return false;
        this.#active.delete(path);
        return store.completeChildLoad(attempt);
      },
      fail: (message) => {
        if (!active()) return false;
        this.#active.delete(path);
        const failed = store.failChildLoad(attempt, message);
        abort.abort();
        return failed;
      },
    };
    let attempt: PathStoreLoadAttempt;
    store.batch(() => {
      attempt = store.beginChildLoad(path);
      this.#active.set(path, { abort, handle, attempt });
    });
    return handle;
  }

  public clear(): void {
    const pending = [...this.#active.values()];
    this.#active.clear();
    for (const load of pending) load.abort.abort();
  }

  // A moved directory retains its store identity. Retire the request for
  // its old address and leave committed children available for a retry.
  public invalidate(store: FileTreeStore, event: PathStoreEvent): void {
    if (this.#active.size === 0) return;
    if (event.operation === 'mark-directory-unloaded') {
      const load = this.#active.get(event.path);
      this.#active.delete(event.path);
      load?.abort.abort();
      return;
    }
    if (
      event.operation !== 'remove' &&
      event.operation !== 'move' &&
      !(
        event.operation === 'batch' &&
        event.events.some(
          (edit) => edit.operation === 'remove' || edit.operation === 'move'
        )
      )
    )
      return;

    for (const [path, load] of this.#active) {
      const next = remapPathThroughMutation(path, event);
      if (
        next === path &&
        store.getPathInfo(path)?.kind === 'directory' &&
        store.getDirectoryLoadState(path) === 'loading'
      )
        continue;
      this.#active.delete(path);
      if (next != null && next !== path) store.failChildLoad(load.attempt);
      load.abort.abort();
    }
  }
}
