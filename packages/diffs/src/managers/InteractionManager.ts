import type { LineExpansion } from '../rows/LineCuts';
import type {
  AnnotationSide,
  DiffLineEventBaseProps,
  DiffTokenEventBaseProps,
  ExpansionDirections,
  LineEventBaseProps,
  LineTypes,
  MergeConflictResolution,
  SelectedLineRange,
  SelectionPoint,
  SelectionSide,
  TokenEventBase,
} from '../types';
import { areObjectsEqual } from '../utils/areObjectsEqual';
import { areSelectionPointsEqual } from '../utils/areSelectionPointsEqual';
import { areSelectionsEqual } from '../utils/areSelectionsEqual';
import { createGutterUtilityElement } from '../utils/createGutterUtilityElement';
import { hastToHtml } from '../utils/hastToHtml';
import { isGutterUtilityPath } from '../utils/isGutterUtilityPath';
import { dequeueRender, queueRender } from './UniversalRenderingManager';

interface TokenCache {
  tokenElement: HTMLElement;
  lineCharStart: number;
  lineCharEnd: number;
  tokenText: string;
}

interface ExpandCache {
  hunkIndex: number | undefined;
  direction: ExpansionDirections;
  all: boolean;
}

export type LogTypes = 'click' | 'move' | 'both' | 'none';

export type InteractionManagerMode = 'file' | 'diff';

export interface OnLineClickProps extends LineEventBaseProps {
  event: PointerEvent;
}

export interface OnLineEnterLeaveProps extends LineEventBaseProps {
  event: PointerEvent;
}

export interface OnDiffLineClickProps extends DiffLineEventBaseProps {
  event: PointerEvent;
}

export interface OnDiffLineEnterLeaveProps extends DiffLineEventBaseProps {
  event: PointerEvent;
}

export interface SelectionWriteOptions {
  notify?: boolean;
  // Limit the selected-line highlight to one side's column of a split diff.
  // It has no effect on unified or single-file views, whose one code column
  // carries no side attribute.
  activeLineSide?: SelectionSide;
  // Highlight only the gutter line number, not the line background.
  lineNumberOnly?: boolean;
}

interface EditorActiveLineWriteOptions {
  lineNumberOnly?: boolean;
  side?: SelectionSide;
}

export type GetLineIndexUtility = (
  lineNumber: number,
  side?: SelectionSide
) => [number, number] | undefined;

type EventClickProps<TMode extends InteractionManagerMode> =
  TMode extends 'file' ? OnLineClickProps : OnDiffLineClickProps;

type PointerEventEnterLeaveProps<TMode extends InteractionManagerMode> =
  TMode extends 'file' ? OnLineEnterLeaveProps : OnDiffLineEnterLeaveProps;

type EventBaseProps<TMode extends InteractionManagerMode> = TMode extends 'file'
  ? LineEventBaseProps
  : DiffLineEventBaseProps;

export type OnTokenEventProps<TMode extends InteractionManagerMode> =
  TMode extends 'file' ? TokenEventBase : DiffTokenEventBaseProps;

interface ExpandoEventProps {
  type: 'line-info';
  hunkIndex: number;
  direction: ExpansionDirections;
  all: boolean;
  side: SelectionSide;
}

export type GetHoveredLineResult<TMode extends InteractionManagerMode> =
  TMode extends 'file'
    ? { lineNumber: number }
    : { lineNumber: number; side: AnnotationSide };

interface SelectionInfo {
  lineNumber: number;
  eventSide: SelectionSide | undefined;
  lineIndex: number;
}

type SelectionHitSource = 'event-path' | 'coordinates-first';

interface SelectionHitOptions {
  source: SelectionHitSource;
  excludeUtility?: boolean;
}

interface SelectionInfoOptions extends SelectionHitOptions {
  requireNumberColumn: boolean;
}

interface SelectionEnds {
  top: SelectionPoint;
  bottom: SelectionPoint;
}

interface LineRenderState {
  range: SelectedLineRange | null;
  highlightSide: SelectionSide | undefined;
  lineNumberOnly: boolean;
}

interface SelectionRenderState {
  selectedLines: LineRenderState;
  editorActiveLine: LineRenderState;
}

interface LineRenderColumn {
  content: HTMLElement;
  gutter: HTMLElement;
  renderEditorActiveLine: boolean;
  renderSelectedLines: boolean;
}

/** The top and bottom selected content rows of one code column. */
export interface SelectedRowEdges {
  first: HTMLElement;
  /** The last selected line, or the annotation row drawn under it. */
  last: HTMLElement;
}

// What every target on a line knows about that line.
interface ResolvedLineFields<TMode extends InteractionManagerMode> {
  lineType: LineTypes;
  lineElement: HTMLElement;
  lineNumber: number;
  numberColumn: boolean;
  numberElement: HTMLElement;
  side: TMode extends 'diff' ? AnnotationSide : undefined;
  splitLineIndex: number | undefined;
}

interface ResolvedLineTarget<
  TMode extends InteractionManagerMode,
> extends ResolvedLineFields<TMode> {
  kind: 'line';
}

interface ResolvedTokenTarget<
  TMode extends InteractionManagerMode,
> extends ResolvedLineFields<TMode> {
  kind: 'token';
  tokenElement: HTMLElement;
  tokenText: string;
  lineCharStart: number;
  lineCharEnd: number;
}

export interface MergeConflictActionTarget {
  kind: 'merge-conflict-action';
  resolution: MergeConflictResolution;
  conflictIndex: number;
}

/** The toggle that opens or closes a semantic fold, by its first old line. */
interface SemanticFoldToggleTarget {
  kind: 'semantic-fold-toggle';
  start: number;
}

// The button that shows a cut-off line whole. It counts as part of its line
// for hovering.
interface ResolvedLineExpandTarget<
  TMode extends InteractionManagerMode,
> extends ResolvedLineFields<TMode> {
  kind: 'expand-line';
  expansion: LineExpansion;
}

type ResolvedPointerTarget<TMode extends InteractionManagerMode> =
  | ResolvedLineTarget<TMode>
  | ResolvedTokenTarget<TMode>
  | ResolvedLineExpandTarget<TMode>
  | ExpandoEventProps
  | MergeConflictActionTarget
  | SemanticFoldToggleTarget;

type LinePointerTarget<TMode extends InteractionManagerMode> =
  ResolvedLineTarget<TMode>;

type TokenPointerTarget<TMode extends InteractionManagerMode> =
  ResolvedTokenTarget<TMode>;

type HoverableLinePointerTarget<TMode extends InteractionManagerMode> =
  | LinePointerTarget<TMode>
  | TokenPointerTarget<TMode>
  | ResolvedLineExpandTarget<TMode>;

interface SessionIdle {
  mode: 'idle';
}

interface SessionSelecting {
  mode: 'selecting';
  pointerId: number;
}

interface SessionPendingSingleLineUnselect {
  mode: 'pendingSingleLineUnselect';
  pointerId: number;
  anchor: SelectionPoint;
  pending: SelectionPoint;
}

interface SessionGutterSelecting {
  mode: 'gutterSelecting';
  pointerId: number;
  anchor: SelectionPoint;
  current: SelectionPoint;
}

type PointerSession =
  | SessionIdle
  | SessionSelecting
  | SessionPendingSingleLineUnselect
  | SessionGutterSelecting;

export interface InteractionManagerBaseOptions<
  TMode extends InteractionManagerMode,
> {
  lineHoverHighlight?: 'disabled' | 'both' | 'number' | 'line';
  enableTokenInteractionsOnWhitespace?: boolean;
  enableGutterUtility?: boolean;
  onGutterUtilityClick?(range: SelectedLineRange): unknown;
  onLineClick?(props: EventClickProps<TMode>): unknown;
  onLineNumberClick?(props: EventClickProps<TMode>): unknown;
  onLineEnter?(props: PointerEventEnterLeaveProps<TMode>): unknown;
  onLineLeave?(props: PointerEventEnterLeaveProps<TMode>): unknown;
  onTokenClick?(props: OnTokenEventProps<TMode>, event: MouseEvent): unknown;
  onTokenEnter?(props: OnTokenEventProps<TMode>, event: PointerEvent): unknown;
  onTokenLeave?(props: OnTokenEventProps<TMode>, event: PointerEvent): unknown;
  __debugPointerEvents?: LogTypes;
  enableLineSelection?: boolean;
  controlledSelection?: boolean;
  onLineSelected?: (range: SelectedLineRange | null) => void;
  onLineSelectionStart?: (range: SelectedLineRange | null) => void;
  onLineSelectionChange?: (range: SelectedLineRange | null) => void;
  onLineSelectionEnd?: (range: SelectedLineRange | null) => void;
  getLineIndex?: GetLineIndexUtility;
}

export interface InteractionManagerOptions<
  TMode extends InteractionManagerMode,
> extends InteractionManagerBaseOptions<TMode> {
  usesCustomGutterUtility?: boolean;
  onLineExpand?(target: LineExpansion): void;
  onHunkExpand?(
    hunkIndex: number,
    direction: ExpansionDirections,
    expansionLineCountOverride?: number,
    side?: SelectionSide
  ): unknown;
  onMergeConflictActionClick?(target: MergeConflictActionTarget): void;
  /** Called after a selection change redraws the selected lines. */
  onSelectedLinesRender?(): void;
  onSemanticFoldToggle?(start: number): void;
}

interface HandlePointerEventProps {
  eventType: 'click' | 'move';
  event: PointerEvent | MouseEvent;
}

export class InteractionManager<TMode extends InteractionManagerMode> {
  private hoveredLine: EventBaseProps<TMode> | undefined;
  private hoveredToken: OnTokenEventProps<TMode> | undefined;
  private pre: HTMLPreElement | undefined;

  private gutterUtilityLine: EventBaseProps<TMode> | undefined;
  private gutterUtilityContainer: HTMLDivElement | undefined;
  private gutterUtilityButton: HTMLButtonElement | undefined;
  private gutterUtilitySlot: HTMLSlotElement | undefined;

  private interactiveLinesAttr = false;
  private interactiveLineNumbersAttr = false;

  private hasPointerListeners = false;
  private hasDocumentPointerListeners = false;

  private selectedRange: SelectedLineRange | null = null;
  private selectedRangeHighlightSide: SelectionSide | undefined;
  private selectedRangeLineNumberOnly = false;
  // Editor caret highlights are retained separately so selected lines and the
  // cursor line can render without overwriting each other.
  private editorActiveLine: number | null = null;
  private editorActiveLineSide: SelectionSide | undefined;
  private editorLineNumberOnly = false;
  private proposedSelectedRange: SelectedLineRange | null | undefined;
  private renderedSelectedLinesState: LineRenderState | undefined;
  private selectedRowEdges: SelectedRowEdges[] = [];
  private renderedEditorActiveLineState: LineRenderState | undefined;
  // The elements carrying each mark, so clearing them never scans the tree.
  // Undefined until the first render, when markup may already carry marks.
  private markedSelectedElements: Element[] | undefined;
  private markedEditorActiveElements: Element[] | undefined;
  private selectionAnchor: SelectionPoint | undefined;
  private pointerSession: PointerSession = { mode: 'idle' };

