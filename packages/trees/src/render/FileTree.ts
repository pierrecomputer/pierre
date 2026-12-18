import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';

import {
  getBuiltInSpriteSheet,
  isColoredBuiltInIconSet,
} from '../builtInIcons';
import {
  ensureFileTreeStyles,
  FileTreeContainerLoaded,
  prepareFileTreeShadowRoot,
} from '../components/web-components';
import {
  FILE_TREE_GUIDE_STYLE_ATTRIBUTE,
  FILE_TREE_STYLE_ATTRIBUTE,
  FILE_TREE_TAG_NAME,
  FILE_TREE_UNSAFE_CSS_ATTRIBUTE,
  HEADER_SLOT_NAME,
} from '../constants';
import { normalizeFileTreeIcons } from '../iconConfig';
import {
  type FileTreeDensityPreset,
  resolveFileTreeDensity,
} from '../model/density';
import { FileTreeController } from '../model/FileTreeController';
import {
  applyFileTreeGitStatusPatch,
  type FileTreeGitStatusState,
  resolveFileTreeGitStatusState,
} from '../model/gitStatus';
import type { FileTreeViewProps } from '../model/internalTypes';
import type {
  FileTreeBatchOperation,
  FileTreeChildLoad,
  FileTreeChildLoader,
  FileTreeChildPage,
  FileTreeCompactOptions,
  FileTreeCompactSource,
  FileTreeCompositionOptions,
  FileTreeDirectoryLoadState,
  FileTreeGitStatusPatch,
  FileTreeHydrationProps,
  FileTreeItemHandle,
  FileTreeLabels,
  FileTreeListener,
  FileTreeLoadConnection,
  FileTreeMoveOptions,
  FileTreeMutationEventForType,
  FileTreeMutationEventType,
  FileTreeMutationHandle,
  FileTreeOptions,
  FileTreePathSource,
  FileTreePathStream,
  FileTreePathStreamOptions,
  FileTreePublicId,
  FileTreeRemoveOptions,
  FileTreeRenderOptions,
  FileTreeRenderProps,
  FileTreeResetOptions,
  FileTreeResetPreparedOptions,
  FileTreeRowDecorationRenderer,
  FileTreeScrollToPathOptions,
  FileTreeSearchSessionHandle,
  FileTreeSelectionChangeListener,
  FileTreeSsrPayload,
  FileTreeVisibleRow,
} from '../model/publicTypes';
import {
  FILE_TREE_DEFAULT_ITEM_HEIGHT,
  FILE_TREE_DEFAULT_VIEWPORT_HEIGHT,
} from '../model/virtualization';
import fileTreeStyles from '../style.css?inline';
import {
  escapeStyleTextForHtml,
  wrapCoreCSS,
  wrapUnsafeCSS,
} from '../utils/cssWrappers';
import { resolveFileTreeLabels } from '../utils/fileTreeLabels';
import { removeShadowStyle, setShadowStyle } from '../utils/shadowStyle';
import { FileTreeView } from './FileTreeView';
import {
  hydrateFileTreeRoot,
  renderFileTreeRoot,
  unmountFileTreeRoot,
} from './runtime';
import { FileTreeManagedSlotHost } from './slotHost';

let serverInstanceId = 0;
let clientInstanceId = 0;

function createClientId(explicitId?: string): string {
  if (explicitId != null && explicitId.length > 0) {
    return explicitId;
  }

  clientInstanceId += 1;
  return `pst_ft_${clientInstanceId}`;
}

function createServerId(explicitId?: string): string {
  if (explicitId != null && explicitId.length > 0) {
    return explicitId;
  }

  serverInstanceId += 1;
  return `pst_srv_${serverInstanceId}`;
}

// Translates the public row-budget hint into the pixel height shared by SSR and
// the first client render before the DOM can report a measured scroll viewport.
function resolveInitialViewportHeight({
  initialVisibleRowCount,
  itemHeight,
}: Pick<FileTreeOptions, 'initialVisibleRowCount' | 'itemHeight'>): number {
  return initialVisibleRowCount == null
    ? FILE_TREE_DEFAULT_VIEWPORT_HEIGHT
    : Math.max(0, initialVisibleRowCount) *
        (itemHeight ?? FILE_TREE_DEFAULT_ITEM_HEIGHT);
}

function parseSpriteSheet(spriteSheet: string): SVGElement | undefined {
  if (typeof document === 'undefined') {
    return undefined;
  }

  const wrapper = document.createElement('div');
  wrapper.innerHTML = spriteSheet;
  const svg = wrapper.querySelector('svg');
  return svg instanceof SVGElement ? svg : undefined;
}

function getHeaderSlotHtml(
  composition: FileTreeCompositionOptions | undefined
): string {
  const headerHtml = composition?.header?.html?.trim();
  if (headerHtml == null || headerHtml.length === 0) {
    return '';
  }

  return `<div slot="${HEADER_SLOT_NAME}" data-file-tree-managed-slot="${HEADER_SLOT_NAME}">${headerHtml}</div>`;
}

