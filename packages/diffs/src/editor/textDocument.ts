import type { MatchRange, SearchMatchVisitor, SearchParams } from '../search';
import { countLineBreaks } from '../utils/computeFileOffsets';
import {
  type LineEnding,
  lineEndingOf,
  normalizeLineBreaks,
} from '../utils/lineEndings';
import {
  coalesceEditStackEntries,
  createEditStackEntry,
  EditStack,
  shouldCoalesceEditStackEntry,
} from './editStack';
import { PieceTable } from './pieceTable';
import { setTextDocumentChangeTransaction } from './textDocumentChangeTransaction';
import type {
  EditHistoryState,
  EditorChange,
  EditorLineAnnotation,
  EditorSelection,
  EditorType,
  Position,
  Range,
  ResolvedTextEdit,
  TextEdit,
} from './types';

export type { Position, Range, TextEdit } from './types';

export interface TextDocumentChange {
  /** The edits that were applied to the text document. */
  readonly changes: EditorChange[];
  /** First line whose rendered content or tokenizer state may have changed. */
  readonly startLine: number;
  /** Character on the first changed line where the edit began. */
  readonly startCharacter: number;
  /** Character on the original last changed line where the edit ended. */
  readonly endCharacter: number;
  /** Last line whose rendered content may have changed after the edit. */
  readonly endLine: number;
  /** Whether the original edit range ended at the previous document EOF. */
  readonly endedAtDocumentEnd: boolean;
  /** Line count before the edit was applied. */
  readonly previousLineCount: number;
  /** Line count after the edit was applied. */
  readonly lineCount: number;
  /** Difference between the old and new line counts. */
  readonly lineDelta: number;
  /** Exact rendered line ranges touched by each edit after the edit was applied. */
  readonly changedLineRanges: readonly [startLine: number, endLine: number][];
  /** Per-edit rendered line ranges before adjacent ranges are coalesced. */
  readonly changedLineChanges?: readonly [
    startLine: number,
    endLine: number,
    lineDelta: number,
    startCharacter?: number,
    endCharacter?: number,
    endedAtDocumentEnd?: boolean,
  ][];
}

/**
 * Whether a change moved lines: it added or removed a line break somewhere,
 * even when a batch did both and the line count came out the same. Rows below
 * such an edit show other lines afterwards.
 */
export function changeMovesLines(change: TextDocumentChange): boolean {
  return (
    change.lineDelta !== 0 ||
    change.changes.some(
      (edit) =>
        edit.range.start.line !== edit.range.end.line ||
        edit.text.includes('\n')
    )
  );
}

// Metadata-less replay results include the resolved edits so Editor can remap
// its live selections without storing a snapshot on the history entry.
type TextDocumentHistoryResult<EType extends EditorType, LAnnotation> = [
  change: TextDocumentChange,
  selections?: EditorSelection[],
  lineAnnotations?: EditorLineAnnotation<EType, LAnnotation>[],
  selectionEdits?: ResolvedTextEdit[],
];

/**
 * A vscode-languageserver-textdocument compatible text document.
 */
export class TextDocument<
  EType extends EditorType = EditorType,
  LAnnotation = unknown,
