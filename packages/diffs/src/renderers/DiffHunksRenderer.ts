import type { ElementContent, Element as HASTElement } from 'hast';

import {
  DEFAULT_COLLAPSED_CONTEXT_THRESHOLD,
  DEFAULT_EXPANDED_REGION,
  DEFAULT_RENDER_RANGE,
  DEFAULT_THEMES,
  DEFAULT_TOKENIZE_MAX_LENGTH,
} from '../constants';
import { areLanguagesAttached } from '../highlighter/languages/areLanguagesAttached';
import {
  getHighlighterIfLoaded,
  getSharedHighlighter,
  HighlighterDisposedError,
} from '../highlighter/shared_highlighter';
import { areThemesAttached } from '../highlighter/themes/areThemesAttached';
import {
  DiffLayout,
  type DiffLayoutInput,
  type DiffLayoutOptions,
} from '../layout/DiffLayout';
import {
  columnCells,
  type LayoutColumns,
  type LineDecoration,
  type LineKey,
  type RenderedLineContext,
  type RowKey,
  type SplitInjectedRowPlacement,
  type SplitLineDecorationProps,
  type UnifiedInjectedRowPlacement,
  type UnifiedLineDecorationProps,
} from '../layout/RowSpec';
import { DiffModel, type StartSessionOptions } from '../model/DiffModel';
import type {
  DiffModelChange,
  DocumentLineChange,
  DocumentLines,
} from '../model/types';
import { LineCuts, type LineExpansion } from '../rows/LineCuts';
import { RowSource } from '../rows/RowSource';
import type { SVGSpriteNames } from '../sprite';
import type {
  AnnotationLineMap,
  AnnotationSpan,
  BaseCodeOptions,
  BaseDiffOptions,
  BaseDiffOptionsWithDefaults,
  CustomPreProperties,
  DiffLineAnnotation,
  DiffsHighlighter,
  ExpandedHunksMap,
  ExpansionDirections,
  FileDiffMetadata,
  FileHeaderRenderMode,
  HighlightedToken,
  Hunk,
  HunkData,
  HunkExpansionRegion,
  LineTypes,
  RenderDiffOptions,
  RenderDiffResult,
  RenderedDiffASTCache,
  RenderRange,
  SemanticDiffFold,
  SupportedLanguages,
  ThemedDiffResult,
} from '../types';
import { addMissingRows } from '../utils/addMissingRows';
import { areDiffRenderOptionsEqual } from '../utils/areDiffRenderOptionsEqual';
import { areDiffTargetsEqual } from '../utils/areDiffTargetsEqual';
import { areRenderRangesEqual } from '../utils/areRenderRangesEqual';
import { areThemesEqual } from '../utils/areThemesEqual';
import { createAnnotationElement as createDefaultAnnotationElement } from '../utils/createAnnotationElement';
import { createContentColumn } from '../utils/createContentColumn';
import { createFileHeaderElement } from '../utils/createFileHeaderElement';
import { createPreElement } from '../utils/createPreElement';
import { endsWithNewline } from '../utils/endsWithNewline';
import { getFiletypeFromFileName } from '../utils/getFiletypeFromFileName';
import { getHighlighterOptions } from '../utils/getHighlighterOptions';
import { getHighlighterThemeStyles } from '../utils/getHighlighterThemeStyles';
import { getLineAnnotationName } from '../utils/getLineAnnotationName';
import { createGutterWrapper, createHastElement } from '../utils/hast_utils';
import { hastToHtml } from '../utils/hastToHtml';
import { isDefaultRenderRange } from '../utils/isDefaultRenderRange';
import { isDiffPlainText } from '../utils/isDiffPlainText';
import { renderDiffWithHighlighter } from '../utils/renderDiffWithHighlighter';
import { reportEditWithoutTokenTransformer } from '../utils/reportEditWithoutTokenTransformer';
import { resolvePreferredHighlighter } from '../utils/resolvePreferredHighlighter';
import { getSemanticDiffFocus } from '../utils/semanticDiffFocus';
import {
  createSemanticDiffLineLookup,
  getSemanticDiffLine,
  getSemanticLineIcon,
  type SemanticDiffLineLookup,
} from '../utils/semanticDiffLines';
import { growExpandedRegion } from '../utils/virtualDiffLayout';
import type { WorkerPoolManager } from '../worker';
import { isHandledWorkerPoolError } from '../worker/errors';
import { LocalHighlight } from './LocalHighlight';

interface GetRenderOptionsReturn {
  options: RenderDiffOptions;
  forceHighlight: boolean;
}

interface PendingHighlightResult extends RenderDiffResult {
  diff: FileDiffMetadata;
  highlighted: boolean;
}

interface DiffRenderCache extends RenderedDiffASTCache {
  // hydrate() describes DOM that already exists, even when no reusable AST
  // was available for that server-rendered content.
  hydrated?: boolean;
  // The lines the result's rows were highlighted for, by id and text, taken
  // when the result is stored for a diff being edited. Rows bind to these,
  // so later edits cannot pair a row with the wrong line.
  lines?: HighlightedLines;
}

// A row source with the highlight result and the model its rows are
// bound to.
interface BoundRowSource<TResult, TModel> {
  result: TResult;
  source: RowSource;
  model: TModel;
}

interface HighlightedLines {
  ids: readonly number[];
  texts: readonly string[];
}

export interface DiffHunksRendererOptions extends BaseDiffOptions {
  headerRenderMode?: FileHeaderRenderMode;
}

export interface DiffHunksRendererOptionsWithDefaults extends Omit<
  BaseDiffOptionsWithDefaults,
  'themeType'
> {
  headerRenderMode: FileHeaderRenderMode;
}

export type {
  InjectedRow,
  LineDecoration,
  RenderedLineContext,
  SplitInjectedRow,
  SplitInjectedRowPlacement,
  SplitLineDecorationProps,
  UnifiedInjectedRowPlacement,
  UnifiedLineDecorationProps,
} from '../layout/RowSpec';

export interface HunksRenderResult {
  fileDiff: FileDiffMetadata;
  /** The rows of each column, keyed, for patching the DOM by row. */
  columns: LayoutColumns;
  /**
   * True when every row was built anew, as after a new highlight result, so
   * writing the columns whole beats patching rows one by one.
   */
  allRowsChanged: boolean;
  /**
   * The rows that differ from the last result, per column, when an edit's
   * lines were the only change since it: the DOM patches these by key
   * instead of walking `columns`. Undefined when the window was laid out
   * anew.
   */
  patched: LayoutColumns | undefined;
  hunkData: HunkData[];
  preNode: HASTElement;
  headerElement: HASTElement | undefined;
  totalLines: number;
  themeStyles: string;
  baseThemeType: 'light' | 'dark' | undefined;
  rowCount: number;
  bufferBefore: number;
  bufferAfter: number;
}

// What a collapsed diff shows: its header and the theme's styles.
export interface CollapsedDiffRenderResult {
  headerElement: HASTElement | undefined;
  themeStyles: string;
  baseThemeType: 'light' | 'dark' | undefined;
}

interface SemanticLineCache {
  diff: FileDiffMetadata;
  lookup: SemanticDiffLineLookup;
}

let instanceId = -1;

export class DiffHunksRenderer<LAnnotation = undefined> {
  readonly __id: string = `diff-hunks-renderer:${++instanceId}`;

  // The latest diff requested by the component. The render cache may
  // intentionally keep displaying an older highlighted diff while this one
  // is highlighted in the background.
  private diff: FileDiffMetadata | undefined;
  private semanticLineCache: SemanticLineCache | undefined;
  // The semantic folds the reader opened, by first old line. Every other
  // fold of the diff is closed.
  private openSemanticFolds = new Set<number>();

  public readonly lineCuts: LineCuts = new LineCuts();
  private expandedHunks = new Map<number, HunkExpansionRegion>();

  // The annotations last given, so setLineAnnotations can tell an unchanged
  // list apart and keep the maps below as they are. The layout only patches
  // rows instead of walking when the maps are the same objects it read last
  // time, and the component passes a new list on every render.
  private annotationList: DiffLineAnnotation<LAnnotation>[] = [];
  private deletionAnnotations: AnnotationLineMap<LAnnotation> = {};
  private additionAnnotations: AnnotationLineMap<LAnnotation> = {};

