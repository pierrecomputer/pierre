import { comparePreparedPaths, parseInputPath } from '@pierre/path-store';
import type {
  PathStoreEvent,
  PathStorePathInfo,
  PathStoreVisibleAncestorRow,
  PathStoreVisibleRowContext,
  PathStoreVisibleRow as PathStoreVisibleRowData,
} from '@pierre/path-store';

import {
  type FileTreePreparedInput,
  preparePresortedFileTreeInput,
} from '../preparedInput';
import { ChildLoads, unwrapLoadBatch } from './childLoads';
import {
  buildDropOperations,
  createDropContext,
  dropTargetsEqual,
  type FileTreeDragSession,
  isSelfOrDescendantDrop,
  resolveDraggedPathsForStart,
} from './dragAndDrop';
import { resolveFileTreeEngine } from './engine';
import type { FileTreeEngineImpl, FileTreeStore, RootOrder } from './engine';
import { ExpandLoader } from './expandLoader';
import { resolveFileTreeInput } from './inputResolution';
import type {
  FileTreeControllerListener,
  FileTreeScrollRequest,
  FileTreeStickyRowCandidate,
} from './internalTypes';
import {
  isPathMutationEvent,
  remapPathThroughMutation,
  toTreesMutationEvent,
} from './mutationEvents';
import {
  arePathSetsEqual,
  getAncestorDirectoryPaths,
  getImmediateParentPath,
  isCanonicalDirectoryPath,
  toLowerCaseSearchPath,
} from './pathHelpers';
import { compactBuilder, compactChunks, startPathStream } from './pathStream';
import type {
  FileTreeBatchOperation,
  FileTreeChildLoad,
  FileTreeChildLoader,
  FileTreeChildPage,
  FileTreeCompactOptions,
  FileTreeCompactSource,
  FileTreeControllerOptions,
  FileTreeDirectoryHandle,
  FileTreeDirectoryLoadState,
  FileTreeDragAndDropConfig,
  FileTreeDropTarget,
  FileTreeFileHandle,
  FileTreeItemHandle,
  FileTreeLoadConnection,
  FileTreeMoveOptions,
  FileTreeMutationEvent,
  FileTreeMutationEventForType,
  FileTreeMutationEventType,
  FileTreeMutationHandle,
  FileTreePathSource,
  FileTreePathStream,
  FileTreePathStreamOptions,
  FileTreePathStreamResult,
  FileTreeRemoveOptions,
  FileTreeRenameEvent,
  FileTreeRenamingConfig,
  FileTreeResetEvent,
  FileTreeResetOptions,
  FileTreeResetPreparedOptions,
  FileTreeScrollOffset,
  FileTreeScrollToPathOptions,
  FileTreeSearchMode,
  FileTreeSearchSessionHandle,
  FileTreeVisibleRow,
} from './publicTypes';
import { ReadyCommits, StreamScrollBudget } from './readyCommits';
import {
  mergeSearchPaths,
  normalizeSearchQuery,
  searchInsertionIndex,
} from './searchHelpers';

type ProjectionIndexBuffer = Int32Array<ArrayBufferLike>;

type MutationListener = (event: FileTreeMutationEvent) => void;
type MutationListenerByType = Map<
  FileTreeMutationEventType | '*',
  Set<MutationListener>
>;
interface FileTreeRenameViewState {
  cancel(): void;
  commit(): void;
  getPath(): string | null;
  getValue(): string;
  isActive(): boolean;
  setValue(value: string): void;
}

interface FileTreeStartRenamingOptions {
  removeIfCanceled?: boolean;
}

export const FILE_TREE_RENAME_VIEW: unique symbol = Symbol(
  'FILE_TREE_RENAME_VIEW'
);

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
export interface FileTreeController {
  [FILE_TREE_RENAME_VIEW](): FileTreeRenameViewState;
}
// Startup and resets only need a viewport's worth of row metadata. For focus
// and scrolling beyond it, read the target row directly from the store.
const INITIAL_PROJECTION_ROW_LIMIT = 512;
const CONTEXT_VISIBLE_ROW_RANGE_LIMIT = 512;

// Load transitions affect row metadata only, even when they accompany
// additions in a complete directory listing.
function isLoadTransition(event: PathStoreEvent): boolean {
  return (
    event.operation === 'begin-child-load' ||
    event.operation === 'complete-child-load' ||
    event.operation === 'fail-child-load' ||
    event.operation === 'mark-directory-unloaded'
  );
}

function normalizeScrollOffset(
  offset: FileTreeScrollToPathOptions['offset']
): FileTreeScrollOffset {
  return offset === 'top' || offset === 'center' ? offset : 'nearest';
}

/**
 * Owns the live PathStore instance and exposes a path-first boundary without
 * leaking internal store IDs.
 */
