import { type CSSProperties, type ReactNode } from 'react';

import type {
  FileOptions as FileClassOptions,
  FileEditChangeHandler,
  FileEditCompleteHandler,
} from '../components/File';
import type {
  FileDiffOptions as FileDiffClassOptions,
  FileDiffEditChangeHandler,
  FileDiffEditCompleteHandler,
} from '../components/FileDiff';
import type { EditorOptions } from '../edit';
import type { GetHoveredLineResult } from '../managers/InteractionManager';
import type { SearchPanelState, SearchSession } from '../search';
import type { SearchPanelSlot } from '../search/SearchPanelSlot';
import type {
  DiffLineAnnotation,
  FileContents,
  FileDiffMetadata,
  LineAnnotation,
  SelectedLineRange,
  VirtualFileMetrics,
} from '../types';

export type { SearchPanelState, SearchSession };

/** Attach inputRef to the Find input for mount and keyboard focus requests. */
export type SearchPanelRenderer = (
  search: SearchSession,
  inputRef: SearchPanelSlot['inputRef']
) => ReactNode;

type ReactOwnedEditCallbacks = 'onEditChange' | 'onEditComplete';

export type FileDiffOptions<LAnnotation, Caret> = Omit<
  FileDiffClassOptions<LAnnotation, Caret>,
  ReactOwnedEditCallbacks
>;

export type FileOptions<LAnnotation, Caret> = Omit<
  FileClassOptions<LAnnotation, Caret>,
  ReactOwnedEditCallbacks
>;

export interface DiffBasePropsReact<LAnnotation, Caret> {
  options?: FileDiffOptions<LAnnotation, Caret>;
  /** Whether this surface has an active edit session. */
  edit?: boolean;
  renderSearchPanel?: SearchPanelRenderer;
  /** Creation-time options passed to the nearest EditProvider factory. */
  editorOptions?: EditorOptions<'file-diff', LAnnotation, Caret>;
  /** Retain this editable draft and its undo/redo history in memory. */
  editStateKey?: string;
  /**
   * Fired for every document change of an active edit session, with the same
   * `EditorChangeEvent` the editor reports through its own `onChange`. Don't
   * feed this data back into the component.
   *
   * When editing a diff, you are editing the contents of the new file. You
   * cannot edit the contents of the old file. You are not getting back an
   * update `fileDiff` during this edit session.
   */
  onEditChange?: FileDiffEditChangeHandler<LAnnotation, Caret>;
  /**
   * Fired when `edit` toggles false or the component unmounts. Return `'accept'`
   * to install the completed diff and annotations or `'reject'` to restore the
   * external values. The event contains the detached editor with its final
   * state.
   */
  onEditComplete?: FileDiffEditCompleteHandler<LAnnotation, Caret>;
  metrics?: VirtualFileMetrics;
  lineAnnotations?: DiffLineAnnotation<LAnnotation>[];
  selectedLines?: SelectedLineRange | null;
  /** Receives the matching diff. */
  renderAnnotation?(
    annotation: DiffLineAnnotation<LAnnotation>,
    fileDiff: FileDiffMetadata
  ): ReactNode;
  renderCustomHeader?(fileDiff: FileDiffMetadata): ReactNode;
  renderHeaderPrefix?(fileDiff: FileDiffMetadata): ReactNode;
  renderHeaderFilenameSuffix?(fileDiff: FileDiffMetadata): ReactNode;
  renderHeaderMetadata?(fileDiff: FileDiffMetadata): ReactNode;
  renderGutterUtility?(
    getHoveredLine: () => GetHoveredLineResult<'diff'> | undefined
  ): ReactNode;
  className?: string;
  style?: CSSProperties;
  prerenderedHTML?: string;
}

export interface FileProps<LAnnotation, Caret> {
  file: FileContents;
  options?: FileOptions<LAnnotation, Caret>;
  /** Whether this surface has an active edit session. */
  edit?: boolean;
  renderSearchPanel?: SearchPanelRenderer;
  /** Creation-time options passed to the nearest EditProvider factory. */
  editorOptions?: EditorOptions<'file', LAnnotation, Caret>;
  /** Retain this editable draft and its undo/redo history in memory. */
  editStateKey?: string;
  /**
   * Fired for every document change of an active edit session, with the same
   * `EditorChangeEvent` the editor reports through its own `onChange`. Don't
   * feed this data back into the component.
   */
  onEditChange?: FileEditChangeHandler<LAnnotation, Caret>;
  /**
   * Fired when `edit` toggles false or the component unmounts. Return `'accept'`
   * to install the completed file and annotations or `'reject'` to restore the
   * external values. The event contains the detached editor with its final
   * state.
   */
  onEditComplete?: FileEditCompleteHandler<LAnnotation, Caret>;
  metrics?: VirtualFileMetrics;
  lineAnnotations?: LineAnnotation<LAnnotation>[];
  selectedLines?: SelectedLineRange | null;
  /** Receives the matching file. */
  renderAnnotation?(
    annotation: LineAnnotation<LAnnotation>,
    file: FileContents
  ): ReactNode;
  renderCustomHeader?(file: FileContents): ReactNode;
  renderHeaderPrefix?(file: FileContents): ReactNode;
  renderHeaderFilenameSuffix?(file: FileContents): ReactNode;
  renderHeaderMetadata?(file: FileContents): ReactNode;
  renderGutterUtility?(
    getHoveredLine: () => GetHoveredLineResult<'file'> | undefined
  ): ReactNode;
  className?: string;
  style?: CSSProperties;
  prerenderedHTML?: string;
  disableWorkerPool?: boolean;
}