  private computedLangs: SupportedLanguages[] = ['text'];
  private renderCache: DiffRenderCache | undefined;
  // Completed background work waits here until the next render can update its
  // DOM and layout together.
  private pendingHighlightResult: PendingHighlightResult | undefined;
  // Places rows for a render. Created on first use so subclass options are
  // in place, and kept so unchanged rows come back as the same objects.
  private layout: DiffLayout<LAnnotation> | undefined;
  // Where the rows of the rendered diff come from: the highlight result, plus
  // the tokens the editor sends for lines it has changed, keyed by line id.
  private rowSource: BoundRowSource<ThemedDiffResult, DiffModel> | undefined;
  // The DiffModel for the diff currently rendered. While an editor is
  // attached, this is the model its edits are applied to.
  private model: DiffModel | undefined;
  // True while an editor is attached. Rendering then stays on the main thread
  // with the token spans the editor reads, and the worker pool is left alone.
  private editSessionActive = false;
  private localHighlight?: LocalHighlight;

  constructor(
    public options: DiffHunksRendererOptions = { theme: DEFAULT_THEMES },
    private annotationSlotName: (
      annotation: DiffLineAnnotation<LAnnotation>
    ) => string = getLineAnnotationName,
    private onRenderUpdate?: () => unknown,
    private workerManager?: WorkerPoolManager | undefined
  ) {}

  public cleanUp(): void {
    this.endEditSession();
    this.recycle();
    this.lineCuts.clear();
    this.expandedHunks.clear();
    this.openSemanticFolds.clear();
    this.workerManager = undefined;
    this.onRenderUpdate = undefined;
  }

  public recycle(): void {
    this.localHighlight?.cancel();
    this.diff = undefined;
    this.semanticLineCache = undefined;
    if (this.editSessionActive) {
      this.workerManager?.cancelLocalThemeRender(this);
      // A recycled editor keeps its document and undo history while offscreen,
      // so its rows and model are kept with it.
      if (this.renderCache != null) {
        this.renderCache.renderRange = undefined;
      }
      this.pendingHighlightResult = undefined;
    } else {
      this.clearRenderCache();
    }
    this.annotationList = [];
    this.additionAnnotations = {};
    this.deletionAnnotations = {};
    this.workerManager?.cleanUpTasks(this);
  }

  /**
   * Starts editing `inputDiff`'s new file and returns the diff being edited,
   * a copy that edits change in place. Rows come from the input diff's
   * highlighted rows while a line is unchanged, and from the editor's tokens
   * once it has sent some.
   */
  public startEditSession(
    inputDiff: FileDiffMetadata,
    options: Omit<StartSessionOptions, 'parseDiffOptions'> = {}
  ): FileDiffMetadata {
    const model = DiffModel.startEditSession(inputDiff, {
      ...options,
      parseDiffOptions: this.options.parseDiffOptions,
    });
    const { rowSource } = this;
    const renderCache = this.promoteReadyResult(inputDiff) ?? this.renderCache;
    this.editSessionActive = true;
    this.model = model;
    this.diff = model.diff;
    this.pendingHighlightResult = undefined;
    const { options: renderOptions } = this.getRenderOptions(model.diff);
    // Reuse the input diff's highlighted rows when the session starts from the
    // input's own lines and the rows carry the token spans the editor reads;
    // otherwise the edited diff is highlighted again on its first render.
    if (
      renderCache?.result != null &&
      renderCache.highlighted &&
      model.diff.additionLines === inputDiff.additionLines &&
      areDiffTargetsEqual(renderCache.diff, inputDiff) &&
      areDiffRenderOptionsEqual(renderCache.options, renderOptions)
    ) {
      const { result } = renderCache;
      const lines = {
        ids: model.lineIds(),
        texts: model.diff.additionLines.slice(),
      };
      this.renderCache = {
        diff: model.diff,
        options: renderOptions,
        highlighted: true,
        result,
        renderRange: renderCache.renderRange,
        lines,
      };
      // The rows on screen become the session's rows, keyed by its line ids,
      // so its first render changes nothing.
      if (rowSource != null && rowSource.result === result) {
        rowSource.source.setHighlightRows({
          deletionRows: result.code.deletionLines,
          additionRows: result.code.additionLines,
          additionLines: lines.texts,
          lineIds: lines.ids,
        });
        this.layout?.invalidateLines();
        rowSource.model = model;
      } else {
        this.rowSource = undefined;
      }
    } else {
      if (
        renderCache != null &&
        renderCache.options.useTokenTransformer !== true
      ) {
        reportEditWithoutTokenTransformer(model.diff.name);
      }
      this.renderCache = undefined;
      this.rowSource = undefined;
    }
    return model.diff;
  }

  // Returns the render cache a ready highlight result for `diff` would give,
  // or undefined when none is ready. Read before a session starts, since a
  // session does not look at the pool's results.
  private promoteReadyResult(
    diff: FileDiffMetadata
  ): DiffRenderCache | undefined {
    const { options } = this.getRenderOptions(diff);
    const ready = this.getReadyRenderResult(diff, options);
    return ready != null
      ? { ...ready, diff, renderRange: undefined }
      : undefined;
  }

  /**
   * Applies one change of the editor's document to the diff being edited,
   * with the tokens the editor produced for it. Returns what changed besides
   * the text: the line delta and whether collapsed regions moved.
   */
  public applyChange(
    change: DocumentLineChange,
    document: DocumentLines,
    tokens?: ReadonlyMap<number, HighlightedToken[]>
  ): DiffModelChange {
    const model = this.requireSession();
    const result = model.applyChange(change, document, {
      parseDiffOptions: this.options.parseDiffOptions,
      expandedHunks: this.expandedHunks,
    });
    this.expandedHunks = result.expandedHunks;
    if (result.removedLineIds.length > 0) {
      this.editSessionRows(model).source.forgetLines(result.removedLineIds);
      this.layout?.forgetLines(result.removedLineIds);
    }
    // Rows move, appear or change type when the line count or the hunks
    // change, when collapsed regions move, or when a batch removed lines and
    // added others at the same count; otherwise the changed lines' rows and
    // their pairs' are the only ones that differ.
    if (
      result.lineDelta !== 0 ||
      result.removedLineIds.length > 0 ||
      result.regionsChanged ||
      result.hunksChanged
    ) {
      this.layout?.invalidateLines();
    } else {
      this.layout?.markLines(result.changedLines);
    }
    if (tokens != null) {
      this.setTokens(tokens);
    }
    return result;
  }

  /**
   * Stores tokens the editor produced in the background. Returns the lines
   * whose rows changed.
   */
  public setTokens(tokens: ReadonlyMap<number, HighlightedToken[]>): number[] {
    const model = this.requireSession();
    const rows = this.editSessionRows(model).source;
    const changed: number[] = [];
    for (const [line, lineTokens] of tokens) {
      if (rows.setTokens(model.lineId(line), lineTokens)) {
        changed.push(line);
      }
    }
    this.layout?.markLines(changed);
    return changed;
  }

  /** The key of the row showing a line of the editor's document. */
  public lineKey(line: number): LineKey | undefined {
    const model = this.requireSession();
    return line >= 0 && line < model.lineCount
      ? `a${model.lineId(line)}`
      : undefined;
  }

  /** The document line a row key shows, or undefined for other rows. */
  public lineOfKey(key: RowKey): number | undefined {
    const model = this.requireSession();
    return key.startsWith('a') ? model.lineOf(Number(key.slice(1))) : undefined;
  }

  /**
   * The document line where editing continues from an old-file line number
   * (a read-only row's `data-line`), or undefined outside every hunk.
   */
  public editLineFor(deletionLineNumber: number): number | undefined {
    return this.requireSession().editLineFor(deletionLineNumber);
  }

  /**
   * Called when the editor detaches. Recomputes the hunks as a fresh diff of
   * the final text would, keeping context the user expanded, then leaves
   * edit mode. The rows stay until another diff renders. Returns whether the
   * hunks changed.
   */
  public endEditSession(): boolean {
    const model = this.editSessionActive ? this.model : undefined;
    let changed = false;
    if (model != null) {
      const { collapsedContextThreshold } = this.getOptionsWithDefaults();
      const finished = model.finish(collapsedContextThreshold, {
        parseDiffOptions: this.options.parseDiffOptions,
        expandedHunks: this.expandedHunks,
      });
      changed = finished.changed;
      this.expandedHunks = finished.expandedHunks;
    }
    this.editSessionActive = false;
    this.pendingHighlightResult = undefined;
    if (this.diff == null) {
      this.clearRenderCache();
    }
    return changed;
  }

