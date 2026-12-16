import type { FileTreeEngine } from '../engine';
import type { FileTreeIcons, RemappedIcon } from '../iconConfig';
import type { FileTreePreparedInput } from '../preparedInput';
import type {
  ContextMenuAnchorRect,
  GitStatus,
  GitStatusEntry,
} from '../publicTypes';
import type { FileTreeDensity } from './density';

/**
 * Public tree identity is path-first so render and model callers never depend
 * on the underlying path-store numeric IDs.
 */
export type FileTreePublicId = string;

// Mirror the bundled stores' input and mutation types here so published
// declarations can be used without either private package.
export interface FileTreeSortEntry {
  basename: string;
  depth: number;
  isDirectory: boolean;
  path: FileTreePublicId;
  segments: readonly string[];
}

export type FileTreeSortComparator = (
  left: FileTreeSortEntry,
  right: FileTreeSortEntry
) => number;

export type FileTreeInitialExpansion = 'closed' | 'open' | number;

export interface FileTreeRemoveOptions {
  recursive?: boolean;
}

export type FileTreeCollisionStrategy = 'error' | 'replace' | 'skip';

export interface FileTreeMoveOptions {
  collision?: FileTreeCollisionStrategy;
}

export type FileTreeBatchOperation =
  | { path: FileTreePublicId; type: 'add' }
  | ({ path: FileTreePublicId; type: 'remove' } & FileTreeRemoveOptions)
  | ({
      from: FileTreePublicId;
      to: FileTreePublicId;
      type: 'move';
    } & FileTreeMoveOptions);

export interface FileTreeGitStatusPatch {
  remove?: readonly FileTreePublicId[];
  set?: readonly GitStatusEntry[];
}

interface FileTreeStoreOptions {
  /**
   * Pass `wasmEngine` from `@pierre/trees/wasm` to prefer WebAssembly
   * for nonempty presorted prepared input with default sorting.
   * JavaScript is the default and fallback on each reset.
   */
  engine?: FileTreeEngine;
  flattenEmptyDirectories?: boolean;
  initialExpansion?: FileTreeInitialExpansion;
  initialExpandedPaths?: readonly FileTreePublicId[];
  presorted?: boolean;
  /** Pin top-level names in this order, before other roots. */
  rootOrder?: readonly string[];
  sort?: 'default' | FileTreeSortComparator;
}

type FileTreeInputOptions =
  | {
      paths: readonly FileTreePublicId[];
      preparedInput?: FileTreePreparedInput;
    }
  | {
      paths?: readonly FileTreePublicId[];
      preparedInput: FileTreePreparedInput;
    };

type FileTreeControllerBehaviorOptions = FileTreeStoreOptions & {
  dragAndDrop?: boolean | FileTreeDragAndDropConfig;
  fileTreeSearchMode?: FileTreeSearchMode;
  initialSearchQuery?: string | null;
  initialSelectedPaths?: readonly FileTreePublicId[];
  /** Empty, known directories whose contents have not arrived yet. */
  unloadedDirectories?: readonly FileTreePublicId[];
  /** Reports individual expansion changes outside a non-empty search query. */
  onExpandedChange?: FileTreeExpandedChangeListener;
  onSearchChange?: FileTreeSearchChangeListener;
  renaming?: boolean | FileTreeRenamingConfig;
};

export type FileTreeControllerOptions = FileTreeControllerBehaviorOptions &
  FileTreeInputOptions;

export interface FileTreeVisibleSegment {
  isTerminal: boolean;
  name: string;
  path: FileTreePublicId;
}

export type FileTreeDirectoryLoadState =
  | 'unloaded'
  | 'loading'
  | 'loaded'
  | 'error';

export interface FileTreeChildPage {
  /** Canonical paths of direct children. Directory names end in a slash. */
  paths: readonly FileTreePublicId[];
  /** New directories in this page whose own children are unknown. */
  unloadedDirectories?: readonly FileTreePublicId[];
}

export interface FileTreeChildPageResult extends FileTreeChildPage {
  /** Omit on the final page. The next request receives this opaque cursor. */
  nextCursor?: string;
}

export type FileTreeChildLoader = (
  directory: FileTreePublicId,
  request: { cursor?: string; signal: AbortSignal }
) => Promise<FileTreeChildPageResult>;