// Builds the host element opening markup. The optional `hostStyle` string is
// emitted as an inline `style="..."` so vanilla SSR consumers (who serialize
// the payload directly) get the resolved density variables on first paint
// without needing the React wrapper to paint them.
function getFileTreeOuterStart(
  id: string,
  mode: 'declarative' | 'dom',
  hostStyle: string
): string {
  const templateAttr =
    mode === 'declarative'
      ? 'shadowrootmode="open"'
      : 'data-file-tree-shadowrootmode="open"';
  const styleAttr = hostStyle.length === 0 ? '' : ` style="${hostStyle}"`;
  return `<file-tree-container id="${id}" data-file-tree-virtualized="true"${styleAttr}><template ${templateAttr}>`;
}

function getFileTreeOuterEnd(headerSlotHtml: string): string {
  return `</template>${headerSlotHtml}</file-tree-container>`;
}

// Reassembles the serializable SSR payload into the full host markup. Use
// `mode: 'dom'` when the string will be inserted via DOM APIs such as
// `innerHTML` or `dangerouslySetInnerHTML`; otherwise the default declarative
// form preserves native declarative shadow DOM parsing.
export function serializeFileTreeSsrPayload(
  payload: FileTreeSsrPayload,
  mode: 'declarative' | 'dom' = 'declarative'
): string {
  return `${mode === 'declarative' ? payload.outerStart : payload.domOuterStart}${payload.shadowHtml}${payload.outerEnd}`;
}

function isBuiltInSpriteSheet(spriteSheet: SVGElement): boolean {
  return (
    spriteSheet.querySelector('#file-tree-icon-chevron') instanceof
      SVGElement &&
    spriteSheet.querySelector('#file-tree-icon-file') instanceof SVGElement &&
    spriteSheet.querySelector('#file-tree-icon-dot') instanceof SVGElement &&
    spriteSheet.querySelector('#file-tree-icon-lock') instanceof SVGElement
  );
}

function getTopLevelSpriteSheets(shadowRoot: ShadowRoot): SVGElement[] {
  return Array.from(shadowRoot.children).filter(
    (element): element is SVGElement => element instanceof SVGElement
  );
}