  constructor(
    private mode: TMode,
    private options: InteractionManagerOptions<TMode>
  ) {}

  // New options take effect on the pre already set up; unchanged options are
  // a no-op.
  setOptions(options: InteractionManagerOptions<TMode>): void {
    if (areObjectsEqual(this.options, options)) {
      return;
    }
    this.options = options;
    if (this.pre != null) {
      this.applyOptions(this.pre);
      this.placeUtility();
    }
  }

  cleanUp(): void {
    this.pre?.removeEventListener('click', this.handlePointerClick);
    this.pre?.removeEventListener('pointerdown', this.handlePointerDown);
    this.pre?.removeEventListener('pointermove', this.handlePointerMove);
    this.pre?.removeEventListener('pointerleave', this.handlePointerLeave);
    this.pre?.removeAttribute('data-interactive-lines');
    this.pre?.removeAttribute('data-interactive-line-numbers');
    this.pre = undefined;
    this.gutterUtilityContainer?.remove();
    this.gutterUtilityLine = undefined;
    this.gutterUtilityContainer = undefined;
    this.gutterUtilityButton = undefined;
    this.gutterUtilitySlot = undefined;
    this.clearHoveredLine();
    this.clearHoveredToken();
    this.detachDocumentPointerListeners();
    this.clearPointerSession();
    dequeueRender(this.renderSelection);
    this.interactiveLinesAttr = false;
    this.interactiveLineNumbersAttr = false;
    this.hasPointerListeners = false;
    this.markedSelectedElements = undefined;
    this.markedEditorActiveElements = undefined;
    this.setSelectionDirty();
  }

  // Rows keep the selection marks written on them; the component calls
  // `setSelectionDirty` when a render wrote rows that have none.
  setup(pre: HTMLPreElement): void {
    if (this.pre !== pre) {
      this.cleanUp();
      this.pre = pre;
    }

    this.applyOptions(pre);
    this.drawSelection();
    this.placeUtility();
  }

  // Applies what the options decide: the gutter utility, the pointer
  // listeners and the interactive line attributes.
  private applyOptions(pre: HTMLPreElement): void {
    const { usesCustomGutterUtility = false, enableGutterUtility = false } =
      this.options;

    if (enableGutterUtility) {
      this.ensureGutterUtilityNode(usesCustomGutterUtility);
    } else if (this.gutterUtilityContainer != null) {
      this.gutterUtilityContainer.remove();
      this.gutterUtilityLine = undefined;
      this.gutterUtilityContainer = undefined;
      this.gutterUtilityButton = undefined;
      this.gutterUtilitySlot = undefined;
      if (this.pointerSession.mode === 'gutterSelecting') {
        this.clearPointerSession();
        this.detachDocumentPointerListeners();
      }
    }

    this.syncPointerListeners(pre);
    this.updateInteractiveLineAttributes();
  }

  setSelectionDirty(): void {
    this.renderedSelectedLinesState = undefined;
    this.renderedEditorActiveLineState = undefined;
  }

  isSelectionDirty(): boolean {
    return (
      this.renderedSelectedLinesState === undefined ||
      this.renderedEditorActiveLineState === undefined
    );
  }

  setSelection(
    range: SelectedLineRange | null,
    options?: SelectionWriteOptions
  ): void {
    const isRangeChange = !(
      range === this.selectedRange ||
      areSelectionsEqual(range ?? undefined, this.selectedRange ?? undefined)
    );
    const lineNumberOnly = options?.lineNumberOnly ?? false;
    const isStyleChange =
      options?.activeLineSide !== this.selectedRangeHighlightSide ||
      lineNumberOnly !== this.selectedRangeLineNumberOnly;
    if (!this.isSelectionDirty() && !isRangeChange && !isStyleChange) {
      return;
    }
    this.proposedSelectedRange = undefined;
    this.selectedRange = range;
    this.selectedRangeHighlightSide = options?.activeLineSide;
    this.selectedRangeLineNumberOnly = lineNumberOnly;
    this.renderSelection();
    this.placeUtility();
    if (isRangeChange && options?.notify !== false) {
      this.notifySelectionCommitted(range);
    }
  }

  // Update the editor caret decoration without changing selected lines,
  // callbacks, or gutter utility placement.
  setEditorActiveLine(
    lineNumber: number | null,
    { lineNumberOnly = false, side }: EditorActiveLineWriteOptions = {}
  ): void {
    const isLineChange = lineNumber !== this.editorActiveLine;
    const isStyleChange =
      side !== this.editorActiveLineSide ||
      lineNumberOnly !== this.editorLineNumberOnly;
    if (!this.isSelectionDirty() && !isLineChange && !isStyleChange) {
      return;
    }
    this.editorActiveLine = lineNumber;
    this.editorActiveLineSide = side;
    this.editorLineNumberOnly = lineNumberOnly;
    this.renderSelection();
  }

  getSelection(): SelectedLineRange | null {
    return this.selectedRange;
  }

  /**
   * The mounted top and bottom selected content rows of each code column that
   * shows the selection. Empty when nothing is selected, when only line
   * numbers are highlighted, or when no selected row is mounted.
   */
  getSelectedRowEdges(): readonly SelectedRowEdges[] {
    return this.selectedRowEdges;
  }

  getHoveredLine = (): GetHoveredLineResult<TMode> | undefined => {
    const gutterUtilityLine = this.gutterUtilityLine ?? this.hoveredLine;
    if (gutterUtilityLine != null) {
      if (this.mode === 'diff' && gutterUtilityLine.type === 'diff-line') {
        return {
          lineNumber: gutterUtilityLine.lineNumber,
          side: gutterUtilityLine.annotationSide,
        } as GetHoveredLineResult<TMode>;
      }
      if (this.mode === 'file' && gutterUtilityLine.type === 'line') {
        return {
          lineNumber: gutterUtilityLine.lineNumber,
        } as GetHoveredLineResult<TMode>;
      }
    }
    return undefined;
  };

  handlePointerClick = (event: MouseEvent): void => {
    const {
      onLineExpand,
      onHunkExpand,
      onLineClick,
      onLineNumberClick,
      onTokenClick,
      onMergeConflictActionClick,
      onSemanticFoldToggle,
    } = this.options;
    if (
      onLineExpand == null &&
      onHunkExpand == null &&
      onLineClick == null &&
      onLineNumberClick == null &&
      onMergeConflictActionClick == null &&
      onSemanticFoldToggle == null &&
      onTokenClick == null
    ) {
      return;
    }
    if (
      this.options.onGutterUtilityClick != null &&
      isGutterUtilityPath(event.composedPath())
    ) {
      return;
    }
    if (
      typeof process !== 'undefined' &&
      process.env.NODE_ENV === 'development'
    ) {
      debugLogIfEnabled(
        this.options.__debugPointerEvents,
        'click',
        'FileDiff.DEBUG.handlePointerClick:',
        event
      );
    }
    this.handlePointerEvent({ eventType: 'click', event });
  };

  handlePointerMove = (event: PointerEvent): void => {
    // Touch and pen moves are active drag/scroll gestures, not hover. Keeping
    // hover mouse-only prevents content scrolls from leaving stale utilities.
    if (event.pointerType !== 'mouse') {
      return;
    }

    const {
      lineHoverHighlight = 'disabled',
      onLineEnter,
      onLineLeave,
      onTokenEnter,
      onTokenLeave,
      enableGutterUtility = false,
    } = this.options;
    if (
      lineHoverHighlight === 'disabled' &&
      !enableGutterUtility &&
      onLineEnter == null &&
      onLineLeave == null &&
      onTokenEnter == null &&
      onTokenLeave == null
    ) {
      return;
    }
    if (
      typeof process !== 'undefined' &&
      process.env.NODE_ENV === 'development'
    ) {
      debugLogIfEnabled(
        this.options.__debugPointerEvents,
        'move',
        'FileDiff.DEBUG.handlePointerMove:',
        event
      );
    }
    // A mouse button held outside of a selection gesture means the browser is
    // dragging, usually to select text. That is not hover, so hover ends until
    // the button is released. A press on the gutter utility leaves it in place
    // so its click can still land.
    if (event.buttons !== 0 && this.pointerSession.mode === 'idle') {
      if (!isGutterUtilityPath(event.composedPath())) {
        this.endHover(event);
      }
      return;
    }
    // should we perhaps throttle this a bit because move can be fast as fuk
    // boiiii
    this.handlePointerEvent({ eventType: 'move', event });
  };

  handlePointerLeave = (event: PointerEvent): void => {
    const { __debugPointerEvents } = this.options;
    if (
      typeof process !== 'undefined' &&
      process.env.NODE_ENV === 'development'
    ) {
      debugLogIfEnabled(
        __debugPointerEvents,
        'move',
        'FileDiff.DEBUG.handlePointerLeave: no event'
      );
    }
    if (this.hoveredLine == null && this.hoveredToken == null) {
      if (
        typeof process !== 'undefined' &&
        process.env.NODE_ENV === 'development'
      ) {
        debugLogIfEnabled(
          __debugPointerEvents,
          'move',
          'FileDiff.DEBUG.handlePointerLeave: returned early, no hovered line or token'
        );
      }
      return;
    }
    this.endHover(event);
  };

  // Ends hover: tells the host the pointer left the hovered token and line,
  // then places the gutter utility as if nothing is hovered.
  private endHover(event: PointerEvent): void {
    if (this.hoveredLine == null && this.hoveredToken == null) {
      return;
    }
    const { onTokenLeave, onLineLeave } = this.options;
    if (this.hoveredToken != null) {
      onTokenLeave?.(this.hoveredToken, event);
      this.clearHoveredToken();
    }

    if (this.hoveredLine != null) {
      onLineLeave?.({
        ...this.hoveredLine,
        event,
      } as PointerEventEnterLeaveProps<TMode>);
      this.clearHoveredLine();
    }
    this.placeUtility();
  }