/** Experimental snapshot of a canonical, default-order Wasm tree. */
export interface FileTreeCompactOptions {
  version: 1;
  /** Trusted dedicated builder from this same release. The ordinary source
   * is the fallback on pages without cross-origin isolation. */
  worker?: { create(): Worker; input: unknown };
  /** Files and explicit empty directories, including the preview. */
  pathCount: number;
  /** All files and directories, excluding the root. */
  nodeCount: number;
  estimatedVisibleRowCount?: number;
}

/** Uncompressed preorder bytes, at most 256 KiB per chunk. */
export type FileTreeCompactSource = (request: {
  signal: AbortSignal;
}) => AsyncIterable<Uint8Array>;

export interface FileTreePathStreamOptions {
  /**
   * Reserve space during this run for the final visible row count, including
   * the prefix and visible folders. Must be a nonnegative safe integer.
   * The model and keyboard navigation still see only committed rows.
   */
  estimatedVisibleRowCount?: number;
  /** Resume strictly after this existing path, such as the last path of a preview. */
  after?: string;
}

/**
 * Yield new canonical paths in default tree order, also across chunks.
 * Each chunk may contain up to 4,096 paths and 262,144 UTF-16 code units.
 */
export type FileTreePathSource = (
  request: Pick<FileTreePathStreamOptions, 'after'> & {
    signal: AbortSignal;
  }
) => AsyncIterable<readonly string[]>;

export type FileTreePathStreamResult = {
  committed: number;
  /** Last committed path, or the supplied `after` if nothing was committed. */
  lastPath: string | undefined;
} & (
  | { status: 'complete' | 'cancelled' }
  | { status: 'error'; error: unknown }
);

export interface FileTreePathStream {
  /** Resolves on completion, cancellation or failure. Earlier commits remain. */
  done: Promise<FileTreePathStreamResult>;
  cancel(): void;
}

export interface FileTreeLoadConnection {
  retry(path: FileTreePublicId): void;
  dispose(): void;
}

export interface FileTreeChildLoad {
  readonly signal: AbortSignal;
  append(page: FileTreeChildPage): boolean;
  complete(): boolean;
  fail(message?: string): boolean;
}

export interface FileTreeVisibleRow {
  /** Absent on files and fully loaded directories. */
  loadState?: FileTreeDirectoryLoadState;
  ancestorPaths: readonly FileTreePublicId[];
  depth: number;
  flattenedSegments?: readonly FileTreeVisibleSegment[];
  hasChildren: boolean;
  index: number;
  isFocused: boolean;
  isSelected: boolean;
  isExpanded: boolean;
  isFlattened: boolean;
  kind: 'directory' | 'file';
  level: number;
  name: string;
  path: FileTreePublicId;
  posInSet: number;
  setSize: number;
}

export interface FileTreeItemHandleBase {
  deselect(): void;
  focus(): void;
  getPath(): FileTreePublicId;
  isFocused(): boolean;
  isDirectory(): boolean;
  isSelected(): boolean;
  select(): void;
  toggleSelect(): void;
}

export interface FileTreeDirectoryHandle extends FileTreeItemHandleBase {
  collapse(): void;
  expand(): void;
  isDirectory(): true;
  isExpanded(): boolean;
  toggle(): void;
}

export interface FileTreeFileHandle extends FileTreeItemHandleBase {
  isDirectory(): false;
}

export type FileTreeItemHandle = FileTreeDirectoryHandle | FileTreeFileHandle;

/** String-valued data attributes on a row. Trees owns the reserved names. */
export interface FileTreeRowAttributes {
  [name: `data-${string}`]: string | undefined;
  [name: `data-${'file-tree' | 'icon' | 'item' | 'truncate'}-${string}`]: undefined;
  'data-type'?: never;
  'data-flattened-truncation'?: never;
}

export interface FileTreeRenderOptions {
  /** Called for rendered rows, including sticky copies. Use lowercase data-* names. */
  getRowAttributes?: (
    row: FileTreeVisibleRow
  ) => FileTreeRowAttributes | null | undefined;
  // Hint how many rows should fit in the first render before the browser can
  // measure the real scroll viewport. Fractional values are allowed when the
  // desired first-render budget is not an exact multiple of itemHeight.
  initialVisibleRowCount?: number;
  itemHeight?: number;
  overscan?: number;
  stickyFolders?: boolean;
  /** Side of a name to preserve first. Defaults to 'end' (the extension, when present). */
  nameTruncationPriority?: 'start' | 'end';
  /** Shorten each folder equally (default), shorten parents first, or clip the whole path at the end. */
  flattenedSegmentsTruncation?: 'per-segment' | 'keep-last' | 'end';
}