  private requireSession(): DiffModel {
    const { model } = this;
    if (!this.editSessionActive || model == null || !model.live) {
      throw new Error('DiffHunksRenderer: no edit session is active');
    }
    return model;
  }

  // The session's row source. Until a highlight result exists it is empty,
  // so rows come from the editor's tokens and the diff's text, and its empty
  // result has no theme styles to replace the ones already applied.
  private editSessionRows(
    model: DiffModel
  ): BoundRowSource<ThemedDiffResult, DiffModel> {
    const { rowSource } = this;
    if (rowSource != null && rowSource.model === model) {
      return rowSource;
    }
    const source = new RowSource({
      deletionRows: [],
      additionRows: [],
      additionLines: [],
      lineIds: [],
    });
    return (this.rowSource = {
      result: {
        code: { additionLines: [], deletionLines: [] },
        themeStyles: '',
        baseThemeType: undefined,
      },
      source,
      model,
    });
  }

  /**
   * Whether the rows on screen are ones the editor can update in place: laid
   * out from a highlighted result that carries the token spans it reads.
   */
  public editorRenderReady(): boolean {
    const { renderCache, rowSource } = this;
    return (
      renderCache?.options.useTokenTransformer === true &&
      renderCache.highlighted &&
      renderCache.result != null &&
      rowSource?.result === renderCache.result
    );
  }

  // An edit session renders the empty line after the new file's final line
  // break as a row of its own.
  public includesTrailingNewline(): boolean {
    return this.editSessionActive;
  }

  // Whether the diff gets that row: a session is active and the new file
  // ends with a line break.
  public hasTrailingNewlineRow(diff: FileDiffMetadata): boolean {
    return this.includesTrailingNewline() && endsWithNewline(diff, 'additions');
  }

  // "No newline at end of file" markers are hidden while editing.
  public showsNoNewlineMarkers(): boolean {
    return !this.editSessionActive;
  }

  /**
   * Re-highlights the current diff in the background and stages the fresh
   * result for the next render. Needed after an edit session's exit recompute:
   * session passes plain-fill shifted lines in the cached result, and the
   * recompute mutates the keyless session diff in place, so object identity
   * alone would otherwise treat the stale highlight as current forever. The
   * current result — content-correct, mostly highlighted — keeps rendering
   * until the fresh one is promoted, so no interim paint drops highlighting.
   */
  public refreshHighlightedResult(): Promise<void> {
    const { diff, renderCache, workerManager } = this;
    if (
      diff == null ||
      renderCache == null ||
      !areDiffTargetsEqual(renderCache.diff, diff) ||
      isDiffPlainText(diff) ||
      isDiffMassive(diff, this.getTokenizeMaxLength())
    ) {
      return Promise.resolve();
    }
    // The pool's diff cache is keyed by cacheKey, so a worker refresh needs
    // one; a keyless diff uses the local highlighter fallback below instead.
    if (
      !this.editSessionActive &&
      workerManager?.isWorkingPool() === true &&
      diff.cacheKey != null
    ) {
      workerManager.evictDiffFromCache(diff.cacheKey);
      return workerManager
        .primeDiffHighlightCache(diff)
        .then(() => {
          this.applyRefreshedResult(
            diff,
            workerManager.getDiffResultCache(diff)
          );
        })
        .catch((error: unknown) => {
          // A canceled prime leaves the current result in place.
          if (!isHandledWorkerPoolError(error)) {
            this.onHighlightError(error);
          }
        });
    }
    return this.asyncHighlight(diff)
      .then((fresh) => this.applyRefreshedResult(diff, fresh))
      .catch((error: unknown) => this.onHighlightError(error));
  }

  // Holds a freshly highlighted result for the next render transaction, unless
  // the renderer moved on while the highlight ran (new diff, options change,
  // or a new edit session whose passes the fresh result wouldn't reflect).
  private applyRefreshedResult(
    diff: FileDiffMetadata,
    fresh: RenderDiffResult | undefined
  ): void {
    const { diff: currentDiff, renderCache } = this;
    if (
      fresh == null ||
      currentDiff == null ||
      renderCache == null ||
      !areDiffTargetsEqual(currentDiff, diff) ||
      !areDiffTargetsEqual(renderCache.diff, diff) ||
      this.editSessionActive
    ) {
      return;
    }
    const { options } = this.getRenderOptions(currentDiff);
    if (!areDiffRenderOptionsEqual(options, fresh.options)) {
      return;
    }
    this.pendingHighlightResult = {
      diff: currentDiff,
      options: fresh.options,
      highlighted: true,
      result: fresh.result,
    };
    this.onRenderUpdate?.();
  }

  public get diffCache(): FileDiffMetadata | undefined {
    return this.renderCache?.diff ?? this.diff;
  }

  private waitForLocalTheme(langs: SupportedLanguages[] = []): boolean {
    const { workerManager, onRenderUpdate, diff } = this;
    if (onRenderUpdate == null) {
      return false;
    }
    if (workerManager != null) {
      return workerManager.renderWhenLocalThemeLoads(
        this,
        onRenderUpdate,
        langs
      );
    }
    if (langs.length === 0 || this.renderCache?.hydrated === true) {
      return false;
    }

    const { theme } = this.options;
    this.localHighlight ??= new LocalHighlight();
    this.localHighlight.start(
      getHighlighterOptions(langs, this.options),
      this,
      () =>
        !this.editSessionActive &&
        areDiffTargetsEqual(this.diff, diff) &&
        areThemesEqual(this.options.theme, theme)
    );
    return true;
  }

  public clearRenderCache(): void {
    this.localHighlight?.cancel();
    this.workerManager?.cancelLocalThemeRender(this);
    this.renderCache = undefined;
    this.pendingHighlightResult = undefined;
    this.layout = undefined;
    if (this.editSessionActive) {
      // Rows built from the editor's tokens carry one theme; the highlight
      // that follows replaces them.
      this.rowSource?.source.forgetTokens();
    } else {
      this.rowSource = undefined;
      this.model = undefined;
    }
  }

  public expandLine(target: LineExpansion): void {
    this.lineCuts.expand(target);
    this.layout?.invalidateLines();
  }

  public setOptions(options: DiffHunksRendererOptions): void {
    this.options = options;
  }

  public mergeOptions(options: Partial<DiffHunksRendererOptions>): void {
    this.options = { ...this.options, ...options };
  }

  public expandHunk(
    index: number,
    direction: ExpansionDirections,
    expansionLineCount: number = this.getOptionsWithDefaults()
      .expansionLineCount
  ): void {
    this.expandedHunks.set(
      index,
      growExpandedRegion(
        this.expandedHunks.get(index),
        direction,
        expansionLineCount
      )
    );
    this.handleExpansionChange();
  }

  // Runs after the expansion state changes, however it changed.
  private handleExpansionChange(): void {
    // If we expand from a partial diff, there's nothing to invalidate now,
    // we'll wait till we're done with the fetch, which will then clear out the
    // necessary caches
    if (this.diff?.isPartial === true) {
      return;
    }
    // NOTE(amadeus): If our render cache is not highlighted, we need to clear
    // it, otherwise we won't have the correct AST lines. Clearing is safe
    // mid-edit-session even though the dirty cache carries live edits: both
    // session hunk-update paths keep diff.additionLines current every pass,
    // so the rebuilt AST reproduces the live document.
    if (this.renderCache?.highlighted !== true) {
      this.clearRenderCache();
    }
    // The expansion moves rows, and the layout cannot see that on its own.
    this.layout?.invalidateLines();
  }

  public toggleSemanticFold(start: number): void {
    const { openSemanticFolds } = this;
    if (!openSemanticFolds.delete(start)) {
      openSemanticFolds.add(start);
    }
    // A plain windowed result only holds the lines its window showed, and
    // toggling changes which lines that is, so it is built again.
    if (this.renderCache?.highlighted !== true) {
      this.clearRenderCache();
    }
    // Toggling moves rows; the set is changed in place, so the layout cannot
    // see that on its own.
    this.layout?.invalidateLines();
  }