  private handlePointerEvent({ eventType, event }: HandlePointerEventProps) {
    const { __debugPointerEvents } = this.options;
    const composedPath = event.composedPath();
    if (
      typeof process !== 'undefined' &&
      process.env.NODE_ENV === 'development'
    ) {
      debugLogIfEnabled(
        __debugPointerEvents,
        eventType,
        'FileDiff.DEBUG.handlePointerEvent:',
        { eventType, composedPath }
      );
    }
    const target = this.resolvePointerTarget(composedPath);
    if (
      typeof process !== 'undefined' &&
      process.env.NODE_ENV === 'development'
    ) {
      debugLogIfEnabled(
        __debugPointerEvents,
        eventType,
        'FileDiff.DEBUG.handlePointerEvent: resolvePointerTarget result:',
        target
      );
    }

    const {
      onLineClick,
      onLineNumberClick,
      onLineEnter,
      onLineLeave,
      onTokenClick,
      onTokenEnter,
      onTokenLeave,
      onLineExpand,
      onHunkExpand,
      onMergeConflictActionClick,
      onSemanticFoldToggle,
    } = this.options;

    switch (eventType) {
      case 'move': {
        const sameLine =
          isHoverableLinePointerTarget(target) &&
          this.hoveredLine?.lineElement === target.lineElement;
        const sameToken =
          isTokenPointerTarget(target) &&
          this.hoveredToken?.tokenElement === target.tokenElement;

        // Handle token transitions
        if (!sameToken) {
          if (this.hoveredToken != null) {
            onTokenLeave?.(this.hoveredToken, event as PointerEvent);
            this.clearHoveredToken();
          }
          if (isTokenPointerTarget(target)) {
            this.setHoveredToken(this.toTokenEventBaseProps(target));
            onTokenEnter?.(
              this.hoveredToken as OnTokenEventProps<TMode>,
              event as PointerEvent
            );
          }
        }

        // Handle line transitions
        if (!sameLine) {
          if (this.hoveredLine != null) {
            onLineLeave?.({
              ...this.hoveredLine,
              event: event as PointerEvent,
            } as PointerEventEnterLeaveProps<TMode>);
            this.clearHoveredLine();
          }
          if (isHoverableLinePointerTarget(target)) {
            this.setHoveredLine(this.toEventBaseProps(target));
            this.placeUtility();
            onLineEnter?.({
              ...this.hoveredLine,
              event: event as PointerEvent,
            } as PointerEventEnterLeaveProps<TMode>);
          } else {
            this.placeUtility();
          }
        }
        break;
      }
      case 'click': {
        if (target == null) {
          break;
        }
        if (
          isMergeConflictActionPointerTarget(target) &&
          onMergeConflictActionClick != null
        ) {
          onMergeConflictActionClick(target);
          break;
        }
        if (
          isSemanticFoldTogglePointerTarget(target) &&
          onSemanticFoldToggle != null
        ) {
          onSemanticFoldToggle(target.start);
          break;
        }
        if (isLineExpandPointerTarget(target)) {
          onLineExpand?.(target.expansion);
          break;
        }
        if (isExpandoPointerTarget(target) && onHunkExpand != null) {
          const all = target.all || event.shiftKey;
          onHunkExpand(
            target.hunkIndex,
            all ? 'both' : target.direction,
            all ? Number.POSITIVE_INFINITY : undefined,
            target.side
          );
          break;
        }

        if (!isHoverableLinePointerTarget(target)) {
          break;
        }

        if (isTokenPointerTarget(target) && onTokenClick != null) {
          onTokenClick(this.toTokenEventBaseProps(target), event);
        }

        const eventBase = this.toEventBaseProps(target);
        if (onLineNumberClick != null && target.numberColumn) {
          onLineNumberClick({
            ...eventBase,
            event: event as PointerEvent,
          } as EventClickProps<TMode>);
        } else if (onLineClick != null) {
          onLineClick({
            ...eventBase,
            event: event as PointerEvent,
          } as EventClickProps<TMode>);
        }
        break;
      }
    }
  }

  private syncPointerListeners(pre: HTMLPreElement): void {
    const {
      __debugPointerEvents,
      lineHoverHighlight = 'disabled',
      onLineClick,
      onLineNumberClick,
      onLineEnter,
      onLineLeave,
      onTokenClick,
      onTokenEnter,
      onTokenLeave,
      onLineExpand,
      onHunkExpand,
      onMergeConflictActionClick,
      onSemanticFoldToggle,
      enableGutterUtility = false,
      enableLineSelection = false,
      onGutterUtilityClick,
    } = this.options;
    const enableGutterSelection = onGutterUtilityClick != null;
    const shouldAttachPointerListeners =
      lineHoverHighlight !== 'disabled' ||
      onLineClick != null ||
      onLineNumberClick != null ||
      onLineEnter != null ||
      onLineLeave != null ||
      onTokenClick != null ||
      onTokenEnter != null ||
      onTokenLeave != null ||
      onLineExpand != null ||
      onHunkExpand != null ||
      onMergeConflictActionClick != null ||
      onSemanticFoldToggle != null ||
      enableGutterUtility ||
      enableLineSelection ||
      enableGutterSelection;

    if (shouldAttachPointerListeners && !this.hasPointerListeners) {
      pre.addEventListener('click', this.handlePointerClick);
      pre.addEventListener('pointerdown', this.handlePointerDown);
      pre.addEventListener('pointermove', this.handlePointerMove);
      pre.addEventListener('pointerleave', this.handlePointerLeave);
      this.hasPointerListeners = true;

      if (
        typeof process !== 'undefined' &&
        process.env.NODE_ENV === 'development'
      ) {
        debugLogIfEnabled(
          __debugPointerEvents,
          'click',
          'FileDiff.DEBUG.attachEventListeners: Attaching click events for:',
          (() => {
            const reasons: string[] = [];
            if (
              __debugPointerEvents === 'both' ||
              __debugPointerEvents === 'click'
            ) {
              if (onLineClick != null) {
                reasons.push('onLineClick');
              }
              if (onLineNumberClick != null) {
                reasons.push('onLineNumberClick');
              }
              if (onHunkExpand != null) {
                reasons.push('expandable hunk separators');
              }
              if (onMergeConflictActionClick != null) {
                reasons.push('merge conflict actions');
              }
            }
            return reasons;
          })()
        );
        debugLogIfEnabled(
          __debugPointerEvents,
          'move',
          'FileDiff.DEBUG.attachEventListeners: Attaching pointer move event'
        );
        debugLogIfEnabled(
          __debugPointerEvents,
          'move',
          'FileDiff.DEBUG.attachEventListeners: Attaching pointer leave event'
        );
      }
    } else if (!shouldAttachPointerListeners && this.hasPointerListeners) {
      pre.removeEventListener('click', this.handlePointerClick);
      pre.removeEventListener('pointerdown', this.handlePointerDown);
      pre.removeEventListener('pointermove', this.handlePointerMove);
      pre.removeEventListener('pointerleave', this.handlePointerLeave);
      this.hasPointerListeners = false;
    }

    const hasActiveLineSelectionSession =
      this.pointerSession.mode === 'selecting' ||
      this.pointerSession.mode === 'pendingSingleLineUnselect';
    const hasActiveGutterSelectionSession =
      this.pointerSession.mode === 'gutterSelecting';
    if (
      (!enableLineSelection && hasActiveLineSelectionSession) ||
      (!enableGutterSelection && hasActiveGutterSelectionSession)
    ) {
      this.clearPointerSession();
      this.detachDocumentPointerListeners();
      this.selectionAnchor = undefined;
      this.clearPendingSingleLineState();
    }
  }

  private updateInteractiveLineAttributes(): void {
    if (this.pre == null) {
      return;
    }

    const {
      onLineClick,
      onLineNumberClick,
      enableLineSelection = false,
    } = this.options;

    const shouldHaveInteractiveLines = onLineClick != null;
    const shouldHaveInteractiveLineNumbers =
      onLineNumberClick != null || enableLineSelection;

    if (shouldHaveInteractiveLines && !this.interactiveLinesAttr) {
      this.pre.setAttribute('data-interactive-lines', '');
      this.interactiveLinesAttr = true;
    } else if (!shouldHaveInteractiveLines && this.interactiveLinesAttr) {
      this.pre.removeAttribute('data-interactive-lines');
      this.interactiveLinesAttr = false;
    }

    if (shouldHaveInteractiveLineNumbers && !this.interactiveLineNumbersAttr) {
      this.pre.setAttribute('data-interactive-line-numbers', '');
      this.interactiveLineNumbersAttr = true;
    } else if (
      !shouldHaveInteractiveLineNumbers &&
      this.interactiveLineNumbersAttr
    ) {
      this.pre.removeAttribute('data-interactive-line-numbers');
      this.interactiveLineNumbersAttr = false;
    }
  }

  private handlePointerDown = (event: PointerEvent): void => {
    if (
      (event.pointerType === 'mouse' && event.button !== 0) ||
      this.pre == null ||
      this.pointerSession.mode !== 'idle'
    ) {
      return;
    }

    const path = event.composedPath();
    if (
      isGutterUtilityPath(path) &&
      this.options.onGutterUtilityClick != null
    ) {
      this.startGutterSelectionFromPointerDown(event);
    } else {
      if (event.pointerType !== 'mouse') {
        this.revealUtilityFromGutterPath(path);
      }
      this.startLineSelectionFromPointerDown(event);
    }
  };

  private startLineSelectionFromPointerDown(event: PointerEvent): void {
    const { enableLineSelection = false } = this.options;
    if (!enableLineSelection) {
      return;
    }

    const pointerInfo = this.resolveSelectionInfo(event, {
      source: 'event-path',
      requireNumberColumn: true,
    });
    if (pointerInfo == null) {
      return;
    }

    const { pre } = this;
    if (pre == null) {
      return;
    }

    // Intentionally no preventDefault here. The line-number gutter uses
    // `user-select: none`, so a drag that starts on it never begins a native
    // text selection. Calling preventDefault would also cancel the browser's
    // native focus change, which stops a focusable host wrapper from receiving
    // focus (and the keyboard events it needs) when a line number is clicked.
    const { lineNumber, eventSide, lineIndex } = pointerInfo;

    if (event.shiftKey && this.selectedRange != null) {
      const rowRange = this.getIndexesFromSelection(
        this.selectedRange,
        pre.getAttribute('data-diff-type') === 'split'
      );
      if (rowRange == null) {
        return;
      }
      const useStart =
        rowRange.start <= rowRange.end
          ? lineIndex >= rowRange.start
          : lineIndex <= rowRange.end;
      this.selectionAnchor = {
        lineNumber: useStart
          ? this.selectedRange.start
          : this.selectedRange.end,
        side: useStart
          ? this.selectedRange.side
          : (this.selectedRange.endSide ?? this.selectedRange.side),
      };
      this.updateSelection(lineNumber, eventSide, false);
      this.notifySelectionStart(this.getCurrentSelectionRange());
      this.pointerSession = { mode: 'selecting', pointerId: event.pointerId };
      this.attachDocumentPointerListeners();
      return;
    }

    if (
      this.selectedRange?.start === lineNumber &&
      this.selectedRange?.end === lineNumber
    ) {
      const point = { lineNumber, side: eventSide };
      this.selectionAnchor = point;
      this.pointerSession = {
        mode: 'pendingSingleLineUnselect',
        pointerId: event.pointerId,
        anchor: point,
        pending: point,
      };
      this.attachDocumentPointerListeners();
      return;
    }

    if (this.options.controlledSelection === true) {
      this.proposedSelectedRange = null;
    } else {
      this.selectedRange = null;
    }
    this.placeUtility();
    this.selectionAnchor = { lineNumber, side: eventSide };
    this.updateSelection(lineNumber, eventSide, false);
    this.notifySelectionStart(this.getCurrentSelectionRange());
    this.pointerSession = { mode: 'selecting', pointerId: event.pointerId };
    this.attachDocumentPointerListeners();
  }