export type FileTreeScrollOffset = 'top' | 'center' | 'nearest';

export interface FileTreeScrollToPathOptions {
  focus?: boolean;
  offset?: FileTreeScrollOffset;
}

export type FileTreeSearchMode =
  | 'expand-matches'
  | 'collapse-non-matches'
  | 'hide-non-matches';

/** On blur, 'close' ends search, 'retain' protects the initial query until
 * interaction, and 'keep' leaves the filter active even after typing.
 */
export type FileTreeSearchBlurBehavior = 'close' | 'retain' | 'keep';

export type FileTreeExpandedChangeListener = (
  path: FileTreePublicId,
  expanded: boolean
) => void;

export type FileTreeSearchChangeListener = (value: string | null) => void;

export interface FileTreeSearchSessionHandle {
  closeSearch(): void;
  focusNextSearchMatch(): void;
  focusPreviousSearchMatch(): void;
  getSearchMatchingPaths(): readonly FileTreePublicId[];
  getSearchValue(): string;
  isSearchOpen(): boolean;
  openSearch(initialValue?: string): void;
  setSearch(value: string | null): void;
}

export interface FileTreeDropTarget {
  directoryPath: FileTreePublicId | null;
  flattenedSegmentPath: FileTreePublicId | null;
  hoveredPath: FileTreePublicId | null;
  kind: 'directory' | 'root';
}

export interface FileTreeDropContext {
  draggedPaths: readonly FileTreePublicId[];
  target: FileTreeDropTarget;
}

export interface FileTreeDropResult extends FileTreeDropContext {
  operation: 'batch' | 'move';
}

export interface FileTreeDragAndDropConfig {
  canDrag?: (paths: readonly FileTreePublicId[]) => boolean;
  canDrop?: (event: FileTreeDropContext) => boolean;
  onDropComplete?: (event: FileTreeDropResult) => void;
  onDropError?: (error: string, event: FileTreeDropContext) => void;
  openOnDropDelay?: number;
}

export interface FileTreeRenamingItem {
  isFolder: boolean;
  path: FileTreePublicId;
}

/** Rename callbacks omit the trailing slash on directory paths. */
export interface FileTreeRenameEvent {
  destinationPath: FileTreePublicId;
  isFolder: boolean;
  sourcePath: FileTreePublicId;
}

export interface FileTreeRenamingConfig {
  canRename?: (item: FileTreeRenamingItem) => boolean;
  onError?: (error: string) => void;
  onRename?: (event: FileTreeRenameEvent) => void;
}

/**
 * User-visible text rendered by the tree. Supply translations through the
 * `labels` option or `setLabels()`.
 */
export interface FileTreeLabels {
  /** Placeholder of the built-in search input. */
  searchPlaceholder: string;
  /** Defaults to the supplied searchPlaceholder or "Search files". */
  searchAriaLabel?: string;
  /** Accessible name of the row action button that opens the context menu. */
  contextMenuTrigger: string;
  /** Accessible name of the inline rename input, given the row's name. */
  renameItem: (itemName: string) => string;
  /** Tooltip of the git status badge on a row, per status. */
  gitStatusTitles: Readonly<Record<GitStatus, string>>;
  /** Tooltip of the dot on a directory that contains git status changes. */
  containsGitStatusTitle: string;
  /** Status text while a directory is loading. */
  folderLoading?: string;
  /** Status text when a directory load fails. */
  folderLoadError?: string;
}

/**
 * Labels as accepted by the `labels` option and `setLabels()`. Any label left
 * out, including an individual git status title, falls back to its English
 * default from `DEFAULT_FILE_TREE_LABELS`.
 */
export type FileTreeLabelsOption = Partial<
  Omit<FileTreeLabels, 'gitStatusTitles'>
> & {
  gitStatusTitles?: Partial<Record<GitStatus, string>>;
};