  public getExpandedHunk(hunkIndex: number): HunkExpansionRegion {
    return this.expandedHunks.get(hunkIndex) ?? DEFAULT_EXPANDED_REGION;
  }

  public getExpandedHunksMap(): ExpandedHunksMap {
    return this.expandedHunks;
  }

  /** The semantic folds the reader opened, by first old line. */
  public getOpenSemanticFolds(): ReadonlySet<number> {
    return this.openSemanticFolds;
  }

  /** Closes every semantic fold again. */
  public clearOpenSemanticFolds(): void {
    this.openSemanticFolds.clear();
  }

  /** Replace the whole expansion state, such as with a pending one. */
  public setExpandedHunksMap(expandedHunks: ExpandedHunksMap): void {
    this.expandedHunks = expandedHunks;
    this.handleExpansionChange();
  }

  public setLineAnnotations(
    lineAnnotations: DiffLineAnnotation<LAnnotation>[]
  ): void {
    const { annotationList } = this;
    if (
      lineAnnotations === annotationList ||
      (lineAnnotations.length === 0 && annotationList.length === 0)
    ) {
      return;
    }
    this.annotationList = lineAnnotations;
    this.additionAnnotations = {};
    this.deletionAnnotations = {};
    for (const annotation of lineAnnotations) {
      const map = ((): AnnotationLineMap<LAnnotation> => {
        switch (annotation.side) {
          case 'deletions':
            return this.deletionAnnotations;
          case 'additions':
            return this.additionAnnotations;
        }
      })();
      const arr = map[annotation.lineNumber] ?? [];
      map[annotation.lineNumber] = arr;
      arr.push(annotation);
    }
  }

  // Reuse the prepared source ranges as the viewport or diff style changes.
  private prepareSemanticLines(diff: FileDiffMetadata): void {
    const { semanticOperations } = diff;
    if (semanticOperations == null) {
      this.semanticLineCache = undefined;
      this.openSemanticFolds.clear();
      return;
    }
    const { semanticLineCache: cached } = this;
    // If we've already computed the semantic lookup, based whether diff has
    // changed or not, lets early return if we've done the work before
    if (
      cached != null &&
      (((cached.diff.cacheKey != null || diff.cacheKey != null) &&
        cached.diff.cacheKey === diff.cacheKey) ||
        cached.diff === diff)
    ) {
      return;
    }
    // A diff that replaces another starts with its folds closed. A recycled
    // renderer comes back to the diff it had, so its open folds stay.
    if (cached != null) {
      this.openSemanticFolds.clear();
    }
    this.semanticLineCache = {
      diff,
      lookup: createSemanticDiffLineLookup(semanticOperations),
    };
  }

  // The decoration of a semantic fold's first old line, which the fold's row
  // shares while closed so closing keeps the same icon. The line shows the
  // moved icon when the icon rules gave it none, since it carries the toggle.
  public getSemanticFoldDecoration(
    fold: SemanticDiffFold
  ): LineDecoration & { gutterIcon: SVGSpriteNames } {
    const decoration = this.getSplitLineDecoration({
      side: 'deletions',
      type: 'change',
      lineNumber: fold.old.start,
    });
    return {
      ...decoration,
      gutterIcon: decoration.gutterIcon ?? 'diffs-icon-symbol-moved-duo',
    };
  }

  // Use semantic line types when supplied; keep hunk types for unclassified
  // blank lines. Unclassified code can be in change blocks just for alignment.
  private getSourceLineDecoration(
    hunkLineType: LineTypes,
    side: 'additions' | 'deletions',
    lineNumber: number | undefined
  ): LineDecoration {
    const { semanticLineCache } = this;
    if (semanticLineCache == null || lineNumber == null) {
      return {
        gutterLineType: hunkLineType,
        contentProperties: { 'data-line-type': hunkLineType },
      };
    }
    const line = getSemanticDiffLine(
      semanticLineCache.lookup,
      side,
      lineNumber
    );
    // Only owned lines take a semantic color; the converter owns every changed
    // line, blank lines included, so an unowned line is context.
    if (line == null) {
      const lineType =
        hunkLineType === 'context-expanded' ? 'context-expanded' : 'context';
      return {
        gutterLineType: lineType,
        contentProperties: { 'data-line-type': lineType },
      };
    }
    return {
      gutterLineType: line.lineType,
      gutterIcon:
        line.showsIcon && line.start === lineNumber
          ? getSemanticLineIcon(line.lineType, side)
          : undefined,
      contentProperties: { 'data-line-type': line.lineType },
    };
  }

  // The decoration and injected-row hooks feed the layout, which reuses rows
  // whose inputs are the same values as last render. What they return is
  // treated as immutable once returned; return a new object to change a row.
  public getUnifiedLineDecoration({
    lineType,
    additionLineNumber,
    deletionLineNumber,
  }: UnifiedLineDecorationProps): LineDecoration {
    return this.getSourceLineDecoration(
      lineType,
      additionLineNumber != null ? 'additions' : 'deletions',
      additionLineNumber ?? deletionLineNumber
    );
  }

  // A "No newline at end of file" row trails its side's last line in the hunk,
  // so it takes that line's type: the hunk's change type, or the semantic type
  // of the region the line ends. This keeps a semantic region's background and
  // gutter bar running through the no-newline row.
  public getNoNewlineLineType(
    type: SplitLineDecorationProps['type'],
    side: 'additions' | 'deletions',
    hunk: Hunk | undefined
  ): LineTypes {
    if (hunk == null) {
      throw new Error(
        'DiffHunksRenderer.getNoNewlineLineType: a no-newline row must belong to a hunk'
      );
    }
    const hunkLineType: LineTypes =
      type !== 'change'
        ? type
        : side === 'deletions'
          ? 'change-deletion'
          : 'change-addition';
    const lastLine =
      side === 'deletions'
        ? hunk.deletionStart + hunk.deletionCount - 1
        : hunk.additionStart + hunk.additionCount - 1;
    return this.getSourceLineDecoration(hunkLineType, side, lastLine)
      .gutterLineType;
  }

  public getSplitLineDecoration({
    side,
    type,
    lineNumber,
  }: SplitLineDecorationProps): LineDecoration {
    const lineType: LineTypes =
      type === 'change'
        ? side === 'deletions'
          ? 'change-deletion'
          : 'change-addition'
        : type;
    return this.getSourceLineDecoration(lineType, side, lineNumber);
  }

  // An annotation row; a line type styles it like the line it sits under.
  public createAnnotationElement(
    span: AnnotationSpan,
    lineType?: LineTypes
  ): HASTElement {
    return createDefaultAnnotationElement(span, lineType);
  }

  // Unified hook returns extra rows that render before/after the current line.
  public getUnifiedInjectedRowsForLine?(
    ctx: RenderedLineContext
  ): UnifiedInjectedRowPlacement | undefined;

  // Split hook returns extra rows per side before/after the current line.
  public getSplitInjectedRowsForLine?(
    ctx: RenderedLineContext
  ): SplitInjectedRowPlacement | undefined;

  protected getOptionsWithDefaults(): DiffHunksRendererOptionsWithDefaults {
    const {
      diffIndicators = 'bars',
      diffStyle = 'split',
      disableBackground = false,
      disableFileHeader = false,
      disableLineNumbers = false,
      disableVirtualizationBuffers = false,
      collapsed = false,
      expandUnchanged = false,
      collapsedContextThreshold = DEFAULT_COLLAPSED_CONTEXT_THRESHOLD,
      expansionLineCount = 100,
      hunkSeparators = 'line-info',
      lineDiffType = 'word-alt',
      maxLineDiffLength = 1000,
      overflow = 'scroll',
      stickyHeader = false,
      theme = DEFAULT_THEMES,
      headerRenderMode = 'default',
      tokenizeMaxLineLength = 1000,
      tokenizeMaxLength = DEFAULT_TOKENIZE_MAX_LENGTH,
      useTokenTransformer = false,
      useCSSClasses = false,
    } = this.options;
    return {
      diffIndicators,
      diffStyle,
      disableBackground,
      disableFileHeader,
      disableLineNumbers,
      disableVirtualizationBuffers,
      collapsed,
      expandUnchanged,
      collapsedContextThreshold,
      expansionLineCount,
      hunkSeparators,
      lineDiffType,
      maxLineDiffLength,
      overflow,
      stickyHeader,
      theme: this.workerManager?.getDiffRenderOptions().theme ?? theme,
      headerRenderMode,
      tokenizeMaxLineLength,
      tokenizeMaxLength,
      useTokenTransformer,
      useCSSClasses,
    };
  }

