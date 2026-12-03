'use client';

import { DIFFS_TAG_NAME } from '../constants';
import type { DiffFileInput, FileContents } from '../types';
import type { DiffBasePropsReact } from './types';
import { renderDiffChildren } from './utils/renderDiffChildren';
import { templateRender } from './utils/templateRender';
import { useFileDiffInstance } from './utils/useFileDiffInstance';
import { useSearchPanel } from './utils/useSearchPanel';

export type { FileContents };

interface MultiFileDiffBaseProps<LAnnotation, Caret> extends DiffBasePropsReact<
  LAnnotation,
  Caret
> {
  disableWorkerPool?: boolean;
}

export type MultiFileDiffProps<LAnnotation, Caret> = MultiFileDiffBaseProps<
  LAnnotation,
  Caret
> &
  DiffFileInput;

export function MultiFileDiff<LAnnotation = undefined, Caret = undefined>({
  oldFile,
  newFile,
  options,
  renderSearchPanel,
  editorOptions,
  editStateKey,
  metrics,
  lineAnnotations,
  selectedLines,
  className,
  style,
  prerenderedHTML,
  renderAnnotation,
  renderCustomHeader,
  renderHeaderPrefix,
  renderHeaderFilenameSuffix,
  renderHeaderMetadata,
  renderGutterUtility,
  disableWorkerPool = false,
  edit = false,
  onEditChange,
  onEditComplete,
}: MultiFileDiffProps<LAnnotation, Caret>): React.JSX.Element {
  const searchPanel = useSearchPanel(renderSearchPanel, editorOptions);
  const {
    fileDiff,
    ref,
    getHoveredLine,
    getAnnotationSlotName,
    lineAnnotations: renderedAnnotations,
  } = useFileDiffInstance({
    oldFile,
    newFile,
    options,
    editorOptions: searchPanel.editorOptions,
    editStateKey,
    metrics,
    lineAnnotations,
    selectedLines,
    prerenderedHTML,
    hasGutterRenderUtility: renderGutterUtility != null,
    hasCustomHeader: renderCustomHeader != null,
    disableWorkerPool,
    edit,
    onEditChange,
    onEditComplete,
  });
  const children = renderDiffChildren({
    fileDiff,
    renderCustomHeader,
    renderHeaderPrefix,
    renderHeaderFilenameSuffix,
    renderHeaderMetadata,
    renderAnnotation,
    lineAnnotations: renderedAnnotations,
    renderGutterUtility,
    getHoveredLine,
    getAnnotationSlotName,
  });
  return (
    <DIFFS_TAG_NAME ref={ref} className={className} style={style}>
      {templateRender(children, prerenderedHTML)}
      {searchPanel.portal}
    </DIFFS_TAG_NAME>
  );
}