type FileTreeOptionSurface = FileTreeRenderOptions & {
  composition?: FileTreeCompositionOptions;
  density?: FileTreeDensity;
  gitStatus?: readonly GitStatusEntry[];
  id?: string;
  icons?: FileTreeIcons;
  labels?: FileTreeLabelsOption;
  onSelectionChange?: FileTreeSelectionChangeListener;
  renderRowDecoration?: FileTreeRowDecorationRenderer;
  search?: boolean;
  // When `true`, renders the search input with a synthetic focus ring so the
  // input looks focused even though no browser focus is attached. The ring is
  // dismissed automatically on the first real interaction with the input
  // (focus, pointer down, or input). Intended for demos and marketing pages
  // that pre-populate an `initialSearchQuery` and want the visual to match a
  // focused state without stealing real focus from siblings.
  searchFakeFocus?: boolean;
  searchBlurBehavior?: FileTreeSearchBlurBehavior;
  unsafeCSS?: string;
};

export type FileTreeOptions = FileTreeControllerOptions & FileTreeOptionSurface;

export interface FileTreeRenderProps {
  /** Mount the model-focused row even outside the first virtual window.
   * Allows focus restoration after replacing an interactive preview. */
  parkFocusedRow?: boolean;
  /** Native scroll offset to restore when replacing an interactive preview. */
  initialScrollTop?: number;
  /** Keep the viewport in place when clicking a partially clipped row. */
  preserveScrollOnPointerFocus?: boolean;
  containerWrapper?: HTMLElement;
  fileTreeContainer?: HTMLElement;
}

export interface FileTreeHydrationProps {
  fileTreeContainer: HTMLElement;
}

export interface FileTreeSsrPayload {
  domOuterStart: string;
  id: string;
  outerEnd: string;
  outerStart: string;
  shadowHtml: string;
}

export interface FileTreeMutationEventInvalidation {
  canonicalChanged: boolean;
  projectionChanged: boolean;
  visibleCountDelta: number | null;
}

export interface FileTreeAddEvent extends FileTreeMutationEventInvalidation {
  operation: 'add';
  path: FileTreePublicId;
}

export interface FileTreeRemoveEvent extends FileTreeMutationEventInvalidation {
  operation: 'remove';
  path: FileTreePublicId;
  recursive: boolean;
}

export interface FileTreeMoveEvent extends FileTreeMutationEventInvalidation {
  from: FileTreePublicId;
  operation: 'move';
  to: FileTreePublicId;
}

export interface FileTreeResetEvent extends FileTreeMutationEventInvalidation {
  operation: 'reset';
  pathCountAfter: number;
  pathCountBefore: number;
  usedPreparedInput: boolean;
}

export type FileTreeMutationSemanticEvent =
  | FileTreeAddEvent
  | FileTreeRemoveEvent
  | FileTreeMoveEvent
  | FileTreeResetEvent;

export interface FileTreeBatchEvent extends FileTreeMutationEventInvalidation {
  events: readonly FileTreeMutationSemanticEvent[];
  operation: 'batch';
}

export type FileTreeMutationEvent =
  | FileTreeMutationSemanticEvent
  | FileTreeBatchEvent;

export type FileTreeMutationEventType = FileTreeMutationEvent['operation'];

export type FileTreeMutationEventForType<
  TType extends FileTreeMutationEventType | '*',
> = TType extends '*'
  ? FileTreeMutationEvent
  : Extract<FileTreeMutationEvent, { operation: TType }>;

interface FileTreeResetBehaviorOptions {
  unloadedDirectories?: readonly FileTreePublicId[];
  // When provided, replaces the baseline expansion set stored at construction
  // time. Useful when the caller is swapping in a dramatically different path
  // list (e.g. upgrading from an SSR preview to a full dataset) and wants the
  // fresh store to start with expansion state that reflects the new paths.
  initialExpandedPaths?: readonly FileTreePublicId[];
}

export type FileTreeResetOptions = FileTreeResetBehaviorOptions & {
  // When omitted, the raw `paths` argument describes the tree. When provided,
  // it must describe the same path list passed to resetPaths(paths, ...).
  preparedInput?: FileTreePreparedInput;
};