  public initializeHighlighter(
    langs: SupportedLanguages[] = this.computedLangs
  ): Promise<DiffsHighlighter> {
    return getSharedHighlighter(
      getHighlighterOptions(langs, {
        theme: this.getLocalHighlightTheme(),
        preferredHighlighter: resolvePreferredHighlighter(
          this.workerManager,
          this.options
        ),
      })
    );
  }

  public hydrate(diff: FileDiffMetadata | undefined): void {
    if (diff == null) {
      return;
    }
    this.diff = diff;
    this.prepareSemanticLines(diff);
    const { options } = this.getRenderOptions(diff);
    const massiveDiff = isDiffMassive(diff, this.getTokenizeMaxLength());
    let cache = this.workerManager?.getDiffResultCache(diff);
    if (cache != null && !areDiffRenderOptionsEqual(options, cache.options)) {
      cache = undefined;
    }
    this.renderCache ??= {
      diff,
      hydrated: true,
      highlighted: !massiveDiff && !isDiffPlainText(diff),
      options,
      result: massiveDiff ? undefined : cache?.result,
      renderRange: undefined,
    };
    const workerManager = this.getHighlightWorkerManager(diff);
    if (workerManager != null) {
      if (this.renderCache.result == null && !massiveDiff) {
        // We should only kick off a preload of the AST if we have a WorkerPool
        workerManager.highlightDiffAST(this, this.diff);
      }
    }
    // Lets attempt to get the highlighter/languages ready immediately, unless
    // deferHydrationHighlight defers it to the first render that needs it
    else if (
      this.options.deferHydrationHighlight !== true &&
      getHighlighterIfLoaded({ theme: this.getLocalHighlightTheme() }) == null
    ) {
      this.computedLangs = getDiffLanguages(diff);
      void this.initializeHighlighter().catch((error: unknown) => {
        if (!(error instanceof HighlighterDisposedError)) {
          this.onHighlightError(error);
        }
      });
    }
  }

  /**
   * Whether a session started now would throw away a pool highlight that is
   * still on its way: the pool highlights `diff` with the token spans the
   * editor reads, and that result is neither rendered nor ready to render.
   * The pool task is joined through the diff's cache key, so a diff without
   * one is never waited on, and neither is one the pool already refused: a
   * session highlights that diff locally, as a read-only render of it stays
   * plain.
   */
  public awaitsPoolHighlight(diff: FileDiffMetadata): boolean {
    const workerManager = this.getHighlightWorkerManager(diff);
    if (
      workerManager == null ||
      diff.cacheKey == null ||
      workerManager.didHighlightFail(diff)
    ) {
      return false;
    }
    const options = workerManager.getDiffRenderOptions();
    return (
      options.useTokenTransformer === true &&
      (diff.additionLines.length > 0 || diff.deletionLines.length > 0) &&
      !isDiffPlainText(diff) &&
      !isDiffMassive(diff, this.getTokenizeMaxLength()) &&
      !this.hasHighlightedRenderCache(diff, options) &&
      this.getReadyRenderResult(diff, options) == null
    );
  }

  // Returns the pool when there's a valid worker AND we should use it
  private getHighlightWorkerManager(
    diff: FileDiffMetadata
  ): WorkerPoolManager | undefined {
    const { editSessionActive, workerManager } = this;
    return !editSessionActive &&
      workerManager?.isWorkingPool() === true &&
      !workerManager.shouldHighlightOnMainThread(diff)
      ? workerManager
      : undefined;
  }

  private cacheHighlightResult(
    diff: FileDiffMetadata,
    renderResult: RenderDiffResult
  ): void {
    const { editSessionActive, workerManager } = this;
    if (!editSessionActive && workerManager?.isWorkingPool() === true) {
      workerManager.setDiffResultCache(diff.cacheKey, renderResult);
    }
  }

  private getLocalHighlightTheme(): RenderDiffOptions['theme'] {
    return (
      this.workerManager?.getDiffRenderOptions().theme ??
      this.options.theme ??
      DEFAULT_THEMES
    );
  }

  // The length this renderer cuts long lines at: the highlighter's line limit.
  // Infinity when nothing is cut: the limit is off, or the item is being
  // edited and every line shows whole.
  public getLineCutLength(options: BaseCodeOptions = this.options): number {
    if (this.editSessionActive) {
      return Infinity;
    }
    const { tokenizeMaxLineLength = 1000 } =
      this.getEffectiveCodeOptions(options);
    return tokenizeMaxLineLength > 0 ? tokenizeMaxLineLength : Infinity;
  }

  public getEffectiveCodeOptions(
    options: BaseCodeOptions = this.options
  ): Pick<BaseCodeOptions, 'theme' | 'tokenizeMaxLineLength'> {
    const poolOptions = this.workerManager?.getDiffRenderOptions();
    return {
      theme: poolOptions?.theme ?? this.options.theme ?? DEFAULT_THEMES,
      tokenizeMaxLineLength:
        poolOptions?.tokenizeMaxLineLength ?? options.tokenizeMaxLineLength,
    };
  }

  private getRenderOptions(diff: FileDiffMetadata): GetRenderOptionsReturn {
    const options: RenderDiffOptions = (() => {
      if (this.workerManager != null) {
        const poolOptions = this.workerManager.getDiffRenderOptions();
        // Active edit sessions require `useTokenTransformer: true`
        if (
          this.editSessionActive &&
          poolOptions.useTokenTransformer !== true
        ) {
          return { ...poolOptions, useTokenTransformer: true };
        }
        return poolOptions;
      }
      const { theme, tokenizeMaxLineLength, lineDiffType, maxLineDiffLength } =
        this.getOptionsWithDefaults();
      return {
        theme,
        useTokenTransformer:
          this.editSessionActive || this.options.useTokenTransformer === true,
        tokenizeMaxLineLength,
        lineDiffType,
        preferredDiffLib: this.options.parseDiffOptions?.preferredDiffLib,
        maxLineDiffLength,
      };
    })();
    this.getOptionsWithDefaults();
    const { renderCache } = this;
    if (renderCache?.result == null) {
      return { options, forceHighlight: true };
    }
    if (
      !areDiffTargetsEqual(diff, renderCache.diff) ||
      !areDiffRenderOptionsEqual(options, renderCache.options)
    ) {
      return { options, forceHighlight: true };
    }
    return { options, forceHighlight: false };
  }

  /**
   * Returns the diff that the next synchronous render can commit without
   * changing the renderer's current diff or render cache. Components use this
   * to prepare state that must match the following DOM render.
   */
  public getDiffForNextRender(diff: FileDiffMetadata): FileDiffMetadata {
    const { options } = this.getRenderOptions(diff);
    if (this.getReadyRenderResult(diff, options) != null) {
      return diff;
    }

    if (this.renderCache == null) {
      return diff;
    }
    if (areDiffTargetsEqual(this.renderCache.diff, diff)) {
      return this.renderCache.diff;
    }

    const hasContent =
      diff.additionLines.length > 0 || diff.deletionLines.length > 0;
    const forcePlainText =
      !hasContent ||
      isDiffPlainText(diff) ||
      isDiffMassive(diff, this.getTokenizeMaxLength());
    return this.canRenderDiff(diff, options, forcePlainText)
      ? diff
      : this.renderCache.diff;
  }

  private canRenderDiff(
    diff: FileDiffMetadata,
    options: RenderDiffOptions,
    forcePlainText: boolean
  ): boolean {
    const { renderCache } = this;
    if (renderCache == null || areDiffTargetsEqual(renderCache.diff, diff)) {
      return true;
    }
    if (forcePlainText) {
      return (
        (renderCache.result == null && renderCache.hydrated !== true) ||
        (this.workerManager?.isWorkingPool() === true &&
          !this.workerManager.shouldHighlightOnMainThread(diff)) ||
        getHighlighterIfLoaded({ theme: options.theme }) != null
      );
    }
    // Hydration has highlighted DOM without a local AST. It is still active
    // rendered content and must remain visible while a non-plain replacement
    // is prepared.
    if (renderCache.result == null && renderCache.hydrated !== true) {
      return true;
    }

    if (this.getHighlightWorkerManager(diff) != null) {
      return !renderCache.highlighted;
    }

    return getHighlighterIfLoaded({ theme: options.theme }) != null;
  }

