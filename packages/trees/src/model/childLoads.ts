import type { PathStoreEvent, PathStoreLoadAttempt } from '@pierre/path-store';

import type { FileTreeStore } from './engine';
import { remapPathThroughMutation } from './mutationEvents';
import type {
  FileTreeBatchOperation,
  FileTreeChildLoad,
  FileTreeChildPage,
} from './publicTypes';

function childName(parent: string, path: string): string {
  const name = path.slice(parent.length, path.endsWith('/') ? -1 : undefined);
  if (!path.startsWith(parent) || name === '' || name.includes('/')) {
    throw new Error(`Expected a direct child of "${parent}": "${path}"`);
  }
  return name;
}

// A single remaining branch can flatten into a closed parent's row. The
// last directory in the chain now controls whether descendants are visible.
function preserveCollapse(
  store: FileTreeStore,
  parent: string,
  child: string
): void {
  if (!child.endsWith('/') || store.isExpanded(parent)) return;
  const index = store.getVisibleIndex(parent, true);
  if (index == null) return;
  const row = store.getVisibleSlice(index, index)[0];
  if (row.isExpanded && row.path.startsWith(child)) {
    store.collapse(row.path);
  }
}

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
    childName(parent, path);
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
      if (page.paths.length === 1)
        preserveCollapse(store, parent, page.paths[0]);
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

  // A complete listing replaces only direct siblings. Validate before
  // removing anything and leave matching subtrees and their requests intact.
  public replace(
    store: FileTreeStore,
    parent: string | null,
    listing: FileTreeChildPage
  ): void {
    if (
      !Array.isArray(listing.paths) ||
      ('nextCursor' in listing && listing.nextCursor != null)
    ) {
      throw new Error('Expected a complete directory listing');
    }
    const next = new Map<string, string>();
    for (const path of listing.paths) {
      const name = childName(parent ?? '', path);
      if (next.has(name)) throw new Error(`Duplicate child: "${path}"`);
      next.set(name, path);
    }
    const unloaded = new Set(listing.unloadedDirectories);
    for (const path of unloaded) {
      if (
        !path.endsWith('/') ||
        next.get(childName(parent ?? '', path)) !== path
      ) {
        throw new Error(
          'Unloaded directories must be directory entries in this listing'
        );
      }
    }
    const edits: FileTreeBatchOperation[] = [];
    for (const path of store.listChildren(parent)) {
      const name = childName(parent ?? '', path);
      if (next.get(name) === path) {
        next.delete(name);
      } else {
        edits.push({ type: 'remove', path, recursive: true });
      }
    }
    for (const path of next.values()) edits.push({ type: 'add', path });
    const finish =
      parent !== null && store.getDirectoryLoadState(parent) !== 'loaded';
    if (!finish && edits.length === 0) return;

    // Retire the parent's old attempt before notifying subscribers. Abort
    // after publication so transport callbacks observe the completed listing.
    let abort: AbortController | undefined;
    try {
      store.batch(() => {
        if (edits.length > 0) {
          store.batch(edits);
          if (parent !== null && listing.paths.length === 1) {
            preserveCollapse(store, parent, listing.paths[0]);
          }
        }
        for (const path of next.values()) {
          if (unloaded.has(path)) store.markDirectoryUnloaded(path);
        }
        if (finish) {
          store.completeChildLoad(store.beginChildLoad(parent));
          abort = this.#active.get(parent)?.abort;
          this.#active.delete(parent);
        }
      });
    } finally {
      abort?.abort();
    }
  }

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