> {
  #uri: string;
  #languageId: string;
  #version: number;
  #pieceTable: PieceTable;
  #editStack: EditStack<EType, LAnnotation>;
  #eol: LineEnding;
  // The whole text as last read, with the file's line ending. Dropped by any
  // change to the text or to the ending.
  #text: string | undefined;

  constructor(
    uri: string,
    text: string,
    languageId = 'text',
    version = 0,
    editStack: EditStack<EType, LAnnotation> = new EditStack(),
    eol?: LineEnding
  ) {
    this.#uri = new URL(uri, 'file://').toString();
    this.#languageId = languageId;
    this.#version = version;
    // The document keeps one kind of line break, `\n`. The file's own line
    // ending, taken from its first line break, is put back on the way out,
    // so a file keeps its convention while every line break inside is one
    // character. Defaults to Unix `\n` when the text has no line break.
    this.#eol = eol ?? lineEndingOf(text);
    this.#pieceTable = new PieceTable(normalizeLineBreaks(text));
    this.#editStack = editStack;
  }

  get uri(): string {
    return this.#uri;
  }

  get languageId(): string {
    return this.#languageId;
  }

  get version(): number {
    return this.#version;
  }

  get lineCount(): number {
    return this.#pieceTable.lineCount;
  }

  get eol(): LineEnding {
    return this.#eol;
  }

  get history(): EditHistoryState<EType, LAnnotation> {
    return this.#editStack.getLiveState();
  }

  get canUndo(): boolean {
    return this.#editStack.canUndo;
  }

  get canRedo(): boolean {
    return this.#editStack.canRedo;
  }

  /** Clear undo and redo history without changing the document contents. */
  clearHistory(): void {
    this.#editStack.clear();
  }

  positionAt(offset: number): Position {
    return this.normalizePosition(this.#pieceTable.positionAt(offset));
  }

  positionsAt(offsets: readonly number[]): Position[] {
    const positions = this.#pieceTable.positionsAt(offsets);
    for (let i = 0; i < positions.length; i++) {
      positions[i] = this.normalizePosition(positions[i]);
    }
    return positions;
  }

  offsetAt(position: Position): number {
    return this.#pieceTable.offsetAt(this.normalizePosition(position));
  }

  /** The text, with the file's line ending. */
  getText(range?: Range): string {
    if (range === undefined) {
      this.#text ??= this.#withEol(this.#pieceTable.getText());
      return this.#text;
    }
    // Clamp the range to visible line content before extracting text. A
    // preserved vertical-move "goal column" can leave a selection focus whose
    // character overshoots a shorter line; without this, the piece table clamps
    // to the line's offset span (which includes the trailing line break) and
    // copy/cut would pull in that newline. Mirrors `offsetAt`, which normalizes
    // positions the same way.
    return this.#withEol(
      this.#pieceTable.getText({
        start: this.normalizePosition(range.start),
        end: this.normalizePosition(range.end),
      })
    );
  }

  /** A line's text; with `includeLineBreak`, ending in the file's line ending. */
  getLineText(line: number, includeLineBreak?: boolean): string {
    const text = this.#pieceTable.getLineText(line, includeLineBreak);
    return includeLineBreak === true ? this.#withEol(text) : text;
  }

  /**
   * Adopts the first line break in replacement text, keeping the current
   * ending if there are no breaks. Internal line breaks stay as `\n`.
   */
  adoptLineEnding(text: string): void {
    if (!/[\r\n]/.test(text)) {
      return;
    }
    this.#eol = lineEndingOf(text);
    this.#text = undefined;
  }

  // Rewrites every line break in `text` to the one the document keeps.
  // Clipboard and file text can carry Windows (`\r\n`) or classic-Mac
  // (`\r`) breaks.
  normalizeEol(text: string): string {
    return normalizeLineBreaks(text);
  }

  // Puts the file's line ending back into text read from the document.
  #withEol(text: string): string {
    return this.#eol === '\n' ? text : text.replaceAll('\n', this.#eol);
  }

  getLineLength(line: number, includeLineBreak?: boolean): number {
    return this.#pieceTable.getLineLength(line, includeLineBreak);
  }

  charAt(offset: number): string;
  charAt(position: Position): string;
  charAt(positionOrOffset: Position | number): string {
    if (typeof positionOrOffset === 'number') {
      return this.#pieceTable.charAt(positionOrOffset);
    }
    return this.#pieceTable.charAt(this.offsetAt(positionOrOffset));
  }

  getTextSlice(start: number, end: number): string {
    return this.#pieceTable.getTextSlice(start, end);
  }

  findNextNonOverlappingSubstring(
    needle: string,
    occupied: readonly [start: number, end: number][]
  ): number | undefined {
    return this.#pieceTable.findNextNonOverlappingSubstring(needle, occupied);
  }

  search(
    searchParams: SearchParams,
    limit?: number,
    onMatch?: SearchMatchVisitor
  ): MatchRange[] {
    return this.#pieceTable.search(searchParams, limit, onMatch);
  }

  applyEdits(
    edits: TextEdit[],
    updateHistory = true,
    selectionsBefore?: EditorSelection[],
    selectionsAfter?: EditorSelection[],
    undoBoundary = false
  ): TextDocumentChange | undefined {
    if (edits.length === 0) {
      return;
    }
    return this.#applyResolvedEdits(
      this.#sortAndValidateResolvedEdits(this.resolveEdits(edits)),
      updateHistory,
      selectionsBefore,
      selectionsAfter,
      undoBoundary
    );
  }

  // Converts line/character ranges to the exact UTF-16 offsets applyEdits
  // uses, including widening invalid boundaries so they cannot split a valid
  // surrogate pair. Editor caret remapping uses the same resolved geometry.
  resolveEdits(edits: readonly TextEdit[]): ResolvedTextEdit[] {
    return edits.map((edit) => this.#resolveEdit(edit));
  }

  applyResolvedEdits(
    edits: ResolvedTextEdit[],
    updateHistory = true,
    selectionsBefore?: EditorSelection[],
    selectionsAfter?: EditorSelection[],
    undoBoundary = false
  ): TextDocumentChange | undefined {
    if (edits.length === 0) {
      return undefined;
    }
    return this.#applyResolvedEdits(
      this.#sortAndValidateResolvedEdits(
        edits.map((edit) => this.#normalizeResolvedEdit(edit))
      ),
      updateHistory,
      selectionsBefore,
      selectionsAfter,
      undoBoundary
    );
  }

  // Every edit joins the undo timeline: an edit applied with
  // `updateHistory=false` affects the edit stack exactly as the identical
  // call with `updateHistory=true` and no selections or undo boundary would.
  // The flag only controls whether the caller's interaction metadata is
  // recorded on the entry; the entry itself is always pushed (clearing any
  // pending redo) and coalesces by the normal geometry rules. This keeps a
  // mixed tracked/untracked sequence equivalent to the all-tracked sequence —
  // undo-to-exhaustion restores the original text, redo-to-exhaustion the
  // final text — instead of leaving frozen entries whose offsets go stale.
  // Only history replay (undo/redo) writes to the buffer without recording.
  #applyResolvedEdits(
    resolvedEdits: ResolvedTextEdit[],
    updateHistory: boolean,
    selectionsBefore: EditorSelection[] | undefined,
    selectionsAfter: EditorSelection[] | undefined,
    undoBoundary: boolean
  ): TextDocumentChange {
    const entry = createEditStackEntry(
      this,
      resolvedEdits,
      this.#version,
      this.#version + 1,
      updateHistory ? selectionsBefore : undefined,
      updateHistory ? selectionsAfter : undefined
    );
    if (updateHistory && undoBoundary) {
      entry.undoBoundary = true;
    }
    const previousEntry = this.#editStack.peekUndoForCoalescing();
    const change = this.#applyResolvedEditsToBuffer(resolvedEdits);
    this.#version++;
    if (
      change.lineDelta === 0 &&
      shouldCoalesceEditStackEntry(previousEntry, entry)
    ) {
      this.#editStack.replaceLastUndo(
        coalesceEditStackEntries(previousEntry!, entry)
      );
    } else {
      this.#editStack.push(entry);
    }
    setTextDocumentChangeTransaction(change, {
      appliedEdits: entry.forwardEdits,
      inverseEdits: entry.inverseEdits,
    });
    return change;
  }

  setLastUndoSelectionsAfter(selections: EditorSelection[]): void {
    this.#editStack.setLastUndoSelectionsAfter(selections);
  }

  setLastUndoLineAnnotations(
    lineAnnotationsBefore: EditorLineAnnotation<EType, LAnnotation>[],
    lineAnnotationsAfter: EditorLineAnnotation<EType, LAnnotation>[]
  ): void {
    this.#editStack.setLastUndoLineAnnotations(
      lineAnnotationsBefore,
      lineAnnotationsAfter
    );
  }

  undo(): TextDocumentHistoryResult<EType, LAnnotation> | undefined {
    const entry = this.#editStack.popUndoToRedo();
    if (entry === undefined) {
      return undefined;
    }
    const change = this.#applyResolvedEditsToBuffer(entry.inverseEdits);
    if (change === undefined) {
      return undefined;
    }
    setTextDocumentChangeTransaction(change, {
      appliedEdits: entry.inverseEdits,
      inverseEdits: entry.forwardEdits,
    });
    this.#version = entry.versionBefore;
    const selections = entry.selectionsBefore?.slice();
    return [
      change,
      selections,
      entry.lineAnnotationsBefore?.slice(),
      selections === undefined
        ? entry.inverseEdits.map((edit) => ({ ...edit }))
        : undefined,
    ];
  }

  redo(): TextDocumentHistoryResult<EType, LAnnotation> | undefined {
    const entry = this.#editStack.popRedoToUndo();
    if (entry === undefined) {
      return undefined;
    }
    const change = this.#applyResolvedEditsToBuffer(entry.forwardEdits);
    if (change === undefined) {
      return undefined;
    }
    setTextDocumentChangeTransaction(change, {
      appliedEdits: entry.forwardEdits,
      inverseEdits: entry.inverseEdits,
    });
    this.#version = entry.versionAfter;
    const selections = entry.selectionsAfter?.slice();
    return [
      change,
      selections,
      entry.lineAnnotationsAfter?.slice(),
      selections === undefined
        ? entry.forwardEdits.map((edit) => ({ ...edit }))
        : undefined,
    ];
  }

  normalizePosition(position: Position): Position {
    const line = TextDocument.#clampIndex(position.line, this.lineCount - 1);
    return {
      line,
      character: TextDocument.#clampIndex(
        position.character,
        this.getLineLength(line)
      ),
    };
  }

  // Math.min/max pass NaN through, and a fractional index breaks the
  // integer-keyed line-offset lookup — either way the resolved offset becomes
  // NaN and a degenerate edit range can swallow the whole document. Malformed
  // components clamp like any other out-of-range value: NaN and -Infinity act
  // as 0, fractions floor, +Infinity clamps to the max.
  static #clampIndex(value: number, max: number): number {
    if (Number.isNaN(value)) {
      return 0;
    }
    return Math.max(0, Math.min(Math.floor(value), max));
  }

  #resolveEdit(edit: TextEdit): ResolvedTextEdit {
    let start = this.offsetAt(edit.range.start);
    let end = this.offsetAt(edit.range.end);
    if (start > end) {
      const t = start;
      start = end;
      end = t;
    }
    return this.#normalizeResolvedEdit({
      start,
      end,
      text: edit.newText,
    });
  }

  // Snaps an insertion before a pair and widens replacement boundaries
  // outward, so every edit addresses whole UTF-16 surrogate pairs.
  #normalizeResolvedEdit(edit: ResolvedTextEdit): ResolvedTextEdit {
    let { start, end } = edit;
    const isInsertion = start === end;
    if (this.#isInsideSurrogatePair(start)) {
      start--;
    }
    if (isInsertion) {
      end = start;
    } else if (this.#isInsideSurrogatePair(end)) {
      end++;
    }
    // The text goes in with the document's line break, so a resolved edit
    // is exactly what gets applied, remapped and recorded.
    return { start, end, text: this.normalizeEol(edit.text) };
  }

  // A UTF-16 offset is invalid when it sits between the high and low units of
  // one well-formed surrogate pair. Lone surrogate units remain addressable.
  #isInsideSurrogatePair(offset: number): boolean {
    const previous = this.#pieceTable.charAt(offset - 1).charCodeAt(0);
    const next = this.#pieceTable.charAt(offset).charCodeAt(0);
    return (
      previous >= 0xd800 &&
      previous <= 0xdbff &&
      next >= 0xdc00 &&
      next <= 0xdfff
    );
  }

  #sortAndValidateResolvedEdits(edits: ResolvedTextEdit[]): ResolvedTextEdit[] {
    // Put zero-width edits before ranges at the same start so validation and
    // application do not depend on the caller's batch order.
    const sortedEdits = [...edits].sort((a, b) => {
      const startDelta = a.start - b.start;
      return startDelta === 0 ? a.end - b.end : startDelta;
    });
    for (let i = 0; i < sortedEdits.length - 1; i++) {
      if (sortedEdits[i].end > sortedEdits[i + 1].start) {
        throw new Error('Overlapping text edits are not supported');
      }
    }
    return sortedEdits;
  }

  #applyResolvedEditsToBuffer(edits: ResolvedTextEdit[]): TextDocumentChange {
    const table = this.#pieceTable;
    const previousLineCount = table.lineCount;
    const previousLastLineLength = table.getLineLength(previousLineCount - 1);
    const editPositions = this.positionsAt(
      edits.flatMap((edit) => [edit.start, edit.end])
    );
    const startPosition = editPositions[0];
    const endPosition = editPositions[editPositions.length - 1];
    const endedAtDocumentEnd =
      endPosition.line === previousLineCount - 1 &&
      endPosition.character === previousLastLineLength;
    table.applyEdits(edits);
    this.#text = undefined;
    const changedLineRange = this.#computeChangedLineRange(
      edits,
      editPositions,
      previousLineCount - 1,
      previousLastLineLength
    );
    const lineCount = table.lineCount;
    const change: TextDocumentChange = {
      changes: edits.map((edit, index) => ({
        ...edit,
        range: {
          start: editPositions[index * 2],
          end: editPositions[index * 2 + 1],
        },
      })),
      startLine: changedLineRange.startLine,
      startCharacter: startPosition.character,
      endCharacter: endPosition.character,
      endLine: Math.min(changedLineRange.endLine, Math.max(0, lineCount - 1)),
      endedAtDocumentEnd,
      previousLineCount,
      lineCount,
      lineDelta: lineCount - previousLineCount,
      changedLineRanges: changedLineRange.ranges,
      changedLineChanges: changedLineRange.changes,
    };
    return change;
  }

  // The lines each edit changed, in the document after the edits. Every line
  // break is one `\n`, so an edit adds the breaks in its text and removes
  // the lines it spanned.
  #computeChangedLineRange(
    edits: ResolvedTextEdit[],
    editPositions: Position[],
    previousLastLine: number,
    previousLastLineLength: number
  ): {
    startLine: number;
    endLine: number;
    ranges: [number, number][];
    changes: [
      startLine: number,
      endLine: number,
      lineDelta: number,
      startCharacter: number,
      endCharacter: number,
      endedAtDocumentEnd: boolean,
    ][];
  } {
    let startLine = Infinity;
    let endLine = 0;
    let lineDeltaBeforeEdit = 0;
    const ranges: [number, number][] = [];
    const changes: [
      startLine: number,
      endLine: number,
      lineDelta: number,
      startCharacter: number,
      endCharacter: number,
      endedAtDocumentEnd: boolean,
    ][] = [];
    for (let i = 0; i < edits.length; i++) {
      const edit = edits[i];
      const editStart = editPositions[i * 2];
      const editEnd = editPositions[i * 2 + 1];
      const editStartLine = editStart.line;
      const editEndLine = editEnd.line;
      const insertedLineSpan = countLineBreaks(edit.text);
      const changedStartLine = editStartLine + lineDeltaBeforeEdit;
      const changedEndLine = changedStartLine + insertedLineSpan;
      const lineDelta = insertedLineSpan - (editEndLine - editStartLine);
      startLine = Math.min(startLine, editStartLine);
      endLine = Math.max(endLine, changedEndLine);
      const lastRange = ranges[ranges.length - 1];
      if (lastRange !== undefined && changedStartLine <= lastRange[1] + 1) {
        ranges[ranges.length - 1] = [
          lastRange[0],
          Math.max(lastRange[1], changedEndLine),
        ];
      } else {
        ranges.push([changedStartLine, changedEndLine]);
      }
      changes.push([
        changedStartLine,
        changedEndLine,
        lineDelta,
        editStart.character,
        editEnd.character,
        editEndLine === previousLastLine &&
          editEnd.character === previousLastLineLength,
      ]);
      lineDeltaBeforeEdit += lineDelta;
    }
    if (startLine === Infinity) {
      return {
        startLine: 0,
        endLine: 0,
        ranges: [[0, 0]],
        changes: [[0, 0, 0, 0, 0, false]],
      };
    }
    return { startLine, endLine, ranges, changes };
  }
}