  // Renders what a collapsed diff shows: its header and the theme's styles.
  // None of the diff's lines are on screen, so no rows are built and nothing
  // is highlighted. Returns undefined until the theme has loaded, and asks for
  // another render once it has.
  public renderCollapsed(
    diff: FileDiffMetadata
  ): CollapsedDiffRenderResult | undefined {
    this.localHighlight?.cancel();
    this.workerManager?.cancelLocalThemeRender(this);
    this.diff = diff;
    // Two kinds of cached state do not outlast a collapse. Rows of another
    // diff are only kept while they are on screen, waiting for this diff's
    // highlight. Hydrated content exists only as prerendered DOM, which
    // collapsing removes.
    const { renderCache } = this;
    if (
      renderCache != null &&
      (!areDiffTargetsEqual(renderCache.diff, diff) ||
        (renderCache.hydrated === true && renderCache.result == null))
    ) {
      this.clearRenderCache();
    }
    const theme = this.getLocalHighlightTheme();
    const highlighter = getHighlighterIfLoaded({ theme });
    if (highlighter == null) {
      void this.initializeHighlighter(['text'])
        .then(() => this.onRenderUpdate?.())
        .catch((error: unknown) => {
          if (!(error instanceof HighlighterDisposedError)) {
            this.onHighlightError(error);
          }
        });
      return undefined;
    }
    const { disableFileHeader = false } = this.options;
    return {
      headerElement: disableFileHeader ? undefined : this.renderHeader(diff),
      themeStyles: getHighlighterThemeStyles({ theme, highlighter }),
      baseThemeType:
        typeof theme === 'string'
          ? highlighter.getTheme(theme).type
          : undefined,
    };
  }

  public renderDiff(
    diff: FileDiffMetadata | undefined = this.diff,
    renderRange: RenderRange = DEFAULT_RENDER_RANGE
  ): HunksRenderResult | undefined {
    this.diff = diff;
    if (diff == null) {
      this.pendingHighlightResult = undefined;
      return undefined;
    }
    const { expandUnchanged, collapsedContextThreshold } =
      this.getOptionsWithDefaults();
    let { options, forceHighlight } = this.getRenderOptions(diff);
    const readyResult = this.getReadyRenderResult(diff, options);
    this.pendingHighlightResult = undefined;
    if (readyResult != null) {
      this.renderCache = {
        ...readyResult,
        diff,
        renderRange: undefined,
        lines: this.lineSnapshot(diff),
      };
      forceHighlight = false;
    }
    this.renderCache ??= {
      diff,
      highlighted: false,
      options,
      result: undefined,
      renderRange: undefined,
    };
    const hasContent =
      diff.additionLines.length > 0 || diff.deletionLines.length > 0;
    const forcePlainText =
      !hasContent ||
      isDiffPlainText(diff) ||
      isDiffMassive(diff, this.getTokenizeMaxLength());
    const canRenderDiff = this.canRenderDiff(diff, options, forcePlainText);
    const newContent = !areDiffTargetsEqual(diff, this.renderCache.diff);
    const newRenderRange = !areRenderRangesEqual(
      this.renderCache.renderRange,
      renderRange
    );
    const workerManager = this.getHighlightWorkerManager(diff);
    if (workerManager != null) {
      // Hydration has highlighted DOM but no local AST. Keep that DOM until
      // its corresponding worker result is ready.
      const preserveHydratedContent =
        this.renderCache.result == null &&
        this.renderCache.highlighted &&
        !forcePlainText &&
        !newContent &&
        isDefaultRenderRange(renderRange);
      if (
        canRenderDiff &&
        !preserveHydratedContent &&
        (forcePlainText ||
          this.renderCache.result == null ||
          (!this.renderCache.highlighted && (newContent || newRenderRange)))
      ) {
        this.renderCache.diff = diff;
        this.renderCache.options = options;
        this.renderCache.highlighted = false;
        if (
          this.renderCache.result == null ||
          newContent ||
          newRenderRange ||
          forceHighlight
        ) {
          const windowResult = workerManager.getPlainDiffAST(
            diff,
            renderRange.startingLine,
            renderRange.totalLines,
            // If we aren't using a windowed render, then we need to render
            // everything
            isDefaultRenderRange(renderRange)
              ? true
              : expandUnchanged
                ? true
                : this.expandedHunks,
            collapsedContextThreshold,
            this.openSemanticFolds
          );
          if (windowResult == null) {
            this.waitForLocalTheme();
          }
          // A plain result for the same diff keeps its rows as the window
          // moves, so rows that stay on screen stay the same objects.
          const { result: currentResult } = this.renderCache;
          const nextResult =
            currentResult != null &&
            windowResult != null &&
            !newContent &&
            !forceHighlight
              ? addPlainRows(currentResult, windowResult)
              : windowResult;
          if (nextResult !== currentResult) {
            this.renderCache.lines = this.lineSnapshot(diff);
          }
          this.renderCache.result = nextResult;
        }
        this.renderCache.renderRange = renderRange;
      }

      // Should we kick off an async highlight process
      if (
        !forcePlainText &&
        hasContent &&
        (!this.renderCache.highlighted || forceHighlight)
      ) {
        workerManager.highlightDiffAST(this, diff);
      }
    } else {
      this.computedLangs = getDiffLanguages(diff);
      const highlighter = getHighlighterIfLoaded();
      const hasThemes =
        highlighter != null && areThemesAttached(options.theme, highlighter);
      const hasLangs =
        highlighter != null &&
        areLanguagesAttached(this.computedLangs, highlighter);
      const canHighlight = !forcePlainText && hasLangs;
      const lazyLineAST = Number.isFinite(renderRange.totalLines);

      if (
        canRenderDiff &&
        highlighter != null &&
        hasThemes &&
        (forceHighlight ||
          (!this.renderCache.highlighted && canHighlight) ||
          this.renderCache.result == null)
      ) {
        const { result, options } = this.renderDiffWithHighlighter(
          diff,
          highlighter,
          forcePlainText || !hasLangs,
          lazyLineAST
        );
        this.renderCache = {
          diff,
          options,
          highlighted: canHighlight,
          result,
          renderRange: undefined,
          lines: this.lineSnapshot(diff),
        };
        if (canHighlight) {
          this.cacheHighlightResult(diff, { result, options });
        }
      }

      if (hasThemes && (forcePlainText || hasLangs)) {
        this.localHighlight?.cancel();
      } else if (this.localHighlight?.handlesRender(hasThemes) !== true) {
        // A blank view can show plain text as soon as the theme is ready.
        // Hydrated syntax and editor rows keep their usual highlight request.
        if (
          this.renderCache.result == null &&
          !this.renderCache.highlighted &&
          !this.editSessionActive &&
          this.waitForLocalTheme(
            forcePlainText || hasLangs ? [] : this.computedLangs
          )
        ) {
          return undefined;
        }
        void this.asyncHighlight(diff, lazyLineAST)
          .then(({ result, options }) => {
            if (!forcePlainText) {
              this.cacheHighlightResult(diff, { result, options });
            }
            this.applyHighlightResult(diff, result, options, !forcePlainText);
          })
          .catch((error: unknown) => {
            if (!(error instanceof HighlighterDisposedError)) {
              this.onHighlightError(error);
            }
          });
      }
    }
    if (this.renderCache.result != null) {
      this.workerManager?.cancelLocalThemeRender(this);
      return this.layoutResult(
        this.renderCache.diff,
        renderRange,
        this.renderCache.result,
        this.renderCache.lines
      );
    }
    // An attached editor always gets rows: from its tokens and plain text
    // until a highlight result exists, which then replaces them.
    if (!this.editSessionActive) {
      return undefined;
    }
    const { result } = this.editSessionRows(this.requireSession());
    return this.layoutResult(this.renderCache.diff, renderRange, result, {
      ids: [],
      texts: [],
    });
  }