export class FileTree
  implements FileTreeMutationHandle, FileTreeSearchSessionHandle
{
  static LoadedCustomComponent: boolean = FileTreeContainerLoaded;

  #composition: FileTreeCompositionOptions | undefined;
  readonly #controller: FileTreeController;
  #id: string;
  readonly #onSelectionChange: FileTreeSelectionChangeListener | undefined;
  readonly #renderRowDecoration: FileTreeRowDecorationRenderer | undefined;
  readonly #renamingEnabled: boolean;
  readonly #searchBlurBehavior: FileTreeOptions['searchBlurBehavior'];
  readonly #searchEnabled: boolean;
  readonly #searchFakeFocus: boolean;
  readonly #slotHost = new FileTreeManagedSlotHost();
  readonly #density: FileTreeDensityPreset;
  readonly #viewOptions: FileTreeRenderOptions;
  #fileTreeContainer: HTMLElement | undefined;
  #gitStatusState: FileTreeGitStatusState | null;
  #icons: FileTreeOptions['icons'];
  #labels: FileTreeLabels;
  readonly #unsafeCSS: string | undefined;
  // Where unsafeCSS was last written, and what was written.
  #unsafeCSSRoot: ShadowRoot | undefined;
  #appliedUnsafeCSS: string | undefined;
  #selectionVersion: number;
  #selectionSubscription: (() => void) | null = null;
  #wrapper: HTMLDivElement | undefined;
  // Per-instance ownership flags for the density CSS variables on the host.
  // Flip true only when `#applyDensityHostStyle` actually wrote the var
  // (i.e. nothing inline was already there); `#unmount()` uses these to strip
  // exactly what we wrote so that hosts reused for a new instance start from
  // a clean slate while SSR-supplied or caller-set values are left alone.
  #wroteHostItemHeight = false;
  #wroteHostDensityFactor = false;

  public constructor(options: FileTreeOptions) {
    const {
      composition,
      density,
      fileTreeSearchMode,
      getRowAttributes,
      gitStatus,
      id,
      initialSearchQuery,
      icons,
      itemHeight,
      labels,
      onSearchChange,
      onSelectionChange,
      overscan,
      renderRowDecoration,
      renaming,
      search,
      searchBlurBehavior,
      searchFakeFocus,
      stickyFolders,
      flattenedSegmentsTruncation,
      nameTruncationPriority,
      unsafeCSS,
      initialVisibleRowCount,
      ...controllerOptions
    } = options;
    this.#composition = composition;
    this.#id = createClientId(id);
    this.#gitStatusState = resolveFileTreeGitStatusState(gitStatus);
    this.#icons = icons;
    this.#labels = resolveFileTreeLabels(labels);
    this.#unsafeCSS = unsafeCSS;
    this.#onSelectionChange = onSelectionChange;
    this.#renderRowDecoration = renderRowDecoration;
    this.#renamingEnabled = renaming != null && renaming !== false;
    this.#searchBlurBehavior = searchBlurBehavior;
    this.#searchEnabled = search === true;
    this.#searchFakeFocus = searchFakeFocus === true;
    this.#density = resolveFileTreeDensity(density, itemHeight);
    this.#viewOptions = {
      getRowAttributes,
      itemHeight: this.#density.itemHeight,
      overscan,
      stickyFolders,
      flattenedSegmentsTruncation,
      nameTruncationPriority,
      initialVisibleRowCount,
    };
    this.#controller = new FileTreeController({
      ...controllerOptions,
      fileTreeSearchMode,
      initialSearchQuery,
      onSearchChange,
      renaming,
    });
    this.#selectionVersion = this.#controller.getSelectionVersion();
    this.#selectionSubscription =
      this.#onSelectionChange == null
        ? null
        : this.subscribe(() => {
            this.#emitSelectionChange();
          });
  }

  public unmount(): void {
    if (this.#wrapper != null) {
      unmountFileTreeRoot(this.#wrapper);
      delete this.#wrapper.dataset.fileTreeVirtualizedWrapper;
      this.#wrapper = undefined;
    }

    this.#slotHost.clearAll();
    this.#slotHost.setHost(null);
    if (this.#fileTreeContainer != null) {
      delete this.#fileTreeContainer.dataset.fileTreeVirtualized;
      delete this.#fileTreeContainer.dataset.fileTreeEngine;
      this.#removeOwnedDensityHostStyle(this.#fileTreeContainer);
      this.#fileTreeContainer = undefined;
    }
  }

  public cleanUp(): void {
    this.unmount();
    this.#selectionSubscription?.();
    this.#selectionSubscription = null;
    this.#controller.destroy();
  }

  public getFileTreeContainer(): HTMLElement | undefined {
    return this.#fileTreeContainer;
  }

  public getItem(path: string): FileTreeItemHandle | null {
    return this.#controller.getItem(path);
  }

  public getFocusedItem(): FileTreeItemHandle | null {
    return this.#controller.getFocusedItem();
  }

  public getFocusedPath(): string | null {
    return this.#controller.getFocusedPath();
  }

  public getFocusedIndex(): number {
    return this.#controller.getFocusedIndex();
  }

  public getVisibleCount(): number {
    return this.#controller.getVisibleCount();
  }

  public getVisibleRows(
    start: number,
    end: number
  ): readonly FileTreeVisibleRow[] {
    return this.#controller.getVisibleRows(start, end);
  }

  /** Experimental Wasm-only lookup in canonical order, including hidden files. */
  public findFirstFile(
    query: string,
    signal: AbortSignal
  ): Promise<string | null> {
    return this.#controller.findFirstFile(query, signal);
  }

  #reservedStream?: { run: FileTreePathStream; rows: number };

  // Reserve only viewport space. Item, selection and keyboard APIs continue
  // to operate on committed paths. A cancelled run may settle after a restart.
  #refreshStreamView(): void {
    const mounted = this.#getMountedTreeElements();
    if (mounted != null)
      renderFileTreeRoot(mounted.wrapper, this.#getViewProps());
  }

  /** Stream ordered paths into the current model while keeping committed rows readable. */
  public streamPaths(
    source: FileTreePathSource,
    options?: FileTreePathStreamOptions
  ): FileTreePathStream {
    return this.#startReservedStream(options?.estimatedVisibleRowCount, () =>
      this.#controller.streamPaths(source, options)
    );
  }

  /** Stage a full compact listing behind a Wasm preview. Structural edits cancel the load. */
  public loadCompactPaths(
    source: FileTreeCompactSource,
    options: FileTreeCompactOptions
  ): FileTreePathStream {
    return this.#startReservedStream(options.estimatedVisibleRowCount, () =>
      this.#controller.loadCompactPaths(source, options)
    );
  }

  #startReservedStream(
    rows: number | undefined,
    start: () => FileTreePathStream
  ): FileTreePathStream {
    if (rows != null && (!Number.isSafeInteger(rows) || rows < 0))
      throw new RangeError('Expected a non-negative visible row count');
    const run = start();
    if (rows != null) {
      this.#reservedStream = { run, rows };
      this.#refreshStreamView();
      void run.done.then(() => {
        if (this.#reservedStream?.run !== run) return;
        this.#reservedStream = undefined;
        this.#refreshStreamView();
      });
    }
    return run;
  }

  /** Attach a caller-owned page source. Dispose the connection to stop automatic requests. */
  public loadOnExpand(loader: FileTreeChildLoader): FileTreeLoadConnection {
    return this.#controller.loadOnExpand(loader);
  }

  /** Apply a complete listing of direct children. Use null for the root.
   * Missing entries are removed recursively. Matching directories retain
   * their children and load state, even if listed in unloadedDirectories.
   */
  public replaceChildren(
    path: string | null,
    listing: FileTreeChildPage
  ): void {
    this.#controller.replaceChildren(path, listing);
  }

  public markDirectoryUnloaded(path: string): void {
    this.#controller.markDirectoryUnloaded(path);
  }

  public getDirectoryLoadState(path: string): FileTreeDirectoryLoadState {
    return this.#controller.getDirectoryLoadState(path);
  }

  public beginChildLoad(path: string): FileTreeChildLoad {
    return this.#controller.beginChildLoad(path);
  }

  /** Return expanded directories, excluding temporary search changes. */
  public getExpandedPaths(): readonly string[] {
    return this.#controller.getExpandedPaths();
  }

  /** Restore known directory states without echoing individual toggles. */
  public setExpandedPaths(paths: readonly string[]): void {
    this.#controller.setExpandedPaths(paths);
  }

  /** Restore a preview selection and its shift-click anchor in one update.
   * Missing paths are ignored, for example after a failed stream. */
  public restoreSelection(
    paths: readonly string[],
    anchor: string | null
  ): void {
    this.#controller.restoreSelection(paths, anchor);
  }

  public getSelectedPaths(): readonly string[] {
    return this.#controller.getSelectedPaths();
  }

  public getComposition(): FileTreeCompositionOptions | undefined {
    return this.#composition;
  }

  public getItemHeight(): number {
    return this.#density.itemHeight;
  }

  public getDensityFactor(): number {
    return this.#density.factor;
  }

  public subscribe(listener: FileTreeListener): () => void {
    let hasSeenInitialSnapshot = false;

    return this.#controller.subscribe(() => {
      // useSyncExternalStore seeds the initial render through getSnapshot(), so
      // the model-level subscribe wrapper suppresses the controller's immediate
      // replay and only forwards subsequent store changes to React.
      if (!hasSeenInitialSnapshot) {
        hasSeenInitialSnapshot = true;
        return;
      }

      listener();
    });
  }

  public focusPath(path: string): void {
    this.#controller.focusPath(path);
  }

  public focusFirstItem(): void {
    this.#controller.focusFirstItem();
  }

  public focusLastItem(): void {
    this.#controller.focusLastItem();
  }

  public focusNextItem(): void {
    this.#controller.focusNextItem();
  }

  public focusPreviousItem(): void {
    this.#controller.focusPreviousItem();
  }

  public focusParentItem(): void {
    this.#controller.focusParentItem();
  }

  public scrollToPath(
    path: FileTreePublicId,
    options?: FileTreeScrollToPathOptions
  ): void {
    this.#controller.scrollToPath(path, options);
  }

  public focusNearestPath(path: string | null): string | null {
    return this.#controller.focusNearestPath(path);
  }

  public add(path: string): void {
    this.#controller.add(path);
  }

  public batch(operations: readonly FileTreeBatchOperation[]): void {
    this.#controller.batch(operations);
  }

  public applyGitStatusPatch(patch: FileTreeGitStatusPatch): void {
    const nextGitStatusState = applyFileTreeGitStatusPatch(
      this.#gitStatusState,
      patch
    );
    if (nextGitStatusState === this.#gitStatusState) {
      return;
    }

    this.#gitStatusState = nextGitStatusState;

    const mountedTree = this.#getMountedTreeElements();
    if (mountedTree == null) {
      return;
    }

    renderFileTreeRoot(mountedTree.wrapper, this.#getViewProps());
  }

  public move(
    fromPath: string,
    toPath: string,
    options?: FileTreeMoveOptions
  ): void {
    this.#controller.move(fromPath, toPath, options);
  }

  public onMutation<TType extends FileTreeMutationEventType | '*'>(
    type: TType,
    handler: (event: FileTreeMutationEventForType<TType>) => void
  ): () => void {
    return this.#controller.onMutation(type, handler);
  }

  public setSearch(value: string | null): void {
    this.#controller.setSearch(value);
  }

  public openSearch(initialValue?: string): void {
    this.#controller.openSearch(initialValue);
  }

  public closeSearch(): void {
    this.#controller.closeSearch();
  }

  public isSearchOpen(): boolean {
    return this.#controller.isSearchOpen();
  }

  public getSearchValue(): string {
    return this.#controller.getSearchValue();
  }

  public getSearchMatchingPaths(): readonly string[] {
    return this.#controller.getSearchMatchingPaths();
  }

  public focusNextSearchMatch(): void {
    this.#controller.focusNextSearchMatch();
  }

  public focusPreviousSearchMatch(): void {
    this.#controller.focusPreviousSearchMatch();
  }

  public startRenaming(
    path?: string,
    options?: { removeIfCanceled?: boolean }
  ): boolean {
    return this.#controller.startRenaming(path, options);
  }

  public remove(path: string, options?: FileTreeRemoveOptions): void {
    this.#controller.remove(path, options);
  }

  public resetPaths(
    paths: readonly string[],
    options?: FileTreeResetOptions
  ): void;
  public resetPaths(options: FileTreeResetPreparedOptions): void;
  public resetPaths(
    pathsOrOptions: readonly string[] | FileTreeResetPreparedOptions,
    options?: FileTreeResetOptions
  ): void {
    if (Array.isArray(pathsOrOptions)) {
      this.#controller.resetPaths(pathsOrOptions as readonly string[], options);
    } else {
      this.#controller.resetPaths(
        pathsOrOptions as FileTreeResetPreparedOptions
      );
    }
    if (this.#fileTreeContainer != null) {
      this.#fileTreeContainer.dataset.fileTreeEngine =
        this.#controller.getActiveEngine();
    }
  }

  // Deliberately rerenders even when the same object reference is passed again.
  // Callers can reuse one composition object while changing what its render
  // callbacks return, so identity alone is not a reliable no-op signal.
  public setComposition(composition?: FileTreeCompositionOptions): void {
    this.#composition = composition;

    const mountedTree = this.#getMountedTreeElements();
    if (mountedTree == null) {
      return;
    }

    this.#syncHeaderSlotContent();
    renderFileTreeRoot(mountedTree.wrapper, this.#getViewProps());
  }

  public setGitStatus(gitStatus?: FileTreeOptions['gitStatus']): void {
    const nextGitStatusState = resolveFileTreeGitStatusState(
      gitStatus,
      this.#gitStatusState
    );
    if (nextGitStatusState === this.#gitStatusState) {
      return;
    }

    this.#gitStatusState = nextGitStatusState;

    const mountedTree = this.#getMountedTreeElements();
    if (mountedTree == null) {
      return;
    }

    renderFileTreeRoot(mountedTree.wrapper, this.#getViewProps());
  }

  public setIcons(icons?: FileTreeOptions['icons']): void {
    this.#icons = icons;

    const mountedTree = this.#getMountedTreeElements();
    if (mountedTree == null) {
      return;
    }

    this.#syncIconSurface(mountedTree.host, mountedTree.wrapper);
    renderFileTreeRoot(mountedTree.wrapper, this.#getViewProps());
  }

  // Replaces every label at once. Labels left out fall back to their English
  // defaults rather than keeping a previously set translation.
  public setLabels(labels?: FileTreeOptions['labels']): void {
    this.#labels = resolveFileTreeLabels(labels);

    const mountedTree = this.#getMountedTreeElements();
    if (mountedTree == null) {
      return;
    }

    renderFileTreeRoot(mountedTree.wrapper, this.#getViewProps());
  }

  public hydrate({ fileTreeContainer }: FileTreeHydrationProps): void {
    const host = this.#prepareHost(fileTreeContainer);
    const wrapper = this.#getOrCreateWrapper(host);
    this.#syncHeaderSlotContent();
    // Preact hydration preserves server attributes. Reconcile cached marker
    // markup normally so the old labels and inline fallback CSS get updated.
    if (wrapper.querySelector('[data-truncate-grid]') != null) {
      const shadow = host.shadowRoot;
      const inlineStyle = shadow?.querySelector(
        `style[${FILE_TREE_STYLE_ATTRIBUTE}]`
      );
      if (shadow != null && inlineStyle != null) {
        inlineStyle.remove();
        ensureFileTreeStyles(shadow);
      }
      renderFileTreeRoot(wrapper, this.#getViewProps());
      return;
    }
    hydrateFileTreeRoot(wrapper, this.#getViewProps());
  }

  public render({
    containerWrapper,
    fileTreeContainer,
    preview,
  }: FileTreeRenderProps): void {
    if (
      preview != null &&
      (!Number.isFinite(preview.scrollTop) || preview.scrollTop < 0)
    )
      throw new RangeError('Expected a non-negative preview scroll offset');
    const host = this.#prepareHost(
      fileTreeContainer ?? this.#fileTreeContainer,
      containerWrapper
    );
    const wrapper = this.#getOrCreateWrapper(host);
    this.#syncHeaderSlotContent();
    renderFileTreeRoot(wrapper, {
      ...this.#getViewProps(),
      preview,
    });
  }

  #getInitialViewOptions() {
    const { initialVisibleRowCount, ...options } = this.#viewOptions;
    return {
      ...options,
      initialViewportHeight: resolveInitialViewportHeight({
        initialVisibleRowCount,
        itemHeight: options.itemHeight,
      }),
    };
  }

  #getViewProps(): FileTreeViewProps {
    return {
      composition: this.#composition,
      controller: this.#controller,
      estimatedVisibleRowCount: this.#reservedStream?.rows,
      gitStatusByPath: this.#gitStatusState?.statusByPath,
      ignoredGitDirectories: this.#gitStatusState?.ignoredDirectoryPaths,
      directoriesWithGitChanges: this.#gitStatusState?.directoriesWithChanges,
      icons: this.#icons,
      instanceId: this.#id,
      labels: this.#labels,
      renamingEnabled: this.#renamingEnabled,
      renderRowDecoration: this.#renderRowDecoration,
      searchBlurBehavior: this.#searchBlurBehavior,
      searchEnabled: this.#searchEnabled,
      searchFakeFocus: this.#searchFakeFocus,
      slotHost: this.#slotHost,
      ...this.#getInitialViewOptions(),
    };
  }

  // Resolves the mounted DOM surfaces so runtime setters can rerender in place.
  #getMountedTreeElements(): {
    host: HTMLElement;
    wrapper: HTMLDivElement;
  } | null {
    const host = this.#fileTreeContainer;
    const wrapper = this.#wrapper;
    if (host == null || wrapper == null) {
      return null;
    }

    return { host, wrapper };
  }

  #syncIconSurface(host: HTMLElement, wrapper: HTMLElement): void {
    const shadowRoot = host.shadowRoot;
    if (shadowRoot != null) {
      this.#syncBuiltInSpriteSheet(shadowRoot);
      this.#syncCustomSpriteSheet(shadowRoot);
    }

    this.#syncIconModeAttrs(wrapper);
  }

  #emitSelectionChange(): void {
    const onSelectionChange = this.#onSelectionChange;
    if (onSelectionChange == null) {
      return;
    }

    const nextSelectionVersion = this.#controller.getSelectionVersion();
    if (nextSelectionVersion === this.#selectionVersion) {
      return;
    }

    this.#selectionVersion = nextSelectionVersion;
    onSelectionChange(this.#controller.getSelectedPaths());
  }

  // Keeps header slot content attached to the host light DOM so hydration and
  // later composition surfaces can share one host-managed slot path.
  #syncHeaderSlotContent(): void {
    const renderHeader = this.#composition?.header?.render;
    if (renderHeader != null) {
      this.#slotHost.setSlotContent(HEADER_SLOT_NAME, renderHeader());
      return;
    }

    this.#slotHost.setSlotHtml(
      HEADER_SLOT_NAME,
      this.#composition?.header?.html ?? null
    );
  }

  #syncBuiltInSpriteSheet(shadowRoot: ShadowRoot): void {
    const currentBuiltInSprite = getTopLevelSpriteSheets(shadowRoot).find(
      (sprite) => isBuiltInSpriteSheet(sprite)
    );
    const nextBuiltInSprite = parseSpriteSheet(
      getBuiltInSpriteSheet(normalizeFileTreeIcons(this.#icons).set)
    );
    if (nextBuiltInSprite == null) {
      return;
    }

    if (
      currentBuiltInSprite != null &&
      currentBuiltInSprite.outerHTML === nextBuiltInSprite.outerHTML
    ) {
      return;
    }

    if (currentBuiltInSprite != null) {
      currentBuiltInSprite.replaceWith(nextBuiltInSprite);
    } else {
      shadowRoot.prepend(nextBuiltInSprite);
    }
  }

  #syncCustomSpriteSheet(shadowRoot: ShadowRoot): void {
    const topLevelSprites = getTopLevelSpriteSheets(shadowRoot);
    const builtInSprite = topLevelSprites.find((sprite) =>
      isBuiltInSpriteSheet(sprite)
    );
    const currentCustomSprites = topLevelSprites.filter(
      (sprite) => sprite !== builtInSprite
    );
    const customSpriteSheet =
      normalizeFileTreeIcons(this.#icons).spriteSheet?.trim() ?? '';
    if (customSpriteSheet.length === 0) {
      for (const currentCustomSprite of currentCustomSprites) {
        currentCustomSprite.remove();
      }
      return;
    }

    const customSprite = parseSpriteSheet(customSpriteSheet);
    if (customSprite == null) {
      for (const currentCustomSprite of currentCustomSprites) {
        currentCustomSprite.remove();
      }
      return;
    }

    if (
      currentCustomSprites.length === 1 &&
      currentCustomSprites[0].outerHTML === customSprite.outerHTML
    ) {
      return;
    }

    for (const currentCustomSprite of currentCustomSprites) {
      currentCustomSprite.remove();
    }
    shadowRoot.appendChild(customSprite);
  }

  #syncIconModeAttrs(wrapper: HTMLElement): void {
    const normalizedIcons = normalizeFileTreeIcons(this.#icons);
    if (
      normalizedIcons.colored &&
      isColoredBuiltInIconSet(normalizedIcons.set)
    ) {
      wrapper.dataset.fileTreeColoredIcons = 'true';
    } else {
      delete wrapper.dataset.fileTreeColoredIcons;
    }
  }

  #syncUnsafeCSS(shadowRoot: ShadowRoot): void {
    if (this.#unsafeCSSRoot != null && this.#unsafeCSSRoot !== shadowRoot) {
      removeShadowStyle(this.#unsafeCSSRoot, FILE_TREE_UNSAFE_CSS_ATTRIBUTE);
      this.#unsafeCSSRoot = undefined;
      this.#appliedUnsafeCSS = undefined;
    }

    if (this.#unsafeCSS == null || this.#unsafeCSS === '') {
      removeShadowStyle(shadowRoot, FILE_TREE_UNSAFE_CSS_ATTRIBUTE);
      this.#unsafeCSSRoot = undefined;
      this.#appliedUnsafeCSS = undefined;
      return;
    }

    if (
      this.#unsafeCSSRoot === shadowRoot &&
      this.#appliedUnsafeCSS === this.#unsafeCSS
    ) {
      return;
    }

    setShadowStyle(
      shadowRoot,
      FILE_TREE_UNSAFE_CSS_ATTRIBUTE,
      wrapUnsafeCSS(this.#unsafeCSS)
    );
    this.#unsafeCSSRoot = shadowRoot;
    this.#appliedUnsafeCSS = this.#unsafeCSS;
  }

  #getOrCreateWrapper(host: HTMLElement): HTMLDivElement {
    if (this.#wrapper != null) {
      return this.#wrapper;
    }

    const shadowRoot = host.shadowRoot;
    if (shadowRoot == null) {
      throw new Error('FileTree requires a shadow root');
    }

    const wrapperCandidates = Array.from(shadowRoot.children).filter(
      (element): element is HTMLDivElement =>
        element instanceof HTMLDivElement &&
        typeof element.dataset.fileTreeId === 'string' &&
        element.dataset.fileTreeId.length > 0
    );
    const existingWrapper =
      wrapperCandidates.find(
        (element) => element.dataset.fileTreeId === this.#id
      ) ?? wrapperCandidates[0];
    if (existingWrapper != null) {
      this.#id = existingWrapper.dataset.fileTreeId ?? this.#id;
    }
    this.#wrapper = existingWrapper ?? document.createElement('div');
    this.#wrapper.dataset.fileTreeId = this.#id;
    this.#wrapper.dataset.fileTreeVirtualizedWrapper = 'true';
    this.#syncIconSurface(host, this.#wrapper);

    if (this.#wrapper.parentNode !== shadowRoot) {
      shadowRoot.appendChild(this.#wrapper);
    }

    return this.#wrapper;
  }

  #prepareHost(
    fileTreeContainer?: HTMLElement,
    parentNode?: HTMLElement
  ): HTMLElement {
    const host =
      fileTreeContainer ??
      this.#fileTreeContainer ??
      document.createElement(FILE_TREE_TAG_NAME);
    if (parentNode != null && host.parentNode !== parentNode) {
      parentNode.appendChild(host);
    }

    const shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    prepareFileTreeShadowRoot(host, shadowRoot);
    this.#syncUnsafeCSS(shadowRoot);
    host.dataset.fileTreeVirtualized = 'true';
    host.dataset.fileTreeEngine = this.#controller.getActiveEngine();
    host.style.display = 'flex';
    this.#applyDensityHostStyle(host);
    this.#slotHost.setHost(host);
    this.#fileTreeContainer = host;
    return host;
  }

  // Mirrors the React wrapper and `preloadFileTree` SSR path: paint the
  // resolved row height and density factor onto the host as CSS custom
  // properties so the painted row height (`--trees-row-height`, derived from
  // `--trees-item-height` in style.css) stays in sync with the itemHeight
  // virtualization uses to position rows. Pre-existing inline values win —
  // that covers SSR-supplied attributes during hydrate and any caller-set
  // host overrides, matching the React wrapper's "caller style wins via
  // spread order" semantic. Each branch records ownership so `#unmount()`
  // can strip exactly what we wrote and host-reuse scenarios start from a
  // clean slate on the next mount.
  #applyDensityHostStyle(host: HTMLElement): void {
    if (host.style.getPropertyValue('--trees-item-height') === '') {
      host.style.setProperty(
        '--trees-item-height',
        `${String(this.#density.itemHeight)}px`
      );
      this.#wroteHostItemHeight = true;
    }
    if (host.style.getPropertyValue('--trees-density-override') === '') {
      host.style.setProperty(
        '--trees-density-override',
        String(this.#density.factor)
      );
      this.#wroteHostDensityFactor = true;
    }
  }

  // Strips just the density vars this instance wrote during `#prepareHost()`,
  // leaving SSR-supplied or caller-set values untouched. Called from
  // `#unmount()` so a subsequent `new FileTree({ density }).hydrate({
  // fileTreeContainer: sameHost })` starts from a clean slate instead of
  // hitting the empty-check guard above and inheriting stale model values.
  #removeOwnedDensityHostStyle(host: HTMLElement): void {
    if (this.#wroteHostItemHeight) {
      host.style.removeProperty('--trees-item-height');
      this.#wroteHostItemHeight = false;
    }
    if (this.#wroteHostDensityFactor) {
      host.style.removeProperty('--trees-density-override');
      this.#wroteHostDensityFactor = false;
    }
  }
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '"': '&quot;',
  '<': '&lt;',
};

