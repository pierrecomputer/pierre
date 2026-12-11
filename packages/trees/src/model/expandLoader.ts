import type { PathStoreEvent } from '@pierre/path-store';

import type { FileTreeStore } from './engine';
import { remapPathThroughMutation } from './mutationEvents';
import type { FileTreeChildLoad, FileTreeChildLoader } from './publicTypes';

interface LoaderHost {
  store(): FileTreeStore;
  filtering(): boolean;
  isExpanded(path: string): boolean;
  begin(path: string): FileTreeChildLoad;
  wait(signal: AbortSignal, path: string): Promise<void> | undefined;
}

// Resolve saved expansion only as directories arrive. Keep fetching out of
// render, search and row reads. Independent folders never await each other.
export class ExpandLoader {
  readonly #active = new Set<FileTreeChildLoad>();
  readonly #cursors = new Map<string, string>();
  readonly #pending = new Set<string>();
  #queued = false;
  #restoring: string | null = null;

  constructor(
    private readonly host: LoaderHost,
    private readonly load: FileTreeChildLoader
  ) {}

  public clear(): void {
    this.#pending.clear();
    this.#cursors.clear();
    for (const handle of this.#active) handle.fail();
    this.#active.clear();
  }

  public restore(paths: readonly string[]): void {
    this.#pending.clear();
    const store = this.host.store();
    const missing: string[] = [];
    for (const path of paths) {
      if (path === '') continue;
      const info = store.getPathInfo(path);
      if (info == null) {
        missing.push(path.endsWith('/') ? path : path + '/');
      } else if (info.kind === 'directory') {
        const state = store.getDirectoryLoadState(info.path);
        // A reopened nested path may represent a failed parent even when
        // its own listing is complete. Check the row after expansion settles.
        const reopeningNested =
          info.path.indexOf('/') < info.path.length - 1 &&
          !store.isExpanded(info.path);
        if (state === 'unloaded' || state === 'error' || reopeningNested) {
          this.#pending.add(info.path);
        }
      }
    }
    // One add can create a whole chain. Restore parents before children so
    // each child is visible when wake reaches it, regardless of input order.
    for (const path of missing.sort()) this.#pending.add(path);
    this.wake();
  }

  // Return false for the silent continuation of a bulk restore.
  public toggle(path: string, expanded: boolean): boolean {
    if (this.#restoring === path) return false;
    if (expanded) {
      this.#pending.add(path);
      this.wake();
    } else {
      this.#pending.delete(path);
    }
    return true;
  }

  public changed(event: PathStoreEvent): void {
    if (event.operation === 'mark-directory-unloaded') {
      this.#cursors.delete(event.path);
      if (this.host.isExpanded(event.path)) {
        this.toggle(event.path, true);
      }
      return;
    }
    const edits = event.operation === 'batch' ? event.events : [event];
    const first = edits[0];
    this.#pathsChanged(
      first?.operation === 'apply-child-patch' ? first.childEvents : edits
    );
    // Process new folder hints after removals, since a directory can replace
    // a file with the same name. Capture expansion before search opens rows.
    for (let i = edits.length - 1; i >= 0; i--) {
      const edit = edits[i];
      if (edit.operation === 'complete-child-load') {
        this.#cursors.delete(edit.path);
      } else if (edit.operation === 'mark-directory-unloaded') {
        if (this.host.store().isExpanded(edit.path))
          this.toggle(edit.path, true);
      } else if (
        edit.operation !== 'begin-child-load' &&
        edit.operation !== 'collapse'
      ) {
        break;
      }
    }
  }

  #pathsChanged(edits: readonly PathStoreEvent[]): void {
    if (this.#pending.size === 0 && this.#cursors.size === 0) return;
    for (const edit of edits) {
      if (edit.operation === 'add') {
        if (this.#queued || this.#pending.size === 0) continue;
        if (this.#addsPendingPath(edit.path, edit.affectedNodeIds.length)) {
          this.wake();
        }
      } else if (edit.operation === 'move' || edit.operation === 'remove') {
        for (const path of [...this.#pending]) {
          const moved = remapPathThroughMutation(path, edit);
          if (moved === path) continue;
          this.#pending.delete(path);
          if (moved != null) this.#pending.add(moved);
        }
        // A move can expose a hidden request without any expansion event.
        if (edit.operation === 'move') this.wake();
        for (const [path, cursor] of [...this.#cursors]) {
          const moved = remapPathThroughMutation(path, edit);
          if (moved === path) continue;
          this.#cursors.delete(path);
          if (moved != null) this.#cursors.set(moved, cursor);
        }
      }
    }
  }

  // An add affects the leaf and any directories it implicitly creates.
  // Existing parents need no lookup, including for direct-child pages.
  #addsPendingPath(path: string, count: number): boolean {
    if (this.#pending.has(path)) return true;
    for (let i = 1; i < count; i++) {
      const slash = path.lastIndexOf('/', path.length - 2);
      if (slash < 0) break;
      path = path.slice(0, slash + 1);
      if (this.#pending.has(path)) return true;
    }
    return false;
  }

  // Defer starts until the triggering model update has finished notifying
  // subscribers. Hidden or missing folders wait for an ancestor or page.
  public wake(): void {
    if (this.#queued || this.#pending.size === 0) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      const store = this.host.store();
      for (const path of this.#pending) {
        if (this.host.filtering() || this.host.store() !== store) break;
        const index = store.getVisibleIndex(path, true);
        if (index == null) continue;
        const segments =
          path.indexOf('/') < path.length - 1
            ? store.getVisibleSlice(index, index)[0].flattenedSegments
            : undefined;
        const ancestors = segments?.filter(
          (segment) => segment.path.length < path.length
        );
        const expanded = store.isExpanded(path);
        // A missing child can arrive on the same row as a parent that was
        // closed during the request. Keep the restore pending until reopened.
        if (
          !expanded &&
          ancestors?.some((segment) => !store.isExpanded(segment.path)) === true
        ) {
          continue;
        }
        if (!expanded) {
          this.#restoring = path;
          try {
            store.expand(path);
          } finally {
            this.#restoring = null;
          }
        }
        // A row can display an error from any of its flattened ancestors.
        // Retry only those segments, never a parent with its own row.
        for (const ancestor of ancestors ?? []) {
          if (this.host.store() !== store || !this.#pending.has(path)) break;
          this.retry(ancestor.path);
        }
        // Expansion and retries notify synchronously. A subscriber can
        // disconnect, reset or move the pending folder during either.
        if (this.host.store() !== store || !this.#pending.delete(path))
          continue;
        const state = store.getDirectoryLoadState(path);
        if (state === 'error' || state === 'unloaded') void this.#run(path);
      }
    });
  }

  public retry(path: string): void {
    if (this.host.store().getDirectoryLoadState(path) === 'error') {
      void this.#run(path);
    }
  }

  // Advance the cursor only after an accepted page. Yield a browser task
  // between pages even when a source resolves immediately from a cache.
  async #run(path: string): Promise<void> {
    // Register before publishing "loading": a subscriber may disconnect
    // synchronously and must be able to cancel even this first request.
    let handle!: FileTreeChildLoad;
    this.host.store().batch(() => {
      handle = this.host.begin(path);
      this.#active.add(handle);
    });
    const { signal } = handle;
    if (signal.aborted) {
      this.#active.delete(handle);
      return;
    }
    const forget = () => this.#active.delete(handle);
    signal.addEventListener('abort', forget, { once: true });
    try {
      while (!signal.aborted) {
        const cursor = this.#cursors.get(path);
        const page = await this.load(path, { cursor, signal });
        if (signal.aborted) return;
        if (page.nextCursor != null && page.nextCursor === cursor) {
          throw new Error('Child page cursor did not advance');
        }
        const turn = this.host.wait(signal, path);
        if (turn != null) await turn;
        if (signal.aborted) return;
        // Publish the cursor or completion with the page. A subscriber can
        // move the folder or throw as soon as the batch is delivered.
        let more = false;
        const commit = () => {
          if (!handle.append(page)) return;
          if (page.nextCursor == null) {
            this.#cursors.delete(path);
            handle.complete();
          } else {
            this.#cursors.set(path, page.nextCursor);
            more = true;
          }
        };
        if (page.paths.length === 0) commit();
        else this.host.store().batch(commit);
        if (!more || signal.aborted) return;
        if (turn == null)
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    } catch (error) {
      if (!signal.aborted)
        handle.fail(error instanceof Error ? error.message : String(error));
    } finally {
      signal.removeEventListener('abort', forget);
      forget();
    }
  }
}