  public async asyncRender(
    diff: FileDiffMetadata,
    renderRange: RenderRange = DEFAULT_RENDER_RANGE
  ): Promise<HunksRenderResult> {
    this.diff = diff;
    const { result } = await this.asyncHighlight(
      diff,
      Number.isFinite(renderRange.totalLines)
    );
    return this.layoutResult(diff, renderRange, result);
  }

  protected createPreElement(
    split: boolean,
    totalLines: number,
    semantic: boolean,
    customProperties?: CustomPreProperties
  ): HASTElement {
    const { diffIndicators, disableBackground, disableLineNumbers, overflow } =
      this.getOptionsWithDefaults();
    return createPreElement({
      type: 'diff',
      diffIndicators,
      disableBackground,
      disableLineNumbers,
      overflow,
      split,
      semantic,
      totalLines,
      customProperties,
    });
  }

  private async asyncHighlight(
    diff: FileDiffMetadata,
    lazyLineAST = false
  ): Promise<RenderDiffResult> {
    const forcePlainText = isDiffMassive(diff, this.getTokenizeMaxLength());
    this.computedLangs = forcePlainText ? ['text'] : getDiffLanguages(diff);
    let highlighter = getHighlighterIfLoaded();
    const hasThemes =
      highlighter != null &&
      areThemesAttached(this.getLocalHighlightTheme(), highlighter);
    const hasLangs =
      forcePlainText ||
      (highlighter != null &&
        areLanguagesAttached(this.computedLangs, highlighter));
    // If we don't have the required langs or themes, then we need to
    // initialize the highlighter to load the appropriate languages and themes
    if (highlighter == null || !hasThemes || !hasLangs) {
      highlighter = await this.initializeHighlighter();
    }
    return this.renderDiffWithHighlighter(
      diff,
      highlighter,
      forcePlainText,
      lazyLineAST
    );
  }

  private renderDiffWithHighlighter(
    diff: FileDiffMetadata,
    highlighter: DiffsHighlighter,
    forcePlainText = false,
    lazyLineAST = false
  ): RenderDiffResult {
    const { options } = this.getRenderOptions(diff);
    const { collapsedContextThreshold } = this.getOptionsWithDefaults();
    const result = renderDiffWithHighlighter(diff, highlighter, options, {
      forcePlainText,
      lazyLineAST,
      expandedHunks: forcePlainText ? true : undefined,
      collapsedContextThreshold,
    });
    return { result, options };
  }

  public onHighlightSuccess(
    diff: FileDiffMetadata,
    result: ThemedDiffResult,
    options: RenderDiffOptions,
    highlighted = true
  ): void {
    if (this.editSessionActive) {
      return;
    }
    this.applyHighlightResult(diff, result, options, highlighted);
  }

  private applyHighlightResult(
    diff: FileDiffMetadata,
    result: ThemedDiffResult,
    options: RenderDiffOptions,
    highlighted = true
  ): void {
    const { diff: currentDiff, renderCache } = this;
    if (
      currentDiff == null ||
      renderCache == null ||
      !areDiffTargetsEqual(currentDiff, diff) ||
      !areDiffRenderOptionsEqual(
        options,
        this.getRenderOptions(currentDiff).options
      )
    ) {
      return;
    }

    const triggerRender =
      renderCache.result == null ||
      !renderCache.highlighted ||
      !areDiffRenderOptionsEqual(renderCache.options, options) ||
      !areDiffTargetsEqual(renderCache.diff, currentDiff);
    if (!triggerRender) {
      return;
    }

    this.pendingHighlightResult = {
      diff: currentDiff,
      options,
      highlighted,
      result,
    };
    this.onRenderUpdate?.();
  }

  private getMatchingWorkerResultCache(
    diff: FileDiffMetadata,
    options: RenderDiffOptions
  ): RenderDiffResult | undefined {
    if (this.editSessionActive) {
      return undefined;
    }
    const cache = this.workerManager?.getDiffResultCache(diff);
    if (cache == null || !areDiffRenderOptionsEqual(options, cache.options)) {
      return undefined;
    }
    return cache;
  }

  // Returns completed background work that can replace the rendered AST on
  // the next render. Reading it does not promote or discard pending work.
  private getReadyRenderResult(
    diff: FileDiffMetadata,
    options: RenderDiffOptions
  ): PendingHighlightResult | undefined {
    const { pendingHighlightResult } = this;
    if (
      pendingHighlightResult != null &&
      areDiffTargetsEqual(pendingHighlightResult.diff, diff) &&
      areDiffRenderOptionsEqual(pendingHighlightResult.options, options)
    ) {
      return pendingHighlightResult;
    }

    const workerCache = this.getMatchingWorkerResultCache(diff, options);
    // Return nothing when the worker has not finished, or when this diff is
    // already rendered with matching highlighted markup. In both cases the
    // current render cache should remain unchanged.
    if (workerCache == null || this.hasHighlightedRenderCache(diff, options)) {
      return undefined;
    }
    return { diff, highlighted: true, ...workerCache };
  }

  private hasHighlightedRenderCache(
    diff: FileDiffMetadata,
    options: RenderDiffOptions
  ): boolean {
    const { renderCache } = this;
    return (
      renderCache?.result != null &&
      renderCache.highlighted &&
      areDiffTargetsEqual(diff, renderCache.diff) &&
      areDiffRenderOptionsEqual(options, renderCache.options)
    );
  }

  public onHighlightError(error: unknown): void {
    console.error(error);
  }

  public onLocalFallback(): void {
    this.onRenderUpdate?.();
  }

  private getTokenizeMaxLength(): number {
    return this.options.tokenizeMaxLength ?? DEFAULT_TOKENIZE_MAX_LENGTH;
  }

  // The layout with this renderer's current options applied, created on
  // first use. Every reader of the layout goes through here so a change of
  // options reaches it before anything is read off its last walk.
  private layoutWithOptions(diff: FileDiffMetadata): DiffLayout<LAnnotation> {
    const {
      diffStyle,
      expandUnchanged,
      expansionLineCount,
      collapsedContextThreshold,
      hunkSeparators,
    } = this.getOptionsWithDefaults();
    const { lineDiffType, maxLineDiffLength, preferredDiffLib } =
      this.getRenderOptions(diff).options;
    const layoutOptions: DiffLayoutOptions = {
      diffStyle,
      expandUnchanged,
      expansionLineCount,
      collapsedContextThreshold,
      hunkSeparators,
      lineDiffType,
      maxLineDiffLength,
      preferredDiffLib,
      canHydrateContext: canHydrateCollapsedContext(
        diff,
        this.options.loadDiffFiles != null
      ),
    };
    const layout = (this.layout ??= new DiffLayout(
      layoutOptions,
      this.lineCuts
    ));
    layout.setOptions(layoutOptions);
    return layout;
  }

  /**
   * The editor works in new-file lines, while a window is a range of rows
   * (separators and old-side rows included). This is the range of new-file
   * lines the window's rows show, so the editor can finish coloring exactly
   * those lines before a render.
   */
  public editorRenderRange(
    diff: FileDiffMetadata | undefined,
    renderRange: RenderRange | undefined
  ): RenderRange | undefined {
    if (
      renderRange == null ||
      diff == null ||
      isDefaultRenderRange(renderRange)
    ) {
      return renderRange;
    }
    // The model and the row source are what the coming render will lay out
    // with; before the first render there is no row source yet, and the
    // layout reads none of its rows for this.
    const model =
      this.model?.diff === diff
        ? this.model
        : (this.model = DiffModel.fromDiff(diff));
    const rows =
      this.rowSource?.source ??
      new RowSource({
        deletionRows: [],
        additionRows: [],
        additionLines: [],
        lineIds: [],
      });
    const lines = this.layoutWithOptions(diff).newFileLines(
      this.layoutInput(model, rows, renderRange)
    );
    return lines == null
      ? { ...renderRange, startingLine: 0, totalLines: 0 }
      : {
          ...renderRange,
          startingLine: lines.first - 1,
          totalLines: lines.last - lines.first + 1,
        };
  }