  private startGutterSelectionFromPointerDown(event: PointerEvent): void {
    const { onGutterUtilityClick } = this.options;
    if (onGutterUtilityClick == null) {
      return;
    }
    // If a selection already exists, the utility represents that whole range.
    // Dragging should start from the visual top and extend from the visual
    // bottom, regardless of the direction the range was originally created.
    const selectedEndpoints = this.currentSelectionEnds();
    const point =
      selectedEndpoints?.bottom ??
      this.resolveSelectionPoint(event, {
        source: 'event-path',
        excludeUtility: false,
      });
    const anchor = selectedEndpoints?.top ?? point;
    if (point == null || anchor == null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.pointerSession = {
      mode: 'gutterSelecting',
      pointerId: event.pointerId,
      anchor,
      current: point,
    };
    this.selectionAnchor = {
      lineNumber: anchor.lineNumber,
      side: anchor.side,
    };
    this.updateSelection(point.lineNumber, point.side, false);
    this.notifySelectionStart(this.getCurrentSelectionRange());
    this.attachDocumentPointerListeners();
  }

  private handleDocumentPointerMove = (event: PointerEvent): void => {
    switch (this.pointerSession.mode) {
      case 'idle':
        return;
      case 'gutterSelecting': {
        if (event.pointerId !== this.pointerSession.pointerId) {
          return;
        }
        event.preventDefault();
        const point = this.resolveSelectionPoint(event, {
          source: 'coordinates-first',
        });
        if (point == null) {
          return;
        }
        this.pointerSession.current = point;
        this.updateSelection(point.lineNumber, point.side);
        return;
      }
      case 'selecting': {
        if (event.pointerId !== this.pointerSession.pointerId) {
          return;
        }
        event.preventDefault();
        const pointerInfo = this.resolveSelectionInfo(event, {
          source: 'coordinates-first',
          requireNumberColumn: false,
        });
        if (pointerInfo == null || this.selectionAnchor == null) {
          return;
        }
        this.updateSelection(pointerInfo.lineNumber, pointerInfo.eventSide);
        return;
      }
      case 'pendingSingleLineUnselect': {
        if (event.pointerId !== this.pointerSession.pointerId) {
          return;
        }
        event.preventDefault();
        const pointerInfo = this.resolveSelectionInfo(event, {
          source: 'coordinates-first',
          requireNumberColumn: false,
        });
        if (pointerInfo == null || this.selectionAnchor == null) {
          return;
        }
        const point = {
          lineNumber: pointerInfo.lineNumber,
          side: pointerInfo.eventSide,
        };
        if (areSelectionPointsEqual(this.pointerSession.pending, point)) {
          return;
        }
        this.updateSelection(
          pointerInfo.lineNumber,
          pointerInfo.eventSide,
          false
        );
        this.notifySelectionStart(this.getCurrentSelectionRange());
        this.notifySelectionChangeDelta();
        this.pointerSession = {
          mode: 'selecting',
          pointerId: event.pointerId,
        };
        return;
      }
    }
  };

  private handleDocumentPointerUp = (event: PointerEvent): void => {
    const { onGutterUtilityClick } = this.options;
    switch (this.pointerSession.mode) {
      case 'idle':
        return;
      case 'gutterSelecting': {
        const { pointerSession: session } = this;
        if (event.pointerId !== session.pointerId) {
          return;
        }
        event.preventDefault();
        const point = this.resolveSelectionPoint(event, {
          source: 'coordinates-first',
        });
        if (point != null) {
          session.current = point;
          this.updateSelection(point.lineNumber, point.side);
        }
        // Keep the completed gesture stable when callbacks synchronously
        // replace the manager's controlled or uncontrolled selection.
        const completedRange = this.buildSelectedLineRange(
          session.anchor,
          session.current
        );
        onGutterUtilityClick?.({ ...completedRange });
        this.selectionAnchor = undefined;
        this.notifySelectionEnd(completedRange);
        this.notifySelectionCommitted(completedRange);
        this.clearProposedSelection();
        this.clearPointerSession();
        this.detachDocumentPointerListeners();
        return;
      }
      case 'pendingSingleLineUnselect': {
        if (event.pointerId !== this.pointerSession.pointerId) {
          return;
        }
        event.preventDefault();
        this.updateSelection(null, undefined, false);
        this.selectionAnchor = undefined;
        this.clearPendingSingleLineState();
        this.detachDocumentPointerListeners();
        this.notifySelectionEnd(this.getCurrentSelectionRange());
        this.notifySelectionCommitted(this.getCurrentSelectionRange());
        this.clearProposedSelection();
        return;
      }
      case 'selecting': {
        if (event.pointerId !== this.pointerSession.pointerId) {
          return;
        }
        event.preventDefault();
        this.selectionAnchor = undefined;
        this.detachDocumentPointerListeners();
        this.clearPointerSession();
        this.notifySelectionEnd(this.getCurrentSelectionRange());
        this.notifySelectionCommitted(this.getCurrentSelectionRange());
        this.clearProposedSelection();
      }
    }
  };

  private handleDocumentPointerCancel = (event: PointerEvent): void => {
    switch (this.pointerSession.mode) {
      case 'idle':
        return;
      case 'gutterSelecting':
      case 'selecting':
      case 'pendingSingleLineUnselect': {
        if ('pointerId' in this.pointerSession) {
          if (event.pointerId !== this.pointerSession.pointerId) {
            return;
          }
        }
        this.selectionAnchor = undefined;
        this.clearProposedSelection();
        this.clearPendingSingleLineState();
        this.clearPointerSession();
        this.detachDocumentPointerListeners();
      }
    }
  };

  private clearHoveredLine() {
    if (this.hoveredLine == null) {
      return;
    }
    this.hoveredLine.lineElement.removeAttribute('data-hovered');
    this.hoveredLine.numberElement.removeAttribute('data-hovered');
    this.hoveredLine = undefined;
  }

  private setHoveredLine(hoveredLine: EventBaseProps<TMode>) {
    const { lineHoverHighlight = 'disabled' } = this.options;
    if (this.hoveredLine != null) {
      this.clearHoveredLine();
    }
    this.hoveredLine = hoveredLine;
    if (lineHoverHighlight !== 'disabled') {
      if (lineHoverHighlight === 'both' || lineHoverHighlight === 'line') {
        this.hoveredLine.lineElement.setAttribute('data-hovered', '');
      }
      if (lineHoverHighlight === 'both' || lineHoverHighlight === 'number') {
        this.hoveredLine.numberElement.setAttribute('data-hovered', '');
      }
    }
  }

  private clearHoveredToken() {
    if (this.hoveredToken == null) {
      return;
    }
    this.hoveredToken = undefined;
  }

  private setHoveredToken(hoveredToken: OnTokenEventProps<TMode>) {
    if (this.hoveredToken != null) {
      this.clearHoveredToken();
    }
    this.hoveredToken = hoveredToken;
  }

  private ensureGutterUtilityNode(useCustomGutterUtility: boolean): void {
    if (this.gutterUtilityContainer == null) {
      this.gutterUtilityContainer = document.createElement('div');
      this.gutterUtilityContainer.setAttribute('data-gutter-utility-slot', '');
    }
    if (useCustomGutterUtility) {
      if (this.gutterUtilityButton != null) {
        this.gutterUtilityButton.remove();
        this.gutterUtilityButton = undefined;
      }
      if (this.gutterUtilitySlot == null) {
        this.gutterUtilitySlot = document.createElement('slot');
        this.gutterUtilitySlot.name = 'gutter-utility-slot';
      }
      if (this.gutterUtilitySlot.parentNode !== this.gutterUtilityContainer) {
        this.gutterUtilityContainer.replaceChildren(this.gutterUtilitySlot);
      }
    } else {
      this.gutterUtilitySlot?.remove();
      this.gutterUtilitySlot = undefined;
      if (this.gutterUtilityButton == null) {
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = hastToHtml(createGutterUtilityElement());
        const utilityButton = tempDiv.firstElementChild;
        if (!(utilityButton instanceof HTMLButtonElement)) {
          throw new Error(
            'InteractionManager.ensureGutterUtilityNode: Node element should be a button'
          );
        }
        utilityButton.remove();
        this.gutterUtilityButton = utilityButton;
      }
      if (this.gutterUtilityButton.parentNode !== this.gutterUtilityContainer) {
        this.gutterUtilityContainer.replaceChildren(this.gutterUtilityButton);
      }
    }
  }

  private revealUtilityFromGutterPath(path: (EventTarget | undefined)[]): void {
    if (this.placeUtilityFromSelection()) {
      return;
    }
    const target = this.resolvePointerTarget(path);
    if (isLinePointerTarget(target) && target.numberColumn) {
      this.showUtilityOnLine(this.toEventBaseProps(target));
    }
  }

  // The gutter utility follows the active selection first because a selected
  // range is more stable than transient hover/touch state. Without a
  // selection, desktop hover and mobile tap reveal can still place it on a
  // single row.
  private placeUtility(): void {
    if (this.placeUtilityFromSelection()) {
      return;
    }
    if (this.hoveredLine != null) {
      this.showUtilityOnLine(this.hoveredLine);
      return;
    }
    this.hideUtility();
  }

  private placeUtilityFromSelection(): boolean {
    const endpoints = this.currentSelectionEnds();
    if (endpoints == null) {
      return false;
    }
    const target = this.targetForSelectionPoint(endpoints.bottom);
    if (target == null) {
      this.hideUtility();
    } else {
      this.showUtilityOnLine(this.toEventBaseProps(target));
    }
    return true;
  }

  // Shows the utility on a line, moving it only when the line changes.
  private showUtilityOnLine(line: EventBaseProps<TMode>): void {
    const { gutterUtilityContainer } = this;
    if (gutterUtilityContainer == null) {
      return;
    }
    this.gutterUtilityLine = line;
    gutterUtilityContainer.style.visibility = '';
    if (gutterUtilityContainer.parentNode !== line.numberElement) {
      line.numberElement.appendChild(gutterUtilityContainer);
    }
  }

  // Hides the utility where it sits instead of detaching it. Hover can end in
  // the middle of a mouse drag, and Safari crashes when a slot is added or
  // removed during one: https://bugs.webkit.org/show_bug.cgi?id=330739
  private hideUtility(): void {
    const { gutterUtilityContainer } = this;
    if (gutterUtilityContainer != null) {
      gutterUtilityContainer.style.visibility = 'hidden';
    }
    this.gutterUtilityLine = undefined;
  }

  // Selection ranges preserve drag direction, so compare rendered row indexes to
  // find the visually top-most and bottom-most endpoints.
  private currentSelectionEnds(): SelectionEnds | undefined {
    const range = this.getCurrentSelectionRange();
    return range == null ? undefined : this.selectionEnds(range);
  }

  private selectionEnds(range: SelectedLineRange): SelectionEnds | undefined {
    const start: SelectionPoint = {
      lineNumber: range.start,
      side: range.side,
    };
    const end: SelectionPoint = {
      lineNumber: range.end,
      side: range.endSide ?? range.side,
    };
    const startIndex = this.selectionPointRowIndex(start);
    const endIndex = this.selectionPointRowIndex(end);
    if (startIndex == null || endIndex == null) {
      return undefined;
    }
    return startIndex > endIndex
      ? { top: end, bottom: start }
      : { top: start, bottom: end };
  }

  private selectionPointRowIndex(point: SelectionPoint): number | undefined {
    const indexes = this.getLineIndex(point.lineNumber, point.side);
    if (indexes == null) {
      return undefined;
    }
    return this.isSplitDiff() ? indexes[1] : indexes[0];
  }

  private targetForSelectionPoint(
    point: SelectionPoint
  ): LinePointerTarget<TMode> | undefined {
    if (this.pre == null) {
      return undefined;
    }
    const indexes = this.getLineIndex(point.lineNumber, point.side);
    if (indexes == null) {
      return undefined;
    }
    const lineIndex =
      this.mode === 'diff' ? `${indexes[0]},${indexes[1]}` : `${indexes[0]}`;
    // Rebuild the real gutter-row target from the selection point so the
    // utility can anchor to the visible row even when the point came from
    // controlled state rather than a pointer event.
    const candidates = this.pre.querySelectorAll(
      `[data-column-number="${point.lineNumber}"][data-line-index="${lineIndex}"]`
    );
    for (const element of candidates) {
      if (!(element instanceof HTMLElement)) {
        continue;
      }
      const target = this.resolvePointerTarget(getElementPath(element));
      if (!isLinePointerTarget(target)) {
        continue;
      }
      if (
        this.mode === 'diff' &&
        point.side != null &&
        target.side !== point.side
      ) {
        continue;
      }
      return target;
    }
    return undefined;
  }

  private attachDocumentPointerListeners(): void {
    if (this.hasDocumentPointerListeners) {
      return;
    }
    document.addEventListener('pointermove', this.handleDocumentPointerMove);
    document.addEventListener('pointerup', this.handleDocumentPointerUp);
    document.addEventListener(
      'pointercancel',
      this.handleDocumentPointerCancel
    );
    this.hasDocumentPointerListeners = true;
  }

  private detachDocumentPointerListeners(): void {
    if (!this.hasDocumentPointerListeners) {
      return;
    }
    document.removeEventListener('pointermove', this.handleDocumentPointerMove);
    document.removeEventListener('pointerup', this.handleDocumentPointerUp);
    document.removeEventListener(
      'pointercancel',
      this.handleDocumentPointerCancel
    );
    this.hasDocumentPointerListeners = false;
  }

  private clearPointerSession(): void {
    this.pointerSession = { mode: 'idle' };
  }

  private clearPendingSingleLineState(): void {
    if (this.pointerSession.mode === 'pendingSingleLineUnselect') {
      this.pointerSession = { mode: 'idle' };
    }
  }

  private selectionInfoFromPath(
    path: (EventTarget | undefined)[],
    requireNumberColumn: boolean
  ): SelectionInfo | undefined {
    const target = this.resolvePointerTarget(path);
    if (!isLinePointerTarget(target)) {
      return undefined;
    }
    if (requireNumberColumn && !target.numberColumn) {
      return undefined;
    }
    if (target.splitLineIndex == null) {
      return undefined;
    }

    return {
      lineIndex: target.splitLineIndex,
      lineNumber: target.lineNumber,
      eventSide: this.mode === 'diff' ? target.side : undefined,
    };
  }

  private resolveSelectionInfo(
    event: PointerEvent,
    options: SelectionInfoOptions
  ): SelectionInfo | undefined {
    const path = this.resolveSelectionPath(event, options);
    return path != null
      ? this.selectionInfoFromPath(path, options.requireNumberColumn)
      : undefined;
  }

  private selectionPointFromPath(
    path: (EventTarget | undefined)[]
  ): SelectionPoint | undefined {
    const target = this.resolvePointerTarget(path);
    if (!isLinePointerTarget(target)) {
      return undefined;
    }
    return {
      lineNumber: target.lineNumber,
      side: this.mode === 'diff' ? target.side : undefined,
    };
  }

  private resolveSelectionPoint(
    event: PointerEvent,
    options: SelectionHitOptions
  ): SelectionPoint | undefined {
    const path = this.resolveSelectionPath(event, options);
    return path != null ? this.selectionPointFromPath(path) : undefined;
  }

  private resolveSelectionPath(
    event: PointerEvent,
    options: SelectionHitOptions
  ): (EventTarget | undefined)[] | undefined {
    const excludeUtility = options.excludeUtility !== false;
    switch (options.source) {
      case 'event-path':
        return this.pathFromEventPath(event.composedPath(), excludeUtility);
      case 'coordinates-first': {
        // Touch pointers can keep dispatching move/up events to the element
        // where the drag began. Prefer the row currently under the finger,
        // then fall back only when coordinate hit-testing is unavailable.
        const coordinatePath = this.pathFromCoordinates(event, excludeUtility);
        if (coordinatePath !== undefined) {
          return coordinatePath ?? undefined;
        }
        return this.pathFromEventPath(event.composedPath(), excludeUtility);
      }
    }
  }

  private pathFromCoordinates(
    event: PointerEvent,
    excludeUtility: boolean
  ): (EventTarget | undefined)[] | null | undefined {
    const coordinateTarget = this.hitTest(event);
    if (coordinateTarget === undefined) {
      return undefined;
    }
    if (coordinateTarget === null) {
      return null;
    }
    // A coordinate hit can be a token span, line-number span, utility overlay,
    // or separator. Normalize valid descendants back to their row; invalid
    // hits intentionally return null so the last selected row stays sticky.
    return this.pathFromElement(coordinateTarget, excludeUtility) ?? null;
  }

  private pathFromEventPath(
    path: (EventTarget | undefined)[],
    excludeUtility: boolean
  ): (EventTarget | undefined)[] | undefined {
    if (excludeUtility && isGutterUtilityPath(path)) {
      return undefined;
    }
    for (const element of path) {
      if (element instanceof Element) {
        return this.pathFromElement(element, excludeUtility);
      }
    }
    return undefined;
  }

  private pathFromElement(
    element: Element,
    excludeUtility: boolean
  ): (EventTarget | undefined)[] | undefined {
    const path = getElementPath(element);
    if (excludeUtility && isGutterUtilityPath(path)) {
      return undefined;
    }
    // A semantic fold's toggle opens or closes the fold instead.
    if (isSemanticFoldTogglePath(path)) {
      return undefined;
    }
    // Selection is row-based, not child-element-based. Lateral movement over
    // tokens, annotations, or line-number text should still update to the
    // nearest content or gutter row; anything else is ignored by returning
    // undefined.
    const row = closestSelectableRow(element);
    if (row != null) {
      return getElementPath(row);
    }
    return this.pathFromAnnotationSlot(element);
  }

  private pathFromAnnotationSlot(
    element: Element
  ): (EventTarget | undefined)[] | undefined {
    // Don't trust the slot name for the line number: during an edit session
    // an annotation keeps its original name while edits move it to other
    // lines, so a name like "annotation-20" can point at a line the
    // annotation left long ago. The code row directly above the annotation
    // row always reflects where it sits now, so read the line from there and
    // parse the name only as a fallback.
    const annotationRow = annotationRowFromSlot(element);
    const annotatedLine = annotationRow?.previousElementSibling;
    if (
      annotatedLine instanceof HTMLElement &&
      (annotatedLine.hasAttribute('data-line') ||
        annotatedLine.hasAttribute('data-column-number'))
    ) {
      return getElementPath(annotatedLine);
    }
    const point = selectionPointFromAnnotationSlotName(
      getAnnotationSlotName(element)
    );
    if (point == null) {
      return undefined;
    }
    const target = this.targetForSelectionPoint(point);
    return target != null ? getElementPath(target.lineElement) : undefined;
  }

  private hitTest(event: PointerEvent): Element | null | undefined {
    // Return undefined when coordinate hit-testing cannot run at all, which
    // allows callers to fall back to the event path for tests and older DOMs.
    // Return null when hit-testing ran but found no element, so active drags
    // keep their previous endpoint instead of using a stale captured target.
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
      return undefined;
    }
    const root = this.pre?.getRootNode();
    const elementFromPointRoot = hasElementFromPoint(root)
      ? root
      : hasElementFromPoint(document)
        ? document
        : undefined;
    if (elementFromPointRoot == null) {
      return undefined;
    }
    const element = elementFromPointRoot.elementFromPoint(
      event.clientX,
      event.clientY
    );
    return element;
  }