// Options shape for the preparedInput-only `resetPaths` overload. `paths` may be
// omitted entirely because `preparedInput` already carries the canonical path
// list, so the runtime skips the parse + sort that raw `paths` would require.
export type FileTreeResetPreparedOptions = FileTreeResetBehaviorOptions & {
  preparedInput: FileTreePreparedInput;
};

export interface FileTreeMutationHandle {
  add(path: FileTreePublicId): void;
  batch(operations: readonly FileTreeBatchOperation[]): void;
  move(
    fromPath: FileTreePublicId,
    toPath: FileTreePublicId,
    options?: FileTreeMoveOptions
  ): void;
  onMutation<TType extends FileTreeMutationEventType | '*'>(
    type: TType,
    handler: (event: FileTreeMutationEventForType<TType>) => void
  ): () => void;
  remove(path: FileTreePublicId, options?: FileTreeRemoveOptions): void;
  // At least one of `paths` or `preparedInput` is required. Pass raw `paths`
  // (optionally with a matching `preparedInput`), or pass `preparedInput`
  // alone to skip the parse + sort that raw `paths` would otherwise require.
  resetPaths(
    paths: readonly FileTreePublicId[],
    options?: FileTreeResetOptions
  ): void;
  resetPaths(options: FileTreeResetPreparedOptions): void;
}

export type FileTreeListener = () => void;

export type FileTreeSelectionChangeListener = (
  selectedPaths: readonly FileTreePublicId[]
) => void;

export interface FileTreeContextMenuItem {
  kind: 'directory' | 'file';
  name: string;
  path: FileTreePublicId;
}

export interface FileTreeContextMenuOpenContext {
  anchorElement: HTMLElement;
  anchorRect: ContextMenuAnchorRect;
  /**
   * Closes the current context menu. Pass `{ restoreFocus: false }` when the
   * caller is about to transfer focus into another owned surface, such as the
   * inline rename input, so the menu close path does not steal focus back to
   * the row first.
   */
  close: (options?: { restoreFocus?: boolean }) => void;
  restoreFocus: () => void;
}

export interface FileTreeHeaderCompositionOptions {
  html?: string;
  render?: () => HTMLElement | null;
}

export type FileTreeContextMenuTriggerMode = 'both' | 'button' | 'right-click';
export type FileTreeContextMenuButtonVisibility = 'always' | 'when-needed';

export interface FileTreeContextMenuCompositionOptions {
  /** Defaults to true when render, onOpen or onClose is supplied. */
  enabled?: boolean;
  triggerMode?: FileTreeContextMenuTriggerMode;
  buttonVisibility?: FileTreeContextMenuButtonVisibility;
  onOpen?: (
    item: FileTreeContextMenuItem,
    context: FileTreeContextMenuOpenContext
  ) => void;
  onClose?: () => void;
  /**
   * If the interactive menu surface renders through a portal instead of inside
   * the returned element, mark that portaled root with
   * `data-file-tree-context-menu-root="true"` so internal clicks are not
   * treated as outside clicks.
   */
  render?: (
    item: FileTreeContextMenuItem,
    context: FileTreeContextMenuOpenContext
  ) => HTMLElement | null;
}

export interface FileTreeCompositionOptions {
  contextMenu?: FileTreeContextMenuCompositionOptions;
  header?: FileTreeHeaderCompositionOptions;
}

// A run of decoration text with an optional CSS color. Used to render a single
// decoration with multiple independently colored pieces (e.g. green additions
// and red deletions in one cell).
export interface FileTreeRowDecorationTextPart {
  text: string;
  color?: string;
}

export interface FileTreeRowDecorationText {
  text: string;
  title?: string;
  /** Decorative symbol displayed before the text or colored parts. */
  leadingIcon?: RemappedIcon;
  // When provided, the decoration renders these colored parts instead of the
  // plain `text`. `text` is still used as the accessible/fallback string.
  parts?: readonly FileTreeRowDecorationTextPart[];
}

export interface FileTreeRowDecorationIcon {
  icon: RemappedIcon;
  title?: string;
}

export type FileTreeRowDecoration =
  | FileTreeRowDecorationText
  | FileTreeRowDecorationIcon;

export interface FileTreeRowDecorationContext {
  item: FileTreeContextMenuItem;
  row: FileTreeVisibleRow;
}

export type FileTreeRowDecorationRenderer = (
  context: FileTreeRowDecorationContext
) => FileTreeRowDecoration | null;
