import { DEFAULT_VIRTUAL_FILE_METRICS } from '../constants';
import {
  changeMovesLines,
  type TextDocument,
  type TextDocumentChange,
} from '../editor/textDocument';
import type { ApplyChangeOptions, ApplyChangeResult } from '../editor/types';
import type { SearchLineCuts } from '../search/codeViewSearch';
import type {
  FileContents,
  LineAnnotation,
  NumericScrollLineAnchor,
  PendingCodeViewLayoutReset,
  RenderRange,
  RenderWindow,
  ScrollRequestResult,
  StickySpecs,
  ThemeTypes,
  VirtualFileMetrics,
} from '../types';
import { areFileTargetsEqual } from '../utils/areFileTargetsEqual';
import { areGhostTextRowsEqual } from '../utils/areGhostTextRowsEqual';
import { areObjectsEqual } from '../utils/areObjectsEqual';
import { areOptionsEqual } from '../utils/areOptionsEqual';
import {
  computeVirtualFileMetrics,
  getVirtualFileHeaderHeight,
  getVirtualFileHeaderRegion,
  getVirtualFilePaddingBottom,
} from '../utils/computeVirtualFileMetrics';
import { getCSSZoom, layoutHeight, rowHeightDelta } from '../utils/cssZoom';
import {
  FILE_ANNOTATION_DOM_KEY,
  FILE_ANNOTATION_LINE_NUMBER,
  includesFileAnnotations,
  shouldRenderFileAnnotations,
} from '../utils/includesFileAnnotations';
import type { WorkerPoolManager } from '../worker';
import type { CodeView } from './CodeView';
import { File, type FileOptions, type FileRenderProps } from './File';
import type { Virtualizer } from './Virtualizer';

interface FileLayoutCheckpoint {
  lineIndex: number;
  top: number;
}

interface FileLayoutCache {
  // Sparse map: line index -> measured height. Only stores lines that differ
  // from what is returned by `getLineHeight`.
  heights: Map<number, number>;
  // Sparse measured positions used to resume deep geometry scans near a target
  // line or scroll offset instead of replaying layout from the start.
  checkpoints: FileLayoutCheckpoint[];
  // Measured height for the file-level annotation row. Starts at 0 so
  // unmeasured annotations behave like all other unmeasured annotations.
  fileAnnotationHeight: number;
  // The editor's ghost text rows (zero-based line -> row count) as of the
  // last layout pass. Heights count these, not the editor's current rows, so
  // positions move only inside a pass, after the host has anchored its
  // scroll.
  ghostTextRows: ReadonlyMap<number, number>;
}

interface InvalidateLayoutOptions {
  forceSimpleRecompute?: boolean;
  resetRenderRange?: boolean;
}

interface PendingRender {
  // File requested for the next render, including editor changes.
  workingFile: FileContents;
  // File selected by the renderer. Highlighting can keep this on the old file.
  file: FileContents;
}

const LAYOUT_CHECKPOINT_INTERVAL = 5_000;
const NO_GHOST_TEXT_ROWS: ReadonlyMap<number, number> = new Map();

let instanceId = -1;

function hasFileLayoutOptionChanged<LAnnotation, Caret>(
  previousOptions: FileOptions<LAnnotation, Caret>,
  nextOptions: FileOptions<LAnnotation, Caret>
): boolean {
  return (
    (previousOptions.overflow ?? 'scroll') !==
      (nextOptions.overflow ?? 'scroll') ||
    (previousOptions.collapsed ?? false) !== (nextOptions.collapsed ?? false) ||
    (previousOptions.disableLineNumbers ?? false) !==
      (nextOptions.disableLineNumbers ?? false) ||
    (previousOptions.disableFileHeader ?? false) !==
      (nextOptions.disableFileHeader ?? false) ||
    previousOptions.unsafeCSS !== nextOptions.unsafeCSS
  );
}

export class VirtualizedFile<
  LAnnotation = undefined,
  Caret = undefined,