  private getLineIndex(
    lineNumber: number,
    side?: SelectionSide
  ): [number, number] | undefined {
    const { getLineIndex } = this.options;
    return getLineIndex != null
      ? getLineIndex(lineNumber, side)
      : [lineNumber - 1, lineNumber - 1];
  }

  private getCurrentSelectionRange(): SelectedLineRange | null {
    return this.proposedSelectedRange !== undefined
      ? this.proposedSelectedRange
      : this.selectedRange;
  }

  private clearProposedSelection(): void {
    this.proposedSelectedRange = undefined;
  }

  private updateSelection(
    currentLine: number | null,
    side?: SelectionSide,
    emitChange = true
  ): void {
    const previousRange = this.getCurrentSelectionRange();
    let nextRange: SelectedLineRange | null;
    if (currentLine == null) {
      nextRange = null;
    } else {
      const anchorSide = this.selectionAnchor?.side ?? side;
      const anchorLine = this.selectionAnchor?.lineNumber ?? currentLine;
      nextRange = this.buildSelectionRange(
        anchorLine,
        currentLine,
        anchorSide,
        side
      );
    }
    if (
      areSelectionsEqual(previousRange ?? undefined, nextRange ?? undefined)
    ) {
      return;
    }
    this.selectedRangeHighlightSide = undefined;
    this.selectedRangeLineNumberOnly = false;
    if (this.options.controlledSelection === true) {
      this.proposedSelectedRange = nextRange;
    } else {
      this.selectedRange = nextRange;
      queueRender(this.renderSelection);
    }
    this.placeUtility();
    if (emitChange) {
      this.notifySelectionChangeDelta();
    }
  }

  private getIndexesFromSelection(
    selectedRange: SelectedLineRange,
    split: boolean
  ): { start: number; end: number } | undefined {
    if (this.pre == null) {
      return undefined;
    }
    const startIndexes = this.getLineIndex(
      selectedRange.start,
      selectedRange.side
    );
    const finalIndexes = this.getLineIndex(
      selectedRange.end,
      selectedRange.endSide ?? selectedRange.side
    );

    return startIndexes != null && finalIndexes != null
      ? {
          start: split ? startIndexes[1] : startIndexes[0],
          end: split ? finalIndexes[1] : finalIndexes[0],
        }
      : undefined;
  }