function escapeHtmlCharacter(character: string): string {
  return HTML_ESCAPES[character] ?? character;
}

export interface PreloadFileTreeStyleOptions {
  /**
   * A CSP nonce to put on every `<style>` in the shadow root's markup, for
   * pages that allow styles by nonce instead of `'unsafe-inline'`. Pass the
   * current request's nonce. After hydration, the tree uses adopted
   * stylesheets, which don't need it.
   */
  nonce?: string;
}

export function preloadFileTree(
  options: FileTreeOptions,
  { nonce }: PreloadFileTreeStyleOptions = {}
): FileTreeSsrPayload {
  const {
    composition,
    density,
    fileTreeSearchMode,
    getRowAttributes,
    gitStatus,
    id,
    initialSearchQuery,
    icons,
    itemHeight,
    labels,
    onExpandedChange: _onExpandedChange,
    onSearchChange: _onSearchChange,
    onSelectionChange: _onSelectionChange,
    overscan,
    renderRowDecoration,
    renaming,
    search,
    searchBlurBehavior,
    searchFakeFocus,
    stickyFolders,
    flattenedSegmentsTruncation,
    nameTruncationPriority,
    unsafeCSS,
    initialVisibleRowCount,
    ...controllerOptions
  } = options;
  const resolvedDensity = resolveFileTreeDensity(density, itemHeight);
  const resolvedItemHeight = resolvedDensity.itemHeight;
  const resolvedId = createServerId(id);
  const controller = new FileTreeController({
    ...controllerOptions,
    fileTreeSearchMode,
    initialSearchQuery,
    renaming,
  });
  const gitStatusState = resolveFileTreeGitStatusState(gitStatus);
  const initialViewportHeight = resolveInitialViewportHeight({
    initialVisibleRowCount,
    itemHeight: resolvedItemHeight,
  });
  const normalizedIcons = normalizeFileTreeIcons(icons);
  const customSpriteSheet = normalizedIcons.spriteSheet?.trim() ?? '';
  const coloredIconsAttr =
    normalizedIcons.colored && isColoredBuiltInIconSet(normalizedIcons.set)
      ? ' data-file-tree-colored-icons="true"'
      : '';
  // Declarative shadow DOM can't carry adopted stylesheets, so the markup uses
  // <style> elements, with the nonce if there is one.
  const styleElement = (attribute: string, css: string): string =>
    `<style ${attribute}${
      nonce == null
        ? ''
        : ` nonce="${nonce.replace(/[&"<]/g, escapeHtmlCharacter)}"`
    }>${escapeStyleTextForHtml(css)}</style>`;
  const coreStyle = styleElement(
    FILE_TREE_STYLE_ATTRIBUTE,
    wrapCoreCSS(fileTreeStyles)
  );
  const unsafeCssStyle =
    unsafeCSS == null || unsafeCSS === ''
      ? ''
      : styleElement(FILE_TREE_UNSAFE_CSS_ATTRIBUTE, wrapUnsafeCSS(unsafeCSS));
  let guideStyleText = '';

  const bodyHtml = renderToString(
    h(FileTreeView, {
      composition,
      controller,
      getRowAttributes,
      gitStatusByPath: gitStatusState?.statusByPath,
      ignoredGitDirectories: gitStatusState?.ignoredDirectoryPaths,
      directoriesWithGitChanges: gitStatusState?.directoriesWithChanges,
      icons,
      instanceId: resolvedId,
      itemHeight: resolvedItemHeight,
      labels: resolveFileTreeLabels(labels),
      overscan,
      renamingEnabled: renaming != null && renaming !== false,
      renderRowDecoration,
      searchBlurBehavior,
      searchEnabled: search === true,
      searchFakeFocus: searchFakeFocus === true,
      stickyFolders,
      flattenedSegmentsTruncation,
      nameTruncationPriority,
      initialViewportHeight,
      onServerGuideStyleText: (css) => {
        guideStyleText = css;
      },
    })
  );
  controller.destroy();
  // The client finds this element and keeps it up to date (setShadowStyle).
  const guideStyle =
    guideStyleText === ''
      ? ''
      : styleElement(FILE_TREE_GUIDE_STYLE_ATTRIBUTE, guideStyleText);

  const shadowHtml = `${getBuiltInSpriteSheet(normalizedIcons.set)}${customSpriteSheet}${coreStyle}${unsafeCssStyle}${guideStyle}<div data-file-tree-id="${resolvedId}" data-file-tree-virtualized-wrapper="true"${coloredIconsAttr}>${bodyHtml}</div>`;
  const headerSlotHtml = getHeaderSlotHtml(composition);
  // Inline the resolved density on the host so vanilla SSR consumers get the
  // same first paint as the React wrapper, where the model paints these vars
  // for them. The two paths must agree because the SSR shadow body was laid
  // out using the same resolved itemHeight.
  const hostStyle = `--trees-item-height:${String(resolvedItemHeight)}px;--trees-density-override:${String(resolvedDensity.factor)}`;
  const outerStart = getFileTreeOuterStart(
    resolvedId,
    'declarative',
    hostStyle
  );
  const domOuterStart = getFileTreeOuterStart(resolvedId, 'dom', hostStyle);
  const outerEnd = getFileTreeOuterEnd(headerSlotHtml);
  return {
    domOuterStart,
    id: resolvedId,
    outerEnd,
    outerStart,
    shadowHtml,
  };
}