> extends File<LAnnotation, Caret> {
  override readonly __id: string = `virtualized-file:${++instanceId}`;
  public readonly renderType = 'virtualized';

  public scale = 1;
  public top: number | undefined;
  public height: number = 0;
  // `true` if we attempted to reconcile a row's height but it returned 0. This
  // means the wrapper is hidden or disconnected from the dom.  Annotation
  // heights can't follow this heuristic because they could be 0 by default.
  public unmeasured = false;
  private cache: FileLayoutCache = {
    heights: new Map(),
    checkpoints: [],
    fileAnnotationHeight: 0,
    ghostTextRows: NO_GHOST_TEXT_ROWS,
  };
  // Remember which file the layout was calculated from, even when only a
  // placeholder is rendered. Async highlighting clears this through rerender()
  // so layout can use the newly available content. CodeView updates it during
  // its layout pass.
  private pendingRender: PendingRender | undefined;
  private isVisible: boolean = false;
  private isSetup: boolean = false;
  private layoutDirty = true;
  private currentCollapsed: boolean | undefined;

  constructor(
    options: FileOptions<LAnnotation, Caret> | undefined,
    private virtualizer: Virtualizer | CodeView<LAnnotation, Caret>,
    private metrics: VirtualFileMetrics = DEFAULT_VIRTUAL_FILE_METRICS,
    workerManager?: WorkerPoolManager,
    requestOwnerRender?: () => void
  ) {
    super(options, workerManager, requestOwnerRender);
  }

  // What find needs to know about this item's cut-off lines: the length they
  // are cut at, and the lines that were expanded.
  public getLineCutsForSearch(): SearchLineCuts {
    const { fileRenderer, options } = this;
    return {
      cutLength: fileRenderer.getLineCutLength(options),
      expandedLines: fileRenderer.lineCuts.expandedLines,
    };
  }

  public setMetrics(
    metrics?: Partial<VirtualFileMetrics>,
    force = false
  ): void {
    const nextMetrics = computeVirtualFileMetrics(metrics);
    if (!force && areObjectsEqual(this.metrics, nextMetrics)) {
      return;
    }

    this.metrics = nextMetrics;
    this.resetMeasurements();
    this.invalidateLayout();
  }

  override setLineAnnotations(
    lineAnnotations: LineAnnotation<LAnnotation>[]
  ): void {
    if (this.syncLineAnnotations(lineAnnotations)) {
      this.forceRenderOverride = true;
    }
  }

  // Keep measured row heights as estimates when annotations change; rendering
  // will replace them with the updated heights without discarding other rows.
  private syncLineAnnotations(
    lineAnnotations: LineAnnotation<LAnnotation>[] | undefined
  ): boolean {
    if (lineAnnotations == null || !this.isNewAnnotations(lineAnnotations)) {
      return false;
    }
    if (
      lineAnnotations.length === 0 &&
      this.getLatestAnnotations().length === 0
    ) {
      return false;
    }

    super.setLineAnnotations(lineAnnotations);
    this.managersDirty = true;
    return true;
  }

  protected override syncEditSessionAnnotationsFromEditor(
    lineAnnotations: LineAnnotation<LAnnotation>[]
  ): boolean {
    if (super.syncEditSessionAnnotationsFromEditor(lineAnnotations)) {
      this.forceRenderOverride = true;
      return true;
    }
    return false;
  }

  private hasLineAnnotations(): boolean {
    return this.getLayoutAnnotations().some(
      (annotation) => annotation.lineNumber > FILE_ANNOTATION_LINE_NUMBER
    );
  }

  // Every line is exactly one line height tall, so positions can be multiplied
  // instead of walked: no wrapping, no line annotations, nothing measured and
  // no ghost text below any line.
  private hasUniformLineHeights(): boolean {
    const { overflow = 'scroll' } = this.options;
    return (
      overflow === 'scroll' &&
      !this.hasLineAnnotations() &&
      this.cache.heights.size === 0 &&
      this.cache.ghostTextRows.size === 0
    );
  }

  // The editor's ghost text rows below lines right now (zero-based line ->
  // row count). They sit in a margin that measuring a row never includes.
  private currentGhostTextRows(): ReadonlyMap<number, number> {
    return this.editor?.__getGhostTextRows() ?? NO_GHOST_TEXT_ROWS;
  }

  // The line's height: measured if it was, else the default (twice the line
  // height when a metadata row hangs under it), plus the ghost text rows
  // below it as of the last layout pass.
  public getLineHeight(lineIndex: number, hasMetadataLine = false): number {
    const { cache } = this;
    const cached = cache.heights.get(lineIndex);
    if (cache.ghostTextRows.size === 0) {
      return cached ?? this.metrics.lineHeight * (hasMetadataLine ? 2 : 1);
    }
    const { lineHeight } = this.metrics;
    return (
      (cached ?? lineHeight * (hasMetadataLine ? 2 : 1)) +
      (cache.ghostTextRows.get(lineIndex) ?? 0) * lineHeight
    );
  }

  override setOptions(
    options: FileOptions<LAnnotation, Caret> | undefined
  ): void {
    if (this.isAdvancedMode()) {
      throw new Error(
        'VirtualizedFile.setOptions cannot be used inside CodeView. Update CodeView options instead.'
      );
    }

    if (options == null) return;
    const { options: previousOptions } = this;
    const optionsChanged = !areOptionsEqual(previousOptions, options);
    const layoutChanged = hasFileLayoutOptionChanged(previousOptions, options);

    super.setOptions(options);

    if (layoutChanged) {
      this.resetMeasurements();
      this.invalidateLayout({ forceSimpleRecompute: true });
    }
    // Any option can affect rendered DOM; only layout-affecting options clear
    // the measured height cache above.
    if (optionsChanged) {
      this.forceRenderOverride = true;
    }
    if (optionsChanged) {
      this.virtualizer.instanceChanged(this, layoutChanged);
    }
  }

  override setThemeType(themeType: ThemeTypes): void {
    if (this.isAdvancedMode()) {
      throw new Error(
        'VirtualizedFile.setThemeType cannot be used inside CodeView. Update CodeView options instead.'
      );
    }

    super.setThemeType(themeType);
  }

  // Drops what was measured from the DOM: line heights, the ghost rows
  // last seen and the file annotation's height. The next renders measure
  // again.
  private resetMeasurements(): void {
    this.cache.fileAnnotationHeight = 0;
    if (this.cache.heights.size > 0) {
      this.cache.heights.clear();
    }
    this.cache.ghostTextRows = NO_GHOST_TEXT_ROWS;
  }

  // The lines moved or the layout inputs changed: positions are computed
  // again from the measurements kept.
  private invalidateLayout({
    forceSimpleRecompute = false,
    resetRenderRange = true,
  }: InvalidateLayoutOptions = {}): void {
    this.layoutDirty = true;
    if (this.cache.checkpoints.length > 0) {
      this.cache.checkpoints.length = 0;
    }
    if (this.renderRange != null && resetRenderRange) {
      this.renderRange = undefined;
    }
    // NOTE(amadeus): In CodeView we intentionally batch computes to all happen
    // at the same time, so we shouldn't trigger this there.
    if (forceSimpleRecompute && this.isSimpleMode()) {
      this.computeApproximateSize();
    }
  }

  // Measure rendered lines and update height cache.
  // Called after render to reconcile estimated vs actual heights.
  public reconcileHeights(): boolean {
    let hasHeightChange = false;
    this.unmeasured = false;
    if (this.fileContainer == null || this.getLayoutFile() == null) {
      if (this.height !== 0) {
        hasHeightChange = true;
      }
      this.height = 0;
      return hasHeightChange;
    }
    const { overflow = 'scroll' } = this.options;
    this.syncVirtualizedTop();
    const ghostTextRows = this.currentGhostTextRows();
    if (!areGhostTextRowsEqual(ghostTextRows, this.cache.ghostTextRows)) {
      hasHeightChange = true;
    }
    this.cache.ghostTextRows = ghostTextRows;
    const measureAllRows =
      overflow !== 'scroll' ||
      this.lineAnnotations.length > 0 ||
      (typeof process !== 'undefined' &&
        process.env.NODE_ENV === 'development' &&
        this.getSimpleVirtualizer()?.config.resizeDebugging === true);

    // Ghost-row changes affect placeholders too, but placeholders have no DOM
    // rows to measure. After the last annotation is removed, keep measuring
    // rendered rows until their previously cached heights have been corrected.
    if (
      this.placeHolder != null ||
      (!measureAllRows &&
        this.cache.heights.size === 0 &&
        this.cache.fileAnnotationHeight === 0)
    ) {
      if (hasHeightChange) {
        this.computeApproximateSize(true);
        this.setPlaceholderHeight(this.height);
      }
      return hasHeightChange;
    }
    const { lineHeight } = this.metrics;

    // Single code element (no split mode)
    if (this.code == null) {
      return hasHeightChange;
    }
    const content = this.code.children[1]; // Content column (gutter is [0])
    if (!(content instanceof HTMLElement)) {
      return hasHeightChange;
    }

    const zoom = getCSSZoom(this.fileContainer);

    for (const line of content.children) {
      if (!(line instanceof HTMLElement)) continue;

      const lineIndexAttr = line.dataset.lineIndex;
      if (lineIndexAttr == null) continue;

      const lineIndex = Number(lineIndexAttr);
      const cachedHeight = this.cache.heights.get(lineIndex);
      // With no annotations or wrapping, only lines measured before can have
      // changed, so only those need DOM reads.
      if (!measureAllRows && cachedHeight == null) {
        continue;
      }
      let measuredHeight = layoutHeight(line, zoom);
      if (measuredHeight === 0) {
        this.unmeasured = true;
        break;
      }
      let hasMetadata = false;

      // Annotations or noNewline metadata increase the size of their attached line
      if (
        line.nextElementSibling instanceof HTMLElement &&
        ('lineAnnotation' in line.nextElementSibling.dataset ||
          'noNewline' in line.nextElementSibling.dataset)
      ) {
        if ('noNewline' in line.nextElementSibling.dataset) {
          hasMetadata = true;
        }
        measuredHeight += layoutHeight(line.nextElementSibling, zoom);
      }

      const standard = lineHeight * (hasMetadata ? 2 : 1);
      if (rowHeightDelta(measuredHeight, standard) === 0) {
        measuredHeight = standard;
      }
      if (measuredHeight === (cachedHeight ?? standard)) {
        continue;
      }

      hasHeightChange = true;
      // Line is back to standard height (e.g., after window resize)
      // Remove from cache
      if (measuredHeight === standard) {
        this.cache.heights.delete(lineIndex);
      }
      // Non-standard height, cache it
      else {
        this.cache.heights.set(lineIndex, measuredHeight);
      }
    }

    if (
      !this.unmeasured &&
      this.renderRange != null &&
      shouldRenderFileAnnotations(this.renderRange)
    ) {
      const fileAnnotationHeight = measureFileAnnotationHeight(content, zoom);
      const nextFileAnnotationHeight = fileAnnotationHeight ?? 0;
      if (nextFileAnnotationHeight !== this.cache.fileAnnotationHeight) {
        this.cache.fileAnnotationHeight = nextFileAnnotationHeight;
        hasHeightChange = true;
      }
    }

    if (
      hasHeightChange ||
      (typeof process !== 'undefined' &&
        process.env.NODE_ENV === 'development' &&
        this.getSimpleVirtualizer()?.config.resizeDebugging === true)
    ) {
      this.computeApproximateSize(true);
    }
    return hasHeightChange;
  }

  public onRender = (dirty: boolean): boolean => {
    const file = this.getInputFile();
    if (this.fileContainer == null || file == null) {
      return false;
    }
    if (dirty) {
      this.syncVirtualizedTop();
    }
    return this.render({ file });
  };

  // CodeView positions every item before updating the DOM. Recalculate this
  // item's layout whenever its content or position changes.
  public updateCodeViewLayout(
    file: FileContents,
    top: number,
    reset?: PendingCodeViewLayoutReset,
    lineAnnotations?: LineAnnotation<LAnnotation>[]
  ): number {
    const targetChanged = !areFileTargetsEqual(this.getInputFile(), file);
    if (targetChanged) {
      this.updateInputFile(file, lineAnnotations);
    }
    const {
      pendingRenderFile,
      layoutFileChanged,
      renderedFileChanged,
      annotationsChanged,
    } = this.updatePendingRender(file, lineAnnotations);
    let shouldResetLayoutCache =
      reset?.resetFileLayoutCache === true || layoutFileChanged;
    if (reset?.metrics != null) {
      this.metrics = reset.metrics;
      shouldResetLayoutCache = true;
    }

    const { collapsed = false } = this.options;
    if (this.currentCollapsed !== collapsed) {
      this.currentCollapsed = collapsed;
      shouldResetLayoutCache = true;
    }

    if (shouldResetLayoutCache) {
      this.resetMeasurements();
      this.invalidateLayout();
    }

    if (targetChanged) {
      this.layoutDirty = true;
    }
    if (
      !this.forceRenderOverride &&
      (targetChanged || renderedFileChanged || annotationsChanged)
    ) {
      this.forceRenderOverride = true;
    }
    this.top = top;
    this.computeApproximateSize(false, pendingRenderFile);
    return this.height;
  }

  // CodeView calculates layout before it renders the next item. Keep every
  // geometry read in that frame tied to the file selected for that render.
  private getLayoutFile(): FileContents | undefined {
    return this.pendingRender?.file ?? this.getRenderedFile();
  }

  // Annotations paired with the content layout is prepared for.
  private getLayoutAnnotations(): LineAnnotation<LAnnotation>[] {
    const { pendingRender } = this;
    return pendingRender != null
      ? this.getAnnotationsForFile(pendingRender.file)
      : this.lineAnnotations;
  }

  public getLinePosition(
    lineNumber: number
  ): { top: number; height: number } | undefined {
    const file = this.getLayoutFile();
    if (file == null || lineNumber < 1) {
      return undefined;
    }

    const { disableFileHeader = false, collapsed = false } = this.options;
    const lastLineIndex = this.fileRenderer.getLineCount(file) - 1;
    if (collapsed) {
      return {
        top: getVirtualFileHeaderHeight(this.metrics, disableFileHeader),
        height: 0,
      };
    }

    let top = getVirtualFileHeaderRegion(this.metrics, disableFileHeader);
    if (lastLineIndex < 0) {
      return { top, height: 0 };
    }

    const clampedLineIndex = Math.min(
      Math.max(lineNumber - 1, 0),
      lastLineIndex
    );
    const { lineHeight } = this.metrics;
    top += this.cache.fileAnnotationHeight;

    if (this.hasUniformLineHeights()) {
      return {
        top: top + clampedLineIndex * lineHeight,
        height: lineHeight,
      };
    }

    const checkpoint =
      this.getLayoutCheckpointBeforeLineIndex(clampedLineIndex);
    top = checkpoint?.top ?? top;
    for (
      let lineIndex = checkpoint?.lineIndex ?? 0;
      lineIndex < clampedLineIndex;
      lineIndex++
    ) {
      top += this.getLineHeight(lineIndex, false);
    }

    return {
      top,
      height: this.getLineHeight(clampedLineIndex, false),
    };
  }

  public getEditorViewport(): HTMLElement | Document | undefined {
    return this.virtualizer.type === 'simple'
      ? this.virtualizer.getRoot()
      : this.virtualizer.getContainerElement();
  }

  public scrollToLine(
    lineNumber: number,
    align: ScrollLogicalPosition,
    onDone: (result: ScrollRequestResult) => void
  ): void {
    const { virtualizer } = this;
    if (virtualizer.type === 'advanced') {
      virtualizer.scrollToInstanceLine(this, lineNumber, align, onDone);
      return;
    }
    virtualizer.scrollSpanIntoView({
      align,
      onDone,
      resolveSpan: () => {
        const position = this.getLinePosition(lineNumber);
        if (position == null || this.fileContainer == null) {
          return undefined;
        }
        this.syncVirtualizedTop();
        return {
          top: (this.top ?? 0) + position.top * this.scale,
          height: position.height * this.scale,
        };
      },
    });
  }

  // Drop the host's pending scroll request. With onDone, only while that
  // request is still the one onDone made.
  public cancelScroll(onDone?: (result: ScrollRequestResult) => void): void {
    this.virtualizer.cancelScroll(onDone);
  }

  public getRenderedBounds(): { top: number; bottom: number } | undefined {
    const range = this.renderRange;
    if (!this.enabled || range == null || range.totalLines <= 0)
      return undefined;
    const top =
      getVirtualFileHeaderRegion(
        this.metrics,
        this.options.disableFileHeader ?? false
      ) +
      (range.startingLine === 0
        ? this.cache.fileAnnotationHeight
        : range.bufferBefore);
    const bottom =
      this.height -
      getVirtualFilePaddingBottom(this.metrics) -
      range.bufferAfter;
    return { top, bottom };
  }

  public getNumericScrollAnchor(
    localViewportTop: number
  ): NumericScrollLineAnchor | undefined {
    const file = this.getLayoutFile();
    if (file == null || this.renderRange == null) {
      return undefined;
    }

    const { disableFileHeader = false, collapsed = false } = this.options;
    if (collapsed || this.renderRange.totalLines <= 0) {
      return undefined;
    }

    const lastLineIndex = this.fileRenderer.getLineCount(file) - 1;
    if (lastLineIndex < 0) {
      return undefined;
    }

    const headerRegion = getVirtualFileHeaderRegion(
      this.metrics,
      disableFileHeader
    );
    const firstRenderedLineIndex = Math.min(
      this.renderRange.startingLine,
      lastLineIndex
    );
    const lastRenderedLineIndex = Math.min(
      firstRenderedLineIndex + this.renderRange.totalLines - 1,
      lastLineIndex
    );
    if (lastRenderedLineIndex < firstRenderedLineIndex) {
      return undefined;
    }
    const { fileAnnotationHeight } = this.cache;

    // When we have uniform line heights we can just multiply our way to the
    // correct value
    if (this.hasUniformLineHeights()) {
      const { lineHeight } = this.metrics;
      const firstRenderedLineTop =
        headerRegion +
        (firstRenderedLineIndex === 0
          ? fileAnnotationHeight
          : this.renderRange.bufferBefore);
      const deltaLineCount = Math.max(
        Math.ceil((localViewportTop - firstRenderedLineTop) / lineHeight),
        0
      );
      const lineIndex = firstRenderedLineIndex + deltaLineCount;
      if (lineIndex > lastRenderedLineIndex) {
        return undefined;
      }

      return {
        lineNumber: lineIndex + 1,
        top: headerRegion + fileAnnotationHeight + lineIndex * lineHeight,
      };
    }

    // Otherwise we gotta iterate through the range
    let top =
      headerRegion +
      (firstRenderedLineIndex === 0
        ? fileAnnotationHeight
        : this.renderRange.bufferBefore);
    for (
      let lineIndex = firstRenderedLineIndex;
      lineIndex <= lastRenderedLineIndex;
      lineIndex++
    ) {
      if (top >= localViewportTop) {
        return {
          lineNumber: lineIndex + 1,
          top,
        };
      }
      top += this.getLineHeight(lineIndex);
    }

    return undefined;
  }

  public getVirtualizedHeight(): number {
    return this.height;
  }

  public getAdvancedStickySpecs(
    windowSpecs?: RenderWindow
  ): StickySpecs | undefined {
    const file = this.getLayoutFile();
    if (this.top == null || file == null) {
      return undefined;
    }
    if (this.options.collapsed === true) {
      return { topOffset: this.top, height: this.height };
    }
    const renderRange =
      windowSpecs != null
        ? this.computeRenderRangeFromWindow(file, this.top, windowSpecs)
        : this.renderRange;
    if (renderRange == null) {
      return undefined;
    }
    const { bufferBefore, bufferAfter, totalLines } = renderRange;
    // Rendered items flow contiguously in the sticky container with no buffer
    // spacers, so a header-only item (totalLines === 0, none of its rows fall
    // inside the window) must report where its header actually sits in that
    // flow, which depends on which side of the window its content is on:
    //  - content ABOVE the window (item starts above window.top): the header
    //    sits at the item's bottom so the following item connects, so offset by
    //    bufferAfter.
    //  - content BELOW the window (item starts at/after window.top, e.g. a
    //    trailing header peeking in at the bottom): the header renders at the
    //    item's top with nothing after it, so no offset. Always adding
    //    bufferAfter here made getStickyBounds over-measure the sticky
    //    container for that trailing case.
    let headerOnlyOffset = 0;
    if (totalLines === 0) {
      const activeWindow = windowSpecs ?? this.virtualizer.getWindowSpecs();
      if (this.top < activeWindow.top) {
        headerOnlyOffset = bufferAfter;
      }
    }
    return {
      topOffset: this.top + bufferBefore + headerOnlyOffset,
      height: this.height - (bufferBefore + bufferAfter),
    };
  }

  override cleanUp(recycle = false): void {
    // The editor's own cleanUp has already cleared its ghost text rows without
    // asking for a layout pass. Mark the layout dirty so a pooled item drops
    // them on its next pass instead of keeping phantom height.
    const hadGhostTextRows = this.cache.ghostTextRows.size > 0;
    if (hadGhostTextRows) {
      this.layoutDirty = true;
    }
    const shouldRecomputeLayout =
      recycle &&
      this.isAdvancedMode() &&
      this.fileContainer != null &&
      (hadGhostTextRows ||
        !areFileTargetsEqual(this.getRenderedFile(), this.getWorkingFile()));
    if (this.fileContainer != null && this.isSimpleMode()) {
      this.getSimpleVirtualizer()?.disconnect(this.fileContainer);
    }
    if (!recycle) {
      this.resetMeasurements();
      this.invalidateLayout();
    }
    this.pendingRender = undefined;
    this.isSetup = false;
    super.cleanUp(recycle);
    if (shouldRecomputeLayout) {
      this.virtualizer.instanceChanged(this, true);
    }
  }

  // Compute the approximate size of the file using cached line heights.
  // Uses lineHeight for lines without cached measurements.
  // The reason we refer to this as `approximate size` is because heights my
  // dynamically change for a number of reasons so we can never be fully sure
  // if the height is 100% accurate
  private computeApproximateSize(
    force = false,
    file: FileContents | undefined = this.getLayoutFile()
  ): void {
    if (
      !force &&
      !this.layoutDirty &&
      (typeof process === 'undefined' ||
        process.env.NODE_ENV !== 'development' ||
        this.getSimpleVirtualizer()?.config.resizeDebugging !== true)
    ) {
      return;
    }

    const isFirstCompute = this.height === 0;
    this.height = 0;
    this.cache.checkpoints = [];
    if (file == null) {
      this.layoutDirty = false;
      return;
    }
    // The heights summed below include the ghost text rows as they are now.
    this.cache.ghostTextRows = this.currentGhostTextRows();

    const { disableFileHeader = false, collapsed = false } = this.options;
    const { lineHeight } = this.metrics;
    const lineCount = this.fileRenderer.getLineCount(file);
    if (collapsed) {
      this.height += getVirtualFileHeaderHeight(
        this.metrics,
        disableFileHeader
      );
      this.layoutDirty = false;
      return;
    }

    const headerRegion = getVirtualFileHeaderRegion(
      this.metrics,
      disableFileHeader
    );
    const paddingBottom = getVirtualFilePaddingBottom(this.metrics);
    this.height += headerRegion;

    this.height += this.cache.fileAnnotationHeight;

    if (this.hasUniformLineHeights()) {
      this.height += lineCount * lineHeight;
    } else {
      for (let lineIndex = 0; lineIndex < lineCount; lineIndex++) {
        this.addLayoutCheckpoint(lineIndex, this.height);
        this.height += this.getLineHeight(lineIndex, false);
      }
    }

    if (lineCount > 0) {
      this.height += paddingBottom;
    }

    if (
      typeof process !== 'undefined' &&
      process.env.NODE_ENV === 'development' &&
      this.getSimpleVirtualizer()?.config.resizeDebugging === true &&
      this.fileContainer != null &&
      !isFirstCompute
    ) {
      const elementHeight = layoutHeight(this.fileContainer);
      if (elementHeight !== this.height) {
        console.log(
          'VirtualizedFile.computeApproximateSize: computed height doesnt match',
          { name: file.name, elementHeight, computedHeight: this.height }
        );
      } else {
        console.log(
          'VirtualizedFile.computeApproximateSize: computed height IS CORRECT'
        );
      }
    }
    this.layoutDirty = false;
  }

  public setVisibility(visible: boolean): void {
    if (this.isAdvancedMode() || this.fileContainer == null) {
      return;
    }
    this.renderRange = undefined;
    if (visible && !this.isVisible) {
      this.syncVirtualizedTop();
      this.isVisible = true;
    } else if (!visible && this.isVisible) {
      this.isVisible = false;
      this.rerender();
    }
  }

  override rerender(): void {
    if (!this.enabled || this.getInputFile() == null) {
      return;
    }
    const workingFile = this.getWorkingFile();
    const nextRenderFile =
      workingFile == null ? undefined : this.getFileForNextRender(workingFile);
    // A completed async highlight can change which file the next simple
    // virtualizer render will commit. CodeView refreshes this during layout.
    if (this.isSimpleMode()) {
      this.pendingRender = undefined;
    }
    this.forceRenderOverride = true;
    if (this.isSimpleMode() && this.requestRender()) return;
    this.virtualizer.instanceChanged(
      this,
      !areFileTargetsEqual(this.getRenderedFile(), nextRenderFile)
    );
  }
  // CodeView items are component-managed whenever their CodeView is.
  protected override get isComponentManaged(): boolean {
    return (
      this.getAdvancedVirtualizer()?.isComponentManaged ??
      super.isComponentManaged
    );
  }

  // The editor changed the ghost text rows it shows below lines. Ask the
  // virtualizer for a layout pass, which sums the heights again with the new
  // rows. Layout state only changes inside that pass.
  public syncGhostTextRows(): void {
    const codeView = this.getAdvancedVirtualizer();
    if (codeView != null) {
      codeView.capturePendingLayoutAnchor();
      this.layoutDirty = true;
      codeView.instanceChanged(this, true);
    } else {
      this.getSimpleVirtualizer()?.requestHeightReconcile(this);
    }
  }

  // A line-count change also moves the rows below and the file's height, so
  // the layout caches are invalidated with the render. Either way the render
  // itself runs in the virtualizer's frame.
  protected override renderChange(structural: boolean): void {
    if (!structural) {
      this.rerender();
      return;
    }
    this.getSimpleVirtualizer()?.markDOMDirty();
    this.invalidateLayout({
      forceSimpleRecompute: this.isSimpleMode(),
      resetRenderRange: false,
    });
    if (!this.isSimpleMode()) {
      this.computeApproximateSize(true);
    }
    this.forceRenderOverride = true;
    this.virtualizer.instanceChanged(this, true);
  }

  public override applyChange(
    document: TextDocument<'file', LAnnotation>,
    change: TextDocumentChange,
    options?: ApplyChangeOptions<'file', LAnnotation>
  ): ApplyChangeResult {
    // CodeView anchors scroll to what is on screen before the lines move, so
    // its next frame keeps it in place.
    if (changeMovesLines(change)) {
      this.getAdvancedVirtualizer()?.capturePendingLayoutAnchor();
    }
    return super.applyChange(document, change, options);
  }

  override render({
    fileContainer,
    file,
    forceRender = false,
    lineAnnotations,
    ...props
  }: FileRenderProps<LAnnotation>): boolean {
    const didFileChange = !areFileTargetsEqual(this.getInputFile(), file);
    if (didFileChange) {
      this.updateInputFile(file, lineAnnotations);
      this.cachedHeaderHTML = undefined;
    }
    const {
      pendingRenderFile,
      layoutFileChanged,
      renderedFileChanged,
      annotationsChanged,
    } = (() => {
      const workingFile = this.getWorkingFile(file) ?? file;
      // The worker may finish highlighting after CodeView prepares the layout.
      if (
        this.pendingRender != null &&
        this.pendingRender.workingFile === workingFile &&
        this.pendingRender.file === this.getFileForNextRender(workingFile)
      ) {
        return {
          pendingRenderFile: this.pendingRender.file,
          layoutFileChanged: false,
          renderedFileChanged: false,
          annotationsChanged: this.syncLineAnnotations(lineAnnotations),
        };
      }
      return this.updatePendingRender(file, lineAnnotations);
    })();
    const { forceRenderOverride, isSetup } = this;
    this.forceRenderOverride = undefined;
    if (layoutFileChanged) {
      this.resetMeasurements();
      this.invalidateLayout();
    }

    fileContainer = this.getOrCreateFileContainerNode(fileContainer);

    if (!isSetup) {
      this.computeApproximateSize(false, pendingRenderFile);
      const virtualizer = this.getSimpleVirtualizer();
      if (this.top == null) {
        this.syncVirtualizedTop();
      }
      if (this.isAdvancedMode()) {
        this.isVisible = true;
      } else {
        if (virtualizer == null) {
          throw new Error(
            'VirtualizedFile.render: simple virtualizer is not available'
          );
        }
        virtualizer.connect(fileContainer, this);
        this.isVisible = virtualizer.isInstanceVisible(
          this.top ?? 0,
          this.height * this.scale
        );
      }
      this.isSetup = true;
    } else {
      if (this.top == null) {
        this.syncVirtualizedTop();
      }
      if (this.layoutDirty && this.isSimpleMode()) {
        this.getSimpleVirtualizer()?.markDOMDirty();
        this.computeApproximateSize(false, pendingRenderFile);
      }
    }

    // A hidden live instance receiving a changed file falls through to the
    // full render below so the base's change detection (header cache, stored
    // file) still runs; the placeholder path only serves unchanged data.
    if (
      !this.isVisible &&
      this.isSimpleMode() &&
      (!didFileChange || !isSetup)
    ) {
      return this.renderPlaceholder(this.height);
    }

    const fileTop = this.top ?? 0;
    const windowSpecs =
      this.virtualizer.type === 'simple'
        ? this.virtualizer.getWindowSpecs(fileTop, this.scale)
        : this.virtualizer.getWindowSpecs();
    const renderRange = this.computeRenderRangeFromWindow(
      pendingRenderFile,
      fileTop,
      windowSpecs
    );
    return super.render({
      file,
      fileContainer,
      renderRange,
      lineAnnotations,
      forceRender:
        (forceRenderOverride ?? forceRender) ||
        annotationsChanged ||
        renderedFileChanged ||
        didFileChange,
      ...props,
    });
  }

  protected override finalizeRender(): void {
    if (this.getRenderedFile() !== this.pendingRender?.file) {
      throw new Error(
        'VirtualizedFile.render: rendered a different file than its prepared layout'
      );
    }
    this.pendingRender = undefined;
    // Renders can be driven from outside the virtualizer (host/React render
    // calls, async highlight completions), and the virtualizer only
    // auto-reconciles renders it initiated. Queue a measured-height
    // reconciliation for every applied content render so line deltas
    // (wrapped lines, annotation heights) survive layout resets.
    if (this.isSimpleMode()) {
      this.getSimpleVirtualizer()?.requestHeightReconcile(this);
    }
  }

  private updatePendingRender(
    nextFile: FileContents,
    lineAnnotations: LineAnnotation<LAnnotation>[] | undefined
  ) {
    const workingFile = this.getWorkingFile(nextFile) ?? nextFile;
    const previousRenderedFile = this.getRenderedFile();
    const previousLayoutFile = this.pendingRender?.file ?? previousRenderedFile;
    const pendingRenderFile = this.getFileForNextRender(workingFile);

    this.pendingRender = { workingFile, file: pendingRenderFile };

    return {
      pendingRenderFile,
      annotationsChanged: this.syncLineAnnotations(lineAnnotations),
      layoutFileChanged: !areFileTargetsEqual(
        previousLayoutFile,
        pendingRenderFile
      ),
      renderedFileChanged: !areFileTargetsEqual(
        previousRenderedFile,
        pendingRenderFile
      ),
    };
  }

  // CodeView owns item positions. In simple mode refresh the origin and
  // relative scale together so rendering uses the same measurement for both.
  public syncVirtualizedTop(): void {
    if (this.virtualizer.type === 'advanced') {
      this.top = this.virtualizer.getLocalTopForInstance(this);
      return;
    }
    const { top, scale } =
      this.fileContainer != null
        ? this.virtualizer.measureFile(this.fileContainer, this.scale)
        : { top: 0, scale: 1 };
    this.top = top;
    this.scale = scale;
  }

  protected override shouldDisableVirtualizationBuffers(): boolean {
    return this.isAdvancedMode() || super.shouldDisableVirtualizationBuffers();
  }

  // This WebKit dom manipulation scroll fix is not applicable in virtualized
  // environments, so we avoid the performance hit even on Webkit
  protected override shouldGuardRebuildScroll(): boolean {
    return false;
  }

  private isSimpleMode(): boolean {
    return this.virtualizer.type === 'simple';
  }

  private isAdvancedMode(): boolean {
    return this.virtualizer.type === 'advanced';
  }

  private addLayoutCheckpoint(lineIndex: number, top: number): void {
    if (lineIndex % LAYOUT_CHECKPOINT_INTERVAL !== 0) {
      return;
    }
    this.cache.checkpoints.push({ lineIndex, top });
  }

  // Find the nearest sparse layout checkpoint at or before a raw file line.
  // Checkpoints store measured `top` offsets every few thousand lines, so a
  // binary search lets deep line-position lookups resume from that checkpoint
  // instead of replaying layout from the start of the file.
  private getLayoutCheckpointBeforeLineIndex(
    lineIndex: number
  ): FileLayoutCheckpoint | undefined {
    if (lineIndex <= 0 || this.cache.checkpoints.length === 0) {
      return undefined;
    }

    let low = 0;
    let high = this.cache.checkpoints.length - 1;
    let result: FileLayoutCheckpoint | undefined;

    while (low <= high) {
      const mid = (low + high) >> 1;
      const checkpoint = this.cache.checkpoints[mid];
      if (checkpoint == null) {
        throw new Error('VirtualizedFile: invalid checkpoint index');
      }
      if (checkpoint.lineIndex <= lineIndex) {
        result = checkpoint;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    return result;
  }

  // Find the nearest sparse layout checkpoint at or before a scroll offset.
  // Render-range scans start from this checkpoint so variable-height files
  // only replay the nearby measured rows. When `hunkLineCount` is provided,
  // step backward to a hunk boundary so hooks that depend on grouped lines
  // still see a complete hunk.
  private getLayoutCheckpointBeforeTop(
    top: number,
    hunkLineCount?: number
  ): FileLayoutCheckpoint | undefined {
    let low = 0;
    let high = this.cache.checkpoints.length - 1;
    let resultIndex = -1;

    while (low <= high) {
      const mid = (low + high) >> 1;
      const checkpoint = this.cache.checkpoints[mid];
      if (checkpoint == null) {
        throw new Error('VirtualizedFile: invalid checkpoint index');
      }
      if (checkpoint.top <= top) {
        resultIndex = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    if (hunkLineCount == null) {
      return resultIndex >= 0 ? this.cache.checkpoints[resultIndex] : undefined;
    }

    for (let index = resultIndex; index >= 0; index--) {
      const checkpoint = this.cache.checkpoints[index];
      if (checkpoint == null) {
        throw new Error('VirtualizedFile: invalid checkpoint index');
      }
      if (checkpoint.lineIndex % hunkLineCount === 0) {
        return checkpoint;
      }
    }

    return undefined;
  }

  private getSimpleVirtualizer(): Virtualizer | undefined {
    return this.virtualizer.type === 'simple' ? this.virtualizer : undefined;
  }

  private getAdvancedVirtualizer(): CodeView<LAnnotation, Caret> | undefined {
    return this.virtualizer.type === 'advanced' ? this.virtualizer : undefined;
  }

  private computeRenderRangeFromWindow(
    file: FileContents,
    fileTop: number,
    { top, bottom }: RenderWindow
  ): RenderRange {
    const { disableFileHeader = false } = this.options;
    const { hunkLineCount, lineHeight } = this.metrics;
    const lineCount = this.fileRenderer.getLineCount(file);
    const fileHeight = this.height;
    const headerRegion = getVirtualFileHeaderRegion(
      this.metrics,
      disableFileHeader
    );
    const paddingBottom =
      lineCount > 0 ? getVirtualFilePaddingBottom(this.metrics) : 0;
    const { fileAnnotationHeight } = this.cache;
    const codeRegionTop = headerRegion + fileAnnotationHeight;
    const codeRowsHeight = Math.max(
      0,
      fileHeight - headerRegion - fileAnnotationHeight - paddingBottom
    );
    const hasFileAnnotations = includesFileAnnotations(
      this.getLayoutAnnotations()
    );
    const fileAnnotationTop = fileTop + headerRegion;
    const measuredFileAnnotationVisible =
      fileAnnotationHeight > 0 &&
      hasFileAnnotations &&
      fileAnnotationTop < bottom &&
      fileAnnotationTop + fileAnnotationHeight > top;

    // File is outside render window
    if (fileTop < top - fileHeight || fileTop > bottom) {
      return {
        startingLine: 0,
        totalLines: 0,
        bufferBefore: 0,
        bufferAfter: fileHeight - headerRegion - paddingBottom,
      };
    }

    // Small file, just render it all
    if (lineCount <= hunkLineCount) {
      return {
        startingLine: 0,
        totalLines: hunkLineCount,
        bufferBefore: 0,
        bufferAfter: 0,
      };
    }

    // Calculate totalLines based on viewport size
    const estimatedTargetLines = Math.ceil(
      Math.max(bottom - top, 0) / lineHeight
    );
    const totalLines =
      Math.ceil(estimatedTargetLines / hunkLineCount) * hunkLineCount +
      hunkLineCount;
    const totalHunks = totalLines / hunkLineCount;
    const viewportCenter = (top + bottom) / 2;
    // Simple case: every line is one line height tall - pure math!
    if (this.hasUniformLineHeights()) {
      const sourceRowsTop = fileTop + codeRegionTop;
      const sourceRowsBottom = sourceRowsTop + codeRowsHeight;
      const sourceRowsVisible =
        sourceRowsTop < bottom && sourceRowsBottom > top;
      if (!measuredFileAnnotationVisible && !sourceRowsVisible) {
        return {
          startingLine: 0,
          totalLines: 0,
          bufferBefore: 0,
          bufferAfter: fileHeight - headerRegion - paddingBottom,
        };
      }

      const centerInHunks =
        measuredFileAnnotationVisible && viewportCenter < sourceRowsTop
          ? 0
          : (viewportCenter - sourceRowsTop) / (lineHeight * hunkLineCount);
      // Round only the start so the spare hunk covers both window edges.
      const idealStartHunk = Math.round(centerInHunks - totalHunks / 2);
      const totalHunksInFile = Math.ceil(lineCount / hunkLineCount);
      const startingLine =
        Math.max(0, Math.min(idealStartHunk, totalHunksInFile)) * hunkLineCount;

      const clampedTotalLines =
        idealStartHunk < 0
          ? totalLines + idealStartHunk * hunkLineCount
          : totalLines;

      const bufferBefore =
        startingLine === 0
          ? 0
          : fileAnnotationHeight + startingLine * lineHeight;
      const renderedLines = Math.min(
        clampedTotalLines,
        lineCount - startingLine
      );
      const bufferAfter = Math.max(
        0,
        (lineCount - startingLine - renderedLines) * lineHeight
      );

      return {
        startingLine,
        totalLines: clampedTotalLines,
        bufferBefore,
        bufferAfter,
      };
    }

    // Complex case: need to account for line annotations or wrap overflow
    const overflowHunks = totalHunks;
    const hunkOffsets: number[] = [];
    // Start the scan before the viewport so we collect hunk offsets that may be
    // needed for bufferBefore. This only chooses the scan origin; the returned
    // render range is still computed from the visible window below.
    const checkpoint = this.getLayoutCheckpointBeforeTop(
      Math.max(0, top - fileTop - totalLines * lineHeight * 2),
      hunkLineCount
    );

    let absoluteLineTop = fileTop + (checkpoint?.top ?? codeRegionTop);
    let currentLine = checkpoint?.lineIndex ?? 0;
    let firstVisibleHunk: number | undefined;
    let overflowCounter: number | undefined;

    const startingLineIndex = checkpoint?.lineIndex ?? 0;
    for (
      let lineIndex = startingLineIndex;
      lineIndex < lineCount;
      lineIndex++
    ) {
      const isAtHunkBoundary = currentLine % hunkLineCount === 0;
      const currentHunk = Math.floor(currentLine / hunkLineCount);

      if (isAtHunkBoundary) {
        hunkOffsets[currentHunk] = absoluteLineTop - (fileTop + codeRegionTop);

        if (overflowCounter != null) {
          if (overflowCounter <= 0) {
            break;
          }
          overflowCounter--;
        }
      }

      const lineHeight = this.getLineHeight(lineIndex, false);

      // Track visible region
      if (absoluteLineTop > top - lineHeight && absoluteLineTop < bottom) {
        firstVisibleHunk ??= currentHunk;
      }

      // Start overflow when we are out of the viewport at a hunk boundary
      if (
        overflowCounter == null &&
        absoluteLineTop >= bottom &&
        isAtHunkBoundary
      ) {
        overflowCounter = overflowHunks;
      }

      currentLine++;
      absoluteLineTop += lineHeight;
    }

    // No visible lines found
    if (firstVisibleHunk == null) {
      if (measuredFileAnnotationVisible) {
        firstVisibleHunk = 0;
      } else {
        return {
          startingLine: 0,
          totalLines: 0,
          bufferBefore: 0,
          bufferAfter: fileHeight - headerRegion - paddingBottom,
        };
      }
    }

    // Start the slice at the first visible hunk: a window's worth of rows at
    // the base line height always reaches the bottom of the window from there,
    // whatever the rows really measure. Near the end of the file the start
    // moves back so the slice stays full.
    const maxStartHunk = Math.max(
      0,
      Math.ceil(lineCount / hunkLineCount) - totalHunks
    );
    const startHunk = Math.min(firstVisibleHunk, maxStartHunk);
    const startingLine = startHunk * hunkLineCount;

    // Use hunkOffsets array for efficient buffer calculations
    const codeBufferBefore = hunkOffsets[startHunk] ?? 0;
    const bufferBefore =
      startingLine === 0 ? 0 : fileAnnotationHeight + codeBufferBefore;

    // Calculate bufferAfter
    const finalHunkIndex = startHunk + totalHunks;
    const bufferAfter =
      finalHunkIndex < hunkOffsets.length
        ? codeRowsHeight - hunkOffsets[finalHunkIndex]
        : codeRowsHeight - (absoluteLineTop - fileTop - codeRegionTop);

    return {
      startingLine,
      totalLines,
      bufferBefore,
      bufferAfter: Math.max(0, bufferAfter),
    };
  }
}

function measureFileAnnotationHeight(
  content: HTMLElement,
  zoom: number
): number | undefined {
  let height: number | undefined;
  for (const child of content.children) {
    if (!(child instanceof HTMLElement)) {
      continue;
    }
    if (child.dataset.lineAnnotation !== FILE_ANNOTATION_DOM_KEY) {
      continue;
    }
    height = Math.max(height ?? 0, layoutHeight(child, zoom));
  }
  return height;
}