  // Resolve selected lines and the editor active line together while their DOM
  // attributes retain independent rendered snapshots.
  private getSelectionRenderState(): SelectionRenderState {
    return {
      selectedLines: {
        range: this.selectedRange,
        highlightSide: this.selectedRangeHighlightSide,
        lineNumberOnly: this.selectedRangeLineNumberOnly,
      },
      editorActiveLine: {
        range:
          this.editorActiveLine == null
            ? null
            : {
                start: this.editorActiveLine,
                end: this.editorActiveLine,
                side: this.editorActiveLineSide,
              },
        highlightSide: this.editorActiveLineSide,
        lineNumberOnly: this.editorLineNumberOnly,
      },
    };
  }

  // Resolve a desired line range before touching the last successful DOM
  // state, so a transient line-index mismatch leaves that rendering intact and
  // dirty.
  private resolveLineRenderRange(
    state: LineRenderState,
    split: boolean,
    source: 'selected-lines' | 'editor-active-line'
  ): { start: number; end: number } | undefined {
    if (state.range == null) {
      return undefined;
    }
    const rowRange = this.getIndexesFromSelection(state.range, split);
    if (rowRange == null) {
      console.error({ rowRange, range: state.range });
      throw new Error(
        `InteractionManager.renderSelection: No valid ${source} rowRange`
      );
    }
    return rowRange;
  }

  // Validate every code column that will receive changed attributes before
  // clearing either channel's previous rendering.
  private getLineRenderColumns(
    selectedLines: LineRenderState | undefined,
    selectedRowRange: { start: number; end: number } | undefined,
    editorActiveLine: LineRenderState | undefined,
    editorRowRange: { start: number; end: number } | undefined
  ): LineRenderColumn[] {
    if (
      this.pre == null ||
      (selectedRowRange == null && editorRowRange == null)
    ) {
      return [];
    }

    const codeElements = this.pre.querySelectorAll(':scope > [data-code]');
    if (codeElements.length > 2) {
      console.error(codeElements);
      throw new Error(
        'InteractionManager.renderSelection: Somehow there are more than 2 code elements...'
      );
    }

    const columns: LineRenderColumn[] = [];
    for (const code of codeElements) {
      const side: SelectionSide | undefined = code.hasAttribute(
        'data-deletions'
      )
        ? 'deletions'
        : code.hasAttribute('data-additions')
          ? 'additions'
          : undefined;
      const renderSelectedLines =
        selectedLines != null &&
        selectedRowRange != null &&
        (selectedLines.highlightSide == null ||
          side == null ||
          selectedLines.highlightSide === side);
      const renderEditorActiveLine =
        editorActiveLine != null &&
        editorRowRange != null &&
        (editorActiveLine.highlightSide == null ||
          side == null ||
          editorActiveLine.highlightSide === side);
      if (!renderSelectedLines && !renderEditorActiveLine) {
        continue;
      }

      const [gutter, content] = code.children;
      if (
        !(gutter instanceof HTMLElement) ||
        !(content instanceof HTMLElement)
      ) {
        throw new Error(
          'InteractionManager.renderSelection: missing gutter or content element'
        );
      }
      if (content.children.length !== gutter.children.length) {
        throw new Error(
          'InteractionManager.renderSelection: gutter and content children dont match, something is wrong'
        );
      }
      columns.push({
        content,
        gutter,
        renderEditorActiveLine,
        renderSelectedLines,
      });
    }
    return columns;
  }

  // Draws a selection change and reports it.
  private renderSelection = (): void => {
    if (this.drawSelection()) {
      const { onSelectedLinesRender } = this.options;
      onSelectedLinesRender?.();
    }
  };

  // Marks the selected rows and the editor's active line. Returns whether the
  // selected lines were drawn again.
  private drawSelection(): boolean {
    dequeueRender(this.renderSelection);
    const renderState = this.getSelectionRenderState();
    if (this.pre == null) {
      return false;
    }
    const { editorActiveLine, selectedLines } = renderState;
    const selectedLinesChanged = !areLineRenderStatesEqual(
      this.renderedSelectedLinesState,
      selectedLines
    );
    const editorActiveLineChanged = !areLineRenderStatesEqual(
      this.renderedEditorActiveLineState,
      editorActiveLine
    );
    if (!selectedLinesChanged && !editorActiveLineChanged) {
      return false;
    }

    // A changed channel remains explicitly dirty until its DOM update finishes,
    // which lets an identical write retry after a transient render failure.
    if (selectedLinesChanged) {
      this.renderedSelectedLinesState = undefined;
    }
    if (editorActiveLineChanged) {
      this.renderedEditorActiveLineState = undefined;
    }

    const split = this.pre.getAttribute('data-diff-type') === 'split';
    const selectedRowRange = !selectedLinesChanged
      ? undefined
      : this.resolveLineRenderRange(selectedLines, split, 'selected-lines');
    const editorRowRange = !editorActiveLineChanged
      ? undefined
      : this.resolveLineRenderRange(
          editorActiveLine,
          split,
          'editor-active-line'
        );
    const columns = this.getLineRenderColumns(
      selectedLinesChanged ? selectedLines : undefined,
      selectedRowRange,
      editorActiveLineChanged ? editorActiveLine : undefined,
      editorRowRange
    );
    const selectedLinesComplete =
      selectedLines.range == null ||
      columns.some((column) => column.renderSelectedLines);
    const editorActiveLineComplete =
      editorActiveLine.range == null ||
      columns.some((column) => column.renderEditorActiveLine);

    if (selectedLinesChanged) {
      this.clearMarks('data-selected-line', this.markedSelectedElements);
      this.markedSelectedElements = [];
      this.selectedRowEdges = [];
    }
    if (editorActiveLineChanged) {
      this.clearMarks(
        'data-editor-active-line',
        this.markedEditorActiveElements
      );
      this.markedEditorActiveElements = [];
    }

    const selectedFirst =
      selectedRowRange == null
        ? undefined
        : Math.min(selectedRowRange.start, selectedRowRange.end);
    const selectedLast =
      selectedRowRange == null
        ? undefined
        : Math.max(selectedRowRange.start, selectedRowRange.end);
    const selectedIsSingle = selectedFirst === selectedLast;
    const editorLineIndex = editorRowRange?.start;
    for (const column of columns) {
      const { content, gutter, renderEditorActiveLine, renderSelectedLines } =
        column;
      const finalLineIndex = Math.max(
        renderSelectedLines ? (selectedLast ?? -Infinity) : -Infinity,
        renderEditorActiveLine ? (editorLineIndex ?? -Infinity) : -Infinity
      );
      let edges: SelectedRowEdges | undefined;
      const len = content.children.length;
      for (let i = 0; i < len; i++) {
        const contentElement = content.children[i];
        const gutterElement = gutter.children[i];
        if (
          !(contentElement instanceof HTMLElement) ||
          !(gutterElement instanceof HTMLElement)
        ) {
          continue;
        }

        // A closed semantic fold's row and a gap each stand in for a range of
        // the view's rows. The fold's row is selected when the selection
        // covers any row it hides; a gap only when the selection covers all
        // of its rows, so a selection that runs through it fills it.
        const rowRange = getRowRange(contentElement);
        if (rowRange != null) {
          const [firstRow, lastRow] = rowRange;
          if (firstRow > finalLineIndex) {
            break;
          }
          if (
            renderSelectedLines &&
            selectedFirst != null &&
            selectedLast != null &&
            (contentElement.hasAttribute('data-semantic-fold')
              ? firstRow <= selectedLast && lastRow >= selectedFirst
              : firstRow >= selectedFirst && lastRow <= selectedLast)
          ) {
            const startsInside = selectedFirst >= firstRow;
            const endsInside = selectedLast <= lastRow;
            const attributeValue =
              startsInside && endsInside
                ? 'single'
                : startsInside
                  ? 'first'
                  : endsInside
                    ? 'last'
                    : '';
            this.markSelected(gutterElement, attributeValue);
            if (!selectedLines.lineNumberOnly) {
              this.markSelected(contentElement, attributeValue);
              edges ??= { first: contentElement, last: contentElement };
              edges.last = contentElement;
            }
          }
          continue;
        }

        const lineIndex = this.parseLineIndex(contentElement, split);
        if ((lineIndex ?? 0) > finalLineIndex) {
          break;
        }
        if (lineIndex == null) {
          continue;
        }
        if (
          renderSelectedLines &&
          selectedFirst != null &&
          selectedLast != null &&
          lineIndex >= selectedFirst &&
          lineIndex <= selectedLast
        ) {
          let attributeValue = selectedIsSingle
            ? 'single'
            : lineIndex === selectedFirst
              ? 'first'
              : lineIndex === selectedLast
                ? 'last'
                : '';
          this.markSelected(gutterElement, attributeValue);
          // A number-only highlight marks just the gutter number, leaving the
          // line background and any annotation rows untouched.
          if (!selectedLines.lineNumberOnly) {
            this.markSelected(contentElement, attributeValue);
            edges ??= { first: contentElement, last: contentElement };
            edges.last = contentElement;
            if (
              gutterElement.nextSibling instanceof HTMLElement &&
              contentElement.nextSibling instanceof HTMLElement &&
              (contentElement.nextSibling.hasAttribute(
                'data-line-annotation'
              ) ||
                contentElement.nextSibling.hasAttribute(
                  'data-merge-conflict-actions'
                ))
            ) {
              if (selectedIsSingle) {
                attributeValue = 'last';
                this.markSelected(contentElement, 'first');
              } else if (lineIndex === selectedFirst) {
                attributeValue = '';
              } else if (lineIndex === selectedLast) {
                this.markSelected(contentElement, '');
              }
              this.markSelected(contentElement.nextSibling, attributeValue);
              edges.last = contentElement.nextSibling;
              this.markSelected(gutterElement.nextSibling, attributeValue);
            }
          }
        }
        if (renderEditorActiveLine && lineIndex === editorLineIndex) {
          this.markEditorActive(gutterElement);
          if (!editorActiveLine.lineNumberOnly) {
            this.markEditorActive(contentElement);
          }
        }
      }
      if (edges != null) {
        this.selectedRowEdges.push(edges);
      }
    }

    const selectedLinesDrawn = selectedLinesChanged && selectedLinesComplete;
    if (selectedLinesDrawn) {
      this.renderedSelectedLinesState = selectedLines;
    }
    if (editorActiveLineChanged && editorActiveLineComplete) {
      this.renderedEditorActiveLineState = editorActiveLine;
    }
    return selectedLinesDrawn;
  }

  // Removes a mark from the elements carrying it: the ones marked here, or,
  // before anything was marked, whatever the markup came with.
  private clearMarks(attribute: string, marked: Element[] | undefined): void {
    const elements =
      marked ?? this.pre?.querySelectorAll(`[${attribute}]`) ?? [];
    for (const element of elements) {
      element.removeAttribute(attribute);
    }
  }

  private markSelected(element: Element, value: string): void {
    element.setAttribute('data-selected-line', value);
    this.markedSelectedElements?.push(element);
  }

  private markEditorActive(element: Element): void {
    element.setAttribute('data-editor-active-line', '');
    this.markedEditorActiveElements?.push(element);
  }

  private notifySelectionCommitted(range: SelectedLineRange | null): void {
    this.options.onLineSelected?.(range);
  }

