'use client';

import {
  type FileEditChangeHandler,
  type FileEditCompleteEvent,
  type FileEditCompleteHandler,
} from '../components/File';
import { DIFFS_TAG_NAME } from '../constants';
import type { FileProps } from './types';
import { renderFileChildren } from './utils/renderFileChildren';
import { templateRender } from './utils/templateRender';
import { useFileInstance } from './utils/useFileInstance';
import { useSearchPanel } from './utils/useSearchPanel';

export type {
  FileEditChangeHandler,
  FileEditCompleteEvent,
  FileEditCompleteHandler,
};
export type { FileOptions } from './types';

export function File<LAnnotation = undefined, Caret = undefined>({
  file,
  lineAnnotations,
  selectedLines,
  options,
  renderSearchPanel,
  editorOptions,
  editStateKey,
  metrics,
  className,
  style,
  renderAnnotation,
  renderCustomHeader,
  renderHeaderPrefix,
  renderHeaderFilenameSuffix,
  renderHeaderMetadata,
  prerenderedHTML,
  renderGutterUtility,
  disableWorkerPool = false,
  edit = false,
  onEditChange,
  onEditComplete,
}: FileProps<LAnnotation, Caret>): React.JSX.Element {
  const searchPanel = useSearchPanel(renderSearchPanel, editorOptions);
  const {
    ref,
    getHoveredLine,
    getAnnotationSlotName,
    file: renderedFile,
    lineAnnotations: renderedAnnotations,
  } = useFileInstance({
    file,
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
  const children = renderFileChildren({
    file: renderedFile,
    renderAnnotation,
    renderCustomHeader,
    renderHeaderPrefix,
    renderHeaderFilenameSuffix,
    renderHeaderMetadata,
    renderGutterUtility,
    lineAnnotations: renderedAnnotations,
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