export class FileTreeController
  implements FileTreeMutationHandle, FileTreeSearchSessionHandle
{
  static {
    Object.defineProperty(FileTreeController.prototype, FILE_TREE_RENAME_VIEW, {
      configurable: true,
      value(this: FileTreeController): FileTreeRenameViewState {
        return {
          cancel: () => {
            this.#cancelRenaming();
          },
          commit: () => {
            this.#completeRenaming();
          },
          getPath: () => this.#renamingPath,
          getValue: () => this.#renamingValue,
          isActive: () => this.#renamingPath != null,
          setValue: (value: string) => {
            this.#setRenamingValue(value);
          },
        };
      },
      writable: true,
    });
  }

  readonly #baseOptions: Omit<
    FileTreeControllerOptions,
    'dragAndDrop' | 'engine' | 'paths' | 'preparedInput'
  >;
  readonly #childLoads = new ChildLoads();
  readonly #readyCommits = new ReadyCommits(
    (path) =>
      this.#store.getVisibleIndex(path, true) != null &&
      this.#isExpandedForLoad(path)
  );
  #pathStream: FileTreePathStream | null = null;
  #stagingCompact = false;
  #publishingStreamPage = false;
  #streamBudget?: StreamScrollBudget;
  #expandLoader: ExpandLoader | null = null;
  readonly #engine: FileTreeEngineImpl;
  readonly #rootOrder?: RootOrder;
  readonly #listeners = new Set<FileTreeControllerListener>();
  readonly #mutationListeners: MutationListenerByType = new Map();
  #dragAndDropConfig: FileTreeDragAndDropConfig | null = null;
  #dragSession: FileTreeDragSession | null = null;
  #ancestorIndicesByIndex = new Map<number, readonly number[]>();
  #ancestorPathsByIndex = new Map<number, readonly string[]>();
  #focusedIndex = -1;
  #focusedPath: string | null = null;
  #hasFullProjection = false;
  #getParentIndexForVisibleRow = (_index: number): number => -1;
  #itemHandles = new Map<string, FileTreeItemHandle>();
  #knownDirectoryPaths: readonly string[] | null = null;
  #knownDirectoryPathsLowerCase: readonly string[] | null = null;
  #pathRevision = 0;
  #listedPaths: readonly string[] | null = null;
  #listedPathsLowerCase: readonly string[] | null = null;
  #onRename: ((event: FileTreeRenameEvent) => void) | undefined;
  #onRenameError: ((error: string) => void) | undefined;
  readonly #onExpandedChange: FileTreeControllerOptions['onExpandedChange'];
  #onSearchChange: ((value: string | null) => void) | undefined;
  #projectionPaths: readonly string[] = [];
  #projectionPosInSetByIndex: ProjectionIndexBuffer = new Int32Array(0);
  #projectionSetSizeByIndex: ProjectionIndexBuffer = new Int32Array(0);
  #renameCanRename: FileTreeRenamingConfig['canRename'] | undefined = undefined;
  #renameEnabled = false;
  #renamingPath: string | null = null;
  #renamingValue = '';
  #removeRenamingPathIfCanceled = false;
  #searchCollapsedOverrides = new Set<string>();
  #searchMatchPathSet = new Set<string>();
  // Search returns the canonical listing first, then matching nonempty
  // directories in path order. Keep the two groups separate during inserts.
  #listedSearchMatches: string[] = [];
  #implicitSearchMatches = new Set<string>();
  #searchMatchingPaths: readonly string[] | null = null;
  #searchExpansion: Set<string> | null = null;
  #searchMode: FileTreeSearchMode;
  #searchPreviousExpandedPaths = new Set<string>();
  #searchValue: string | null = null;
  #searchVisiblePathSet: Set<string> | null = null;
  #searchVisibleIndexByPath: Map<string, number> | null = null;
  #searchVisibleIndices: readonly number[] | null = null;
  #searchVisiblePaths: string[] | null = null;
  #scrollRequest: FileTreeScrollRequest | null = null;
  #scrollRequestId = 0;
  #selectionAnchorPath: string | null = null;
  #selectedPaths = new Set<string>();
  #selectionVersion = 0;
  #store: FileTreeStore;
  #storeVisibleCount = 0;
  #suppressStoreNotifications = false;
  #visibleCount = 0;
  #unsubscribe: (() => void) | null;

  public constructor(options: FileTreeControllerOptions) {
    const {
      dragAndDrop,
      engine,
      rootOrder,
      fileTreeSearchMode,
      initialSearchQuery,
      initialSelectedPaths,
      renaming,
      onExpandedChange,
      onSearchChange,
      paths,
      preparedInput,
      unloadedDirectories,
      ...baseOptions
    } = options;
    const resolvedInput = resolveFileTreeInput(
      { paths, preparedInput },
      'constructor',
      baseOptions.sort
    );
    this.#baseOptions = baseOptions;
    if (rootOrder != null && rootOrder.length > 0) {
      const ranks = new Map<string, number>();
      for (const name of rootOrder) {
        if (!ranks.has(name)) ranks.set(name, ranks.size);
      }
      this.#rootOrder = {
        names: [...ranks.keys()],
        compare: (left, right) =>
          (ranks.get(left) ?? ranks.size) - (ranks.get(right) ?? ranks.size),
      };
    }
    this.#engine = resolveFileTreeEngine(engine);
    if (dragAndDrop != null && dragAndDrop !== false) {
      this.#dragAndDropConfig = dragAndDrop === true ? {} : dragAndDrop;
    }
    this.#renameEnabled = renaming != null && renaming !== false;
    if (renaming != null && renaming !== false && renaming !== true) {
      this.#renameCanRename = renaming.canRename;
      this.#onRenameError = renaming.onError;
      this.#onRename = renaming.onRename;
    }
    this.#onExpandedChange = onExpandedChange;
    this.#onSearchChange = onSearchChange;
    this.#searchMode = fileTreeSearchMode ?? 'hide-non-matches';
    this.#store = this.#createStore(
      resolvedInput.paths,
      resolvedInput.preparedInput
    );
    for (const path of unloadedDirectories ?? [])
      this.#store.markDirectoryUnloaded(path);
    const resolvedInitialSelectedPaths =
      initialSelectedPaths
        ?.map((path) => this.#resolveSelectionPath(path))
        .filter((resolved): resolved is string => resolved != null) ?? [];
    const initialFocusedPath = resolvedInitialSelectedPaths.at(-1) ?? null;
    if (resolvedInitialSelectedPaths.length > 0) {
      this.#selectedPaths = new Set(resolvedInitialSelectedPaths);
      this.#selectionAnchorPath = initialFocusedPath;
      this.#selectionVersion = 1;
    }
    this.#rebuildVisibleProjection(initialFocusedPath, false);
    if (initialSearchQuery != null) {
      this.#setSearchState(initialSearchQuery, false);
    }
    this.#unsubscribe = this.#subscribe();
  }

  public destroy(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#pathStream?.cancel();
    this.#childLoads.clear();
    this.#expandLoader?.clear();
    this.#expandLoader = null;
    this.#mutationListeners.clear();
    this.#listeners.clear();
    this.#itemHandles.clear();
    this.#dragSession = null;
    this.#invalidateKnownPathCaches();
  }

  public focusFirstItem(): void {
    if (this.#getCurrentVisiblePaths().length > 0) {
      this.#setFocusedIndex(0);
    }
  }

  public focusLastItem(): void {
    if (this.#visibleCount <= 0) {
      return;
    }

    this.#setFocusedIndex(this.#visibleCount - 1);
  }

  public focusNextItem(): void {
    this.#moveFocus(1);
  }

  public focusParentItem(): void {
    if (this.#focusedPath == null) {
      return;
    }

    // Skip flattened segments that share the current row.
    const ancestors = getAncestorDirectoryPaths(this.#focusedPath);
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const index = this.#getExactCurrentVisibleIndexByPath(ancestors[i]);
      if (index >= 0) {
        this.#setFocusedIndex(index);
        return;
      }
    }
  }

  public focusPath(path: string): void {
    const resolvedPath = this.#store.getPathInfo(path)?.path ?? null;
    if (resolvedPath == null) {
      return;
    }

    const nextFocusedIndex = this.#resolveFocusedIndex(resolvedPath);
    if (nextFocusedIndex >= 0) {
      this.#setFocusedIndex(nextFocusedIndex);
    }
  }

  // Records a one-shot scroll request for the mounted view. By default the
  // target also becomes the model-focused row; callers can pass `focus: false`
  // to reveal a row without changing model focus or DOM focus.
  public scrollToPath(
    path: string,
    options?: FileTreeScrollToPathOptions
  ): void {
    const resolvedPath = this.#store.getPathInfo(path)?.path ?? null;
    if (resolvedPath == null) {
      return;
    }

    const targetIndex = this.#getExactCurrentVisibleIndexByPath(resolvedPath);
    if (targetIndex < 0) {
      return;
    }

    const targetPath = this.#resolveVisiblePathAtIndex(targetIndex);
    if (targetPath == null) {
      return;
    }

    if (options?.focus !== false) {
      this.#setFocusedIndex(targetIndex, false);
    }
    this.#scrollRequest = {
      id: (this.#scrollRequestId += 1),
      offset: normalizeScrollOffset(options?.offset),
      visibleIndex: targetIndex,
    };
    this.#emit();
  }

  // DOM row events already know the target row is mounted, so they can focus it
  // by path without materializing every visible row in large open trees.
  public focusMountedPathFromInput(path: string): void {
    const resolvedPath = this.#store.getPathInfo(path)?.path ?? null;
    if (resolvedPath == null) {
      return;
    }

    const nextFocusedIndex = this.#resolveFocusedIndex(resolvedPath);
    if (nextFocusedIndex >= 0) {
      this.#setFocusedIndex(nextFocusedIndex);
    }
  }

  public focusNearestPath(path: string | null): string | null {
    const nextPath = this.resolveNearestVisiblePath(path);
    if (nextPath == null) {
      return null;
    }

    const nextFocusedIndex = this.#resolveFocusedIndex(nextPath);
    if (nextFocusedIndex >= 0) {
      this.#setFocusedIndex(nextFocusedIndex);
      return this.#focusedPath;
    }

    return null;
  }

  public focusPreviousItem(): void {
    this.#moveFocus(-1);
  }

  public getFocusedIndex(): number {
    return this.#focusedIndex;
  }

  public getFocusedItem(): FileTreeItemHandle | null {
    return this.#focusedPath == null
      ? null
      : this.#getOrCreateItemHandle(this.#focusedPath);
  }

  public getFocusedPath(): string | null {
    return this.#focusedPath;
  }

  public getScrollRequest(): FileTreeScrollRequest | null {
    return this.#scrollRequest;
  }

  public clearScrollRequest(id: number): void {
    if (this.#scrollRequest?.id === id) {
      this.#scrollRequest = null;
    }
  }

  public resolveNearestVisiblePath(path: string | null): string | null {
    const currentVisiblePaths = this.#getCurrentVisiblePaths();
    if (this.#visibleCount === 0) {
      return null;
    }

    if (path == null) {
      return this.#focusedPath ?? currentVisiblePaths[0] ?? null;
    }

    const resolvedPath = this.#store.getPathInfo(path)?.path ?? path;
    const directIndex = this.#resolveFocusedIndex(resolvedPath, false);
    if (directIndex >= 0) {
      return this.#resolveVisiblePathAtIndex(directIndex) ?? resolvedPath;
    }

    const siblingPath = this.#findNearestVisibleSiblingPath(resolvedPath);
    if (siblingPath != null) {
      return siblingPath;
    }

    return this.#focusedPath ?? currentVisiblePaths[0] ?? null;
  }

  // Stay unthrottled near or beyond the last committed row. A far jump
  // needs more data before the view can show anything at its destination.
  public onViewportScroll(
    top: number,
    height: number,
    itemHeight: number
  ): void {
    this.#streamBudget?.scroll(
      this.#visibleCount * itemHeight > top + height * 3
    );
  }

  // A staged scan may yield to expansion and viewport reads, but a
  // structural edit or replacement invalidates its child-list cursors.
  public async findFirstFile(
    query: string,
    signal: AbortSignal
  ): Promise<string | null> {
    const revision = this.#pathRevision;
    const check = () => {
      signal.throwIfAborted();
      if (this.#unsubscribe == null || revision !== this.#pathRevision)
        throw new Error('Tree changed during file lookup');
    };
    check();
    const needle = normalizeSearchQuery(query);
    if (needle === '') return null;
    if (this.#store.findFirstFile == null)
      throw new Error('File lookup requires Wasm');
    const result = await this.#store.findFirstFile(needle, async () => {
      await this.#readyCommits.wait(signal);
      check();
    });
    check();
    return result;
  }

  public streamPaths(
    source: FileTreePathSource,
    options?: FileTreePathStreamOptions
  ): FileTreePathStream {
    if (this.#unsubscribe == null) throw new Error('FileTree is not active');
    if (this.#pathStream != null)
      throw new Error('A path stream is already active');
    if (typeof this.#baseOptions.sort === 'function')
      throw new Error('Ordered path streams require the default sort');
    const budget = new StreamScrollBudget();
    this.#streamBudget = budget;
    const stream = startPathStream(
      this.#store,
      source,
      options?.after,
      (signal) => {
        const paused = budget.wait(signal);
        return paused == null
          ? this.#readyCommits.wait(signal)
          : paused.then(() => this.#readyCommits.wait(signal));
      },
      (commit) => {
        this.#publishingStreamPage = true;
        try {
          this.#store.batch(commit);
        } finally {
          this.#publishingStreamPage = false;
        }
      },
      () => {
        if (this.#pathStream === stream) {
          this.#pathStream = null;
          this.#streamBudget = undefined;
        }
      }
    );
    this.#pathStream = stream;
    return stream;
  }

  // The replacement is isolated from live preview edits. Only a stream
  // that still owns the preview can publish, in one synchronous reset.
  public loadCompactPaths(
    source: FileTreeCompactSource,
    options: FileTreeCompactOptions
  ): FileTreePathStream {
    if (this.#unsubscribe == null) throw new Error('FileTree is not active');
    if (this.#pathStream != null)
      throw new Error('A path stream is already active');
    const current = this.#store;
    const stage = current.stageCompact?.bind(current);
    if (this.#expandLoader != null)
      throw new Error('Disconnect the folder loader before a compact load');
    const manifest = { ...options };
    const abort = new AbortController();
    const { signal } = abort;
    const release = () => {
      if (this.#pathStream !== run) return;
      this.#pathStream = null;
      this.#stagingCompact = false;
    };
    const done = Promise.resolve().then(
      async (): Promise<FileTreePathStreamResult> => {
        let committed = 0;
        let lastPath: string | undefined;
        try {
          signal.throwIfAborted();
          if (stage == null)
            throw new Error('Compact load requires a Wasm preview');
          const staged = await stage(
            compactChunks(source, signal),
            manifest,
            this.#baseOptions,
            async () => {
              await this.#readyCommits.wait(signal);
              signal.throwIfAborted();
            },
            compactBuilder(manifest.worker, signal)
          );
          signal.throwIfAborted();
          // Read expansion now, including hidden descendants and the state
          // that an active search would restore. New folders keep their default.
          for (const path of this.#getAllKnownDirectoryPaths()) {
            const expanded = this.#searchValue
              ? this.#searchPreviousExpandedPaths.has(path)
              : current.isExpanded(path);
            if (expanded !== staged.store.isExpanded(path)) {
              if (expanded) staged.store.expand(path);
              else staged.store.collapse(path);
            }
          }
          release();
          lastPath = staged.lastPath;
          committed = manifest.pathCount - current.getPathCount();
          this.#replaceStore(staged.store, manifest.pathCount, false);
          return { status: 'complete', committed, lastPath };
        } catch (error) {
          if (signal.aborted)
            return { status: 'cancelled', committed, lastPath };
          release();
          abort.abort();
          return { status: 'error', error, committed, lastPath };
        } finally {
          release();
        }
      }
    );
    const run = {
      done,
      cancel: () => {
        if (this.#pathStream !== run) return;
        release();
        abort.abort();
      },
    };
    this.#stagingCompact = true;
    this.#pathStream = run;
    return run;
  }

  public loadOnExpand(loader: FileTreeChildLoader): FileTreeLoadConnection {
    if (this.#unsubscribe == null)
      throw new Error('FileTree has been destroyed');
    if (this.#expandLoader != null)
      throw new Error('A child loader is already connected');
    if (this.#stagingCompact) this.#pathStream?.cancel();
    const connection = new ExpandLoader(
      {
        store: () => this.#store,
        filtering: () => Boolean(this.#searchValue),
        isExpanded: (path) => this.#isExpandedForLoad(path),
        begin: (path) => this.beginChildLoad(path),
        wait: (signal, path) =>
          this.#pathStream == null
            ? undefined
            : this.#readyCommits.wait(signal, path),
      },
      loader
    );
    this.#expandLoader = connection;
    this.#loadInitiallyExpanded();
    return {
      retry: (path) => {
        if (this.#expandLoader === connection)
          connection.retry(this.#requireDirectory(path));
      },
      dispose: () => {
        if (this.#expandLoader !== connection) return;
        this.#expandLoader = null;
        connection.clear();
      },
    };
  }

  // Search temporarily changes which rows are open. Schedule loads from
  // the expansion that will be restored when search ends.
  #isExpandedForLoad(path: string): boolean {
    return this.#searchValue
      ? this.#searchPreviousExpandedPaths.has(path)
      : this.#store.isExpanded(path);
  }

  #loadInitiallyExpanded(): void {
    if (this.#expandLoader == null) return;
    const open = this.#store
      .getUnloadedDirectories()
      .filter((path) => this.#isExpandedForLoad(path));
    this.#expandLoader.restore(open);
  }

  public replaceChildren(
    path: string | null,
    listing: FileTreeChildPage
  ): void {
    if (this.#unsubscribe == null)
      throw new Error('FileTree has been destroyed');
    this.#childLoads.replace(
      this.#store,
      path === null ? null : this.#requireDirectory(path),
      listing
    );
  }

  public markDirectoryUnloaded(path: string): void {
    this.#store.markDirectoryUnloaded(this.#requireDirectory(path));
  }

  public getDirectoryLoadState(path: string): FileTreeDirectoryLoadState {
    return this.#store.getDirectoryLoadState(this.#requireDirectory(path));
  }

  public beginChildLoad(path: string): FileTreeChildLoad {
    if (this.#unsubscribe == null)
      throw new Error('FileTree has been destroyed');
    return this.#childLoads.begin(this.#store, this.#requireDirectory(path));
  }

  #requireDirectory(path: string): string {
    const info = this.#store.getPathInfo(path);
    if (path === '' || info?.kind !== 'directory') {
      throw new Error(`Expected a known directory: "${path}"`);
    }
    return info.path;
  }

  public getExpandedPaths(): readonly string[] {
    if (this.#searchValue) {
      return [...this.#searchPreviousExpandedPaths];
    }
    return this.#getExpandedDirectoryPaths();
  }

  // Restore one complete set, including expanded descendants of closed
  // folders. While filtering, change the state search will restore on close.
  public setExpandedPaths(paths: readonly string[]): void {
    this.#expandLoader?.restore(paths);
    const expanded = new Set<string>();
    for (const path of paths) {
      if (path === '') continue;
      const info = this.#store.getPathInfo(path);
      if (info?.kind === 'directory') {
        expanded.add(info.path);
      }
    }
    if (this.#searchValue) {
      const pathsToRestore = [...expanded];
      if (arePathSetsEqual(this.#searchPreviousExpandedPaths, pathsToRestore)) {
        return;
      }
      this.#searchPreviousExpandedPaths = new Set(pathsToRestore.sort());
    } else {
      // Only open folders and requested folders can change. Avoid listing
      // the whole tree to restore a small set of paths.
      const directories = new Set(this.#store.getExpandedDirectoryPaths());
      for (const path of expanded) directories.add(path);
      if (!this.#setExpandedPaths(expanded, directories)) return;
    }
    this.#rebuildVisibleProjection(
      this.#refreshSearchAfterMutation(this.#focusedPath),
      this.#searchVisiblePathSet != null
    );
    this.#emit();
  }

  public getSelectedPaths(): readonly string[] {
    return [...this.#selectedPaths];
  }

  public getSelectionVersion(): number {
    return this.#selectionVersion;
  }

  // A reset can change the active store without changing the preference.
  public getActiveEngine(): 'js' | 'wasm' {
    return this.#store.engineKind ?? 'js';
  }

  public getVisibleCount(): number {
    return this.#visibleCount;
  }

  public getVisibleRows(
    start: number,
    end: number
  ): readonly FileTreeVisibleRow[] {
    if (end < start || this.#visibleCount === 0) {
      return [];
    }

    const boundedStart = Math.max(0, start);
    const boundedEnd = Math.min(this.#visibleCount - 1, end);
    if (boundedEnd < boundedStart) {
      return [];
    }

    const boundedLength = boundedEnd - boundedStart + 1;
    if (this.#searchVisiblePaths != null && !this.#hasFullProjection) {
      return this.#searchVisiblePaths
        .slice(boundedStart, boundedEnd + 1)
        .map((path, offset) => {
          const rawIndex = this.#store.getVisibleIndex(path)!;
          return this.#createVisibleRowFromContext(
            this.#store.getVisibleRowContext(rawIndex)!,
            boundedStart + offset
          );
        });
    }
    if (
      this.#searchVisibleIndices == null &&
      !this.#hasFullProjection &&
      boundedEnd >= this.#projectionPaths.length &&
      boundedLength <= CONTEXT_VISIBLE_ROW_RANGE_LIMIT
    ) {
      const rows: FileTreeVisibleRow[] = [];
      for (let index = boundedStart; index <= boundedEnd; index += 1) {
        const context = this.#store.getVisibleRowContext(index);
        if (context == null) {
          break;
        }

        rows.push(this.#createVisibleRowFromContext(context));
      }
      return rows;
    }

    if (
      !this.#hasFullProjection &&
      boundedEnd >= this.#projectionPaths.length
    ) {
      this.#ensureFullProjection();
    }

    if (this.#searchVisibleIndices != null) {
      const projectionIndices = Array.from(
        { length: boundedEnd - boundedStart + 1 },
        (_, visibleOffset) =>
          this.#getProjectionIndexFromVisibleIndex(boundedStart + visibleOffset)
      );
      const visibleRowByProjectionIndex = new Map<
        number,
        ReturnType<FileTreeStore['getVisibleSlice']>[number]
      >();
      let runStartIndex = projectionIndices[0] ?? -1;
      let runEndIndex = runStartIndex;
      for (let index = 1; index <= projectionIndices.length; index += 1) {
        const projectionIndex = projectionIndices[index];
        if (projectionIndex != null && projectionIndex === runEndIndex + 1) {
          runEndIndex = projectionIndex;
          continue;
        }

        if (runStartIndex >= 0) {
          const visibleSlice = this.#store.getVisibleSlice(
            runStartIndex,
            runEndIndex
          );
          visibleSlice.forEach((row, offset) => {
            visibleRowByProjectionIndex.set(runStartIndex + offset, row);
          });
        }

        if (projectionIndex == null) {
          runStartIndex = -1;
          runEndIndex = -1;
          continue;
        }

        runStartIndex = projectionIndex;
        runEndIndex = projectionIndex;
      }

      return Array.from(
        { length: boundedEnd - boundedStart + 1 },
        (_, visibleOffset) => {
          const visibleIndex = boundedStart + visibleOffset;
          const projectionIndex =
            this.#getProjectionIndexFromVisibleIndex(visibleIndex);
          const row = visibleRowByProjectionIndex.get(projectionIndex);
          const projectionPath = this.#projectionPaths[projectionIndex];
          if (row == null || projectionPath == null) {
            throw new Error(
              `Missing projection row for filtered visible index ${String(visibleIndex)}`
            );
          }

          return this.#createVisibleRow(row, visibleIndex, projectionIndex, {
            ancestorPaths: this.#getAncestorPaths(projectionIndex),
            path: projectionPath,
          });
        }
      );
    }

    return this.#store
      .getVisibleSlice(boundedStart, boundedEnd)
      .map((row, offset) => {
        const index = boundedStart + offset;
        const projectionPath = this.#projectionPaths[index];
        if (projectionPath == null) {
          throw new Error(
            `Missing projection path for visible index ${String(index)}`
          );
        }

        return this.#createVisibleRow(row, index, index, {
          ancestorPaths: this.#getAncestorPaths(index),
          path: projectionPath,
        });
      });
  }

  public getStickyRowCandidates(
    scrollTop: number,
    itemHeight: number
  ): readonly FileTreeStickyRowCandidate[] | null {
    if (this.#searchVisiblePaths != null) {
      return null;
    }

    if (this.#visibleCount === 0 || scrollTop <= 0 || itemHeight <= 0) {
      return [];
    }

    const stickyRows: FileTreeStickyRowCandidate[] = [];
    for (let slotDepth = 0; slotDepth < this.#visibleCount; slotDepth += 1) {
      const slotTop = scrollTop + slotDepth * itemHeight;
      const thresholdIndex = Math.min(
        this.#visibleCount - 1,
        Math.floor(slotTop / itemHeight)
      );
      const candidateContext =
        this.#getStickyCandidateContextAt(thresholdIndex, slotDepth) ??
        (thresholdIndex > 0
          ? this.#getStickyCandidateContextAt(thresholdIndex - 1, slotDepth)
          : undefined);
      if (candidateContext == null) {
        break;
      }

      stickyRows.push({
        row: this.#createVisibleRowFromContext(candidateContext),
        subtreeEndIndex: candidateContext.subtreeEndIndex,
      });
    }

    return stickyRows;
  }

  /**
   * Returns the item handle for the given path.
   *
   * Accepts both canonical directory paths (`src/`) and bare directory lookup
   * paths (`src`) so callers do not need to know the canonical slash rules.
   */
  public getItem(path: string): FileTreeItemHandle | null {
    const itemInfo = this.#store.getPathInfo(path);
    return itemInfo == null
      ? null
      : this.#getOrCreateItemHandle(itemInfo.path, itemInfo);
  }

  // Only use this for paths sourced from currently mounted directory rows. The
  // mounted-row invariant lets click handling skip public handle creation while
  // still revalidating stale DOM events against the live store.
  public resolveMountedDirectoryPathFromInput(path: string): string | null {
    const pathInfo = this.#store.getPathInfo(path);
    return pathInfo?.kind === 'directory' ? pathInfo.path : null;
  }

  // Only use this for paths sourced from currently mounted directory rows. The
  // live-path check prevents stale DOM events from throwing if the row was
  // removed or became a file before the click handler ran.
  public toggleMountedDirectoryFromInput(path: string): void {
    const directoryPath = this.resolveMountedDirectoryPathFromInput(path);
    if (directoryPath == null) {
      return;
    }

    // During a search, record when the user collapses a matched directory so
    // the search keeps it collapsed. A second toggle of the same directory
    // clears the override and returns the directory to the search default.
    if (this.#searchValue != null && this.#searchValue.length > 0) {
      if (this.#searchCollapsedOverrides.has(directoryPath)) {
        this.#searchCollapsedOverrides.delete(directoryPath);
      } else if (this.#store.isExpanded(directoryPath)) {
        this.#searchCollapsedOverrides.add(directoryPath);
      }
    }

    this.#toggleDirectory(directoryPath);
  }

  public selectAllVisiblePaths(): void {
    this.#ensureFullProjection();
    const nextSelectedPaths = [...this.#getCurrentVisiblePaths()];
    this.#applySelection(
      nextSelectedPaths,
      this.#focusedPath ?? this.#selectionAnchorPath
    );
  }

  public restoreSelection(
    paths: readonly string[],
    anchor: string | null
  ): void {
    const resolved: string[] = [];
    for (const path of paths) {
      const target = this.#resolveSelectionPath(path);
      if (target != null) resolved.push(target);
    }
    this.#applySelection(
      resolved,
      anchor == null ? null : this.#resolveSelectionPath(anchor)
    );
  }

  public selectOnlyPath(path: string): void {
    const resolvedPath = this.#resolveSelectionPath(path);
    if (resolvedPath == null) {
      return;
    }

    this.#applySelection([resolvedPath], resolvedPath);
  }

  // Only use this for paths sourced from currently mounted rows. Visible rows
  // already provide canonical public paths, so regular row clicks can update
  // selection without re-normalizing the same path through the store.
  public selectOnlyMountedPathFromInput(path: string): void {
    this.#applySelection([path], path);
  }

  public selectPath(path: string): void {
    const resolvedPath = this.#resolveSelectionPath(path);
    if (resolvedPath == null || this.#selectedPaths.has(resolvedPath)) {
      return;
    }

    this.#applySelection([...this.#selectedPaths, resolvedPath]);
  }

  public deselectPath(path: string): void {
    const resolvedPath = this.#resolveSelectionPath(path);
    if (resolvedPath == null || !this.#selectedPaths.has(resolvedPath)) {
      return;
    }

    this.#applySelection(
      [...this.#selectedPaths].filter(
        (selectedPath) => selectedPath !== resolvedPath
      )
    );
  }

  public toggleFocusedSelection(): void {
    if (this.#focusedPath == null) {
      return;
    }

    this.togglePathSelectionFromInput(this.#focusedPath);
  }

  public togglePathSelection(path: string): void {
    const resolvedPath = this.#resolveSelectionPath(path);
    if (resolvedPath == null) {
      return;
    }

    if (this.#selectedPaths.has(resolvedPath)) {
      this.deselectPath(resolvedPath);
      return;
    }

    this.selectPath(resolvedPath);
  }

  public togglePathSelectionFromInput(path: string): void {
    const resolvedPath = this.#resolveSelectionPath(path);
    if (resolvedPath == null) {
      return;
    }

    if (this.#selectedPaths.has(resolvedPath)) {
      this.#applySelection(
        [...this.#selectedPaths].filter(
          (selectedPath) => selectedPath !== resolvedPath
        ),
        resolvedPath
      );
      return;
    }

    this.#applySelection([...this.#selectedPaths, resolvedPath], resolvedPath);
  }

  public selectPathRange(path: string, unionSelection: boolean): void {
    const resolvedPath = this.#resolveSelectionPath(path);
    if (resolvedPath == null) {
      return;
    }

    const anchorPath = this.#selectionAnchorPath;
    const anchorIndex =
      anchorPath == null
        ? -1
        : this.#getExactCurrentVisibleIndexByPath(anchorPath);
    const targetIndex = this.#getExactCurrentVisibleIndexByPath(resolvedPath);
    if (anchorIndex === -1 || targetIndex === -1) {
      const nextSelectedPaths = unionSelection
        ? [...this.#selectedPaths, resolvedPath]
        : [resolvedPath];
      this.#applySelection(nextSelectedPaths, resolvedPath);
      return;
    }

    const [startIndex, endIndex] =
      anchorIndex <= targetIndex
        ? [anchorIndex, targetIndex]
        : [targetIndex, anchorIndex];
    const rangePaths = this.#getVisiblePathRange(startIndex, endIndex);
    const nextSelectedPaths = unionSelection
      ? [...this.#selectedPaths, ...rangePaths]
      : rangePaths;
    this.#applySelection(nextSelectedPaths, anchorPath);
  }

  public extendSelectionFromFocused(offset: -1 | 1): void {
    if (this.#focusedPath == null) {
      return;
    }

    const focusedIndex = this.#focusedIndex;
    if (focusedIndex === -1) {
      return;
    }

    const nextIndex = Math.min(
      this.#visibleCount - 1,
      Math.max(0, focusedIndex + offset)
    );
    if (nextIndex === focusedIndex) {
      return;
    }

    const currentPath = this.#focusedPath;
    const nextPath = this.#resolveVisiblePathAtIndex(nextIndex);
    if (nextPath == null) {
      return;
    }

    const nextSelectedPaths = new Set(this.#selectedPaths);
    if (nextSelectedPaths.has(currentPath) && nextSelectedPaths.has(nextPath)) {
      nextSelectedPaths.delete(currentPath);
    } else {
      nextSelectedPaths.add(nextPath);
    }

    this.#applySelection(
      [...nextSelectedPaths],
      this.#selectionAnchorPath ?? currentPath,
      false
    );
    this.#setFocusedIndex(nextIndex);
  }

  public getDragAndDropConfig(): FileTreeDragAndDropConfig | null {
    return this.#dragAndDropConfig;
  }

  public isDragAndDropEnabled(): boolean {
    return this.#dragAndDropConfig != null;
  }

  public getDragSession(): {
    draggedPaths: readonly string[];
    primaryPath: string;
    target: FileTreeDropTarget | null;
  } | null {
    if (this.#dragSession == null) {
      return null;
    }

    return {
      draggedPaths: [...this.#dragSession.draggedPaths],
      primaryPath: this.#dragSession.primaryPath,
      target:
        this.#dragSession.target == null
          ? null
          : { ...this.#dragSession.target },
    };
  }

  public startDrag(path: string): boolean {
    if (this.#dragAndDropConfig == null) {
      return false;
    }

    const resolvedPath = this.#resolveSelectionPath(path);
    if (resolvedPath == null) {
      return false;
    }

    if (this.#searchValue != null && this.#searchValue.length > 0) {
      return false;
    }

    const selectedPaths = this.getSelectedPaths();
    const draggedPaths = resolveDraggedPathsForStart(
      resolvedPath,
      selectedPaths
    );
    if (this.#dragAndDropConfig.canDrag?.(draggedPaths) === false) {
      return false;
    }

    if (!selectedPaths.includes(resolvedPath)) {
      this.#applySelection([resolvedPath], resolvedPath, false);
    }

    this.#focusPathWithoutEmit(resolvedPath);
    this.#dragSession = {
      draggedPaths,
      primaryPath: resolvedPath,
      target: null,
    };
    this.#emit();
    return true;
  }

  public setDragTarget(target: FileTreeDropTarget | null): void {
    const dragSession = this.#dragSession;
    if (dragSession == null) {
      return;
    }

    let nextTarget = target;
    if (nextTarget != null) {
      const context = createDropContext(dragSession.draggedPaths, nextTarget);
      if (
        isSelfOrDescendantDrop(dragSession.draggedPaths, nextTarget) ||
        this.#dragAndDropConfig?.canDrop?.(context) === false
      ) {
        nextTarget = null;
      }
    }

    if (dropTargetsEqual(dragSession.target, nextTarget)) {
      return;
    }

    this.#dragSession = {
      ...dragSession,
      target: nextTarget,
    };
    this.#emit();
  }

  public cancelDrag(): void {
    if (this.#dragSession == null) {
      return;
    }

    this.#dragSession = null;
    this.#emit();
  }

  public completeDrag(): boolean {
    const dragSession = this.#dragSession;
    if (dragSession == null) {
      return false;
    }

    // Clear the public drag session before mutating so any store event emitted
    // by the committed move/batch sees drag state as already closed.
    this.#dragSession = null;
    const target =
      dragSession.target == null ? null : { ...dragSession.target };
    if (target == null) {
      this.#emit();
      return false;
    }

    const dropContext = createDropContext(dragSession.draggedPaths, target);
    if (
      isSelfOrDescendantDrop(dragSession.draggedPaths, target) ||
      this.#dragAndDropConfig?.canDrop?.(dropContext) === false
    ) {
      this.#emit();
      return false;
    }

    const dropPlan = buildDropOperations(dragSession.draggedPaths, target);
    if (dropPlan == null) {
      this.#emit();
      return false;
    }

    try {
      if (dropPlan.operations.length === 1) {
        const singleOperation = dropPlan.operations[0];
        if (singleOperation == null || singleOperation.type !== 'move') {
          throw new Error(
            'Expected a single move operation for one-item drops'
          );
        }

        this.#store.move(singleOperation.from, singleOperation.to, {
          collision: singleOperation.collision,
        });
      } else {
        this.#validateBatchDropOperations(dropPlan.operations);
        this.#store.batch(dropPlan.operations);
      }
    } catch (error) {
      this.#emit();
      this.#dragAndDropConfig?.onDropError?.(
        error instanceof Error ? error.message : String(error),
        dropContext
      );
      return false;
    }

    this.#dragAndDropConfig?.onDropComplete?.(dropPlan.result);
    return true;
  }

  public subscribe(listener: FileTreeControllerListener): () => void {
    this.#listeners.add(listener);
    listener();
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * Applies one file/directory addition through the shared mutation handle
   * without exposing the raw store to tree consumers.
   */
  public add(path: string): void {
    this.#store.add(path);
  }

  public remove(path: string, options: FileTreeRemoveOptions = {}): void {
    this.#store.remove(path, options);
  }

  public move(
    fromPath: string,
    toPath: string,
    options: FileTreeMoveOptions = {}
  ): void {
    this.#store.move(fromPath, toPath, options);
  }

  public batch(operations: readonly FileTreeBatchOperation[]): void {
    this.#store.batch(operations);
  }

  public onMutation<TType extends FileTreeMutationEventType | '*'>(
    type: TType,
    handler: (event: FileTreeMutationEventForType<TType>) => void
  ): () => void {
    const key = type;
    const typedHandler = handler as MutationListener;
    let listenersForType = this.#mutationListeners.get(key);
    if (listenersForType == null) {
      listenersForType = new Set();
      this.#mutationListeners.set(key, listenersForType);
    }
    listenersForType.add(typedHandler);
    return () => {
      const registeredListeners = this.#mutationListeners.get(key);
      registeredListeners?.delete(typedHandler);
      if (registeredListeners?.size === 0) {
        this.#mutationListeners.delete(key);
      }
    };
  }

  public setSearch(value: string | null): void {
    this.#setSearchState(value, true);
  }

  public openSearch(initialValue: string = ''): void {
    this.#setSearchState(initialValue, true);
  }

  public closeSearch(): void {
    this.#setSearchState(null, true);
  }

  public isSearchOpen(): boolean {
    return this.#searchValue !== null;
  }

  public getSearchValue(): string {
    return this.#searchValue ?? '';
  }

  public getSearchMatchingPaths(): readonly string[] {
    // Publish an immutable snapshot only when requested. A stream can append
    // to the private indexes without copying all earlier matches per commit.
    return (this.#searchMatchingPaths ??= this.#listedSearchMatches.concat(
      [...this.#implicitSearchMatches].sort()
    ));
  }

  public focusNextSearchMatch(): void {
    this.#focusRelativeSearchMatch(1);
  }

  public focusPreviousSearchMatch(): void {
    this.#focusRelativeSearchMatch(-1);
  }

  public startRenaming(
    path: string = this.#focusedPath ?? '',
    options: FileTreeStartRenamingOptions = {}
  ): boolean {
    if (!this.#renameEnabled) {
      return false;
    }

    const itemInfo = this.#store.getPathInfo(path);
    if (itemInfo == null) {
      return false;
    }

    const canonicalPath = itemInfo.path;
    const isFolder = isCanonicalDirectoryPath(canonicalPath);
    const publicPath = isFolder ? canonicalPath.slice(0, -1) : canonicalPath;
    if (
      this.#renameCanRename?.({
        isFolder,
        path: publicPath,
      }) === false
    ) {
      return false;
    }

    // Expand any collapsed ancestors so the renaming row can actually mount.
    // If the row stays hidden under a collapsed directory, the React
    // rename-handoff effect keeps asking the view to reveal a row that can
    // never render, spinning the component forever.
    for (const ancestorPath of getAncestorDirectoryPaths(canonicalPath)) {
      if (!this.#store.isExpanded(ancestorPath)) {
        this.#store.expand(ancestorPath);
      }
    }

    this.#applySelection([canonicalPath], canonicalPath, false);
    if (this.#searchValue != null) {
      this.#setSearchState(null, false);
      this.#onSearchChange?.(this.#searchValue);
    }
    this.#focusPathWithoutEmit(canonicalPath);
    this.#renamingPath = canonicalPath;
    this.#renamingValue = publicPath.slice(publicPath.lastIndexOf('/') + 1);
    this.#removeRenamingPathIfCanceled = options.removeIfCanceled ?? false;
    this.#emit();
    return true;
  }

  // End the edit without applying it or removing a placeholder. In particular,
  // a replacement at the same path never belongs to the old edit.
  #clearRenaming(): void {
    this.#renamingPath = null;
    this.#renamingValue = '';
    this.#removeRenamingPathIfCanceled = false;
  }

  #cancelRenaming(): void {
    if (this.#renamingPath == null) {
      return;
    }

    const renamingPath = this.#renamingPath;
    const removePlaceholderEntry = this.#removeRenamingPathIfCanceled;
    this.#clearRenaming();
    if (removePlaceholderEntry) {
      this.remove(
        renamingPath,
        isCanonicalDirectoryPath(renamingPath) ? { recursive: true } : undefined
      );
      return;
    }
    this.#focusPathWithoutEmit(renamingPath);
    this.#emit();
  }

  #completeRenaming(): void {
    const renamingPath = this.#renamingPath;
    if (renamingPath == null) {
      return;
    }

    if (
      this.#removeRenamingPathIfCanceled &&
      this.#renamingValue.trim().length === 0
    ) {
      this.#cancelRenaming();
      return;
    }

    const isFolder = isCanonicalDirectoryPath(renamingPath);
    // Rename callbacks omit the directory slash. A store lookup accepts
    // either spelling and catches conflicts with implicit directories too.
    const sourcePath = isFolder ? renamingPath.slice(0, -1) : renamingPath;
    const basename = this.#renamingValue.trim();
    const destinationPath =
      sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1) + basename;

    this.#clearRenaming();

    let error: string | undefined;
    if (basename === '') {
      error = 'Name cannot be empty.';
    } else if (basename.includes('/')) {
      error = 'Name cannot include "/".';
    } else if (
      destinationPath !== sourcePath &&
      this.#store.getPathInfo(destinationPath) != null
    ) {
      error = `"${destinationPath}" already exists.`;
    }

    if (error != null || destinationPath === sourcePath) {
      this.#focusPathWithoutEmit(renamingPath);
      if (error != null) this.#onRenameError?.(error);
      this.#emit();
      return;
    }

    this.#onRename?.({ destinationPath, isFolder, sourcePath });
    this.move(renamingPath, isFolder ? `${destinationPath}/` : destinationPath);
  }

  #setRenamingValue(value: string): void {
    if (this.#renamingPath == null || this.#renamingValue === value) {
      return;
    }

    this.#renamingValue = value;
    this.#emit();
  }

  /**
   * Rebuilds the controller around a new full path set. This is intentionally a
   * coarse whole-tree reset path rather than a localized mutation fast path.
   */
  public resetPaths(
    paths: readonly string[],
    options?: FileTreeResetOptions
  ): void;
  public resetPaths(options: FileTreeResetPreparedOptions): void;
  public resetPaths(
    pathsOrOptions: readonly string[] | FileTreeResetPreparedOptions,
    maybeOptions: FileTreeResetOptions = {}
  ): void {
    const usingPreparedOnlyOverload = !Array.isArray(pathsOrOptions);
    const paths = usingPreparedOnlyOverload
      ? undefined
      : (pathsOrOptions as readonly string[]);
    const options: FileTreeResetOptions = usingPreparedOnlyOverload
      ? (pathsOrOptions as FileTreeResetPreparedOptions)
      : maybeOptions;
    const resolvedInput = resolveFileTreeInput(
      { paths, preparedInput: options.preparedInput },
      'resetPaths',
      this.#baseOptions.sort
    );
    const nextStore = this.#createStore(
      resolvedInput.paths,
      resolvedInput.preparedInput,
      options.initialExpandedPaths
    );
    for (const path of options.unloadedDirectories ?? [])
      nextStore.markDirectoryUnloaded(path);
    this.#replaceStore(
      nextStore,
      resolvedInput.pathCount,
      options.preparedInput != null
    );
  }

  #replaceStore(
    nextStore: FileTreeStore,
    pathCountAfter: number,
    usedPreparedInput: boolean
  ): void {
    const previousPathCount = this.#store.getPathCount();
    const previousVisibleCount = this.#visibleCount;
    const previousFocusedPath = this.#focusedPath;
    const previousSelectedPaths = this.getSelectedPaths();
    const previousSelectionAnchorPath = this.#selectionAnchorPath;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#pathStream?.cancel();
    this.#childLoads.clear();
    this.#expandLoader?.clear();
    this.#store = nextStore;
    this.#itemHandles.clear();
    this.#invalidateKnownPathCaches();
    const nextSelectedPaths = previousSelectedPaths
      .map((selectedPath) => nextStore.getPathInfo(selectedPath)?.path ?? null)
      .filter((resolved): resolved is string => resolved != null);
    const selectionChanged = !arePathSetsEqual(
      this.#selectedPaths,
      nextSelectedPaths
    );
    this.#selectedPaths = new Set(nextSelectedPaths);
    if (selectionChanged) {
      this.#selectionVersion += 1;
    }
    this.#selectionAnchorPath =
      previousSelectionAnchorPath == null
        ? null
        : (nextStore.getPathInfo(previousSelectionAnchorPath)?.path ?? null);
    // Ordinary edits survive at the same canonical path and kind. Reset
    // cannot establish that a temporary row or a drag target is still ours.
    this.#dragSession = null;
    if (
      this.#renamingPath != null &&
      (this.#removeRenamingPathIfCanceled ||
        nextStore.getPathInfo(this.#renamingPath)?.path !== this.#renamingPath)
    ) {
      this.#clearRenaming();
    }
    // Closing an active search should restore the new store's expansion.
    if (this.#searchValue) {
      this.#searchPreviousExpandedPaths = new Set(
        this.#getExpandedDirectoryPaths()
      );
    }
    this.#rebuildVisibleProjection(
      this.#refreshSearchAfterMutation(previousFocusedPath),
      this.#searchVisiblePathSet != null
    );
    this.#unsubscribe = this.#subscribe();
    this.#loadInitiallyExpanded();
    this.#emit();
    this.#emitMutation({
      canonicalChanged: true,
      operation: 'reset',
      pathCountAfter,
      pathCountBefore: previousPathCount,
      projectionChanged: true,
      usedPreparedInput,
      visibleCountDelta: this.#visibleCount - previousVisibleCount,
    } satisfies FileTreeResetEvent);
  }

  // Visible parents take precedence. Only root siblings can still be visible
  // without a parent row. Each root and its descendants form a contiguous
  // run, so binary search skips open subtrees without listing their children.
  #findNearestVisibleSiblingPath(path: string): string | null {
    if (getImmediateParentPath(path) != null || path === '') return null;
    const compare =
      typeof this.#baseOptions.sort === 'function'
        ? this.#baseOptions.sort
        : comparePreparedPaths;
    const target = { ...parseInputPath(path), depth: 1 };
    let low = 0;
    let high = this.#visibleCount;
    let previous: string | null = null;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const row = this.#resolveVisiblePathAtIndex(mid)!;
      const slash = row.indexOf('/');
      const root = slash < 0 ? row : row.slice(0, slash + 1);
      const candidate = { ...parseInputPath(root), depth: 1 };
      const priority =
        this.#rootOrder?.compare(candidate.basename, target.basename) ?? 0;
      const order = priority === 0 ? compare(candidate, target) : priority;
      if (order < 0) {
        previous = root;
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    if (previous == null) return this.#resolveVisiblePathAtIndex(0);
    return previous.endsWith('/')
      ? this.#store.getFlattenedTerminalPath(previous)
      : previous;
  }

  #resolveFocusedIndex(path: string, fallbackToFirst = true): number {
    const directIndex = this.#getVisibleFocusIndex(path);
    if (directIndex !== -1) {
      return directIndex;
    }

    const ancestorPaths = getAncestorDirectoryPaths(path);
    for (let index = ancestorPaths.length - 1; index >= 0; index -= 1) {
      const ancestorPath = ancestorPaths[index];
      if (ancestorPath == null) {
        continue;
      }

      const ancestorIndex = this.#getVisibleFocusIndex(ancestorPath);
      if (ancestorIndex !== -1) {
        return ancestorIndex;
      }
    }

    return fallbackToFirst && this.#visibleCount > 0 ? 0 : -1;
  }

  #getOrCreateItemHandle(
    path: string,
    itemInfo?: PathStorePathInfo
  ): FileTreeItemHandle | null {
    const cachedHandle = this.#itemHandles.get(path);
    if (cachedHandle != null) {
      return cachedHandle;
    }

    const resolvedItemInfo = itemInfo ?? this.#store.getPathInfo(path);
    if (resolvedItemInfo == null) {
      return null;
    }

    const handle =
      resolvedItemInfo.kind === 'directory'
        ? this.#createDirectoryHandle(resolvedItemInfo.path)
        : this.#createFileHandle(resolvedItemInfo.path);
    this.#itemHandles.set(resolvedItemInfo.path, handle);
    return handle;
  }

  #createVisibleRow(
    row: PathStoreVisibleRowData,
    visibleIndex: number,
    projectionIndex: number,
    projection: {
      ancestorPaths: readonly string[];
      path: string;
      posInSet?: number;
      setSize?: number;
    }
  ): FileTreeVisibleRow {
    return {
      ancestorPaths: projection.ancestorPaths,
      depth: row.depth,
      flattenedSegments: row.flattenedSegments?.map((segment) => ({
        isTerminal: segment.isTerminal,
        name: segment.name,
        path: segment.path,
      })),
      hasChildren: row.hasChildren || row.loadState != null,
      loadState: row.loadState,
      index: visibleIndex,
      isExpanded: row.isExpanded,
      isFlattened: row.isFlattened,
      isFocused: projection.path === this.#focusedPath,
      isSelected: this.#selectedPaths.has(projection.path),
      kind: row.kind,
      level: row.depth,
      name: row.name,
      path: projection.path,
      posInSet:
        projection.posInSet ??
        this.#projectionPosInSetByIndex[projectionIndex] ??
        0,
      setSize:
        projection.setSize ??
        this.#projectionSetSizeByIndex[projectionIndex] ??
        0,
    };
  }

  #createVisibleRowFromContext(
    context: PathStoreVisibleRowContext | PathStoreVisibleAncestorRow,
    visibleIndex = context.index
  ): FileTreeVisibleRow {
    return this.#createVisibleRow(context.row, visibleIndex, context.index, {
      ancestorPaths: context.ancestorPaths,
      path: context.row.path,
      posInSet: context.posInSet,
      setSize: context.setSize,
    });
  }

  #getStickyCandidateContextAt(
    index: number,
    slotDepth: number
  ): PathStoreVisibleRowContext | PathStoreVisibleAncestorRow | undefined {
    const context = this.#store.getVisibleRowContext(index);
    if (context == null) {
      return undefined;
    }

    const ancestorRow = context.ancestorRows[slotDepth];
    if (ancestorRow != null) {
      return ancestorRow;
    }

    return slotDepth === context.ancestorRows.length &&
      context.row.kind === 'directory' &&
      context.row.isExpanded
      ? context
      : undefined;
  }

  #getAncestorIndices(index: number): readonly number[] {
    const cached = this.#ancestorIndicesByIndex.get(index);
    if (cached != null) {
      return cached;
    }

    const parentIndex = this.#getParentIndexForVisibleRow(index);
    const ancestorIndices =
      parentIndex < 0
        ? []
        : [...this.#getAncestorIndices(parentIndex), parentIndex];
    this.#ancestorIndicesByIndex.set(index, ancestorIndices);
    return ancestorIndices;
  }

  #getAncestorPaths(index: number): readonly string[] {
    const cached = this.#ancestorPathsByIndex.get(index);
    if (cached != null) {
      return cached;
    }

    const ancestorPaths = this.#getAncestorIndices(index)
      .map((ancestorIndex) => this.#projectionPaths[ancestorIndex] ?? '')
      .filter((path) => path !== '');
    this.#ancestorPathsByIndex.set(index, ancestorPaths);
    return ancestorPaths;
  }

  #collapseDirectory(path: string): void {
    this.#store.collapse(path);
  }

  #applySelection(
    nextSelectedPaths: readonly string[],
    nextAnchorPath: string | null = this.#selectionAnchorPath,
    emit: boolean = true
  ): void {
    const uniqueSelectedPaths = [...new Set(nextSelectedPaths)];
    const selectionChanged = !arePathSetsEqual(
      this.#selectedPaths,
      uniqueSelectedPaths
    );
    const anchorChanged = this.#selectionAnchorPath !== nextAnchorPath;
    if (!selectionChanged && !anchorChanged) {
      return;
    }

    this.#selectedPaths = new Set(uniqueSelectedPaths);
    this.#selectionAnchorPath = nextAnchorPath;
    if (selectionChanged) {
      this.#selectionVersion += 1;
    }
    if (emit) {
      this.#emit();
    }
  }

  #createDirectoryHandle(path: string): FileTreeDirectoryHandle {
    return {
      collapse: () => {
        this.#collapseDirectory(path);
      },
      deselect: () => {
        this.deselectPath(path);
      },
      expand: () => {
        this.#expandDirectory(path);
      },
      focus: () => {
        this.focusPath(path);
      },
      getPath: () => path,
      isDirectory: () => true,
      isExpanded: () => this.#store.isExpanded(path),
      isFocused: () => this.#focusedPath === path,
      isSelected: () => this.#selectedPaths.has(path),
      select: () => {
        this.selectPath(path);
      },
      toggleSelect: () => {
        this.togglePathSelection(path);
      },
      toggle: () => {
        this.#toggleDirectory(path);
      },
    };
  }

  #createFileHandle(path: string): FileTreeFileHandle {
    return {
      deselect: () => {
        this.deselectPath(path);
      },
      focus: () => {
        this.focusPath(path);
      },
      getPath: () => path,
      isDirectory: () => false,
      isFocused: () => this.#focusedPath === path,
      isSelected: () => this.#selectedPaths.has(path),
      select: () => {
        this.selectPath(path);
      },
      toggleSelect: () => {
        this.togglePathSelection(path);
      },
    };
  }

  // Validate multi-item drop batches against a throwaway store first so a later
  // collision cannot partially mutate the live tree before surfacing the error.
  #validateBatchDropOperations(
    operations: readonly FileTreeBatchOperation[]
  ): void {
    const currentPaths = this.#store.list();
    // The live listing groups siblings in display order. Pinned roots can
    // violate the input order checked by presorted, so reuse the known tree
    // order directly instead of sorting all paths again.
    const validationStore =
      this.#rootOrder == null
        ? this.#createStore(currentPaths)
        : this.#createStore(
            undefined,
            preparePresortedFileTreeInput(currentPaths)
          );
    validationStore.batch(operations);
  }

  #createStore(
    paths: readonly string[] | undefined,
    preparedInput?: FileTreePreparedInput,
    initialExpandedPathsOverride?: readonly string[]
  ): FileTreeStore {
    return this.#engine.createStore(
      {
        ...this.#baseOptions,
        paths,
        preparedInput,
        ...(initialExpandedPathsOverride !== undefined
          ? { initialExpandedPaths: initialExpandedPathsOverride }
          : {}),
      },
      this.#rootOrder
    );
  }

  #getListedPaths(): readonly string[] {
    if (this.#listedPaths != null) {
      return this.#listedPaths;
    }

    this.#listedPaths = this.#store.list();
    return this.#listedPaths;
  }

  // Cache lowercased path keys once so incremental search does not re-normalize
  // every file and directory path on each keystroke.
  #getListedPathsLowerCase(): readonly string[] {
    if (this.#listedPathsLowerCase != null) {
      return this.#listedPathsLowerCase;
    }

    this.#listedPathsLowerCase = this.#getListedPaths().map(
      toLowerCaseSearchPath
    );
    return this.#listedPathsLowerCase;
  }

  // Collect only directory prefixes, including explicit trailing-slash paths.
  // Once a prefix is known, its ancestors have already been collected too.
  #getAllKnownDirectoryPaths(): readonly string[] {
    if (this.#knownDirectoryPaths != null) {
      return this.#knownDirectoryPaths;
    }

    const directories = collectDirectories(this.#getListedPaths());
    this.#knownDirectoryPaths = [...directories].sort();
    return this.#knownDirectoryPaths;
  }

  #getAllKnownDirectoryPathsLowerCase(): readonly string[] {
    if (this.#knownDirectoryPathsLowerCase != null) {
      return this.#knownDirectoryPathsLowerCase;
    }

    this.#knownDirectoryPathsLowerCase = this.#getAllKnownDirectoryPaths().map(
      toLowerCaseSearchPath
    );
    return this.#knownDirectoryPathsLowerCase;
  }

  #invalidateKnownPathCaches(): void {
    this.#pathRevision++;
    this.#knownDirectoryPaths = null;
    this.#knownDirectoryPathsLowerCase = null;
    this.#listedPaths = null;
    this.#listedPathsLowerCase = null;
  }

  #getExpandedDirectoryPaths(): readonly string[] {
    return this.#store.getExpandedDirectoryPaths().sort();
  }

  #restoreSearchExpandedPaths(keepSelectedOpen: boolean): void {
    const expandedPaths = new Set(this.#searchPreviousExpandedPaths);
    if (keepSelectedOpen) {
      for (const selectedPath of this.#selectedPaths) {
        for (const ancestorPath of getAncestorDirectoryPaths(selectedPath)) {
          expandedPaths.add(ancestorPath);
        }
      }
    }
    // Only folders expanded by search or needed after search can change.
    // With an empty query this just reveals the selected rows on close.
    const directories = this.#searchExpansion ?? new Set<string>();
    for (const path of expandedPaths) directories.add(path);
    this.#setExpandedPaths(expandedPaths, directories);
  }

  #setExpandedPaths(
    expandedPaths: ReadonlySet<string>,
    directories: Iterable<string> = this.#getAllKnownDirectoryPaths()
  ): boolean {
    let changed = false;
    this.#suppressStoreNotifications = true;
    try {
      for (const directoryPath of directories) {
        const shouldExpand = expandedPaths.has(directoryPath);
        const isExpanded = this.#store.isExpanded(directoryPath);
        if (shouldExpand && !isExpanded) {
          this.#store.expand(directoryPath);
          changed = true;
        } else if (!shouldExpand && isExpanded) {
          this.#store.collapse(directoryPath);
          changed = true;
        }
      }
    } finally {
      this.#suppressStoreNotifications = false;
    }
    return changed;
  }

  #syncSearchVisibilityState(additions: string[] | null): void {
    if (this.#searchValue == null || this.#searchValue.length === 0) {
      this.#searchExpansion = null;
      this.#searchVisibleIndices = null;
      this.#searchVisiblePaths = null;
      this.#searchVisibleIndexByPath = null;
      this.#visibleCount = this.#storeVisibleCount;
      return;
    }

    const currentVisiblePaths = this.#projectionPaths;
    if (
      this.#searchMode !== 'hide-non-matches' ||
      this.#searchMatchPathSet.size === 0
    ) {
      this.#searchVisibleIndices = null;
      this.#searchVisiblePaths = null;
      this.#searchVisibleIndexByPath = null;
      this.#visibleCount = this.#storeVisibleCount;
      return;
    }

    // Inserts shift raw indexes, but existing visible file matches and their
    // ancestors retain their relative order. Resolve raw indexes on row reads.
    if (!this.#hasFullProjection && additions != null) {
      const positions =
        this.#searchVisibleIndexByPath ?? new Map<string, number>();
      this.#searchVisiblePaths = mergeSearchPaths(
        this.#searchVisiblePaths ?? [],
        additions,
        (path) => this.#store.getVisibleIndex(path)!,
        positions
      );
      this.#searchVisibleIndices = null;
      this.#searchVisibleIndexByPath = positions;
      this.#visibleCount = this.#searchVisiblePaths.length;
      return;
    }
    const visibleIndices: number[] = [];
    const visiblePaths: string[] = [];
    const visibleIndexByPath = new Map<string, number>();
    for (const [index, path] of currentVisiblePaths.entries()) {
      if (this.#searchVisiblePathSet?.has(path) !== true) continue;
      visibleIndexByPath.set(path, visiblePaths.length);
      visibleIndices.push(index);
      visiblePaths.push(path);
    }
    this.#searchVisibleIndices = visibleIndices;
    this.#searchVisiblePaths = visiblePaths;
    this.#searchVisibleIndexByPath = visibleIndexByPath;
    this.#visibleCount = visiblePaths.length;
  }

  #getCurrentVisiblePaths(): readonly string[] {
    return this.#searchVisiblePaths ?? this.#projectionPaths;
  }

  #getExactCurrentVisibleIndexByPath(path: string): number {
    if (this.#searchVisiblePaths != null) {
      return this.#searchIndexOf(path) ?? -1;
    }

    return this.#store.getVisibleIndex(path) ?? -1;
  }

  #getProjectionIndexFromVisibleIndex(index: number): number {
    return this.#searchVisibleIndices?.[index] ?? index;
  }

  // An addition can shift thousands of filtered positions. Update an old
  // position only when navigation needs it. Inserts only move it forward.
  #searchIndexOf(path: string): number | undefined {
    const paths = this.#searchVisiblePaths;
    const positions = this.#searchVisibleIndexByPath;
    if (paths == null || positions == null) return undefined;
    const index = positions.get(path);
    if (index == null || paths[index] === path) return index;
    const shifted = searchInsertionIndex(
      paths,
      this.#store.getVisibleIndex(path)!,
      (key) => this.#store.getVisibleIndex(key)!,
      index + 1
    );
    positions.set(path, shifted);
    return shifted;
  }

  // A flattened segment shares the terminal folder's row. When filtering,
  // even that row must be resolved in the filtered coordinate system.
  #getVisibleFocusIndex(path: string): number {
    if (this.#searchVisiblePaths == null)
      return this.#store.getVisibleIndex(path, true) ?? -1;
    const index = this.#searchIndexOf(path);
    if (index != null) return index;
    if (!path.endsWith('/') || this.#store.getVisibleIndex(path, true) == null)
      return -1;
    return (
      this.#searchIndexOf(this.#store.getFlattenedTerminalPath(path)) ?? -1
    );
  }

  // A filtered path list is already complete. Outside search, read small
  // offscreen ranges directly instead of building the entire projection.
  #getVisiblePathRange(start: number, end: number): readonly string[] {
    if (end >= this.#getCurrentVisiblePaths().length) {
      if (end - start < CONTEXT_VISIBLE_ROW_RANGE_LIMIT)
        return this.#store.getVisibleSlice(start, end).map((row) => row.path);
      this.#ensureFullProjection();
    }
    return this.#getCurrentVisiblePaths().slice(start, end + 1);
  }

  #allMatchesInclude(query: string): boolean {
    for (const path of this.#searchMatchPathSet) {
      if (!path.toLowerCase().includes(query)) return false;
    }
    return true;
  }

  #focusRelativeSearchMatch(direction: -1 | 1): void {
    const matchPaths = this.getSearchMatchingPaths();
    if (matchPaths.length === 0) {
      return;
    }

    const focusedPath = this.#focusedPath;
    const currentIndex =
      focusedPath == null ? -1 : matchPaths.indexOf(focusedPath);
    const nextIndex =
      currentIndex < 0
        ? direction > 0
          ? 0
          : matchPaths.length - 1
        : Math.min(
            matchPaths.length - 1,
            Math.max(0, currentIndex + direction)
          );
    const nextPath = matchPaths[nextIndex];
    if (nextPath != null) {
      this.focusPath(nextPath);
    }
  }

  #setSearchState(value: string | null, emitChange: boolean): void {
    const normalizedValue = value == null ? null : normalizeSearchQuery(value);
    const previousSearch = this.#searchValue;
    if (previousSearch === normalizedValue) {
      return;
    }

    // An open but empty search field still allows ordinary folder toggles.
    if (!previousSearch && normalizedValue) {
      this.#searchPreviousExpandedPaths = new Set(
        this.#getExpandedDirectoryPaths()
      );
    }

    this.#searchValue = normalizedValue;

    if (!normalizedValue) {
      this.#searchCollapsedOverrides.clear();
      this.#restoreSearchExpandedPaths(normalizedValue == null);
      this.#searchPreviousExpandedPaths.clear();
      this.#searchMatchPathSet.clear();
      this.#listedSearchMatches = [];
      this.#implicitSearchMatches.clear();
      this.#searchMatchingPaths = null;
      this.#searchVisiblePathSet = null;
      this.#rebuildVisibleProjection(this.#focusedPath, false);
    } else if (
      previousSearch &&
      normalizedValue.includes(previousSearch) &&
      this.#allMatchesInclude(normalizedValue)
    ) {
      // Narrowing a query cannot add matches. When it removes none, reuse
      // the existing projection and move to the first match as usual.
      const first = this.#listedSearchMatches[0];
      if (first != null) this.#focusPathWithoutEmit(first);
    } else {
      const focusCandidate = this.#refreshActiveSearchState();
      this.#rebuildVisibleProjection(
        focusCandidate,
        this.#searchVisiblePathSet != null
      );
    }

    if (!normalizedValue) this.#expandLoader?.wake();
    if (emitChange) {
      this.#onSearchChange?.(this.#searchValue);
      this.#emit();
    }
  }

  // Recompute matches after the paths change, keeping focus on a surviving
  // match or a row that search has made visible.
  #refreshSearchAfterMutation(
    fallback: string | null,
    reuseMatches = false
  ): string | null {
    if (this.#searchValue == null) return fallback;
    if (this.#searchValue === '') return this.#focusedPath;
    const bestMatch = reuseMatches
      ? (this.#listedSearchMatches[0] ?? this.#focusedPath)
      : this.#refreshActiveSearchState();
    const visibleMatches =
      this.#searchVisiblePathSet ?? this.#searchMatchPathSet;
    return this.#focusedPath != null && visibleMatches.has(this.#focusedPath)
      ? this.#focusedPath
      : bestMatch;
  }

  // File inserts keep previous matches in order. A matched empty folder
  // gaining its first child switches groups, so rebuild in that case.
  #extendSearch(event: PathStoreEvent): string[] | null {
    const query = this.#searchValue;
    const expanded = this.#searchExpansion;
    if (!query || expanded == null || this.#searchCollapsedOverrides.size > 0)
      return null;

    const edits = event.operation === 'batch' ? event.events : [event];
    const added: string[] = [];
    const directories = new Set<string>();
    for (const edit of edits) {
      if (edit.operation !== 'add') {
        if (isLoadTransition(edit)) continue;
        return null;
      }
      const path = edit.path;
      if (path.endsWith('/')) {
        if (path.toLowerCase().includes(query)) return null;
        directories.add(path);
      } else if (path.toLowerCase().includes(query)) added.push(path);
      for (const parent of getAncestorDirectoryPaths(path))
        directories.add(parent);
    }
    const newMatches: string[] = [];
    for (const path of directories) {
      if (this.#implicitSearchMatches.has(path)) continue;
      if (this.#searchMatchPathSet.has(path)) return null;
      if (path.toLowerCase().includes(query)) newMatches.push(path);
    }
    for (const path of newMatches) {
      this.#implicitSearchMatches.add(path);
      this.#searchMatchPathSet.add(path);
    }
    if (added.length > 0 || newMatches.length > 0)
      this.#searchMatchingPaths = null;

    const visible =
      this.#searchMode === 'hide-non-matches' && added.length > 0
        ? (this.#searchVisiblePathSet ??= new Set())
        : this.#searchVisiblePathSet;
    for (const path of added) {
      this.#searchMatchPathSet.add(path);
      visible?.add(path);
      for (const parent of getAncestorDirectoryPaths(path)) {
        expanded.add(parent);
        visible?.add(parent);
      }
    }
    // New directories may default to open. Apply the same expansion as a
    // fresh search, touching only directories on the added paths.
    this.#setExpandedPaths(expanded, directories);
    this.#listedSearchMatches = mergeSearchPaths(
      this.#listedSearchMatches,
      added,
      (path) => this.#store.getVisibleIndex(path)!
    );
    if (visible == null) return [];
    // Even a non-match can split a flattened row and reveal another ancestor.
    for (const path of directories) {
      if (
        visible.has(path) &&
        this.#searchVisibleIndexByPath?.has(path) !== true &&
        this.#store.getVisibleIndex(path) != null
      )
        added.push(path);
    }
    return added;
  }

  #refreshActiveSearchState(): string | null {
    if (this.#searchValue == null || this.#searchValue.length === 0) {
      this.#searchMatchPathSet.clear();
      this.#listedSearchMatches = [];
      this.#implicitSearchMatches.clear();
      this.#searchMatchingPaths = null;
      return this.#focusedPath;
    }

    this.#pruneStaleSearchCollapsedOverrides();
    const searchValue = this.#searchValue;
    const listedPaths = this.#getListedPaths();
    const listedPathsLowerCase = this.#getListedPathsLowerCase();
    const matchingPaths: string[] = [];
    const matchingPathSet = new Set<string>();
    let focusCandidate: string | null = null;

    for (let index = 0; index < listedPaths.length; index += 1) {
      const lowerPath = listedPathsLowerCase[index];
      if (!lowerPath.includes(searchValue)) {
        continue;
      }

      const path = listedPaths[index];
      matchingPaths.push(path);
      matchingPathSet.add(path);
      focusCandidate ??= path;
    }

    this.#implicitSearchMatches.clear();
    const knownDirectoryPaths = this.#getAllKnownDirectoryPaths();
    const knownDirectoryPathsLowerCase =
      this.#getAllKnownDirectoryPathsLowerCase();
    for (let index = 0; index < knownDirectoryPaths.length; index += 1) {
      const lowerPath = knownDirectoryPathsLowerCase[index];
      if (!lowerPath.includes(searchValue)) {
        continue;
      }

      const path = knownDirectoryPaths[index];
      if (matchingPathSet.has(path)) {
        continue;
      }

      this.#implicitSearchMatches.add(path);
      matchingPathSet.add(path);
      focusCandidate ??= path;
    }

    this.#searchMatchPathSet = matchingPathSet;
    this.#listedSearchMatches = matchingPaths;
    this.#searchMatchingPaths = null;
    const searchVisiblePathSet =
      this.#searchMode === 'hide-non-matches' && matchingPathSet.size > 0
        ? new Set(matchingPathSet)
        : null;
    this.#searchVisiblePathSet = searchVisiblePathSet;
    const expandedPaths = collectDirectories(matchingPathSet);
    if (searchVisiblePathSet != null) {
      for (const path of expandedPaths) searchVisiblePathSet.add(path);
    }
    if (this.#searchMode === 'expand-matches') {
      for (const path of this.#searchPreviousExpandedPaths)
        expandedPaths.add(path);
    }

    // For each directory the user collapsed during the search, remove it from
    // the expanded set. Keep the directory and its ancestors visible, so the
    // user can expand it again.
    for (const collapsedPath of this.#searchCollapsedOverrides) {
      expandedPaths.delete(collapsedPath);
      if (searchVisiblePathSet != null) {
        searchVisiblePathSet.add(collapsedPath);
        for (const ancestorPath of getAncestorDirectoryPaths(collapsedPath)) {
          searchVisiblePathSet.add(ancestorPath);
        }
      }
    }

    this.#searchExpansion = expandedPaths;
    this.#setExpandedPaths(expandedPaths);
    return focusCandidate ?? this.#focusedPath;
  }

  #emit(streamPage = false): void {
    for (const listener of this.#listeners) {
      listener(streamPage);
    }
  }

  #emitMutation(event: FileTreeMutationEvent): void {
    this.#mutationListeners.get(event.operation)?.forEach((listener) => {
      listener(event);
    });
    this.#mutationListeners.get('*')?.forEach((listener) => {
      listener(event);
    });
  }

  #expandDirectory(path: string): void {
    for (const ancestorPath of getAncestorDirectoryPaths(path)) {
      if (this.#store.isExpanded(ancestorPath)) {
        continue;
      }

      this.#store.expand(ancestorPath);
    }

    if (!this.#store.isExpanded(path)) {
      this.#store.expand(path);
    }
  }

  #moveFocus(offset: -1 | 1): void {
    const itemCount = this.#visibleCount;
    if (itemCount === 0) {
      return;
    }

    const currentIndex = this.#focusedIndex === -1 ? 0 : this.#focusedIndex;
    const nextIndex = Math.min(
      itemCount - 1,
      Math.max(0, currentIndex + offset)
    );
    if (nextIndex !== currentIndex || this.#focusedIndex === -1) {
      this.#setFocusedIndex(nextIndex);
    }
  }

  #rebuildVisibleProjection(
    focusedPathCandidate: string | null,
    full: boolean = true,
    additions: string[] | null = null
  ): void {
    const rawVisibleCount = this.#store.getVisibleCount();
    this.#storeVisibleCount = rawVisibleCount;
    const projection = this.#store.getVisibleTreeProjectionData(
      full ? undefined : Math.min(rawVisibleCount, INITIAL_PROJECTION_ROW_LIMIT)
    );
    this.#ancestorIndicesByIndex.clear();
    this.#ancestorPathsByIndex.clear();
    this.#hasFullProjection = projection.paths.length >= rawVisibleCount;
    this.#getParentIndexForVisibleRow = projection.getParentIndex;
    this.#projectionPaths = projection.paths;
    this.#projectionPosInSetByIndex = projection.posInSetByIndex;
    this.#projectionSetSizeByIndex = projection.setSizeByIndex;
    this.#syncSearchVisibilityState(additions);
    this.#focusedIndex =
      focusedPathCandidate == null
        ? this.#getCurrentVisiblePaths().length > 0
          ? 0
          : -1
        : this.#resolveFocusedIndex(focusedPathCandidate);
    this.#focusedPath =
      this.#focusedIndex < 0
        ? null
        : this.#resolveVisiblePathAtIndex(this.#focusedIndex);
  }

  #resolveVisiblePathAtIndex(index: number): string | null {
    const projectedPath = this.#getCurrentVisiblePaths()[index];
    if (projectedPath != null) {
      return projectedPath;
    }

    if (this.#searchVisiblePaths != null) {
      return null;
    }

    return this.#store.getVisibleRowContext(index)?.row.path ?? null;
  }

  #resolveSelectionPath(path: string): string | null {
    return this.#store.getPathInfo(path)?.path ?? null;
  }

  #focusPathWithoutEmit(path: string | null): void {
    if (path == null) {
      return;
    }

    const nextFocusedIndex = this.#resolveFocusedIndex(path);
    if (nextFocusedIndex >= 0) {
      this.#setFocusedIndex(nextFocusedIndex, false);
    }
  }

  #setFocusedIndex(index: number, emit: boolean = true): void {
    const nextPath = this.#resolveVisiblePathAtIndex(index);
    if (nextPath == null) {
      return;
    }

    if (this.#focusedIndex === index && this.#focusedPath === nextPath) {
      return;
    }

    this.#focusedIndex = index;
    this.#focusedPath = nextPath;
    if (emit) {
      this.#emit();
    }
  }

  #ensureFullProjection(): void {
    if (this.#hasFullProjection) {
      return;
    }

    this.#rebuildVisibleProjection(this.#focusedPath, true);
  }

  // Each collapsed-directory override is a directory path. Drop any override
  // when its directory no longer exists or is no longer a directory. A stale
  // entry must not affect a later search.
  #pruneStaleSearchCollapsedOverrides(): void {
    if (this.#searchCollapsedOverrides.size === 0) {
      return;
    }

    for (const collapsedPath of [...this.#searchCollapsedOverrides]) {
      if (
        this.resolveMountedDirectoryPathFromInput(collapsedPath) !==
        collapsedPath
      ) {
        this.#searchCollapsedOverrides.delete(collapsedPath);
      }
    }
  }

  // Keep both temporary search overrides and the expansion to restore
  // attached to surviving directories through renames and removals.
  #remapSearchDirectories(
    event: Extract<
      PathStoreEvent,
      { operation: 'add' | 'remove' | 'move' | 'batch' }
    >
  ): void {
    if (!this.#searchValue) return;

    const remap = (paths: Iterable<string>): Set<string> => {
      const next = new Set<string>();
      for (const path of paths) {
        const moved = remapPathThroughMutation(path, event);
        const info = moved == null ? null : this.#store.getPathInfo(moved);
        if (info?.kind === 'directory') next.add(info.path);
      }
      return next;
    };
    this.#searchCollapsedOverrides = remap(this.#searchCollapsedOverrides);
    this.#searchPreviousExpandedPaths = new Set(
      [...remap(this.#searchPreviousExpandedPaths)].sort()
    );
  }

  #applyMutationState(
    event: Extract<
      PathStoreEvent,
      { operation: 'add' | 'remove' | 'move' | 'batch' }
    >
  ): string | null {
    this.#remapSearchDirectories(event);
    if (this.#renamingPath != null) {
      for (const edit of event.operation === 'batch' ? event.events : [event]) {
        // A move with collision: 'replace' reports only the move, so the
        // destination's previous edit must end before following the source.
        const movedOver =
          edit.operation === 'move' && edit.to === this.#renamingPath;
        const path = remapPathThroughMutation(this.#renamingPath, edit);
        if (movedOver || path == null) {
          this.#clearRenaming();
          break;
        }
        this.#renamingPath = path;
      }
    }
    const nextFocusedPath = remapPathThroughMutation(
      this.#focusedPath,
      event,
      true
    );
    const nextSelectedPaths = [...this.#selectedPaths]
      .map((selectedPath) => remapPathThroughMutation(selectedPath, event))
      .filter((resolvedPath): resolvedPath is string => resolvedPath != null)
      .map(
        (resolvedPath) => this.#store.getPathInfo(resolvedPath)?.path ?? null
      )
      .filter((resolvedPath): resolvedPath is string => resolvedPath != null);
    const nextSelectionAnchorPath = remapPathThroughMutation(
      this.#selectionAnchorPath,
      event
    );
    const canonicalAnchorPath =
      nextSelectionAnchorPath == null
        ? null
        : (this.#store.getPathInfo(nextSelectionAnchorPath)?.path ?? null);
    const uniqueNextSelectedPaths = [...new Set(nextSelectedPaths)];
    const selectionChanged = !arePathSetsEqual(
      this.#selectedPaths,
      uniqueNextSelectedPaths
    );
    if (selectionChanged) {
      this.#selectedPaths = new Set(uniqueNextSelectedPaths);
      this.#selectionVersion += 1;
    }

    this.#selectionAnchorPath = canonicalAnchorPath;
    return nextFocusedPath;
  }

  #subscribe(): () => void {
    return this.#store.on('*', (storeEvent) => {
      if (this.#suppressStoreNotifications) {
        return;
      }
      // Consume the origin before callbacks can make local edits of their own.
      const streamPage = this.#publishingStreamPage;
      this.#publishingStreamPage = false;
      const event = unwrapLoadBatch(storeEvent);
      // Only deletes and moves can invalidate tracked paths or be undone
      // by a late stream page. Adds leave even a large selection intact.
      const remapPaths =
        event.operation === 'remove' ||
        event.operation === 'move' ||
        (event.operation === 'batch' &&
          event.events.some(
            (edit) => edit.operation === 'remove' || edit.operation === 'move'
          ));
      if (
        remapPaths ||
        (this.#stagingCompact &&
          event.operation !== 'expand' &&
          event.operation !== 'collapse')
      )
        this.#pathStream?.cancel();
      this.#expandLoader?.changed(storeEvent);
      if (isLoadTransition(event)) {
        this.#childLoads.invalidate(this.#store, event);
        this.#emit();
        return;
      }
      if (event.canonicalChanged) {
        this.#itemHandles.clear();
        this.#invalidateKnownPathCaches();
      }
      if (this.#dragSession != null && isPathMutationEvent(event)) {
        this.#dragSession = null;
      }
      const focusPathCandidate = remapPaths
        ? this.#applyMutationState(event)
        : this.#focusedPath;
      const additions = this.#extendSearch(event);
      this.#rebuildVisibleProjection(
        this.#refreshSearchAfterMutation(focusPathCandidate, additions != null),
        this.#searchVisiblePathSet != null && additions == null,
        additions
      );
      this.#childLoads.invalidate(this.#store, event);
      this.#emit(streamPage);
      if (
        !this.#searchValue &&
        (event.operation === 'expand' || event.operation === 'collapse')
      ) {
        const expanded = event.operation === 'expand';
        if (this.#expandLoader?.toggle(event.path, expanded) !== false) {
          this.#onExpandedChange?.(event.path, expanded);
        }
      }
      const mutationEvent = toTreesMutationEvent(event);
      if (mutationEvent != null) {
        this.#emitMutation(mutationEvent);
      }
    });
  }

  #toggleDirectory(path: string): void {
    if (this.#store.isExpanded(path)) {
      this.#collapseDirectory(path);
      return;
    }

    this.#expandDirectory(path);
  }
}

// A previously visited directory already contributed all its ancestors.
// Stop there to avoid repeatedly splitting deep sibling paths.
function collectDirectories(paths: Iterable<string>): Set<string> {
  const directories = new Set<string>();
  for (const path of paths) {
    let end = path.length;
    while (end > 0) {
      const slash = path.lastIndexOf('/', end - 1);
      if (slash < 0) break;
      const directory = path.slice(0, slash + 1);
      if (directories.has(directory)) break;
      directories.add(directory);
      end = slash;
    }
  }

  return directories;
}