  private notifySelectionChangeDelta(): void {
    this.options.onLineSelectionChange?.(
      this.getCurrentSelectionRange() ?? null
    );
  }

  private notifySelectionStart(range: SelectedLineRange | null): void {
    this.options.onLineSelectionStart?.(range);
  }

  private notifySelectionEnd(range: SelectedLineRange | null): void {
    this.options.onLineSelectionEnd?.(range);
  }

  private toEventBaseProps(
    target: HoverableLinePointerTarget<TMode>
  ): EventBaseProps<TMode> {
    if (this.mode === 'file') {
      return {
        type: 'line',
        lineElement: target.lineElement,
        lineNumber: target.lineNumber,
        numberColumn: target.numberColumn,
        numberElement: target.numberElement,
      } as EventBaseProps<TMode>;
    }

    return {
      type: 'diff-line',
      annotationSide: target.side as AnnotationSide,
      lineType: target.lineType,
      lineElement: target.lineElement,
      numberElement: target.numberElement,
      lineNumber: target.lineNumber,
      numberColumn: target.numberColumn,
    } as EventBaseProps<TMode>;
  }

  private toTokenEventBaseProps({
    lineCharEnd,
    lineCharStart,
    lineNumber,
    side,
    tokenElement,
    tokenText,
  }: TokenPointerTarget<TMode>): OnTokenEventProps<TMode> {
    if (this.mode === 'file') {
      return {
        type: 'token',
        lineCharEnd,
        lineCharStart,
        lineNumber,
        tokenElement,
        tokenText,
      } as OnTokenEventProps<TMode>;
    }

    return {
      type: 'token',
      lineCharEnd,
      lineCharStart,
      lineNumber,
      side,
      tokenElement,
      tokenText,
    } as OnTokenEventProps<TMode>;
  }

  private buildSelectedLineRange(
    anchor: SelectionPoint,
    current: SelectionPoint
  ): SelectedLineRange {
    return this.buildSelectionRange(
      anchor.lineNumber,
      current.lineNumber,
      anchor.side,
      current.side
    );
  }

  private buildSelectionRange(
    start: number,
    end: number,
    side?: SelectionSide,
    endSide?: SelectionSide
  ): SelectedLineRange {
    return {
      start,
      end,
      ...(side != null ? { side } : {}),
      ...(side !== endSide && endSide != null ? { endSide } : {}),
    };
  }

  private resolvePointerTarget(
    path: (EventTarget | undefined)[]
  ): ResolvedPointerTarget<TMode> | undefined {
    let numberColumn = false;
    let lineType: LineTypes | undefined;
    let codeElement: HTMLElement | undefined;
    let lineElement: HTMLElement | undefined;
    let lineIndexValue: string | undefined;
    let numberElement: HTMLElement | undefined;
    let tokenElement: HTMLElement | undefined;
    let tokenInfo: TokenCache | undefined;
    let expandInfo: ExpandCache | undefined;
    let lineExpansion: LineExpansion | undefined;
    let lineNumber: number | undefined;
    let mergeConflictActionTarget: MergeConflictActionTarget | undefined;
    let semanticFoldToggleTarget: SemanticFoldToggleTarget | undefined;

    for (const element of path) {
      // A semantic fold's toggle can be an SVG icon, so it is matched on
      // any element, ahead of the HTML-only checks below.
      if (
        semanticFoldToggleTarget == null &&
        element instanceof Element &&
        element.hasAttribute('data-semantic-fold-toggle')
      ) {
        const start = Number.parseInt(
          element.getAttribute('data-semantic-fold-toggle') ?? '',
          10
        );
        if (Number.isFinite(start)) {
          semanticFoldToggleTarget = {
            kind: 'semantic-fold-toggle',
            start,
          };
        }
      }
      if (!(element instanceof HTMLElement)) {
        continue;
      }

      if (
        mergeConflictActionTarget == null &&
        element.hasAttribute('data-merge-conflict-action')
      ) {
        const resolutionValue =
          element.getAttribute('data-merge-conflict-action') ?? undefined;
        const conflictIndexValue =
          element.getAttribute('data-merge-conflict-conflict-index') ??
          undefined;
        const conflictIndex =
          conflictIndexValue != null
            ? Number.parseInt(conflictIndexValue, 10)
            : Number.NaN;
        if (
          isMergeConflictResolution(resolutionValue) &&
          Number.isFinite(conflictIndex)
        ) {
          mergeConflictActionTarget = {
            kind: 'merge-conflict-action',
            resolution: resolutionValue,
            conflictIndex,
          };
        }
      }

      if (tokenElement == null && element.hasAttribute('data-char')) {
        tokenElement = element;
        const startAttr = element.getAttribute('data-char');

        if (startAttr != null) {
          const lineCharStart = Number.parseInt(startAttr, 10);
          if (!Number.isNaN(lineCharStart)) {
            const tokenText = element.textContent ?? '';
            const lineCharEnd = lineCharStart + tokenText.length;
            if (
              tokenText.trim() !== '' ||
              this.options.enableTokenInteractionsOnWhitespace === true
            ) {
              tokenInfo = {
                tokenElement,
                lineCharStart,
                lineCharEnd,
                tokenText,
              };
            }
            continue;
          }
        }
      }

      const columnNumber =
        numberElement == null
          ? (element.getAttribute('data-column-number') ?? undefined)
          : undefined;
      if (columnNumber != null) {
        numberElement = element;
        lineNumber = Number.parseInt(columnNumber, 10);
        numberColumn = true;
        lineType = getLineTypeFromElement(element);
        lineIndexValue = element.getAttribute('data-line-index') ?? undefined;
        continue;
      }

      const lineAttr =
        lineElement == null
          ? (element.getAttribute('data-line') ?? undefined)
          : undefined;
      if (lineAttr != null) {
        lineElement = element;
        lineNumber = Number.parseInt(lineAttr, 10);
        lineType = getLineTypeFromElement(element);
        lineIndexValue = element.getAttribute('data-line-index') ?? undefined;
        continue;
      }

      if (element.hasAttribute('data-expand-line')) {
        const { additionLineNumber, deletionLineNumber } = element.dataset;
        lineExpansion = {
          additionLineNumber:
            additionLineNumber != null ? Number(additionLineNumber) : undefined,
          deletionLineNumber:
            deletionLineNumber != null ? Number(deletionLineNumber) : undefined,
        };
        continue;
      }

      if (
        expandInfo == null &&
        (element.hasAttribute('data-expand-button') ||
          element.hasAttribute('data-unmodified-lines'))
      ) {
        expandInfo = {
          hunkIndex: undefined,
          direction: (() => {
            if (element.hasAttribute('data-expand-up')) {
              return 'up';
            }
            if (element.hasAttribute('data-expand-down')) {
              return 'down';
            }
            return 'both';
          })(),
          all: element.hasAttribute('data-expand-all-button'),
        };
        continue;
      }

      const expandIndexValue =
        expandInfo != null
          ? (element.getAttribute('data-expand-index') ?? undefined)
          : undefined;
      if (expandInfo != null && expandIndexValue != null) {
        const expandIndex = Number.parseInt(expandIndexValue, 10);
        if (!Number.isNaN(expandIndex)) {
          expandInfo.hunkIndex = expandIndex;
        }
        continue;
      }

      if (codeElement == null && element.hasAttribute('data-code')) {
        codeElement = element;
        break;
      }
    }

    if (mergeConflictActionTarget != null) {
      return mergeConflictActionTarget;
    }
    if (semanticFoldToggleTarget != null) {
      return semanticFoldToggleTarget;
    }

    if (expandInfo?.hunkIndex != null) {
      return {
        type: 'line-info',
        hunkIndex: expandInfo.hunkIndex,
        direction: expandInfo.direction,
        all: expandInfo.all,
        side:
          codeElement?.hasAttribute('data-additions') === true
            ? 'additions'
            : 'deletions',
      };
    }

    lineElement ??=
      lineIndexValue != null
        ? queryHTMLElement(
            codeElement,
            `[data-line][data-line-index="${lineIndexValue}"]`
          )
        : undefined;
    numberElement ??=
      lineIndexValue != null
        ? queryHTMLElement(
            codeElement,
            `[data-column-number][data-line-index="${lineIndexValue}"]`
          )
        : undefined;

    if (
      codeElement == null ||
      lineElement == null ||
      numberElement == null ||
      lineType == null ||
      lineNumber == null ||
      Number.isNaN(lineNumber)
    ) {
      return undefined;
    }

    const splitLineIndex = this.parseLineIndex(lineElement, this.isSplitDiff());
    const side =
      this.mode === 'file'
        ? undefined
        : this.getAnnotationSide(
            lineElement,
            codeElement,
            lineNumber,
            lineType
          );
    if (this.mode !== 'file' && side == null) {
      return undefined;
    }

    if (lineExpansion != null) {
      return {
        kind: 'expand-line',
        lineType,
        lineElement,
        lineNumber,
        numberColumn,
        numberElement,
        side,
        splitLineIndex,
        expansion: lineExpansion,
      } as ResolvedPointerTarget<TMode>;
    }

    if (tokenInfo != null) {
      if (this.mode === 'file') {
        return {
          kind: 'token',
          lineType,
          lineElement,
          lineNumber,
          numberColumn,
          numberElement,
          side: undefined,
          splitLineIndex,
          ...tokenInfo,
        } as ResolvedPointerTarget<TMode>;
      }

      return {
        kind: 'token',
        lineType,
        lineElement,
        lineNumber,
        numberColumn,
        numberElement,
        side,
        splitLineIndex,
        ...tokenInfo,
      } as ResolvedPointerTarget<TMode>;
    }

    // Otherwise return line target
    if (this.mode === 'file') {
      return {
        kind: 'line',
        lineType,
        lineElement,
        lineNumber,
        numberColumn,
        numberElement,
        side: undefined,
        splitLineIndex,
      } as ResolvedPointerTarget<TMode>;
    }

    return {
      kind: 'line',
      lineType,
      lineElement,
      lineNumber,
      numberColumn,
      numberElement,
      side,
      splitLineIndex,
    } as ResolvedPointerTarget<TMode>;
  }

  private isSplitDiff(): boolean {
    return this.pre?.getAttribute('data-diff-type') === 'split';
  }

  // FOLLOWUP(amadeus): Revisit this logic once we have things rendering and
  // need to start testing things
  // Match unified rows to the displayed diff's source indexes, because a
  // semantic operation can label either side with the same line type.
  private getAnnotationSide(
    lineElement: HTMLElement,
    codeElement: HTMLElement,
    lineNumber: number,
    lineType: LineTypes
  ): AnnotationSide | undefined {
    if (codeElement.hasAttribute('data-deletions')) {
      return 'deletions';
    }
    if (codeElement.hasAttribute('data-additions')) {
      return 'additions';
    }
    if (lineElement.hasAttribute('data-alt-line')) {
      return 'additions';
    }
    const { getLineIndex } = this.options;
    if (getLineIndex == null) {
      return lineType === 'change-deletion' ? 'deletions' : 'additions';
    }
    const unifiedLineIndex = this.parseLineIndex(lineElement, false);
    if (unifiedLineIndex == null) {
      return undefined;
    }
    if (getLineIndex(lineNumber, 'additions')?.[0] === unifiedLineIndex) {
      return 'additions';
    }
    if (getLineIndex(lineNumber, 'deletions')?.[0] === unifiedLineIndex) {
      return 'deletions';
    }
    return undefined;
  }