  // Everything the layout reads besides its options: the model, the row
  // source, the window and the annotations, with this renderer as the host.
  private layoutInput(
    model: DiffModel,
    rows: RowSource,
    renderRange: RenderRange
  ): DiffLayoutInput<LAnnotation> {
    this.lineCuts.setLimit(this.getLineCutLength());
    return {
      host: this,
      model,
      rows,
      renderRange,
      expandedHunks: this.expandedHunks,
      deletionAnnotations: this.deletionAnnotations,
      additionAnnotations: this.additionAnnotations,
      annotationSlotName: this.annotationSlotName,
      semanticFocus: getSemanticDiffFocus(model.diff),
      openSemanticFolds: this.openSemanticFolds,
      includeTrailingNewline: this.includesTrailingNewline(),
      showNoNewlineMarkers: this.showsNoNewlineMarkers(),
    };
  }

  // Places the rows of `diff` for `renderRange` from the highlight result's
  // base rows, and packs them as the render result the components and SSR
  // consume.
  private layoutResult(
    diff: FileDiffMetadata,
    renderRange: RenderRange,
    result: ThemedDiffResult,
    lines?: HighlightedLines
  ): HunksRenderResult {
    const { themeStyles, baseThemeType } = result;
    const { disableFileHeader } = this.getOptionsWithDefaults();
    this.prepareSemanticLines(diff);
    const layout = this.layoutWithOptions(diff);
    const model =
      this.model?.diff === diff
        ? this.model
        : (this.model = DiffModel.fromDiff(diff));
    const previousResult = this.rowSource?.result;
    const rows = this.getRowSource(result, model, lines);
    const { columns, patched, hunkData, rowCount, totalLines } = layout.layout(
      this.layoutInput(model, rows, renderRange)
    );
    return {
      fileDiff: diff,
      columns,
      allRowsChanged: previousResult !== result,
      patched,
      hunkData,
      preNode: this.createPreElement(
        columns.deletions != null && columns.additions != null,
        totalLines,
        diff.semanticOperations != null
      ),
      themeStyles,
      baseThemeType,
      headerElement: !disableFileHeader ? this.renderHeader(diff) : undefined,
      totalLines,
      rowCount,
      bufferBefore: renderRange.bufferBefore,
      bufferAfter: renderRange.bufferAfter,
    };
  }

  // The lines a highlight result of `diff` was made from, when `diff` is being
  // edited: the ids let rows follow their lines, the texts say what each row
  // shows. A diff that is not being edited binds rows by index instead.
  private lineSnapshot(diff: FileDiffMetadata): HighlightedLines | undefined {
    const { model } = this;
    if (model == null || model.diff !== diff || !model.live) {
      return undefined;
    }
    return { ids: model.lineIds(), texts: diff.additionLines.slice() };
  }

  // The row source for a highlight result, kept while that result is the one
  // rendered so its memoized rows survive across renders. While editing, the
  // row source keeps the editor's tokens, so a new result rebinds its rows
  // instead of replacing it.
  private getRowSource(
    result: ThemedDiffResult,
    model: DiffModel,
    lines: HighlightedLines | undefined
  ): RowSource {
    const { rowSource } = this;
    if (rowSource != null && rowSource.result === result) {
      return rowSource.source;
    }
    if (model.live && lines == null) {
      throw new Error(
        'DiffHunksRenderer: a highlight result for an edited diff has no line snapshot'
      );
    }
    const highlightRows = {
      deletionRows: result.code.deletionLines,
      additionRows: result.code.additionLines,
      additionLines: lines?.texts ?? model.diff.additionLines,
      lineIds: lines?.ids,
    };
    if (rowSource != null && model.live && rowSource.model === model) {
      rowSource.source.setHighlightRows(highlightRows);
      this.layout?.invalidateLines();
      rowSource.result = result;
      return rowSource.source;
    }
    const source = new RowSource(highlightRows);
    this.rowSource = { result, source, model };
    return source;
  }

  public renderCodeAST(
    type: 'unified' | 'deletions' | 'additions',
    result: HunksRenderResult
  ): ElementContent[] | undefined {
    const specs = result.columns[type];
    if (specs == null) {
      return undefined;
    }
    const cells = columnCells(specs);
    const gutter = createGutterWrapper(cells.gutter);
    gutter.properties.style = `grid-row: span ${result.rowCount}`;
    const contentColumn = createContentColumn(cells.content, result.rowCount);
    return [gutter, contentColumn];
  }

  public renderFullAST(
    result: HunksRenderResult,
    children: ElementContent[] = []
  ): HASTElement {
    const containerSize =
      this.getOptionsWithDefaults().hunkSeparators === 'line-info';
    const unifiedAST = this.renderCodeAST('unified', result);
    if (unifiedAST != null) {
      children.push(
        createHastElement({
          tagName: 'code',
          children: unifiedAST,
          properties: {
            'data-code': '',
            'data-container-size': containerSize ? '' : undefined,
            'data-unified': '',
          },
        })
      );
      return { ...result.preNode, children };
    }

    const deletionsAST = this.renderCodeAST('deletions', result);
    if (deletionsAST != null) {
      children.push(
        createHastElement({
          tagName: 'code',
          children: deletionsAST,
          properties: {
            'data-code': '',
            'data-container-size': containerSize ? '' : undefined,
            'data-deletions': '',
          },
        })
      );
    }
    const additionsAST = this.renderCodeAST('additions', result);
    if (additionsAST != null) {
      children.push(
        createHastElement({
          tagName: 'code',
          children: additionsAST,
          properties: {
            'data-code': '',
            'data-container-size': containerSize ? '' : undefined,
            'data-additions': '',
          },
        })
      );
    }
    if (
      deletionsAST != null &&
      additionsAST != null &&
      result.fileDiff.semanticOperations != null
    ) {
      children.push(
        createHastElement({
          tagName: 'div',
          properties: {
            'data-semantic-connectors': '',
            'aria-hidden': 'true',
          },
        })
      );
    }
    return { ...result.preNode, children };
  }

  public renderFullHTML(
    result: HunksRenderResult,
    tempChildren: ElementContent[] = []
  ): string {
    return hastToHtml(this.renderFullAST(result, tempChildren));
  }

  public renderPartialHTML(
    children: ElementContent[],
    columnType?: 'unified' | 'deletions' | 'additions'
  ): string {
    if (columnType == null) {
      return hastToHtml(children);
    }
    return hastToHtml(
      createHastElement({
        tagName: 'code',
        children,
        properties: {
          'data-code': '',
          'data-container-size':
            this.getOptionsWithDefaults().hunkSeparators === 'line-info'
              ? ''
              : undefined,
          [`data-${columnType}`]: '',
        },
      })
    );
  }

  private renderHeader(diff: FileDiffMetadata): HASTElement {
    const { headerRenderMode, stickyHeader } = this.getOptionsWithDefaults();
    return createFileHeaderElement({
      fileOrDiff: diff,
      mode: headerRenderMode,
      stickyHeader,
    });
  }
}

// Adds the rows of a plain result for one window to the plain result already
// held for the same diff, and returns that result. Rows already present are
// kept, so the rows on screen stay the same objects as the window moves.
function addPlainRows(
  current: ThemedDiffResult,
  window: ThemedDiffResult
): ThemedDiffResult {
  addMissingRows(current.code.deletionLines, window.code.deletionLines);
  addMissingRows(current.code.additionLines, window.code.additionLines);
  return current;
}

// Renames can supply 2 different languages, so lets go ahead and figure out
// the required languages
function getDiffLanguages(diff: FileDiffMetadata): SupportedLanguages[] {
  if (diff.lang != null) {
    return [diff.lang];
  }
  const deletionLang = getFiletypeFromFileName(diff.prevName ?? diff.name);
  const additionLang = getFiletypeFromFileName(diff.name);
  return deletionLang === additionLang
    ? [additionLang]
    : [deletionLang, additionLang];
}

function isDiffMassive(
  diff: FileDiffMetadata,
  tokenizeMaxLength: number
): boolean {
  return (
    Math.max(diff.additionLines.length, diff.deletionLines.length) >
    tokenizeMaxLength
  );
}

function canHydrateCollapsedContext(
  fileDiff: FileDiffMetadata,
  hasFileLoader: boolean
): boolean {
  return (
    fileDiff.isPartial &&
    hasFileLoader &&
    (fileDiff.type === 'change' || fileDiff.type === 'rename-changed')
  );
}