  private parseLineIndex(
    element: HTMLElement,
    split: boolean
  ): number | undefined {
    const lineIndexes = (element.getAttribute('data-line-index') ?? '')
      .split(',')
      .map((value) => Number.parseInt(value, 10))
      .filter((value) => !Number.isNaN(value));

    if (split && lineIndexes.length === 2) {
      return lineIndexes[1];
    }
    if (!split) {
      return lineIndexes[0];
    }
    return undefined;
  }
}

type InteractionPluckOptions<TMode extends InteractionManagerMode> =
  InteractionManagerBaseOptions<TMode> & {
    renderGutterUtility?(
      getHoveredRow: () => GetHoveredLineResult<TMode> | undefined
    ): HTMLElement | null | undefined;
  };

export function pluckInteractionOptions<TMode extends InteractionManagerMode>(
  {
    enableTokenInteractionsOnWhitespace,
    enableGutterUtility,
    lineHoverHighlight,
    onGutterUtilityClick,
    onLineClick,
    onLineEnter,
    onLineLeave,
    onLineNumberClick,
    onTokenClick,
    onTokenEnter,
    onTokenLeave,
    renderGutterUtility,
    __debugPointerEvents,
    enableLineSelection,
    controlledSelection,
    onLineSelected,
    onLineSelectionStart,
    onLineSelectionChange,
    onLineSelectionEnd,
  }: InteractionPluckOptions<TMode>,
  onLineExpand?: (target: LineExpansion) => void,
  onHunkExpand?: InteractionManagerOptions<TMode>['onHunkExpand'],
  getLineIndex?: GetLineIndexUtility,
  onSelectedLinesRender?: () => void,
  onSemanticFoldToggle?: (start: number) => void,
  onMergeConflictActionClick?: (target: MergeConflictActionTarget) => void
): InteractionManagerOptions<TMode> {
  return {
    enableTokenInteractionsOnWhitespace,
    enableGutterUtility: resolveEnableGutterUtilityOption({
      enableGutterUtility,
      renderGutterUtility,
      onGutterUtilityClick,
    }),
    usesCustomGutterUtility: renderGutterUtility != null,
    lineHoverHighlight,

    onGutterUtilityClick,
    onLineExpand,
    onHunkExpand,
    onMergeConflictActionClick,
    onSelectedLinesRender,
    onSemanticFoldToggle,
    onLineClick,
    onLineEnter,
    onLineLeave,
    onLineNumberClick,
    onTokenClick,
    onTokenEnter,
    onTokenLeave,
    __debugPointerEvents,

    enableLineSelection,
    controlledSelection,
    onLineSelected,
    onLineSelectionStart,
    onLineSelectionChange,
    onLineSelectionEnd,

    getLineIndex,
  };
}

function resolveEnableGutterUtilityOption<
  TMode extends InteractionManagerMode,
>({
  enableGutterUtility,
  renderGutterUtility,
  onGutterUtilityClick,
}: Pick<
  InteractionPluckOptions<TMode>,
  'enableGutterUtility' | 'renderGutterUtility' | 'onGutterUtilityClick'
>): boolean {
  if (onGutterUtilityClick != null && renderGutterUtility != null) {
    throw new Error(
      "Cannot use both 'onGutterUtilityClick' and 'renderGutterUtility'. Use only one gutter utility API."
    );
  }
  return enableGutterUtility ?? false;
}

function isLinePointerTarget<TMode extends InteractionManagerMode>(
  target: ResolvedPointerTarget<TMode> | undefined
): target is LinePointerTarget<TMode> {
  return target != null && 'kind' in target && target.kind === 'line';
}

function isTokenPointerTarget<TMode extends InteractionManagerMode>(
  target: ResolvedPointerTarget<TMode> | undefined
): target is TokenPointerTarget<TMode> {
  return target != null && 'kind' in target && target.kind === 'token';
}

function isHoverableLinePointerTarget<TMode extends InteractionManagerMode>(
  target: ResolvedPointerTarget<TMode> | undefined
): target is HoverableLinePointerTarget<TMode> {
  return (
    isLinePointerTarget(target) ||
    isTokenPointerTarget(target) ||
    isLineExpandPointerTarget(target)
  );
}

function isLineExpandPointerTarget<TMode extends InteractionManagerMode>(
  target: ResolvedPointerTarget<TMode> | undefined
): target is ResolvedLineExpandTarget<TMode> {
  return target != null && 'kind' in target && target.kind === 'expand-line';
}

function isExpandoPointerTarget<TMode extends InteractionManagerMode>(
  target: ResolvedPointerTarget<TMode>
): target is ExpandoEventProps {
  return 'type' in target && target.type === 'line-info';
}

function isMergeConflictActionPointerTarget<
  TMode extends InteractionManagerMode,
>(target: ResolvedPointerTarget<TMode>): target is MergeConflictActionTarget {
  return 'kind' in target && target.kind === 'merge-conflict-action';
}

function isSemanticFoldTogglePath(
  path: readonly (EventTarget | undefined)[]
): boolean {
  return path.some(
    (element) =>
      element instanceof Element &&
      element.hasAttribute('data-semantic-fold-toggle')
  );
}

function isSemanticFoldTogglePointerTarget<
  TMode extends InteractionManagerMode,
>(target: ResolvedPointerTarget<TMode>): target is SemanticFoldToggleTarget {
  return 'kind' in target && target.kind === 'semantic-fold-toggle';
}

function isMergeConflictResolution(
  value: string | undefined
): value is MergeConflictResolution {
  return value === 'current' || value === 'incoming' || value === 'both';
}

function queryHTMLElement(
  parent: HTMLElement | undefined,
  query: string
): HTMLElement | undefined {
  const element = parent?.querySelector(query);
  return element instanceof HTMLElement ? element : undefined;
}

function getElementPath(element: Node): EventTarget[] {
  const path: EventTarget[] = [];
  let current: Node | null = element;
  while (current != null) {
    path.push(current);
    current = current.parentNode;
  }
  return path;
}

// Pointer hits often land on text/token descendants. This normalizes those
// hits back to the row elements InteractionManager knows how to resolve.
function closestSelectableRow(element: Element): HTMLElement | undefined {
  const row = element.closest('[data-line], [data-column-number]');
  if (row instanceof HTMLElement) {
    return row;
  }

  const annotationRow = element.closest(
    '[data-line-annotation], [data-gutter-buffer="annotation"]'
  );
  if (!(annotationRow instanceof HTMLElement)) {
    return undefined;
  }

  const previousRow = annotationRow.previousElementSibling;
  return previousRow instanceof HTMLElement &&
    (previousRow.hasAttribute('data-line') ||
      previousRow.hasAttribute('data-column-number'))
    ? previousRow
    : undefined;
}

// Resolve the shadow annotation row an event target projects into, from
// either slotted light-DOM content or the slot element itself.
function annotationRowFromSlot(element: Element): HTMLElement | undefined {
  const slotted = element.closest('[slot^="annotation-"]');
  const slot =
    slotted instanceof HTMLElement && slotted.assignedSlot != null
      ? slotted.assignedSlot
      : element.tagName === 'SLOT'
        ? element
        : undefined;
  const row = slot?.closest('[data-line-annotation]');
  return row instanceof HTMLElement ? row : undefined;
}

function getAnnotationSlotName(element: Element): string | undefined {
  const slottedElement = element.closest('[slot^="annotation-"]');
  if (slottedElement instanceof HTMLElement) {
    return slottedElement.getAttribute('slot') ?? undefined;
  }

  if (element instanceof HTMLElement) {
    const slotName = element.getAttribute('name') ?? undefined;
    return slotName != null && slotName.startsWith('annotation-')
      ? slotName
      : undefined;
  }

  return undefined;
}

function selectionPointFromAnnotationSlotName(
  slotName: string | undefined
): SelectionPoint | undefined {
  if (slotName == null) {
    return undefined;
  }

  const match = /^annotation-(?:(additions|deletions)-)?(\d+)$/.exec(slotName);
  if (match == null) {
    return undefined;
  }

  const lineNumber = Number.parseInt(match[2], 10);
  if (!Number.isFinite(lineNumber) || lineNumber <= 0) {
    return undefined;
  }

  const side = match[1] as SelectionSide | undefined;
  return { lineNumber, side };
}

interface ElementFromPointRoot {
  elementFromPoint(x: number, y: number): Element | null;
}

function hasElementFromPoint(
  value: Node | undefined
): value is Node & ElementFromPointRoot {
  return (
    value != null &&
    typeof (value as Partial<ElementFromPointRoot>).elementFromPoint ===
      'function'
  );
}

function areSelectionRangesEqual(
  first: SelectedLineRange | null,
  second: SelectedLineRange | null
): boolean {
  return (
    first === second ||
    areSelectionsEqual(first ?? undefined, second ?? undefined)
  );
}

function areLineRenderStatesEqual(
  first: LineRenderState | undefined,
  second: LineRenderState
): boolean {
  return (
    first?.highlightSide === second.highlightSide &&
    first?.lineNumberOnly === second.lineNumberOnly &&
    areSelectionRangesEqual(first?.range ?? null, second.range)
  );
}

// The first and last rows a closed semantic fold's row or a gap stands for,
// in the view's own row numbering, or undefined for any other row.
function getRowRange(element: HTMLElement): [number, number] | undefined {
  const rows = element.getAttribute('data-row-range');
  if (rows == null) {
    return undefined;
  }
  const [firstRow, lastRow] = rows.split(',').map(Number);
  return [firstRow, lastRow];
}

function getLineTypeFromElement(element: HTMLElement): LineTypes | undefined {
  const lineType = element.getAttribute('data-line-type');
  if (lineType == null) {
    return undefined;
  }
  switch (lineType) {
    case 'change-deletion':
    case 'change-addition':
    case 'change-moved':
    case 'change-moved-with-edit':
    case 'change-edited':
    case 'change-renamed':
    case 'change-reordered':
    case 'change-reformatted':
    case 'change-extracted-function':
    case 'change-inlined-function':
    case 'context':
    case 'context-expanded':
      return lineType;
    default:
      return undefined;
  }
}

function debugLogIfEnabled(
  debugLogType: LogTypes | undefined = 'none',
  logIfType: 'move' | 'click',
  ...args: unknown[]
) {
  switch (debugLogType) {
    case 'none':
      return;
    case 'both':
      break;
    case 'click':
      if (logIfType !== 'click') {
        return;
      }
      break;
    case 'move':
      if (logIfType !== 'move') {
        return;
      }
      break;
  }
  console.log(...args);
}
