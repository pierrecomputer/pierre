/** @jsxImportSource preact */
import { Component, Fragment } from 'preact';
import type { JSX } from 'preact';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'preact/hooks';

import { Icon } from '../components/Icon';
import { MiddleTruncate } from '../components/OverflowText';
import {
  CONTEXT_MENU_SLOT_NAME,
  CONTEXT_MENU_TRIGGER_TYPE,
  FILE_TREE_GUIDE_STYLE_ATTRIBUTE,
  HEADER_SLOT_NAME,
} from '../constants';
import type { RemappedIcon } from '../iconConfig';
import {
  FILE_TREE_RENAME_VIEW,
  FileTreeController,
} from '../model/FileTreeController';
import type {
  FileTreeStickyRowCandidate,
  FileTreeViewProps,
} from '../model/internalTypes';
import {
  computeFileTreeLayout,
  computeStickyRows,
  type FileTreeLayoutRange,
  type FileTreeLayoutSnapshot,
  type FileTreeLayoutStickyRow,
} from '../model/layout';
import type {
  FileTreeContextMenuButtonVisibility,
  FileTreeContextMenuItem,
  FileTreeContextMenuOpenContext,
  FileTreeContextMenuTriggerMode,
  FileTreeDirectoryHandle,
  FileTreeDropTarget,
  FileTreeItemHandle,
  FileTreeLabels,
  FileTreeRowDecoration,
  FileTreeVisibleRow,
} from '../model/publicTypes';
import {
  FILE_TREE_DEFAULT_ITEM_HEIGHT,
  FILE_TREE_DEFAULT_OVERSCAN,
  FILE_TREE_DEFAULT_VIEWPORT_HEIGHT,
} from '../model/virtualization';
import type { GitStatus } from '../publicTypes';
import type { SVGSpriteNames } from '../sprite';
import { DEFAULT_FILE_TREE_LABELS } from '../utils/fileTreeLabels';
import { GIT_STATUS_LABEL } from '../utils/gitStatusPresentation';
import { removeShadowStyle, setShadowStyle } from '../utils/shadowStyle';
import { shouldBumpControllerRevision } from './controllerSnapshotSubscription';
import {
  focusElement,
  getActiveTreeElement,
  getCachedViewportHeight,
  getParkedFocusedRowOffset,
  getResizeObserverViewportHeight,
  readMeasuredViewportHeight,
  scrollFocusedRowIntoView,
  scrollFocusedRowToOffset,
  scrollFocusedRowToViewportOffset,
} from './focusHelpers';
import { createFileTreeIconResolver } from './iconResolver';
import { classifyFileTreeRenameHandoff } from './renameHandoff';
import { RenameInput } from './RenameInput';
import { computeFileTreeRowElementAttributes } from './rowAttributes';
import {
  computeFileTreeRowClickPlan,
  type FileTreeRowClickMode,
} from './rowClickPlan';
import {
  MAX_SPACER_HEIGHT,
  setTreeScrollTop,
  syncScrollSpace,
  treeScrollTop,
} from './scrollSpace';

// Preserve spaces in labels without letting line breaks create extra rows.
// Accessible names, path keys and rename values still use the original text.
function singleLineName(name: string): string {
  return name.replace(/\r\n?|\n/g, ' ');
}

function formatFlattenedSegments(
  row: FileTreeVisibleRow,
  renameInput: JSX.Element | null = null,
  dragTargetFlattenedSegmentPath: string | null = null
): JSX.Element | string {
  'use no memo';
  const segments = row.flattenedSegments;
  if (segments == null || segments.length === 0) {
    return renameInput ?? row.name;
  }

  return (
    <span data-item-flattened-path>
      <span data-item-flattened-subitems>
        {segments.map((segment, index) => {
          const isLast = index === segments.length - 1;
          return (
            <Fragment key={segment.path}>
              <span
                data-item-flattened-subitem={segment.path}
                data-item-flattened-subitem-drag-target={
                  dragTargetFlattenedSegmentPath === segment.path
                    ? 'true'
                    : undefined
                }
              >
                {isLast && renameInput != null
                  ? renameInput
                  : singleLineName(segment.name)}
              </span>
              {isLast ? null : '/'}
            </Fragment>
          );
        })}
      </span>
    </span>
  );
}

function getFileTreeRowPath(row: FileTreeVisibleRow): string {
  return row.isFlattened
    ? (row.flattenedSegments?.findLast((segment) => segment.isTerminal)?.path ??
        row.path)
    : row.path;
}

// Browsers insert spaces between flex items when deriving an accessible
// name. Name the row once so changing the truncation layout can't introduce
// spaces inside a filename or around a path separator.
function getFileTreeRowAriaLabel(row: FileTreeVisibleRow): string {
  const flattenedSegments = row.flattenedSegments;
  if (flattenedSegments == null || flattenedSegments.length === 0) {
    return row.name;
  }

  return flattenedSegments.map((segment) => segment.name).join('/');
}

// Text a screen reader should hear for a row decoration. A row's `aria-label`
// replaces its contents as the accessible name, so decorations are otherwise
// never announced. Prefers the decoration's `title` (the tooltip sighted users
// see) and falls back to its visible `text`. Icon-only decorations without a
// title have nothing meaningful to announce.
function getRowDecorationAccessibleText(
  decoration: FileTreeRowDecoration | null
): string | null {
  if (decoration == null) {
    return null;
  }

  const title = decoration.title?.trim() ?? '';
  if (title !== '') {
    return title;
  }

  if ('text' in decoration) {
    const text = decoration.text.trim();
    return text === '' ? null : text;
  }

  return null;
}

// Accessible name for a tree row: the row's name followed by its custom
// decoration and built-in git status, e.g. "index.ts, Git status: modified".
function getFileTreeRowAccessibleName(
  row: FileTreeVisibleRow,
  customDecoration: FileTreeRowDecoration | null,
  gitStatus: GitStatus | null,
  containsGitChange: boolean,
  labels: FileTreeLabels
): string {
  let name = getFileTreeRowAriaLabel(row);
  const loadLabel = getLoadLabel(row, labels);
  if (loadLabel) name += `, ${loadLabel}`;
  const decoration = getRowDecorationAccessibleText(customDecoration);
  if (decoration != null) name += `, ${decoration}`;

  if (gitStatus != null) {
    const title = labels.gitStatusTitles[gitStatus];
    if (title !== '') name += `, ${title}`;
  }

  // An ignored folder has no status letter to take precedence over the dot.
  if (containsGitChange && (gitStatus == null || gitStatus === 'ignored')) {
    if (labels.containsGitStatusTitle !== '')
      name += `, ${labels.containsGitStatusTitle}`;
  }
  return name;
}

type FileTreeViewLayoutState = {
  scrollOrigin?: number;
  snapshot: FileTreeLayoutSnapshot<FileTreeVisibleRow>;
  // Rows rendered inside the sticky overlay. Usually equal to
  // `snapshot.sticky.rows`, but at scrollTop=0 we keep this populated with
  // what the overlay would contain at scrollTop=1 so the DOM is ready before
  // the first scroll lands (CSS hides the overlay until the user scrolls, so
  // there's no visual impact at rest). Without this, the overlay has to be
  // created in the same frame that the first scroll happens, and the compositor
  // paints the scrolled rows one frame before React can mount it — showing up
  // as a brief upward jump of the first sticky folder.
  overlayRows: readonly FileTreeLayoutStickyRow<FileTreeVisibleRow>[];
  overlayHeight: number;
  visibleRows: readonly FileTreeVisibleRow[];
};

// Native scrolling moves the window between row boundaries. Render only
// when the mounted range, a visible edge, or a pinned folder changes.
function hasSameScrollLayout(
  previous: FileTreeLayoutSnapshot<FileTreeVisibleRow>,
  next: FileTreeLayoutSnapshot<FileTreeVisibleRow>
): boolean {
  return (
    previous.window.startIndex === next.window.startIndex &&
    previous.window.endIndex === next.window.endIndex &&
    previous.visible.startIndex === next.visible.startIndex &&
    previous.visible.endIndex === next.visible.endIndex &&
    (previous.physical.scrollTop === 0) === (next.physical.scrollTop === 0) &&
    previous.sticky.rows.length === next.sticky.rows.length &&
    previous.sticky.rows.every(({ row, top }, index) => {
      const candidate = next.sticky.rows[index];
      return candidate?.row.index === row.index && candidate.top === top;
    })
  );
}

// Recycle buttons in place when retaining the overlap would still replace
// at least half the rows. Use the smaller window so resizing alone doesn't
// reassign buttons when one range contains the other.
function shouldRecycleWindow(
  previous: { start: number; end: number },
  next: FileTreeLayoutRange
): boolean {
  if (previous.start < 0 || next.startIndex < 0) return false;

  const overlap =
    Math.min(previous.end, next.endIndex) -
    Math.max(previous.start, next.startIndex) +
    1;
  const smallerWindow = Math.min(
    previous.end - previous.start + 1,
    next.endIndex - next.startIndex + 1
  );
  return overlap * 2 <= smallerWindow;
}

function getEventRowButton(
  target: EventTarget | null
): HTMLButtonElement | null {
  return target instanceof window.Element
    ? target.closest<HTMLButtonElement>('button[data-type="item"]')
    : null;
}

function computeStickyRowsFromCandidates(
  candidates: readonly FileTreeStickyRowCandidate[],
  scrollTop: number,
  itemHeight: number,
  totalRowCount: number
): readonly FileTreeLayoutStickyRow<FileTreeVisibleRow>[] {
  return candidates
    .map((candidate, slotDepth) => {
      const defaultTop = slotDepth * itemHeight;
      const nextBoundaryIndex = candidate.subtreeEndIndex + 1;
      if (nextBoundaryIndex >= totalRowCount) {
        return { row: candidate.row, top: defaultTop };
      }

      const nextBoundaryTop = nextBoundaryIndex * itemHeight - scrollTop;
      return {
        row: candidate.row,
        top: Math.min(defaultTop, nextBoundaryTop - itemHeight),
      };
    })
    .filter((entry) => entry.top + itemHeight > 0);
}

// Builds one visible-row snapshot so the layout engine and renderer consume the
// same projection, sticky chain, occlusion window, and mounted list slice.
//
// When sticky folders are disabled we skip materializing the full visible-row
// array — the layout engine only needs the total row count for geometry in
// that case, and the renderer can range-fetch the window slice directly from
// the controller. That keeps scroll work O(window) instead of O(total rows).
function computeFileTreeViewLayoutState({
  controller,
  scrollRows,
  keepFlowPath,
  itemHeight,
  overscan,
  scrollTop,
  stickyFolders,
  viewportHeight,
}: {
  controller: FileTreeController;
  scrollRows?: number;
  keepFlowPath?: string;
  itemHeight: number;
  overscan: number;
  scrollTop: number;
  stickyFolders: boolean;
  viewportHeight: number;
}): FileTreeViewLayoutState {
  const visibleCount = controller.getVisibleCount();
  const stickyCandidates =
    stickyFolders && visibleCount > 0 && scrollTop < visibleCount * itemHeight
      ? controller.getStickyRowCandidates(scrollTop, itemHeight)
      : [];
  const visibleRows =
    stickyCandidates == null && stickyFolders && visibleCount > 0
      ? controller.getVisibleRows(0, visibleCount - 1)
      : [];
  // Keep the pressed folder in flow. Ancestors can stay pinned without
  // replacing the activated button with the new sticky copy of that path.
  const pressedIndex =
    keepFlowPath == null
      ? -1
      : (stickyCandidates?.findIndex(
          ({ row }) => getFileTreeRowPath(row) === keepFlowPath
        ) ?? -1);
  const stickyRows =
    stickyCandidates == null
      ? undefined
      : computeStickyRowsFromCandidates(
          pressedIndex < 0
            ? stickyCandidates
            : stickyCandidates.slice(0, pressedIndex),
          scrollTop,
          itemHeight,
          visibleCount
        );
  const snapshot = computeFileTreeLayout(visibleRows, {
    itemHeight,
    overscan,
    scrollTop,
    stickyRows,
    totalRowCount: scrollRows ?? visibleCount,
    viewportHeight,
  });

  const previewStickyCandidates =
    stickyFolders && scrollTop <= 0 && visibleCount > 0
      ? controller.getStickyRowCandidates(1, itemHeight)
      : [];
  const overlayRows =
    previewStickyCandidates != null && scrollTop <= 0
      ? computeStickyRowsFromCandidates(
          previewStickyCandidates,
          1,
          itemHeight,
          visibleCount
        )
      : stickyFolders && scrollTop <= 0 && visibleRows.length > 0
        ? computeStickyRows(visibleRows, 1, itemHeight)
        : snapshot.sticky.rows;
  const overlayHeight = overlayRows.reduce(
    (maxBottom, entry) => Math.max(maxBottom, entry.top + itemHeight),
    0
  );

  return {
    overlayHeight,
    overlayRows,
    snapshot,
    visibleRows,
  };
}

const TOUCH_LONG_PRESS_DELAY = 400;
const TOUCH_LONG_PRESS_MOVE_THRESHOLD = 10;
const DRAG_EDGE_SCROLL_THRESHOLD = 40;
const DRAG_EDGE_SCROLL_MAX_SPEED = 18;

function getPointElement(
  rootNode: Document | ShadowRoot,
  clientX: number,
  clientY: number
): HTMLElement | null {
  const pointRoot = rootNode as Document & {
    elementFromPoint?: (x: number, y: number) => Element | null;
  };
  const documentElementFromPoint =
    document.elementFromPoint?.bind(document) ?? null;
  const element =
    pointRoot.elementFromPoint?.(clientX, clientY) ??
    documentElementFromPoint?.(clientX, clientY) ??
    null;
  if (
    rootNode instanceof ShadowRoot &&
    (element == null || !rootNode.contains(element))
  ) {
    return getShadowPointElementByGeometry(rootNode, clientX, clientY);
  }

  return element instanceof HTMLElement ? element : null;
}

function getShadowPointElementByGeometry(
  rootNode: ShadowRoot,
  clientX: number,
  clientY: number
): HTMLElement | null {
  const candidates = Array.from(
    rootNode.querySelectorAll<HTMLElement>(
      '[data-type="item"], [data-item-flattened-subitem]'
    )
  );
  for (let index = candidates.length - 1; index >= 0; index--) {
    const candidate = candidates[index];
    const rect = candidate.getBoundingClientRect();
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      return candidate;
    }
  }

  return null;
}

function resolveDropTargetFromElement(
  target: HTMLElement | null
): FileTreeDropTarget | null {
  const rowButton = target?.closest?.('[data-type="item"]');
  if (!(rowButton instanceof HTMLElement)) {
    return null;
  }

  const hoveredPath = rowButton.dataset.itemPath ?? null;
  if (hoveredPath == null) {
    return null;
  }

  const flattenedSegment = target?.closest?.('[data-item-flattened-subitem]');
  const flattenedSegmentPath =
    flattenedSegment instanceof HTMLElement
      ? (flattenedSegment.getAttribute('data-item-flattened-subitem') ?? null)
      : null;
  if (flattenedSegmentPath != null && flattenedSegmentPath.endsWith('/')) {
    return {
      directoryPath: flattenedSegmentPath,
      flattenedSegmentPath,
      hoveredPath,
      kind: 'directory',
    };
  }

  if (rowButton.dataset.itemType === 'folder') {
    return {
      directoryPath: hoveredPath,
      flattenedSegmentPath: null,
      hoveredPath,
      kind: 'directory',
    };
  }

  const parentPath = rowButton.dataset.itemParentPath ?? null;
  if (parentPath == null || parentPath.length === 0) {
    return {
      directoryPath: null,
      flattenedSegmentPath: null,
      hoveredPath,
      kind: 'root',
    };
  }

  return {
    directoryPath: parentPath,
    flattenedSegmentPath: null,
    hoveredPath,
    kind: 'directory',
  };
}

function createDragPreviewElement(sourceElement: HTMLElement): HTMLElement {
  const preview = sourceElement.cloneNode(true) as HTMLElement;
  preview.removeAttribute('id');
  preview.dataset.fileTreeDragPreview = 'true';
  preview.setAttribute('aria-hidden', 'true');
  preview.tabIndex = -1;
  Object.assign(preview.style, {
    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)',
    left: '0px',
    margin: '0',
    pointerEvents: 'none',
    position: 'fixed',
    top: '0px',
    translate: 'none',
    willChange: 'transform',
    zIndex: '10000',
  });
  return preview;
}

// Keep Safari’s native drag preview because detached custom images render incorrectly.
function shouldUseCustomPointerDragImage(): boolean {
  return navigator.vendor !== 'Apple Computer, Inc.';
}

function getDragEdgeScrollDelta(clientY: number, scrollRect: DOMRect): number {
  const topDistance = clientY - scrollRect.top;
  if (topDistance < DRAG_EDGE_SCROLL_THRESHOLD) {
    const clampedDistance = Math.max(0, topDistance);
    return -Math.ceil(
      ((DRAG_EDGE_SCROLL_THRESHOLD - clampedDistance) /
        DRAG_EDGE_SCROLL_THRESHOLD) *
        DRAG_EDGE_SCROLL_MAX_SPEED
    );
  }

  const bottomDistance = scrollRect.bottom - clientY;
  if (bottomDistance < DRAG_EDGE_SCROLL_THRESHOLD) {
    const clampedDistance = Math.max(0, bottomDistance);
    return Math.ceil(
      ((DRAG_EDGE_SCROLL_THRESHOLD - clampedDistance) /
        DRAG_EDGE_SCROLL_THRESHOLD) *
        DRAG_EDGE_SCROLL_MAX_SPEED
    );
  }

  return 0;
}

// Built-in git decorations now live in their own fixed lane so custom row
// decorations can coexist without borrowing git styling or precedence.
function getBuiltInGitStatusDecoration(
  gitStatus: GitStatus | null,
  containsGitChange: boolean,
  labels: FileTreeLabels
): FileTreeRowDecoration | null {
  if (gitStatus != null) {
    const label = GIT_STATUS_LABEL[gitStatus];
    if (label != null) {
      return {
        text: label,
        title: labels.gitStatusTitles[gitStatus],
      };
    }
  }

  if (containsGitChange) {
    return {
      icon: { name: 'file-tree-icon-dot', width: 6, height: 6 },
      title: labels.containsGitStatusTitle,
    };
  }

  return null;
}

// Walk canonical parents because flattening omits intermediate directories
// from the visible row's ancestor list. Stop at the first cached parent.
function getInheritedIgnoredGitStatus(
  path: string,
  ignoredDirectoryPaths: ReadonlySet<string> | undefined,
  ignoredInheritanceCache: Map<string, boolean> | undefined
): GitStatus | null {
  if (ignoredDirectoryPaths == null || ignoredInheritanceCache == null) {
    return null;
  }

  const visitedAncestors: string[] = [];
  let end = path.endsWith('/') ? path.length - 1 : path.length;
  while (end > 0) {
    end = path.lastIndexOf('/', end - 1);
    if (end < 0) break;
    const ancestorPath = path.slice(0, end + 1);
    const cached = ignoredInheritanceCache.get(ancestorPath);
    if (cached != null) {
      for (const visitedAncestor of visitedAncestors) {
        ignoredInheritanceCache.set(visitedAncestor, cached);
      }
      return cached ? 'ignored' : null;
    }

    if (ignoredDirectoryPaths.has(ancestorPath)) {
      ignoredInheritanceCache.set(ancestorPath, true);
      for (const visitedAncestor of visitedAncestors) {
        ignoredInheritanceCache.set(visitedAncestor, true);
      }
      return 'ignored';
    }

    visitedAncestors.push(ancestorPath);
  }

  for (const visitedAncestor of visitedAncestors) {
    ignoredInheritanceCache.set(visitedAncestor, false);
  }

  return null;
}

function isFileTreeDirectoryHandle(
  item: FileTreeItemHandle | null
): item is FileTreeDirectoryHandle {
  return item != null && 'toggle' in item;
}

function isSpaceSelectionKey(event: KeyboardEvent): boolean {
  return (
    event.code === 'Space' || event.key === ' ' || event.key === 'Spacebar'
  );
}

function isSearchOpenSeedKey(event: KeyboardEvent): boolean {
  return (
    event.key.length === 1 &&
    /^[\p{L}\p{N}]$/u.test(event.key) &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  );
}

// Keep the path inside the quoted CSS string and prevent </style> in SSR HTML.
// The space terminates each hex escape even if the next character is a hex digit.
function getFileTreeGuideStyleText(focusedParentPath: string | null): string {
  if (focusedParentPath == null) {
    return '';
  }

  const escapedPath = focusedParentPath.replace(
    /["\\\n\r\f<]/g,
    (character) => `\\${character.charCodeAt(0).toString(16)} `
  );
  return `[data-item-section="spacing-item"][data-ancestor-path="${escapedPath}"] { opacity: 1; }`;
}

function isContextMenuOpenKey(event: KeyboardEvent): boolean {
  return (event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu';
}

// Sticky DOM reads are only needed for keys whose behavior depends on the
// current focused row. This keeps ordinary keydowns out of the query/measure
// path while preserving stale-DOM-focus repair for sticky keyboard actions.
function canKeyUseStickyKeyboardState(
  event: KeyboardEvent,
  contextMenuEnabled: boolean
): boolean {
  if (contextMenuEnabled && isContextMenuOpenKey(event)) {
    return true;
  }

  if ((event.ctrlKey || event.metaKey) && isSpaceSelectionKey(event)) {
    return true;
  }

  return (
    event.key === 'ArrowDown' ||
    event.key === 'ArrowLeft' ||
    event.key === 'ArrowRight' ||
    event.key === 'ArrowUp'
  );
}

const BLOCKED_CONTEXT_MENU_NAV_KEYS = new Set([
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'End',
  'Home',
  'PageDown',
  'PageUp',
]);

function isEventInContextMenu(event: Event): boolean {
  for (const entry of event.composedPath()) {
    if (!(entry instanceof HTMLElement)) {
      continue;
    }

    if (entry.dataset.fileTreeContextMenuRoot === 'true') {
      return true;
    }

    if (
      entry.dataset.type === 'context-menu-anchor' ||
      entry.dataset.type === CONTEXT_MENU_TRIGGER_TYPE
    ) {
      return true;
    }

    if (entry.getAttribute('slot') === CONTEXT_MENU_SLOT_NAME) {
      return true;
    }
  }

  return false;
}

function serializeAnchorRect(
  rect: DOMRect
): FileTreeContextMenuOpenContext['anchorRect'] {
  return {
    bottom: rect.bottom,
    height: rect.height,
    left: rect.left,
    right: rect.right,
    top: rect.top,
    width: rect.width,
    x: rect.x,
    y: rect.y,
  };
}

function createAnchorRectFromPoint(
  x: number,
  y: number
): FileTreeContextMenuOpenContext['anchorRect'] {
  return {
    bottom: y,
    height: 0,
    left: x,
    right: x,
    top: y,
    width: 0,
    x,
    y,
  };
}

// The floating trigger is positioned against the root container, not the
// scrollbox. Using root-relative coordinates keeps sticky rows aligned even
// during the native scroll step before React processes the new layout.
function getContextMenuAnchorTop(
  rootElement: HTMLElement | null,
  itemElement: HTMLElement
): number {
  if (rootElement == null) {
    return itemElement.offsetTop;
  }

  const itemRect = itemElement.getBoundingClientRect();
  const rootRect = rootElement.getBoundingClientRect();
  return itemRect.top - rootRect.top;
}

function setButtonRef(
  buttonRefs: Map<string, HTMLElement>,
  path: string,
  element: HTMLElement | null
): void {
  if (element == null) {
    buttonRefs.delete(path);
    return;
  }

  buttonRefs.set(path, element);
}

// Sticky overlay rows are separate DOM mirrors of the real row. Prefer them
// when positioning the floating trigger so it follows the row the user can see.
function getContextMenuAnchorButton(
  path: string | null,
  stickyButtonRefs: ReadonlyMap<string, HTMLElement>,
  rowButtonRefs: ReadonlyMap<string, HTMLElement>
): HTMLElement | null {
  if (path == null) {
    return null;
  }

  const stickyButton = stickyButtonRefs.get(path) ?? null;
  if (stickyButton != null) {
    return stickyButton;
  }

  const rowButton = rowButtonRefs.get(path) ?? null;
  return rowButton?.dataset.itemParked === 'true' ? null : rowButton;
}

// Sticky keyboard handling runs during the browser event that follows a scroll.
// Reading the mounted overlay mirrors keeps that event aligned with the row the
// user can currently focus, even if the React layout snapshot is one frame old.
function getMountedStickyRowPaths(rootElement: HTMLElement | null): string[] {
  if (rootElement == null) {
    return [];
  }

  const paths: string[] = [];
  for (const element of rootElement.querySelectorAll(
    'button[data-file-tree-sticky-row="true"]'
  )) {
    if (!(element instanceof HTMLElement)) {
      continue;
    }

    const path = element.dataset.fileTreeStickyPath;
    if (path != null) {
      paths.push(path);
    }
  }

  return paths;
}

function getFocusedParkedRowElement(
  rootElement: HTMLElement | null,
  path: string | null
): HTMLElement | null {
  if (rootElement == null || path == null) {
    return null;
  }

  for (const element of rootElement.querySelectorAll(
    'button[data-item-focused="true"][data-item-parked="true"]'
  )) {
    if (element instanceof HTMLElement && element.dataset.itemPath === path) {
      return element;
    }
  }

  return null;
}

// Sticky keyboard exits use the focused sticky mirror as a proxy for where the
// canonical row should remain after focus moves or the row collapses. Keeping
// the layout reads here avoids measuring DOM for ordinary key handling.
function getStickyKeyboardViewportOffset(
  rootElement: HTMLElement | null,
  scrollElement: HTMLElement | null,
  activeTreeElement: HTMLElement | null,
  path: string | null,
  itemHeight: number,
  stickyOverlayHeight: number,
  viewportHeight: number
): number {
  const minimumStickyKeyboardViewportOffset = Math.max(
    0,
    stickyOverlayHeight - itemHeight
  );
  const scrollElementRect = scrollElement?.getBoundingClientRect() ?? null;
  const activeElementTopWithinViewport =
    scrollElementRect == null || activeTreeElement == null
      ? null
      : activeTreeElement.getBoundingClientRect().top - scrollElementRect.top;
  const focusedParkedRowElement = getFocusedParkedRowElement(rootElement, path);
  const parkedElementTopWithinViewport =
    scrollElementRect == null || focusedParkedRowElement == null
      ? null
      : focusedParkedRowElement.getBoundingClientRect().top -
        scrollElementRect.top;

  return Math.max(
    0,
    Math.min(
      parkedElementTopWithinViewport ??
        Math.max(
          activeElementTopWithinViewport ?? 0,
          minimumStickyKeyboardViewportOffset
        ),
      Math.max(0, viewportHeight - itemHeight)
    )
  );
}

function createContextMenuItem(
  row: FileTreeVisibleRow,
  path: string
): FileTreeContextMenuItem {
  return {
    kind: row.kind,
    name: getFileTreeRowAriaLabel(row),
    path,
  };
}

function getFileTreeRootDomId(
  instanceId: string | undefined
): string | undefined {
  return instanceId == null ? undefined : `${instanceId}__tree`;
}

// Search keeps DOM focus on the built-in input, so the focused row still needs
// a stable DOM id for aria-activedescendant and visual-focus parity.
function getFileTreeFocusedRowDomId(
  instanceId: string | undefined,
  path: string,
  parked: boolean
): string | undefined {
  if (instanceId == null) {
    return undefined;
  }

  return `${instanceId}__focused-item-${encodeURIComponent(path)}${parked ? '__parked' : ''}`;
}

function isBuiltInDecorationIconName(name: string): name is SVGSpriteNames {
  return (
    name === 'file-tree-icon-chevron' ||
    name === 'file-tree-icon-dot' ||
    name === 'file-tree-icon-file' ||
    name === 'file-tree-icon-lock'
  );
}

// Both decoration variants honor remapped built-in symbols. Per-row dimensions
// take precedence over dimensions supplied by the tree's icon configuration.
function renderDecorationIcon(
  icon: RemappedIcon,
  resolveIcon: ReturnType<typeof createFileTreeIconResolver>['resolveIcon']
): JSX.Element {
  if (typeof icon === 'string') {
    return isBuiltInDecorationIconName(icon) ? (
      <Icon {...resolveIcon(icon)} />
    ) : (
      <Icon name={icon} />
    );
  }
  if (!isBuiltInDecorationIconName(icon.name)) {
    return <Icon {...icon} />;
  }
  const { name, ...overrides } = icon;
  return <Icon {...resolveIcon(name)} {...overrides} />;
}

function renderRowDecoration(
  decoration: FileTreeRowDecoration | null,
  resolveIcon: ReturnType<typeof createFileTreeIconResolver>['resolveIcon']
): JSX.Element | null {
  if (decoration == null) {
    return null;
  }

  if ('text' in decoration) {
    const { leadingIcon, parts, text, title } = decoration;
    if (leadingIcon == null && parts == null) {
      return <span title={title}>{text}</span>;
    }
    // Avoid exposing the visual counts separately when the row's accessible
    // name already includes a summary. Keep unlabeled parts available.
    return (
      <span
        title={title}
        aria-hidden={
          getRowDecorationAccessibleText(decoration) != null || undefined
        }
      >
        {leadingIcon != null && renderDecorationIcon(leadingIcon, resolveIcon)}
        {parts == null
          ? text
          : parts.map((part, index) => (
              <span key={index} style={{ color: part.color }}>
                {part.text}
              </span>
            ))}
      </span>
    );
  }

  return (
    <span title={decoration.title}>
      {renderDecorationIcon(decoration.icon, resolveIcon)}
    </span>
  );
}

function focusFirstMenuElement(menuElement: HTMLElement | null): void {
  if (menuElement == null) {
    return;
  }

  const focusable = menuElement.querySelector<HTMLElement>(
    [
      'button:not([disabled])',
      '[href]',
      'input:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(', ')
  );

  focusElement(focusable ?? menuElement);
}

function getLoadLabel(
  row: FileTreeVisibleRow,
  labels: FileTreeLabels
): string | undefined {
  if (row.loadState === 'loading') return labels.folderLoading;
  if (row.loadState === 'error') return labels.folderLoadError;
  return undefined;
}

function renderFileTreeRowContent(
  row: FileTreeVisibleRow,
  resolveIcon: ReturnType<typeof createFileTreeIconResolver>['resolveIcon'],
  {
    actionLaneEnabled = false,
    customDecoration = null,
    decorationLaneEnabled = false,
    dragTargetFlattenedSegmentPath = null,
    nameTruncationPriority,
    gitDecoration = null,
    gitLaneActive = false,
    renameInput = null,
    loadLabel,
    showDecorativeActionAffordance = false,
  }: {
    actionLaneEnabled?: boolean;
    customDecoration?: FileTreeRowDecoration | null;
    decorationLaneEnabled?: boolean;
    dragTargetFlattenedSegmentPath?: string | null;
    nameTruncationPriority?: FileTreeViewProps['nameTruncationPriority'];
    gitDecoration?: FileTreeRowDecoration | null;
    gitLaneActive?: boolean;
    renameInput?: JSX.Element | null;
    loadLabel?: string;
    showDecorativeActionAffordance?: boolean;
  } = {}
): JSX.Element {
  const targetPath = getFileTreeRowPath(row);

  return (
    <Fragment>
      {row.depth > 0 ? (
        <div data-item-section="spacing">
          {Array.from({ length: row.depth }, (_, index) => (
            <div
              key={index}
              data-item-section="spacing-item"
              data-ancestor-path={row.ancestorPaths[index]}
            />
          ))}
        </div>
      ) : null}
      <div data-item-section="icon">
        {row.kind === 'directory' ? (
          <Icon
            {...resolveIcon(
              'file-tree-icon-chevron',
              targetPath,
              row.isExpanded
            )}
          />
        ) : (
          <Icon {...resolveIcon('file-tree-icon-file', targetPath)} />
        )}
      </div>
      <div data-item-section="content">
        {row.isFlattened
          ? formatFlattenedSegments(
              row,
              renameInput,
              dragTargetFlattenedSegmentPath
            )
          : (renameInput ?? (
              <MiddleTruncate
                minimumLength={5}
                split="extension"
                priority={nameTruncationPriority}
              >
                {singleLineName(row.name)}
              </MiddleTruncate>
            ))}
        {loadLabel && renameInput == null && (
          <span data-item-section="load-label">{loadLabel}</span>
        )}
        {decorationLaneEnabled ? (
          <div data-item-section="decoration">
            {customDecoration != null
              ? renderRowDecoration(customDecoration, resolveIcon)
              : null}
          </div>
        ) : null}
      </div>
      {gitLaneActive ? (
        <div data-item-section="git">
          {renderRowDecoration(gitDecoration, resolveIcon)}
        </div>
      ) : null}
      {actionLaneEnabled ? (
        <div data-item-section="action">
          {showDecorativeActionAffordance ? (
            <span aria-hidden="true" data-item-action-affordance="decorative">
              <Icon {...resolveIcon('file-tree-icon-ellipsis')} />
            </span>
          ) : null}
        </div>
      ) : null}
    </Fragment>
  );
}

type FileTreeRenderedRowMode = FileTreeRowClickMode;
type RowPress = number | 'Space' | 'keyboard-click';
// Only Space needs its original keydown to tell whether keyup can produce a click.
type RowPresses = Map<RowPress, KeyboardEvent | null>;

// A frame captures everything that is constant across all rows in a single
// render pass: the controller, feature flags, handlers, and ref registrars.
// Only the `row`, `key`, and per-row `options` vary between call sites. This
// keeps `renderStyledRow`'s signature readable and ensures the sticky and
// flow paths can share the same logical invariants by passing in a frame
// with a different `registerButton` target.
type FileTreeRenderRowFrame = {
  preserveScrollOnPointerFocus: boolean;
  canReuseRows: boolean;
  getRowAttributes: FileTreeViewProps['getRowAttributes'];
  nameTruncationPriority: FileTreeViewProps['nameTruncationPriority'];
  slots: Map<
    number,
    { element: HTMLElement; key: string | number; path: string }
  >;
  isPressed?: (element: HTMLElement) => boolean;
  controller: FileTreeController;
  renameView: ReturnType<FileTreeController[typeof FILE_TREE_RENAME_VIEW]>;
  visualFocusPath: string | null;
  contextHoverPath: string | null;
  draggedPathSet: ReadonlySet<string> | null;
  dragTarget: FileTreeDropTarget | null;
  dragAndDropEnabled: boolean;
  shouldSuppressContextMenu: () => boolean;
  handleRowDragStart: (
    event: DragEvent,
    row: FileTreeVisibleRow,
    targetPath: string
  ) => void;
  handleRowDragEnd: () => void;
  handleRowTouchStart: (
    event: TouchEvent,
    row: FileTreeVisibleRow,
    targetPath: string
  ) => void;
  instanceId: string | undefined;
  itemHeight: number;
  gitStatusByPath: ReadonlyMap<string, GitStatus> | undefined;
  ignoredGitDirectories: ReadonlySet<string> | undefined;
  ignoredInheritanceCache: Map<string, boolean> | undefined;
  directoriesWithGitChanges: ReadonlySet<string> | undefined;
  gitLaneActive: boolean;
  labels: FileTreeLabels;
  contextMenuEnabled: boolean;
  contextMenuTriggerMode: FileTreeContextMenuTriggerMode;
  contextMenuButtonTriggerEnabled: boolean;
  contextMenuButtonVisibility: FileTreeContextMenuButtonVisibility;
  contextMenuRightClickEnabled: boolean;
  registerRenameInput: (element: HTMLInputElement | null) => void;
  registerButton: (path: string, element: HTMLElement | null) => void;
  resolveIcon: ReturnType<typeof createFileTreeIconResolver>['resolveIcon'];
  renderDecorationForRow: (
    row: FileTreeVisibleRow,
    targetPath: string
  ) => FileTreeRowDecoration | null;
  openContextMenuForRow: (
    row: FileTreeVisibleRow,
    targetPath: string,
    options?: {
      anchorRect?: FileTreeContextMenuOpenContext['anchorRect'];
      source?: 'button' | 'keyboard' | 'right-click';
    }
  ) => void;
  onRowClick: (
    event: MouseEvent,
    row: FileTreeVisibleRow,
    targetPath: string,
    mode: FileTreeRenderedRowMode
  ) => void;
  onKeyDown: (event: KeyboardEvent) => void;
};

type FileTreeRenderRowOptions = {
  isParked?: boolean;
  mode?: FileTreeRenderedRowMode;
  style?: Record<string, string | undefined>;
};

// Render the same row contract in the flow list and sticky overlay so pointer
// behavior, row metadata, and lane structure stay in sync.
function renderStyledRow(
  frame: FileTreeRenderRowFrame,
  row: FileTreeVisibleRow,
  key: string | number,
  options: FileTreeRenderRowOptions = {},
  input: Pick<FileTreeRenderRowFrame, 'onKeyDown' | 'onRowClick'> = frame
): JSX.Element {
  const {
    controller,
    renameView,
    visualFocusPath,
    contextHoverPath,
    draggedPathSet,
    dragTarget,
    dragAndDropEnabled,
    shouldSuppressContextMenu,
    handleRowDragStart,
    handleRowDragEnd,
    handleRowTouchStart,
    instanceId,
    itemHeight,
    gitStatusByPath,
    ignoredGitDirectories,
    ignoredInheritanceCache,
    directoriesWithGitChanges,
    gitLaneActive,
    labels,
    contextMenuEnabled,
    contextMenuTriggerMode,
    contextMenuButtonTriggerEnabled,
    contextMenuButtonVisibility,
    contextMenuRightClickEnabled,
    registerRenameInput,
    registerButton,
    resolveIcon,
    renderDecorationForRow,
    openContextMenuForRow,
  } = frame;
  const { onKeyDown, onRowClick } = input;
  const targetPath = getFileTreeRowPath(row);
  // A mutation or scroll can give this slot to a different path before click.
  // Replace the pressed button so the browser cannot activate the new item.
  const slot = typeof key === 'number' ? frame.slots.get(key) : undefined;
  let elementKey = slot?.key ?? key;
  if (
    slot != null &&
    slot.path !== targetPath &&
    frame.isPressed?.(slot.element) === true
  ) {
    elementKey = elementKey === key ? `pressed:${key}` : key;
  }
  const { isParked = false, mode = 'flow', style } = options;
  const isSticky = mode === 'sticky';
  const ownGitStatus = gitStatusByPath?.get(targetPath) ?? null;
  const effectiveGitStatus =
    ownGitStatus ??
    getInheritedIgnoredGitStatus(
      targetPath,
      ignoredGitDirectories,
      ignoredInheritanceCache
    );
  const containsGitChange =
    row.kind === 'directory' &&
    (directoriesWithGitChanges?.has(targetPath) ?? false);
  const customDecoration = renderDecorationForRow(row, targetPath);
  const gitDecoration = getBuiltInGitStatusDecoration(
    effectiveGitStatus,
    containsGitChange,
    labels
  );
  const actionLaneEnabled =
    contextMenuEnabled && contextMenuButtonTriggerEnabled;
  const decorationLaneEnabled =
    customDecoration != null || gitLaneActive || actionLaneEnabled;
  const showDecorativeActionAffordance =
    actionLaneEnabled && contextMenuButtonVisibility === 'always';
  const renamingPath = renameView.getPath();
  const isRenamingRow = renamingPath === targetPath;
  const renamingValue = isRenamingRow ? renameView.getValue() : '';
  const renameInput =
    isSticky || !isRenamingRow ? null : (
      <RenameInput
        ref={registerRenameInput}
        ariaLabel={labels.renameItem(getFileTreeRowAriaLabel(row))}
        isFlattened={row.isFlattened}
        value={renamingValue}
        onBlur={() => {
          renameView.commit();
        }}
        onInput={(event) => {
          renameView.setValue((event.currentTarget as HTMLInputElement).value);
        }}
      />
    );
  const rowContent = renderFileTreeRowContent(row, resolveIcon, {
    loadLabel: getLoadLabel(row, labels),
    nameTruncationPriority: frame.nameTruncationPriority,
    actionLaneEnabled,
    customDecoration,
    decorationLaneEnabled,
    dragTargetFlattenedSegmentPath: dragTarget?.flattenedSegmentPath ?? null,
    gitDecoration,
    gitLaneActive,
    renameInput,
    showDecorativeActionAffordance,
  });
  const attributeProps = computeFileTreeRowElementAttributes({
    ariaLabel: getFileTreeRowAccessibleName(
      row,
      customDecoration,
      effectiveGitStatus,
      containsGitChange,
      labels
    ),
    domId: row.isFocused
      ? getFileTreeFocusedRowDomId(instanceId, targetPath, isParked)
      : undefined,
    extraAttributes: frame.getRowAttributes?.(row),
    extraStyle: style,
    features: {
      actionLaneEnabled,
      contextMenuButtonVisibility: actionLaneEnabled
        ? contextMenuButtonVisibility
        : null,
      contextMenuEnabled,
      contextMenuTriggerMode: contextMenuEnabled
        ? contextMenuTriggerMode
        : null,
      gitLaneActive,
    },
    isParked,
    itemHeight,
    mode,
    row,
    state: {
      containsGitChange,
      effectiveGitStatus,
      isContextHovered: contextHoverPath === targetPath,
      isDragTarget:
        dragTarget?.kind === 'directory' &&
        dragTarget.directoryPath === targetPath,
      isDragging: draggedPathSet?.has(targetPath) === true,
      isFocusRinged: row.isFocused && visualFocusPath === targetPath,
    },
    targetPath,
  });
  const commonProps = {
    ...attributeProps,
    onContextMenu:
      contextMenuEnabled || dragAndDropEnabled
        ? (event: MouseEvent) => {
            if (shouldSuppressContextMenu()) {
              event.preventDefault();
              return;
            }

            if (!contextMenuEnabled) {
              return;
            }

            event.preventDefault();
            if (!contextMenuRightClickEnabled) {
              return;
            }
            controller.focusMountedPathFromInput(targetPath);
            openContextMenuForRow(row, targetPath, {
              anchorRect: createAnchorRectFromPoint(
                event.clientX,
                event.clientY
              ),
              source: 'right-click',
            });
          }
        : undefined,
    onFocus: !isSticky
      ? () => {
          controller.focusMountedPathFromInput(targetPath);
        }
      : undefined,
    onKeyDown: !isSticky ? onKeyDown : undefined,
    ref: (element: HTMLElement | null) => {
      if (typeof key === 'number') {
        if (element == null) {
          frame.slots.delete(key);
        } else {
          frame.slots.set(key, { element, key: elementKey, path: targetPath });
        }
      }
      registerButton(targetPath, element);
    },
  } as const;
  const rendersAsStaticContainer = !isSticky && isRenamingRow;

  if (rendersAsStaticContainer) {
    return (
      <div key={elementKey} {...commonProps}>
        {rowContent}
      </div>
    );
  }

  return (
    <button
      key={elementKey}
      {...commonProps}
      type="button"
      draggable={dragAndDropEnabled && !isParked}
      onDragEnd={dragAndDropEnabled && !isParked ? handleRowDragEnd : undefined}
      onDragStart={
        dragAndDropEnabled && !isParked
          ? (event) => {
              handleRowDragStart(event, row, targetPath);
            }
          : undefined
      }
      onMouseDown={(event) => {
        if (isSticky) {
          event.preventDefault();
          return;
        }

        if (controller.isSearchOpen()) {
          event.preventDefault();
        } else if (frame.preserveScrollOnPointerFocus && event.button === 0) {
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
        }
      }}
      onTouchStart={
        dragAndDropEnabled && !isParked
          ? (event) => {
              handleRowTouchStart(event, row, targetPath);
            }
          : undefined
      }
      onClick={(event) => {
        onRowClick(event, row, targetPath, mode);
      }}
    >
      {rowContent}
    </button>
  );
}

// Keep the overlapping slice by identity so only incoming rows need a store
// lookup and a render. Keep sticky rows in the slice until after this step
// so the array indices always correspond to the controller's visible order.
function getWindowRows(
  controller: FileTreeController,
  { start, end }: { start: number; end: number },
  previous: readonly FileTreeVisibleRow[]
): readonly FileTreeVisibleRow[] {
  const first = previous[0];
  const last = previous.at(-1);
  if (
    first == null ||
    last == null ||
    end < first.index ||
    start > last.index
  ) {
    return controller.getVisibleRows(start, end);
  }
  if (start === first.index && end === last.index) return previous;

  const overlapStart = Math.max(start, first.index);
  const overlapEnd = Math.min(end, last.index);
  return [
    ...controller.getVisibleRows(start, overlapStart - 1),
    ...previous.slice(overlapStart - first.index, overlapEnd - first.index + 1),
    ...controller.getVisibleRows(overlapEnd + 1, end),
  ];
}

type WindowRowProps = {
  frame: FileTreeRenderRowFrame;
  row: FileTreeVisibleRow;
  slot: number | string;
  position: number;
  stickyZIndex?: number;
  pressedCopy?: boolean;
  occludedHeight?: number;
};

// Sticky candidates are materialized on each scroll. Compare indices so both
// pinned and in-flow rows can skip the diff until the model or view changes.
class WindowRow extends Component<WindowRowProps> {
  override shouldComponentUpdate(next: WindowRowProps): boolean {
    const { frame, row, position, stickyZIndex } = this.props;
    return (
      !next.frame.canReuseRows ||
      row.index !== next.row.index ||
      position !== next.position ||
      stickyZIndex !== next.stickyZIndex ||
      this.props.pressedCopy !== next.pressedCopy ||
      this.props.occludedHeight !== next.occludedHeight ||
      frame.visualFocusPath !== next.frame.visualFocusPath ||
      frame.contextHoverPath !== next.frame.contextHoverPath
    );
  }

  // Even when the button stays put, input must use the latest viewport and sticky rows.
  private readonly input: Pick<
    FileTreeRenderRowFrame,
    'onKeyDown' | 'onRowClick'
  > = {
    onKeyDown: (event) => this.props.frame.onKeyDown(event),
    onRowClick: (event, item, path, mode) =>
      this.props.frame.onRowClick(
        event,
        item,
        path,
        this.props.pressedCopy === true ? 'sticky' : mode
      ),
  };

  override render({
    frame,
    row,
    slot,
    position,
    stickyZIndex,
    pressedCopy,
    occludedHeight,
  }: WindowRowProps): JSX.Element {
    return renderStyledRow(
      frame,
      row,
      slot,
      stickyZIndex == null
        ? {
            style: {
              translate: `0 calc(${position} * max(var(--trees-row-height), ${frame.itemHeight}px))`,
            },
          }
        : {
            mode: 'sticky',
            style: {
              left: '0',
              position: 'absolute',
              right: '0',
              top: `${position}px`,
              zIndex: `${stickyZIndex}`,
              pointerEvents: pressedCopy === true ? 'none' : undefined,
              clipPath:
                occludedHeight != null && occludedHeight > 0
                  ? 'inset(' + occludedHeight + 'px 0 0)'
                  : undefined,
            },
          },
      this.input
    );
  }
}

const ROW_POSITION_BLOCK_SIZE = 256;

// Shift the group as the window scrolls so rows that stay in view can keep
// their own translations. Restart the coordinates every 256 slots to keep
// the CSS offsets small even in very large trees.
function renderFlowRows(
  frame: FileTreeRenderRowFrame,
  windowRows: readonly FileTreeVisibleRow[],
  hiddenRowPaths: ReadonlySet<string>,
  keyOffset: number,
  pinnedPress: FileTreeLayoutStickyRow<FileTreeVisibleRow> | undefined,
  windowTop: number
): JSX.Element | null {
  const rows =
    hiddenRowPaths.size === 0
      ? windowRows
      : windowRows.filter(
          (row) => !hiddenRowPaths.has(getFileTreeRowPath(row))
        );
  // The painted sticky copy lets pointer events through to its original
  // button. Keep that button in this keyed sibling list at the exact
  // position of its copy while the native press is active.
  // Inserting a retained button on the wrong side of the range can
  // reparent the pressed element during a reversal, cancelling the click.
  const rendered =
    pinnedPress == null
      ? rows
      : [...rows, pinnedPress.row].sort((a, b) => a.index - b.index);
  const firstRow = rendered[0];
  if (firstRow == null) {
    return null;
  }

  const firstKey = firstRow.index + keyOffset;
  const blockStart =
    Math.floor(firstKey / ROW_POSITION_BLOCK_SIZE) * ROW_POSITION_BLOCK_SIZE;
  const groupOffset = firstKey - blockStart;
  const rowHeight = `max(var(--trees-row-height), ${frame.itemHeight}px)`;
  return (
    <div
      data-file-tree-virtualized-rows="true"
      style={{ translate: `0 calc(${-groupOffset} * ${rowHeight})` }}
    >
      {rendered.map((row) => {
        const slot = row.index + keyOffset;
        return (
          <WindowRow
            key={slot}
            frame={frame}
            row={row}
            slot={slot}
            pressedCopy={pinnedPress?.row === row}
            position={
              groupOffset +
              (pinnedPress?.row === row
                ? (pinnedPress.top - windowTop) / frame.itemHeight
                : row.index - (windowRows[0]?.index ?? row.index))
            }
          />
        );
      })}
    </div>
  );
}

export function FileTreeView(viewProps: FileTreeViewProps): JSX.Element {
  'use no memo';
  const {
    composition,
    controller,
    gitStatusByPath,
    ignoredGitDirectories,
    directoriesWithGitChanges,
    icons,
    instanceId,
    itemHeight = FILE_TREE_DEFAULT_ITEM_HEIGHT,
    labels = DEFAULT_FILE_TREE_LABELS,
    overscan = FILE_TREE_DEFAULT_OVERSCAN,
    renamingEnabled = false,
    renderRowDecoration,
    searchBlurBehavior = 'close',
    searchEnabled = false,
    searchFakeFocus = false,
    slotHost,
    stickyFolders: showStickyFolders = false,
    flattenedSegmentsTruncation,
    nameTruncationPriority,
    estimatedVisibleRowCount = 0,
    initialViewportHeight = FILE_TREE_DEFAULT_VIEWPORT_HEIGHT,
    onServerGuideStyleText,
  } = viewProps;
  const contextMenuAnchorRef = useRef<HTMLDivElement>(null);
  const contextMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const isScrollingRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const rowButtonRefs = useRef(new Map<string, HTMLElement>());
  const slotsRef = useRef<FileTreeRenderRowFrame['slots']>(new Map());
  const touchedButtonsRef = useRef(new WeakSet<Element>());
  const pendingRowClicks = useRef(
    new WeakMap<HTMLElement, RowPresses>()
  ).current;
  const releasedTouches = useMemo(() => new Map<number, RowPresses>(), []);
  const stickyRowButtonRefs = useRef(new Map<string, HTMLElement>());
  const updateViewportRef = useRef<() => void>(() => {});
  const measuredViewportHeightRef = useRef<number | null>(null);
  const processedScrollRequestIdRef = useRef(0);
  const initialFocusedScrollAppliedRef = useRef(false);
  const initialFocusedScrollControllerRef = useRef<FileTreeController | null>(
    null
  );
  if (initialFocusedScrollControllerRef.current !== controller) {
    initialFocusedScrollAppliedRef.current = false;
    initialFocusedScrollControllerRef.current = controller;
  }
  const domFocusOwnerRef = useRef(false);
  const previousFocusedPathRef = useRef<string | null>(null);
  const previousRenamingPathRef = useRef<string | null>(null);
  const restoreTreeFocusAfterSearchCloseRef = useRef(false);
  const restoreTreeFocusViewportOffsetRef = useRef<number | null>(null);
  const dragAutoScrollFrameRef = useRef<number | null>(null);
  const dragHoverOpenKeyRef = useRef<string | null>(null);
  const dragHoverOpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const dragPointRef = useRef<{ clientX: number; clientY: number } | null>(
    null
  );
  const dragPreviewRef = useRef<HTMLElement | null>(null);
  const dragRowSnapshotRef = useRef<FileTreeVisibleRow | null>(null);
  const touchCleanupRef = useRef<(() => void) | null>(null);
  const touchDragActiveRef = useRef(false);
  const touchPreviewOffsetRef = useRef<{ x: number; y: number } | null>(null);
  const touchSourceElementRef = useRef<HTMLElement | null>(null);
  const touchStartPointRef = useRef<{
    clientX: number;
    clientY: number;
  } | null>(null);
  const touchLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const ignoredInheritanceCache = useMemo(
    () =>
      (ignoredGitDirectories?.size ?? 0) > 0
        ? new Map<string, boolean>()
        : undefined,
    [ignoredGitDirectories]
  );
  const [controllerRevision, setControllerRevision] = useState(0);
  // Persists across re-subscribes of the controller-subscription effect so the
  // genuine initial snapshot is suppressed only once per component instance.
  // A local `let` reset on every effect re-run and swallowed the first real
  // emit after each re-subscribe (model updated, DOM went stale). See
  // shouldBumpControllerRevision for the full rationale.
  const hasSeenInitialControllerSnapshotRef = useRef(false);
  const [activeItemPath, setActiveItemPath] = useState<string | null>(() =>
    viewProps.preview?.hasFocus === true ? controller.getFocusedPath() : null
  );
  const [contextHoverPath, setContextHoverPath] = useState<string | null>(null);
  const contextMenuPointerRef = useRef<{ x?: number; y?: number }>({});
  const [contextMenuAnchorTop, setContextMenuAnchorTop] = useState<
    number | null
  >(null);
  const [lastContextMenuInteraction, setLastContextMenuInteraction] = useState<
    'focus' | 'pointer' | null
  >(null);
  const [scrollSettledRevision, setScrollSettledRevision] = useState(0);
  const lastHoverRevisionRef = useRef(0);
  const [contextMenuState, setContextMenuState] = useState<{
    anchorRect: FileTreeContextMenuOpenContext['anchorRect'] | null;
    item: FileTreeContextMenuItem;
    path: string;
    source: 'button' | 'keyboard' | 'right-click';
    // Monotonic open-generation token identifying this menu instance. A
    // superseded menu's async close() carries the token it was opened with, so
    // a stale close cannot tear down the menu that replaced it (#664).
    token: number;
  } | null>(null);
  const contextMenuStateRef = useRef(contextMenuState);
  contextMenuStateRef.current = contextMenuState;
  // Bumped on every open so each opened menu gets a unique identity token.
  const contextMenuOpenTokenRef = useRef(0);
  // Returns the token for a menu open. Reopening the row that already has the
  // menu open with the same source keeps the same path::source key, so the
  // slot effect keeps the existing menu and its close() closure. Reuse the
  // current token in that case; a new token would make that close() stale.
  const nextContextMenuToken = useCallback(
    (path: string, source: 'button' | 'keyboard' | 'right-click'): number => {
      const currentState = contextMenuStateRef.current;
      if (
        currentState != null &&
        currentState.path === path &&
        currentState.source === source
      ) {
        return currentState.token;
      }
      contextMenuOpenTokenRef.current += 1;
      return contextMenuOpenTokenRef.current;
    },
    []
  );

  const pendingStickyFocusPathRef = useRef<string | null>(null);
  const pendingStickyKeyboardFocusPathRef = useRef<string | null>(null);
  const pendingStickyKeyboardViewportOffsetRef = useRef<{
    path: string;
    viewportOffset: number;
  } | null>(null);
  const pendingStickyKeyboardScrollTopRef = useRef<{
    path: string;
    scrollTop: number;
  } | null>(null);
  const debugContextMenuTriggerPathRef = useRef<string | null>(null);
  const debugDisableScrollSuppressionRef = useRef(false);

  // Keep the coupled sticky-keyboard refs moving together so each transition
  // leaves exactly one preservation mode active.
  const clearPendingStickyKeyboardState = (): void => {
    pendingStickyKeyboardFocusPathRef.current = null;
    pendingStickyKeyboardViewportOffsetRef.current = null;
    pendingStickyKeyboardScrollTopRef.current = null;
  };

  const preserveStickyKeyboardFocusAtScrollTop = (
    path: string,
    scrollTop: number | null
  ): void => {
    pendingStickyKeyboardFocusPathRef.current = path;
    pendingStickyKeyboardViewportOffsetRef.current = null;
    pendingStickyKeyboardScrollTopRef.current =
      scrollTop == null ? null : { path, scrollTop };
  };

  const restoreStickyKeyboardViewportOffset = (
    path: string,
    viewportOffset: number
  ): void => {
    pendingStickyKeyboardFocusPathRef.current = null;
    pendingStickyKeyboardViewportOffsetRef.current = { path, viewportOffset };
    pendingStickyKeyboardScrollTopRef.current = null;
  };

  // A retained initial query can filter a tree without taking focus on mount.
  const skipInitialSearchAutoFocusRef = useRef(
    searchBlurBehavior === 'retain' && controller.isSearchOpen()
  );

  // When `searchFakeFocus` is enabled, render a synthetic focus ring on the
  // search input until the user actually interacts with it. The flag flips off
  // on the first real focus, pointer-down, or input event so normal focus
  // behavior takes over once the user engages.
  const [fakeSearchFocusActive, setFakeSearchFocusActive] =
    useState<boolean>(searchFakeFocus);
  useEffect(() => {
    if (!searchFakeFocus) {
      setFakeSearchFocusActive(false);
    }
  }, [searchFakeFocus]);

  // Tracks whether the user has ever interacted with the search input. With
  // `searchBlurBehavior: 'retain'` we protect the initial query from being
  // cleared by mount-time focus churn (e.g. sibling trees stealing focus), but
  // once the user actually clicks or types, the normal blur-to-close behavior
  // should resume so they can dismiss the filter with a blur like any other
  // tree.
  const searchInputUserInteractedRef = useRef(false);

  const markSearchInputInteracted = useCallback(() => {
    searchInputUserInteractedRef.current = true;
    setFakeSearchFocusActive((previous) => (previous ? false : previous));
  }, []);

  // Start in the preview's viewport so that a fling does not pay for
  // rendering the first page again before mounting its actual rows.
  const initialTop = useRef(viewProps.preview?.scrollTop).current;
  // A sticky ancestor should not cover the focused preview row while
  // adopting a scrolled viewport. Resume sticky navigation on movement.
  const protectedTopRef = useRef(initialTop ?? 0);
  const stickyPressRef = useRef<string | undefined>(undefined);
  const pressedRowRef = useRef<FileTreeVisibleRow | undefined>(undefined);
  const flowPressRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const owner = scrollRef.current?.ownerDocument.defaultView;
    if (owner == null || initialTop == null) return;
    let refresh: number | undefined;
    const finish = (): void => {
      if (stickyPressRef.current == null && flowPressRef.current == null)
        return;
      flowPressRef.current = undefined;
      stickyPressRef.current = undefined;
      pressedRowRef.current = undefined;
      // Allow native click targeting to finish before releasing a retained
      // button. A canceled or off-pane press still needs a normal layout.
      refresh ??= owner.requestAnimationFrame(() => {
        refresh = undefined;
        updateViewportRef.current();
      });
    };
    owner.addEventListener('pointerup', finish, true);
    owner.addEventListener('pointercancel', finish, true);
    owner.addEventListener('blur', finish);
    return () => {
      owner.removeEventListener('pointerup', finish, true);
      owner.removeEventListener('pointercancel', finish, true);
      owner.removeEventListener('blur', finish);
      if (refresh != null) owner.cancelAnimationFrame(refresh);
    };
  }, [initialTop]);
  const pressedFlowPathRef = useRef<string | undefined>(undefined);
  const [preserveHit, setPreserveHit] = useState(() => {
    if (
      initialTop == null ||
      initialTop === 0 ||
      viewProps.preview?.hasFocus !== true
    )
      return false;
    const y = controller.getFocusedIndex() * itemHeight - initialTop;
    return y > -itemHeight && y < initialViewportHeight;
  });
  const stickyFolders = showStickyFolders && !preserveHit;
  const [layoutState, setLayoutState] = useState<FileTreeViewLayoutState>(() =>
    computeFileTreeViewLayoutState({
      controller,
      itemHeight,
      overscan,
      scrollTop: initialTop ?? 0,
      stickyFolders,
      viewportHeight: initialViewportHeight,
    })
  );
  const [hasStickyUiMount, setHasStickyUiMount] = useState(false);
  useEffect(() => {
    setHasStickyUiMount(true);
  }, []);

  const contextMenuEnabled =
    composition?.contextMenu?.enabled ??
    (composition?.contextMenu?.render != null ||
      composition?.contextMenu?.onOpen != null ||
      composition?.contextMenu?.onClose != null);
  const contextMenuTriggerMode =
    composition?.contextMenu?.triggerMode ??
    (contextMenuEnabled ? 'right-click' : 'both');
  const contextMenuButtonTriggerEnabled =
    contextMenuTriggerMode === 'both' || contextMenuTriggerMode === 'button';
  const hasMenuButton = contextMenuEnabled && contextMenuButtonTriggerEnabled;
  const contextMenuButtonVisibility =
    composition?.contextMenu?.buttonVisibility ?? 'when-needed';
  const contextMenuRightClickEnabled =
    contextMenuTriggerMode === 'both' ||
    contextMenuTriggerMode === 'right-click';
  useLayoutEffect(() => {
    const rootElement = rootRef.current;
    if (rootElement == null) {
      return;
    }

    const handleDebugSetContextMenuTrigger = (event: Event): void => {
      if (!(event instanceof CustomEvent)) {
        return;
      }
      const detail = event.detail as { path?: string | null } | null;
      const nextPath = detail?.path ?? null;
      debugContextMenuTriggerPathRef.current = nextPath;
      setContextHoverPath(nextPath);
      setLastContextMenuInteraction(nextPath == null ? null : 'pointer');
    };

    const handleDebugSetScrollSuppression = (event: Event): void => {
      if (!(event instanceof CustomEvent)) {
        return;
      }
      const detail = event.detail as { disabled?: boolean } | null;
      debugDisableScrollSuppressionRef.current = detail?.disabled === true;
    };

    rootElement.addEventListener(
      'file-tree-debug-set-context-menu-trigger',
      handleDebugSetContextMenuTrigger
    );
    rootElement.addEventListener(
      'file-tree-debug-set-scroll-suppression',
      handleDebugSetScrollSuppression
    );

    return () => {
      rootElement.removeEventListener(
        'file-tree-debug-set-context-menu-trigger',
        handleDebugSetContextMenuTrigger
      );
      rootElement.removeEventListener(
        'file-tree-debug-set-scroll-suppression',
        handleDebugSetScrollSuppression
      );
    };
  }, []);

  const registerRowButton = useCallback(
    (path: string, element: HTMLElement | null): void => {
      setButtonRef(rowButtonRefs.current, path, element);
    },
    []
  );
  const registerStickyRowButton = useCallback(
    (path: string, element: HTMLElement | null): void => {
      setButtonRef(stickyRowButtonRefs.current, path, element);
    },
    []
  );
  const registerRenameInput = useCallback(
    (element: HTMLInputElement | null): void => {
      renameInputRef.current = element;
    },
    []
  );
  const getTriggerAnchorButton = useCallback(
    (path: string | null): HTMLElement | null => {
      return getContextMenuAnchorButton(
        path,
        stickyRowButtonRefs.current,
        rowButtonRefs.current
      );
    },
    []
  );

  const gitLaneActive =
    gitStatusByPath != null ||
    ignoredGitDirectories != null ||
    directoriesWithGitChanges != null;
  const { resolveIcon } = useMemo(
    () => createFileTreeIconResolver(icons),
    [icons]
  );
  const renameView = controller[FILE_TREE_RENAME_VIEW]();
  const renamingPath = renameView.getPath();
  const isRenaming = renamingPath != null;
  const isSearchOpen = controller.isSearchOpen();
  const searchValue = controller.getSearchValue();
  const focusedPath = controller.getFocusedPath();
  const focusedIndex = controller.getFocusedIndex();
  const scrollRequest = controller.getScrollRequest();
  const dragAndDropEnabled = controller.isDragAndDropEnabled();
  const dragSession = controller.getDragSession();
  const draggedPathSet = useMemo(
    () => (dragSession == null ? null : new Set(dragSession.draggedPaths)),
    [dragSession]
  );
  const dragTarget = dragSession?.target ?? null;
  const draggedPrimaryPath = dragSession?.primaryPath ?? null;
  const treeDomId = getFileTreeRootDomId(instanceId);
  const {
    overlayHeight: overlayRowsHeight,
    overlayRows,
    snapshot: layoutSnapshot,
    visibleRows,
  } = layoutState;
  const resolvedViewportHeight = layoutSnapshot.physical.viewportHeight;
  const range = useMemo(
    () => ({
      end: layoutSnapshot.window.endIndex,
      start: layoutSnapshot.window.startIndex,
    }),
    [layoutSnapshot.window.endIndex, layoutSnapshot.window.startIndex]
  );
  const windowRef = useRef({
    range,
    offset: 0,
    viewProps,
    controllerRevision,
    rows: [] as readonly FileTreeVisibleRow[],
  });
  const previous = windowRef.current;
  // Keep the drag source mounted even on small scrolls. Outside a drag,
  // only reassign slots on large jumps, with pressed buttons protected.
  const rowKeyOffset =
    previous.offset +
    (dragSession != null ||
    (flowPressRef.current == null &&
      shouldRecycleWindow(previous.range, layoutSnapshot.window))
      ? previous.range.start - range.start
      : 0);
  // Controller updates and external renders can change any row. A custom
  // decoration may also depend on state outside the tree.
  const canReuseRows =
    previous.viewProps === viewProps &&
    previous.controllerRevision === controllerRevision &&
    renderRowDecoration == null;
  const windowRows = canReuseRows
    ? getWindowRows(controller, range, previous.rows)
    : controller.getVisibleRows(range.start, range.end);
  useLayoutEffect(() => {
    windowRef.current = {
      range,
      offset: rowKeyOffset,
      viewProps,
      controllerRevision,
      rows: windowRows,
    };
  }, [range, rowKeyOffset, viewProps, controllerRevision, windowRows]);
  // The overlay DOM mirrors `overlayRows` (which includes the scrollTop=0
  // preview). The virtualized scroll content, on the other hand, must only
  // hide rows that the overlay is *actually* sticky-covering — at rest the
  // overlay is CSS-hidden, so filtering out preview rows would leave empty
  // slots where the real rows belong.
  // A sticky folder may become an ordinary row while its button is
  // pressed. Keep the keyed button at the actual flow position until
  // release. The rest of the sticky stack and the viewport stay live.
  const activeFlowPath = flowPressRef.current;
  const pressedRow = pressedRowRef.current;
  // A press can cross both edges of a viewport and return to its
  // original button. Keep that button mounted above the viewport while
  // its path is absent from both the flow and the sticky stack.
  const outside =
    pressedRow != null &&
    (pressedRow.index < range.start || pressedRow.index > range.end);
  const pinnedPress =
    activeFlowPath == null
      ? undefined
      : (layoutSnapshot.sticky.rows.find(
          ({ row }) => getFileTreeRowPath(row) === activeFlowPath
        ) ?? (outside ? { row: pressedRow, top: -itemHeight } : undefined));
  const pressedPath = stickyPressRef.current;
  const retainedRow =
    pressedPath != null &&
    !layoutSnapshot.sticky.rows.some(
      ({ row }) => getFileTreeRowPath(row) === pressedPath
    )
      ? (windowRows.find((row) => getFileTreeRowPath(row) === pressedPath) ??
        pressedRow)
      : undefined;
  // During a flow press the speculative overlay for a future wheel
  // must never win hit testing when a reversal returns exactly to zero.
  const stickyRows = useMemo(
    () =>
      retainedRow == null
        ? activeFlowPath == null
          ? overlayRows
          : layoutSnapshot.sticky.rows
        : [
            ...layoutSnapshot.sticky.rows,
            {
              row: retainedRow,
              top: outside
                ? -itemHeight
                : retainedRow.index * itemHeight -
                  layoutSnapshot.physical.scrollTop,
            },
          ].sort((a, b) => a.row.index - b.row.index),
    [
      outside,
      activeFlowPath,
      retainedRow,
      overlayRows,
      layoutSnapshot.sticky.rows,
      itemHeight,
      layoutSnapshot.physical.scrollTop,
    ]
  );
  const occludedStickyRows =
    retainedRow == null ? layoutSnapshot.sticky.rows : stickyRows;
  const totalScrollableHeight = layoutSnapshot.physical.totalHeight;
  const stickyOverlayHeight = layoutSnapshot.sticky.height;
  const stickyRowPathSet = useMemo(
    () =>
      new Set(occludedStickyRows.map((entry) => getFileTreeRowPath(entry.row))),
    [occludedStickyRows]
  );

  const focusedRowIsMounted =
    focusedIndex >= 0 &&
    focusedIndex >= range.start &&
    focusedIndex <= range.end;
  const renderDecorationForRow = useCallback(
    (
      row: FileTreeVisibleRow,
      targetPath: string
    ): FileTreeRowDecoration | null =>
      renderRowDecoration?.({
        item: createContextMenuItem(row, targetPath),
        row,
      }) ?? null,
    [renderRowDecoration]
  );
  const restoreContextMenuFocus = useCallback(
    (restorePath: string | null): boolean => {
      const focusedButton =
        restorePath == null
          ? null
          : (rowButtonRefs.current.get(restorePath) ?? null);
      if (focusElement(focusedButton)) {
        return true;
      }

      return focusElement(rootRef.current);
    },
    []
  );
  const restoreFocusToTree = useCallback(
    (path: string | null): void => {
      const nextFocusedPath = controller.focusNearestPath(path);
      restoreContextMenuFocus(nextFocusedPath);
    },
    [controller, restoreContextMenuFocus]
  );
  const restoreFocusToTreeRef = useRef(restoreFocusToTree);
  restoreFocusToTreeRef.current = restoreFocusToTree;
  const shouldRestoreContextMenuFocusRef = useRef(true);
  const closeContextMenuRef = useRef<
    (restoreFocus?: boolean, expectedToken?: number) => void
  >(() => {});
  const closeContextMenu = useCallback(
    (restoreFocus: boolean = true, expectedToken?: number): void => {
      const currentContextMenuState = contextMenuStateRef.current;
      if (currentContextMenuState == null) {
        return;
      }

      // Ignore a close() issued by a superseded menu instance. Sequential
      // right-clicks open a new menu (new token) before the previous menu's
      // consumer layer fires its async onOpenChange(false); only the menu that
      // is currently open may close itself (#664).
      if (
        expectedToken != null &&
        expectedToken !== currentContextMenuState.token
      ) {
        return;
      }

      shouldRestoreContextMenuFocusRef.current =
        shouldRestoreContextMenuFocusRef.current && restoreFocus;
      setContextMenuState(null);
      composition?.contextMenu?.onClose?.();
      if (shouldRestoreContextMenuFocusRef.current) {
        restoreFocusToTree(currentContextMenuState.path);
      }
    },
    [composition?.contextMenu, restoreFocusToTree]
  );
  closeContextMenuRef.current = closeContextMenu;
  const updateTriggerPosition = useCallback(
    (itemButton: HTMLElement | null): void => {
      const nextTop =
        itemButton == null
          ? null
          : getContextMenuAnchorTop(rootRef.current, itemButton);
      setContextMenuAnchorTop((previousTop) =>
        previousTop === nextTop ? previousTop : nextTop
      );
    },
    []
  );
  const openContextMenuForRow = useCallback(
    (
      row: FileTreeVisibleRow,
      targetPath: string,
      options?: {
        anchorRect?: FileTreeContextMenuOpenContext['anchorRect'];
        source?: 'button' | 'keyboard' | 'right-click';
      }
    ): void => {
      const item = controller.getItem(targetPath);
      if (item == null) {
        return;
      }

      const anchorButton = getTriggerAnchorButton(targetPath);
      if (anchorButton?.dataset.fileTreeStickyRow === 'true') {
        const scrollElement = scrollRef.current;
        preserveStickyKeyboardFocusAtScrollTop(
          targetPath,
          scrollElement == null ? null : treeScrollTop(scrollElement)
        );
        domFocusOwnerRef.current = true;
        setActiveItemPath((previousPath) =>
          previousPath === targetPath ? previousPath : targetPath
        );
      }
      // FileTree item focus is controller focus, not DOM focus. Sticky anchor
      // preservation relies on this remaining scroll-neutral so the canonical
      // offscreen row is not revealed before the layout effect restores focus.
      item.focus();
      updateTriggerPosition(anchorButton);
      shouldRestoreContextMenuFocusRef.current = true;
      const source = options?.source ?? 'keyboard';
      setContextMenuState({
        anchorRect: options?.anchorRect ?? null,
        item: createContextMenuItem(row, targetPath),
        path: targetPath,
        source,
        token: nextContextMenuToken(targetPath, source),
      });
    },
    [
      controller,
      getTriggerAnchorButton,
      nextContextMenuToken,
      updateTriggerPosition,
    ]
  );
  const startRenameFromPath = useCallback(
    (path?: string): void => {
      if (!renamingEnabled) {
        return;
      }

      if (controller.isSearchOpen()) {
        const scrollElement = scrollRef.current;
        const viewportHeight = readMeasuredViewportHeight(
          scrollElement,
          resolvedViewportHeight
        );
        restoreTreeFocusViewportOffsetRef.current =
          focusedIndex < 0 || scrollElement == null
            ? null
            : Math.max(
                0,
                Math.min(
                  focusedIndex * itemHeight - treeScrollTop(scrollElement),
                  Math.max(0, viewportHeight - itemHeight)
                )
              );
        restoreTreeFocusAfterSearchCloseRef.current = true;
      }

      if (controller.startRenaming(path) === false) {
        return;
      }

      setLastContextMenuInteraction('focus');
      setControllerRevision((revision) => revision + 1);
    },
    [
      controller,
      focusedIndex,
      itemHeight,
      renamingEnabled,
      resolvedViewportHeight,
    ]
  );

  // Sticky overlay clicks should land on the canonical row so rename inputs and
  // roving focus stay owned by the in-flow treeitem, not the aria-hidden mirror.
  const revealCanonicalRowAtStickyOffset = useCallback(
    (
      path: string,
      {
        restoreTreeFocus = true,
        targetOffset = 'live-overlay',
      }: {
        restoreTreeFocus?: boolean;
        targetOffset?: 'live-overlay' | 'sticky-parents';
      } = {}
    ): boolean => {
      const scrollElement = scrollRef.current;
      if (scrollElement == null) {
        return false;
      }

      controller.focusPath(path);
      const visibleIndex = controller.getFocusedIndex();
      if (visibleIndex < 0) {
        return false;
      }

      const focusedRow =
        controller.getVisibleRows(visibleIndex, visibleIndex)[0] ?? null;
      if (focusedRow == null) {
        return false;
      }

      const liveViewportHeight = readMeasuredViewportHeight(
        scrollElement,
        resolvedViewportHeight
      );
      const liveTotalHeight = controller.getVisibleCount() * itemHeight;
      const targetViewportOffset =
        targetOffset === 'sticky-parents'
          ? focusedRow.ancestorPaths.length * itemHeight
          : computeFileTreeViewLayoutState({
              controller,
              itemHeight,
              overscan,
              scrollTop: treeScrollTop(scrollElement),
              stickyFolders,
              viewportHeight: liveViewportHeight,
            }).snapshot.sticky.height;

      // A sticky interaction can mutate the tree before we reveal the canonical
      // row. Collapsing the interacted sticky row should leave only its parents
      // pinned, while rename handoff keeps using the live overlay geometry.
      domFocusOwnerRef.current = true;
      scrollFocusedRowToViewportOffset(
        scrollElement,
        visibleIndex,
        itemHeight,
        liveViewportHeight,
        liveTotalHeight,
        targetViewportOffset
      );
      updateViewportRef.current();
      pendingStickyFocusPathRef.current = restoreTreeFocus ? path : null;
      return true;
    },
    [controller, itemHeight, overscan, resolvedViewportHeight, stickyFolders]
  );

  const shouldSuppressContextMenu = (): boolean => {
    return (
      isScrollingRef.current === true ||
      touchLongPressTimerRef.current != null ||
      touchDragActiveRef.current === true
    );
  };

  const requestDragAnimationFrame = (callback: () => void): number => {
    return typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(() => {
          callback();
        })
      : window.setTimeout(callback, 16);
  };

  const cancelDragAnimationFrame = (handle: number | null): void => {
    if (handle == null) {
      return;
    }

    if (typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(handle);
      return;
    }

    window.clearTimeout(handle);
  };

  const clearDragHoverOpen = (): void => {
    if (dragHoverOpenTimerRef.current != null) {
      clearTimeout(dragHoverOpenTimerRef.current);
      dragHoverOpenTimerRef.current = null;
    }
    dragHoverOpenKeyRef.current = null;
  };

  const clearDragPreview = (): void => {
    dragPreviewRef.current?.remove();
    dragPreviewRef.current = null;
  };

  const stopDragAutoScroll = (): void => {
    cancelDragAnimationFrame(dragAutoScrollFrameRef.current);
    dragAutoScrollFrameRef.current = null;
    dragPointRef.current = null;
  };

  const mountDragPreview = (preview: HTMLElement): void => {
    const rootNode = rootRef.current?.getRootNode();
    if (rootNode instanceof ShadowRoot) {
      rootNode.append(preview);
      return;
    }

    document.body.append(preview);
  };

  const clearTouchDragResources = (): void => {
    touchCleanupRef.current?.();
    touchCleanupRef.current = null;
    if (touchLongPressTimerRef.current != null) {
      clearTimeout(touchLongPressTimerRef.current);
      touchLongPressTimerRef.current = null;
    }
    touchDragActiveRef.current = false;
    touchPreviewOffsetRef.current = null;
    touchStartPointRef.current = null;
    if (touchSourceElementRef.current != null) {
      touchSourceElementRef.current.setAttribute('draggable', 'true');
      touchSourceElementRef.current.style.removeProperty('touch-action');
      touchSourceElementRef.current = null;
    }
    clearDragPreview();
    clearDragHoverOpen();
    stopDragAutoScroll();
    dragRowSnapshotRef.current = null;
  };

  const syncDropTargetFromPoint = (
    clientX: number,
    clientY: number
  ): FileTreeDropTarget | null => {
    const rootNode = rootRef.current?.getRootNode();
    const pointRoot = rootNode instanceof ShadowRoot ? rootNode : document;
    const pointElement = getPointElement(pointRoot, clientX, clientY);
    const nextTarget = resolveDropTargetFromElement(pointElement);
    controller.setDragTarget(nextTarget);
    return controller.getDragSession()?.target ?? null;
  };

  const scheduleDragHoverOpen = (
    nextTarget: FileTreeDropTarget | null
  ): void => {
    const openDelay = controller.getDragAndDropConfig()?.openOnDropDelay ?? 800;
    if (
      nextTarget == null ||
      nextTarget.kind !== 'directory' ||
      nextTarget.directoryPath == null ||
      openDelay <= 0
    ) {
      clearDragHoverOpen();
      return;
    }

    const targetItem = controller.getItem(nextTarget.directoryPath);
    const directoryItem = isFileTreeDirectoryHandle(targetItem)
      ? targetItem
      : null;
    if (directoryItem == null || directoryItem.isExpanded()) {
      clearDragHoverOpen();
      return;
    }

    const nextKey = `${nextTarget.directoryPath}::${nextTarget.flattenedSegmentPath ?? ''}`;
    if (dragHoverOpenKeyRef.current === nextKey) {
      return;
    }

    clearDragHoverOpen();
    dragHoverOpenKeyRef.current = nextKey;
    dragHoverOpenTimerRef.current = setTimeout(() => {
      const currentTarget = controller.getDragSession()?.target;
      if (
        currentTarget?.kind !== 'directory' ||
        currentTarget.directoryPath !== nextTarget.directoryPath ||
        currentTarget.flattenedSegmentPath !== nextTarget.flattenedSegmentPath
      ) {
        return;
      }

      directoryItem.expand();
    }, openDelay);
  };

  const runDragAutoScroll = (): void => {
    dragAutoScrollFrameRef.current = null;
    const dragPoint = dragPointRef.current;
    const scrollElement = scrollRef.current;
    if (
      dragPoint == null ||
      scrollElement == null ||
      controller.getDragSession() == null
    ) {
      return;
    }

    const scrollRect = scrollElement.getBoundingClientRect();
    const scrollDelta = getDragEdgeScrollDelta(dragPoint.clientY, scrollRect);
    if (scrollDelta === 0) {
      return;
    }

    const maxScrollTop = Math.max(
      0,
      scrollElement.scrollHeight - scrollElement.clientHeight
    );
    const boundedScrollTop = Math.max(
      0,
      Math.min(maxScrollTop, scrollElement.scrollTop + scrollDelta)
    );
    if (boundedScrollTop !== scrollElement.scrollTop) {
      scrollElement.scrollTop = boundedScrollTop;
      updateViewportRef.current();
    }

    const nextTarget = syncDropTargetFromPoint(
      dragPoint.clientX,
      dragPoint.clientY
    );
    scheduleDragHoverOpen(nextTarget);
    dragAutoScrollFrameRef.current =
      requestDragAnimationFrame(runDragAutoScroll);
  };

  const updateDragPoint = (clientX: number, clientY: number): void => {
    dragPointRef.current = { clientX, clientY };
    dragAutoScrollFrameRef.current ??=
      requestDragAnimationFrame(runDragAutoScroll);
  };

  const handleRowDragStart = (
    event: DragEvent,
    row: FileTreeVisibleRow,
    targetPath: string
  ): void => {
    const dragSource = event.currentTarget as HTMLElement | null;
    if (dragSource == null) {
      return;
    }

    clearTouchDragResources();
    clearDragPreview();
    clearDragHoverOpen();
    stopDragAutoScroll();
    if (controller.startDrag(targetPath) === false) {
      event.preventDefault();
      return;
    }

    dragRowSnapshotRef.current = row;
    if (event.dataTransfer != null) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.dropEffect = 'move';
      event.dataTransfer.setData('text/plain', targetPath);

      if (shouldUseCustomPointerDragImage()) {
        const preview = createDragPreviewElement(dragSource);
        const rect = dragSource.getBoundingClientRect();
        Object.assign(preview.style, {
          height: `${rect.height}px`,
          opacity: '0.85',
          transform: 'translate3d(-9999px, 0px, 0)',
          width: `${rect.width}px`,
        });
        mountDragPreview(preview);
        dragPreviewRef.current = preview;
        event.dataTransfer.setDragImage(
          preview,
          Math.max(0, event.clientX - rect.left),
          Math.max(0, event.clientY - rect.top)
        );
      }
    }
  };

  const handleRowDragEnd = (): void => {
    clearDragPreview();
    clearDragHoverOpen();
    stopDragAutoScroll();
    dragRowSnapshotRef.current = null;
    controller.cancelDrag();
  };

  const handleRowTouchStart = (
    event: TouchEvent,
    row: FileTreeVisibleRow,
    targetPath: string
  ): void => {
    if (touchLongPressTimerRef.current != null || touchDragActiveRef.current) {
      return;
    }

    const touch = event.touches[0];
    const dragSource = event.currentTarget as HTMLElement | null;
    if (touch == null || dragSource == null) {
      return;
    }

    touchStartPointRef.current = {
      clientX: touch.clientX,
      clientY: touch.clientY,
    };
    touchSourceElementRef.current = dragSource;
    dragSource.setAttribute('draggable', 'false');

    const clearPendingTouchStart = (
      options: { restoreNativeDraggable?: boolean } = {}
    ): void => {
      const restoreNativeDraggable =
        options.restoreNativeDraggable ?? !touchDragActiveRef.current;
      if (touchLongPressTimerRef.current != null) {
        clearTimeout(touchLongPressTimerRef.current);
        touchLongPressTimerRef.current = null;
      }
      document.removeEventListener('touchmove', handlePendingTouchMove);
      document.removeEventListener('touchend', handlePendingTouchEnd);
      document.removeEventListener('touchcancel', handlePendingTouchEnd);
      if (touchCleanupRef.current === clearPendingTouchStart) {
        touchCleanupRef.current = null;
      }
      if (restoreNativeDraggable) {
        dragSource.setAttribute('draggable', 'true');
        if (touchSourceElementRef.current === dragSource) {
          touchSourceElementRef.current = null;
        }
        touchStartPointRef.current = null;
      }
    };

    const handlePendingTouchMove = (moveEvent: globalThis.TouchEvent): void => {
      const moveTouch = moveEvent.touches[0];
      const startPoint = touchStartPointRef.current;
      if (moveTouch == null || startPoint == null) {
        return;
      }

      const deltaX = moveTouch.clientX - startPoint.clientX;
      const deltaY = moveTouch.clientY - startPoint.clientY;
      if (
        deltaX * deltaX + deltaY * deltaY <=
        TOUCH_LONG_PRESS_MOVE_THRESHOLD * TOUCH_LONG_PRESS_MOVE_THRESHOLD
      ) {
        return;
      }

      clearPendingTouchStart();
    };

    const handlePendingTouchEnd = (): void => {
      clearPendingTouchStart();
    };

    document.addEventListener('touchmove', handlePendingTouchMove, {
      passive: true,
    });
    document.addEventListener('touchend', handlePendingTouchEnd);
    document.addEventListener('touchcancel', handlePendingTouchEnd);
    touchCleanupRef.current = clearPendingTouchStart;
    touchLongPressTimerRef.current = setTimeout(() => {
      // Keep native draggable disabled while the custom touch drag activates.
      // iOS Safari can otherwise promote the same long press into its native
      // HTML drag flow before the touch-specific listeners take over.
      clearPendingTouchStart({ restoreNativeDraggable: false });
      if (
        !dragSource.isConnected ||
        dragSource.dataset.itemPath !== targetPath ||
        controller.startDrag(targetPath) === false
      ) {
        dragSource.setAttribute('draggable', 'true');
        if (touchSourceElementRef.current === dragSource) {
          touchSourceElementRef.current = null;
        }
        touchStartPointRef.current = null;
        return;
      }

      touchDragActiveRef.current = true;
      touchSourceElementRef.current = dragSource;
      dragSource.setAttribute('draggable', 'false');
      dragSource.style.setProperty('touch-action', 'none');
      dragRowSnapshotRef.current = row;
      const rect = dragSource.getBoundingClientRect();
      const preview = createDragPreviewElement(dragSource);
      Object.assign(preview.style, {
        height: `${rect.height}px`,
        opacity: '0.85',
        transform: `translate3d(${rect.left}px, ${rect.top}px, 0)`,
        width: `${rect.width}px`,
      });
      mountDragPreview(preview);
      dragPreviewRef.current = preview;
      touchPreviewOffsetRef.current = {
        x: touch.clientX - rect.left,
        y: touch.clientY - rect.top,
      };

      const handleActiveTouchMove = (
        moveEvent: globalThis.TouchEvent
      ): void => {
        const moveTouch = moveEvent.touches[0];
        if (moveTouch == null) {
          return;
        }

        moveEvent.preventDefault();
        const previewOffset = touchPreviewOffsetRef.current;
        if (previewOffset != null && dragPreviewRef.current != null) {
          dragPreviewRef.current.style.transform = `translate3d(${moveTouch.clientX - previewOffset.x}px, ${moveTouch.clientY - previewOffset.y}px, 0)`;
        }

        const nextTarget = syncDropTargetFromPoint(
          moveTouch.clientX,
          moveTouch.clientY
        );
        scheduleDragHoverOpen(nextTarget);
        updateDragPoint(moveTouch.clientX, moveTouch.clientY);
      };

      const handleActiveTouchEnd = (endEvent: globalThis.TouchEvent): void => {
        const endTouch = endEvent.changedTouches[0];
        if (endTouch != null) {
          syncDropTargetFromPoint(endTouch.clientX, endTouch.clientY);
        }

        controller.completeDrag();
        clearTouchDragResources();
      };

      const handleActiveTouchCancel = (): void => {
        controller.cancelDrag();
        clearTouchDragResources();
      };

      touchCleanupRef.current = () => {
        document.removeEventListener('touchmove', handleActiveTouchMove);
        document.removeEventListener('touchend', handleActiveTouchEnd);
        document.removeEventListener('touchcancel', handleActiveTouchCancel);
      };
      document.addEventListener('touchmove', handleActiveTouchMove, {
        passive: false,
      });
      document.addEventListener('touchend', handleActiveTouchEnd);
      document.addEventListener('touchcancel', handleActiveTouchCancel);
    }, TOUCH_LONG_PRESS_DELAY);
  };

  const handleTreeKeyDown = (event: KeyboardEvent): void => {
    if (contextMenuState != null) {
      if (event.key === 'Escape') {
        closeContextMenu();
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (BLOCKED_CONTEXT_MENU_NAV_KEYS.has(event.key)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    if (renameView.isActive()) {
      // Skip keys dispatched while an IME is composing a candidate. During
      // CJK/kana/Hangul composition the Enter that confirms a candidate (and
      // the Escape that dismisses it) is consumed by the IME and carries
      // `isComposing: true` (older Safari/Edge report `keyCode === 229`).
      // Committing/cancelling the rename here would truncate the in-flight
      // composition, so let the IME handle the key and leave the input open.
      if (event.isComposing || event.keyCode === 229) {
        return;
      }

      if (event.key === 'Escape') {
        renameView.cancel();
      } else if (event.key === 'Enter') {
        renameView.commit();
      } else {
        return;
      }

      setLastContextMenuInteraction('focus');
      setControllerRevision((revision) => revision + 1);
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (renamingEnabled && event.key === 'F2') {
      startRenameFromPath(focusedPath ?? undefined);
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (isSearchOpen) {
      if (event.key === 'Escape') {
        restoreTreeFocusAfterSearchCloseRef.current = false;
        restoreTreeFocusViewportOffsetRef.current = null;
        controller.closeSearch();
      } else if (event.key === 'Enter') {
        // Enter selects the focused match. Enter keeps the search open. The
        // user can then select more matches without a new search.
        const currentFocusedPath = controller.getFocusedPath();
        if (currentFocusedPath != null) {
          controller.selectOnlyPath(currentFocusedPath);
        }
      } else if (event.key === 'ArrowDown') {
        controller.focusNextSearchMatch();
      } else if (event.key === 'ArrowUp') {
        controller.focusPreviousSearchMatch();
      } else {
        return;
      }

      setLastContextMenuInteraction('focus');
      setControllerRevision((revision) => revision + 1);
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (searchEnabled && isSearchOpenSeedKey(event)) {
      controller.openSearch(event.key);
      setControllerRevision((revision) => revision + 1);
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    const isKeyboardContextMenuRequest =
      contextMenuEnabled && isContextMenuOpenKey(event);
    const shouldInspectStickyKeyboardState = canKeyUseStickyKeyboardState(
      event,
      contextMenuEnabled
    );
    const activeTreeElement =
      shouldInspectStickyKeyboardState && rootRef.current != null
        ? getActiveTreeElement(rootRef.current)
        : null;
    const mountedStickyRowPathSet = shouldInspectStickyKeyboardState
      ? new Set(getMountedStickyRowPaths(rootRef.current))
      : new Set<string>();
    const activeStickyFocusPath =
      activeTreeElement?.dataset.fileTreeStickyPath ?? null;
    const activeStickyRowOwnsFocus =
      activeTreeElement?.dataset.fileTreeStickyRow === 'true' &&
      activeStickyFocusPath != null;
    if (
      activeStickyRowOwnsFocus &&
      activeStickyFocusPath !== focusedPath &&
      mountedStickyRowPathSet.has(activeStickyFocusPath)
    ) {
      // Syncing controller focus to a sticky DOM mirror can otherwise reveal
      // the offscreen canonical row before the key action decides what to do.
      // Shift+F10 may also be followed by a native contextmenu event, so this
      // preservation has to be in place before the controller emits.
      const scrollElement = scrollRef.current;
      preserveStickyKeyboardFocusAtScrollTop(
        activeStickyFocusPath,
        scrollElement == null ? null : treeScrollTop(scrollElement)
      );
      controller.focusPath(activeStickyFocusPath);
    }

    const effectiveFocusedPath = controller.getFocusedPath();
    const effectiveFocusedIndex = controller.getFocusedIndex();
    const focusedItem = controller.getFocusedItem();
    if (focusedItem == null) {
      return;
    }

    const focusedDirectoryItem = isFileTreeDirectoryHandle(focusedItem)
      ? focusedItem
      : null;
    const startedFromStickyRow =
      effectiveFocusedPath != null &&
      (stickyRowPathSet.has(effectiveFocusedPath) ||
        (activeStickyRowOwnsFocus &&
          activeStickyFocusPath === effectiveFocusedPath &&
          mountedStickyRowPathSet.has(effectiveFocusedPath)));
    const shouldPreserveLocalStickyFocusMove =
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      (event.key === 'ArrowRight' &&
        focusedDirectoryItem != null &&
        focusedDirectoryItem.isExpanded());
    const shouldRestoreCollapsedStickyFocusViewport =
      event.key === 'ArrowLeft' &&
      startedFromStickyRow &&
      focusedDirectoryItem != null &&
      focusedDirectoryItem.isExpanded();
    const scrollElement = scrollRef.current;
    let handled = true;
    if (event.shiftKey && event.key === 'ArrowDown') {
      controller.extendSelectionFromFocused(1);
    } else if (event.shiftKey && event.key === 'ArrowUp') {
      controller.extendSelectionFromFocused(-1);
    } else if (
      isKeyboardContextMenuRequest &&
      effectiveFocusedPath != null &&
      effectiveFocusedIndex >= 0
    ) {
      const focusedRow =
        controller.getVisibleRows(
          effectiveFocusedIndex,
          effectiveFocusedIndex
        )[0] ?? null;
      const focusedButton = getContextMenuAnchorButton(
        effectiveFocusedPath,
        stickyRowButtonRefs.current,
        rowButtonRefs.current
      );
      if (focusedRow == null || focusedButton == null) {
        handled = false;
      } else {
        openContextMenuForRow(focusedRow, effectiveFocusedPath);
      }
    } else if ((event.ctrlKey || event.metaKey) && isSpaceSelectionKey(event)) {
      controller.toggleFocusedSelection();
    } else if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === 'a'
    ) {
      controller.selectAllVisiblePaths();
    } else {
      switch (event.key) {
        case 'ArrowDown':
          controller.focusNextItem();
          break;
        case 'ArrowUp':
          controller.focusPreviousItem();
          break;
        case 'ArrowRight':
          if (
            focusedDirectoryItem == null ||
            focusedDirectoryItem.isExpanded()
          ) {
            controller.focusNextItem();
          } else {
            focusedDirectoryItem.expand();
          }
          break;
        case 'ArrowLeft':
          if (
            focusedDirectoryItem != null &&
            focusedDirectoryItem.isExpanded()
          ) {
            focusedDirectoryItem.collapse();
          } else {
            controller.focusParentItem();
          }
          break;
        case 'Home':
          controller.focusFirstItem();
          break;
        case 'End':
          controller.focusLastItem();
          break;
        default:
          handled = false;
      }
    }

    if (!handled) {
      return;
    }

    setLastContextMenuInteraction('focus');
    const nextFocusedPath = controller.getFocusedPath();
    const nextFocusedPathIsMountedSticky =
      nextFocusedPath != null &&
      (stickyRowPathSet.has(nextFocusedPath) ||
        mountedStickyRowPathSet.has(nextFocusedPath));
    const stickyKeyboardMoveLandsOnDifferentStickyRow =
      shouldPreserveLocalStickyFocusMove &&
      nextFocusedPath !== effectiveFocusedPath;
    const stickyKeyboardMenuStaysOnStickyRow =
      isKeyboardContextMenuRequest &&
      activeStickyRowOwnsFocus &&
      activeStickyFocusPath === effectiveFocusedPath &&
      nextFocusedPath === effectiveFocusedPath;
    const shouldPreserveStickyKeyboardFocusPath =
      (stickyKeyboardMoveLandsOnDifferentStickyRow &&
        nextFocusedPathIsMountedSticky) ||
      stickyKeyboardMenuStaysOnStickyRow;
    if (
      (startedFromStickyRow || stickyKeyboardMenuStaysOnStickyRow) &&
      nextFocusedPath != null &&
      shouldPreserveStickyKeyboardFocusPath
    ) {
      preserveStickyKeyboardFocusAtScrollTop(
        nextFocusedPath,
        scrollElement == null ? null : treeScrollTop(scrollElement)
      );
      domFocusOwnerRef.current = true;
      setActiveItemPath((previousPath) =>
        previousPath === nextFocusedPath ? previousPath : nextFocusedPath
      );
    } else {
      const stickyArrowUpExitsStack =
        event.key === 'ArrowUp' &&
        startedFromStickyRow &&
        nextFocusedPath !== effectiveFocusedPath;
      const stickyCollapseStaysOnRow =
        shouldRestoreCollapsedStickyFocusViewport &&
        nextFocusedPath === effectiveFocusedPath;
      if (
        nextFocusedPath != null &&
        (stickyArrowUpExitsStack || stickyCollapseStaysOnRow)
      ) {
        restoreStickyKeyboardViewportOffset(
          nextFocusedPath,
          getStickyKeyboardViewportOffset(
            rootRef.current,
            scrollElement,
            activeTreeElement,
            effectiveFocusedPath,
            itemHeight,
            stickyOverlayHeight,
            resolvedViewportHeight
          )
        );
        domFocusOwnerRef.current = true;
        setActiveItemPath((previousPath) =>
          previousPath === nextFocusedPath ? previousPath : nextFocusedPath
        );
      } else {
        clearPendingStickyKeyboardState();
      }
    }

    // Focus-only and selection-only controller updates do not change
    // range/itemCount, so force a render tick before the DOM-focus sync effect
    // runs.
    setControllerRevision((revision) => revision + 1);
    event.preventDefault();
    event.stopPropagation();
  };

  useLayoutEffect(() => {
    if (!searchEnabled || !isSearchOpen) {
      return;
    }

    if (skipInitialSearchAutoFocusRef.current) {
      skipInitialSearchAutoFocusRef.current = false;
      return;
    }

    focusElement(searchInputRef.current);
  }, [isSearchOpen, searchEnabled]);

  // Re-triggers on range / stickyRowPathSet changes so that once a sticky reveal
  // lands the canonical row inside the window, the follow-up render finds the
  // rendered input and grabs focus. The classifier here turns the ref state +
  // rendered-input presence into a single action so the transitions are
  // explicit instead of buried in early-return logic.
  useLayoutEffect(() => {
    const input = renameInputRef.current;
    const action = classifyFileTreeRenameHandoff({
      hasRenderedInput: input != null,
      previousRenamingPath: previousRenamingPathRef.current,
      renamingPath,
    });

    switch (action) {
      case 'reset':
        previousRenamingPathRef.current = null;
        return;
      case 'reveal-canonical':
        if (renamingPath != null) {
          revealCanonicalRowAtStickyOffset(renamingPath, {
            restoreTreeFocus: false,
            targetOffset: 'live-overlay',
          });
        }
        return;
      case 'ignore':
        return;
      case 'focus-input':
        if (input != null) {
          pendingStickyFocusPathRef.current = null;
          previousRenamingPathRef.current = renamingPath;
          focusElement(input);
          input.select();
        }
        return;
    }
  }, [
    range.end,
    range.start,
    renamingPath,
    revealCanonicalRowAtStickyOffset,
    stickyRowPathSet,
  ]);

  useLayoutEffect(() => {
    const rootElement = rootRef.current;
    if (rootElement == null) {
      return;
    }
    let nullFocusOutTimer: ReturnType<typeof setTimeout> | null = null;

    const clearNullFocusOutTimer = (): void => {
      if (nullFocusOutTimer == null) {
        return;
      }

      clearTimeout(nullFocusOutTimer);
      nullFocusOutTimer = null;
    };

    const updateActiveItemPath = (): void => {
      const activeTreeElement = getActiveTreeElement(rootElement);
      const nextActiveItemPath = activeTreeElement?.dataset.itemPath ?? null;
      setActiveItemPath((previousPath) =>
        previousPath === nextActiveItemPath ? previousPath : nextActiveItemPath
      );
    };

    const onFocusIn = (): void => {
      clearNullFocusOutTimer();
      domFocusOwnerRef.current = true;
      updateActiveItemPath();
    };
    const onFocusOut = (event: FocusEvent): void => {
      const nextTarget = event.relatedTarget;
      if (nextTarget == null) {
        // Virtualization can swap the focused row between rendered and parked
        // states before the replacement element receives focus. Defer the
        // ownership check so a true blur to the page can still clear visual
        // focus once the browser has finished moving focus.
        clearNullFocusOutTimer();
        nullFocusOutTimer = setTimeout(() => {
          nullFocusOutTimer = null;
          if (getActiveTreeElement(rootElement) != null) {
            updateActiveItemPath();
            return;
          }

          domFocusOwnerRef.current = false;
          setActiveItemPath(null);
        }, 0);
        return;
      }

      if (!(nextTarget instanceof Node) || !rootElement.contains(nextTarget)) {
        clearNullFocusOutTimer();
        domFocusOwnerRef.current = false;
        setActiveItemPath(null);
        return;
      }

      const nextActiveItemPath =
        nextTarget instanceof HTMLElement
          ? (nextTarget.dataset.itemPath ?? null)
          : null;
      setActiveItemPath((previousPath) =>
        previousPath === nextActiveItemPath ? previousPath : nextActiveItemPath
      );
    };

    rootElement.addEventListener('focusin', onFocusIn);
    rootElement.addEventListener('focusout', onFocusOut);
    return () => {
      clearNullFocusOutTimer();
      rootElement.removeEventListener('focusin', onFocusIn);
      rootElement.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  // Mirror `scrollTop <= 0` onto the root element as a data attribute so CSS
  // can hide the pre-populated sticky overlay when the list is at rest at the
  // top. We drive this from the layout snapshot (synced on every scroll +
  // layout update) rather than only the scroll event, because programmatic
  // scrolling via keyboard navigation doesn't always fire a `scroll` event
  // across environments, and we want the attribute to track state reliably.
  useLayoutEffect(() => {
    const rootElement = rootRef.current;
    if (rootElement == null) {
      return;
    }
    // A sticky press can keep its real overlay active while a short wheel
    // returns to zero. Hide only the pre-rendered preview here. If the
    // layout still occludes flow rows, their mirrors own the hit targets.
    if (
      layoutSnapshot.physical.scrollTop <= 0 &&
      occludedStickyRows.length === 0
    ) {
      rootElement.dataset.scrollAtTop = 'true';
    } else {
      delete rootElement.dataset.scrollAtTop;
    }
  }, [layoutSnapshot.physical.scrollTop, occludedStickyRows.length]);

  useLayoutEffect(() => {
    let scrollTimer: ReturnType<typeof setTimeout> | null = null;
    const scrollElement = scrollRef.current;
    const listElement = listRef.current;
    const rootElement = rootRef.current;
    if (scrollElement == null) {
      return;
    }

    measuredViewportHeightRef.current = readMeasuredViewportHeight(
      scrollElement,
      initialViewportHeight
    );

    // Stream commits and public observers stay synchronous. Only the view
    // merges consecutive pages into one refresh. Scroll, focus or a local
    // edit can consume the pending revision before the frame callback.
    let streamFrame: number | undefined;
    const update = (scrollOnly = false): void => {
      if (streamFrame != null) {
        scrollOnly = false;
        cancelAnimationFrame(streamFrame);
        streamFrame = undefined;
        setControllerRevision((revision) => revision + 1);
      }
      const nextItemCount = Math.max(
        controller.getVisibleCount(),
        controller.getSearchValue().length > 0 ? 0 : estimatedVisibleRowCount
      );
      const nextViewportHeight = getCachedViewportHeight(
        measuredViewportHeightRef.current,
        initialViewportHeight
      );
      const origin = syncScrollSpace(
        scrollElement,
        nextItemCount * itemHeight,
        nextViewportHeight
      );
      const maxScrollTop = Math.max(
        0,
        nextItemCount * itemHeight - nextViewportHeight
      );
      // Collapse can shrink total height under the current scroll position, so
      // clamp scrollTop before recomputing the projected layout snapshot.
      if (scrollElement.scrollTop > maxScrollTop) {
        scrollElement.scrollTop = maxScrollTop;
      }

      const next = {
        scrollOrigin: origin,
        ...computeFileTreeViewLayoutState({
          scrollRows: nextItemCount,
          keepFlowPath: pressedFlowPathRef.current,
          controller,
          itemHeight,
          overscan,
          scrollTop: Math.min(scrollElement.scrollTop + origin, maxScrollTop),
          // A large first wheel can move the pressed button beyond the
          // window in this very layout. Restore sticky candidates here,
          // before the preserveHit state update commits.
          stickyFolders:
            stickyFolders ||
            (showStickyFolders &&
              flowPressRef.current != null &&
              pressedFlowPathRef.current == null),
          viewportHeight: nextViewportHeight,
        }),
      };
      if (
        scrollOnly &&
        stickyPressRef.current == null &&
        flowPressRef.current == null &&
        windowRef.current.viewProps.renderRowDecoration == null &&
        contextMenuStateRef.current == null &&
        !debugDisableScrollSuppressionRef.current
      ) {
        setLayoutState((previous) =>
          previous.scrollOrigin === next.scrollOrigin &&
          hasSameScrollLayout(previous.snapshot, next.snapshot)
            ? previous
            : next
        );
      } else {
        setLayoutState(next);
      }
    };

    // Seed the physical scroll position from the controller's initial focus
    // before the first viewport snapshot, so an initially selected row mounts
    // inside the virtualized window instead of starting at the top of the tree.
    if (!initialFocusedScrollAppliedRef.current) {
      initialFocusedScrollAppliedRef.current = true;
      const initialFocusedIndex = controller.getFocusedIndex();
      if (initialTop != null) {
        scrollElement.scrollTop = initialTop;
      } else if (initialFocusedIndex >= 0) {
        const initialViewportHeightPx = getCachedViewportHeight(
          measuredViewportHeightRef.current,
          initialViewportHeight
        );
        const initialFocusedRow =
          controller.getVisibleRows(
            initialFocusedIndex,
            initialFocusedIndex
          )[0] ?? null;
        const initialTopInset =
          stickyFolders && initialFocusedRow != null
            ? Math.max(
                0,
                Math.min(
                  initialFocusedRow.ancestorPaths.length * itemHeight,
                  Math.max(0, initialViewportHeightPx - itemHeight)
                )
              )
            : 0;
        syncScrollSpace(
          scrollElement,
          controller.getVisibleCount() * itemHeight,
          initialViewportHeightPx
        );
        scrollFocusedRowIntoView(
          scrollElement,
          initialFocusedIndex,
          itemHeight,
          initialViewportHeightPx,
          initialTopInset
        );
      }
    }

    updateViewportRef.current = update;
    const unsubscribe = controller.subscribe((streamPage) => {
      if (streamPage === true && typeof requestAnimationFrame !== 'undefined') {
        streamFrame ??= requestAnimationFrame(() => update());
        return;
      }
      if (shouldBumpControllerRevision(hasSeenInitialControllerSnapshotRef)) {
        setControllerRevision((revision) => revision + 1);
      }
      update();
    });
    // Flip a plain DOM attribute on the root (not React state) so the anchor
    // can be hidden via CSS before the compositor paints a scrolled frame.
    // Using state here would require a re-render to land, which is one frame
    // too late — the user would see the floating trigger sit at its old row
    // position for a frame while the rows themselves have already scrolled.
    const markScrolling = (): void => {
      if (debugDisableScrollSuppressionRef.current === true) {
        return;
      }
      if (listElement != null) {
        listElement.dataset.isScrolling ??= '';
      }
      if (rootElement != null) {
        rootElement.dataset.isScrolling ??= '';
      }
      isScrollingRef.current = true;
      if (scrollTimer != null) {
        clearTimeout(scrollTimer);
      }
      scrollTimer = setTimeout(() => {
        if (listElement != null) {
          delete listElement.dataset.isScrolling;
        }
        if (rootElement != null) {
          delete rootElement.dataset.isScrolling;
        }
        isScrollingRef.current = false;
        setScrollSettledRevision((revision) => revision + 1);
        scrollTimer = null;
      }, 50);
    };

    // A distinct signal from `is-scrolling`: set *only* when the user initiates
    // a scroll while already at the top. It overrides the "hide overlay at
    // rest" CSS rule for long enough that the overlay is on screen by the time
    // the compositor paints the first scrolled frame. Unlike `is-scrolling`,
    // it is not set during a scroll *to* the top, so the overlay re-hides the
    // instant the user returns there.
    let overlayRevealTimer: ReturnType<typeof setTimeout> | null = null;
    const clearOverlayReveal = (): void => {
      if (rootElement != null) {
        delete rootElement.dataset.overlayReveal;
      }
      if (overlayRevealTimer != null) {
        clearTimeout(overlayRevealTimer);
        overlayRevealTimer = null;
      }
    };
    const markOverlayReveal = (): void => {
      if (
        rootElement == null ||
        debugDisableScrollSuppressionRef.current === true
      ) {
        return;
      }
      if (scrollElement.scrollTop > 0) {
        // Already past the top; overlay is already visible via scroll-at-top
        // being absent, and we don't want to arm the reveal for the next time
        // the scroll returns to 0.
        return;
      }
      rootElement.dataset.overlayReveal = 'true';
      if (overlayRevealTimer != null) {
        clearTimeout(overlayRevealTimer);
      }
      // Fallback cleanup if no scroll event follows (e.g. the user wheeled
      // while already pinned at the top). Long enough for the compositor to
      // commit a frame, short enough that a leftover reveal can't outlive an
      // intended "at rest" state.
      overlayRevealTimer = setTimeout(() => {
        clearOverlayReveal();
      }, 200);
    };

    // A compact desktop owner can move the scroller in a wheel handler.
    // Update hit targets before another input task and coalesce the later
    // native notification only when its offset is still the same.
    let publishedTop: number | undefined;
    const onScroll = (event: Event): void => {
      if (event.type === 'file-tree-wheel-position') {
        publishedTop = scrollElement.scrollTop;
      } else if (publishedTop != null) {
        const samePosition = scrollElement.scrollTop === publishedTop;
        publishedTop = undefined;
        if (samePosition) return;
      }

      if (
        (preserveHit || pressedFlowPathRef.current != null) &&
        Math.abs(scrollElement.scrollTop - protectedTopRef.current) >=
          itemHeight
      ) {
        pressedFlowPathRef.current = undefined;
        setPreserveHit(false);
      }
      update(true);
      controller.onViewportScroll(
        treeScrollTop(scrollElement),
        getCachedViewportHeight(
          measuredViewportHeightRef.current,
          initialViewportHeight
        ),
        itemHeight
      );
      if (scrollElement.scrollTop > 0) {
        clearOverlayReveal();
      }
      // Only dismiss the context menu when the user drove the scroll
      // (wheel/touch/keyboard). A programmatic scroll — browser-initiated to
      // bring a newly-focused menu item into view, Playwright's scroll-into-
      // view before a click, or React DOM updates adjusting scrollTop — must
      // not close the menu the user is actively interacting with.
      if (contextMenuStateRef.current != null && isScrollingRef.current) {
        closeContextMenuRef.current();
      }
      if (debugDisableScrollSuppressionRef.current === true) {
        isScrollingRef.current = false;
        return;
      }
      setContextHoverPath((previousPath) =>
        previousPath == null ? previousPath : null
      );
      markScrolling();
    };

    // `wheel` / `touchmove` fire on the main thread before the compositor
    // commits the scroll, so setting the scrolling flag here hides the
    // context-menu anchor in the same frame the user sees the content move —
    // no one-frame drift of the floating trigger over the wrong row. When the
    // scroll starts from the very top we also arm the overlay-reveal flag so
    // the pre-mounted sticky overlay is visible through that first frame.
    const onPreScroll = (): void => {
      markScrolling();
      markOverlayReveal();
    };

    // Only the keys that actually move the scroll position should mark the
    // tree as scrolling — otherwise Shift+F10 / ContextMenu / Enter / letter
    // keys all trip the 50ms suppression and, for the ContextMenu case, hide
    // the keyboard-opened menu that was the whole point of the keypress.
    const SCROLL_KEYS = new Set([
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'PageUp',
      'PageDown',
      'Home',
      'End',
      ' ',
      'Spacebar',
    ]);
    const onKeyDownPreScroll = (event: KeyboardEvent): void => {
      if (!SCROLL_KEYS.has(event.key)) {
        return;
      }
      onPreScroll();
    };

    // The browser can cancel pointer events to take over scrolling while a
    // finger is still down.
    const trackTouches = (event: TouchEvent): void => {
      const buttons = new WeakSet<Element>();
      for (const { target } of event.touches) {
        const button = getEventRowButton(target);
        if (button != null) {
          buttons.add(button);
        }
      }
      touchedButtonsRef.current = buttons;
    };
    const contactEvents = ['touchstart', 'touchend', 'touchcancel'] as const;
    for (const type of contactEvents) {
      listElement?.addEventListener(type, trackTouches, {
        passive: true,
        capture: true,
      });
    }
    if (initialTop != null)
      scrollElement.addEventListener('file-tree-wheel-position', onScroll);
    scrollElement.addEventListener('scroll', onScroll, { passive: true });
    scrollElement.addEventListener('wheel', onPreScroll, { passive: true });
    scrollElement.addEventListener('touchmove', onPreScroll, { passive: true });
    scrollElement.addEventListener('keydown', onKeyDownPreScroll);
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const observedViewportHeight =
              entries[0] == null
                ? null
                : getResizeObserverViewportHeight(entries[0]);
            measuredViewportHeightRef.current =
              observedViewportHeight ??
              readMeasuredViewportHeight(scrollElement, initialViewportHeight);
            update();
          })
        : null;
    resizeObserver?.observe(scrollElement);

    return () => {
      updateViewportRef.current = () => {};
      unsubscribe();
      if (streamFrame != null) cancelAnimationFrame(streamFrame);
      for (const type of contactEvents) {
        listElement?.removeEventListener(type, trackTouches, true);
      }
      scrollElement.removeEventListener('file-tree-wheel-position', onScroll);
      scrollElement.removeEventListener('scroll', onScroll);
      scrollElement.removeEventListener('wheel', onPreScroll);
      scrollElement.removeEventListener('touchmove', onPreScroll);
      scrollElement.removeEventListener('keydown', onKeyDownPreScroll);
      if (scrollTimer != null) {
        clearTimeout(scrollTimer);
      }
      if (overlayRevealTimer != null) {
        clearTimeout(overlayRevealTimer);
      }
      if (listElement != null) {
        delete listElement.dataset.isScrolling;
      }
      if (rootElement != null) {
        delete rootElement.dataset.isScrolling;
        delete rootElement.dataset.overlayReveal;
      }
      // `data-scroll-at-top` is owned by the separate sync layout effect —
      // deleting it here would strand the attribute off if this effect
      // rebinds (e.g. viewportHeight changes) while scrollTop is still 0,
      // because the sync effect only fires when scrollTop itself changes.
      isScrollingRef.current = false;
      measuredViewportHeightRef.current = null;
      resizeObserver?.disconnect();
    };
  }, [
    controller,
    estimatedVisibleRowCount,
    initialViewportHeight,
    initialTop,
    preserveHit,
    showStickyFolders,
    itemHeight,
    overscan,
    stickyFolders,
  ]);

  useLayoutEffect(() => {
    if (!hasMenuButton) {
      contextMenuPointerRef.current = {};
    }
    if (contextMenuEnabled || contextMenuState == null) {
      return;
    }

    closeContextMenu(false);
  }, [closeContextMenu, contextMenuEnabled, contextMenuState, hasMenuButton]);

  // Invoking the consumer's `render()` more than once per logical open swaps
  // the returned DOM element, which detaches anything a parent page was about
  // to interact with (Playwright clicks, inline rename input). The previous
  // version keyed this effect on the whole `contextMenuState` object, which is
  // a fresh reference on every `setState` call even when the path + source are
  // unchanged — triggering a React cleanup → re-run cycle that clears and
  // remounts the slot. Keying on a derived string makes the effect idempotent
  // across incidental re-renders and only re-fires when the menu's logical
  // identity actually changes.
  const activeContextMenuKey = useMemo(
    () =>
      contextMenuState == null
        ? null
        : `${contextMenuState.path}::${contextMenuState.source}`,
    [contextMenuState]
  );

  useLayoutEffect(() => {
    if (activeContextMenuKey == null) {
      slotHost?.clearSlotContent(CONTEXT_MENU_SLOT_NAME);
      return;
    }

    const currentState = contextMenuStateRef.current;
    if (currentState == null) {
      return;
    }

    const anchorElement =
      contextMenuTriggerRef.current ?? contextMenuAnchorRef.current;
    if (anchorElement == null) {
      return;
    }

    const context: FileTreeContextMenuOpenContext = {
      anchorElement,
      anchorRect:
        currentState.anchorRect ??
        serializeAnchorRect(anchorElement.getBoundingClientRect()),
      close: (options) => {
        // Capture this menu instance's token so a close() from a menu that has
        // since been superseded by a sequential right-click is ignored (#664).
        closeContextMenuRef.current(
          options?.restoreFocus ?? true,
          currentState.token
        );
      },
      restoreFocus: () => {
        if (!shouldRestoreContextMenuFocusRef.current) {
          return;
        }
        restoreFocusToTreeRef.current(
          contextMenuStateRef.current?.path ?? null
        );
      },
    };
    const menuContent =
      composition?.contextMenu?.render?.(currentState.item, context) ?? null;
    slotHost?.setSlotContent(CONTEXT_MENU_SLOT_NAME, menuContent);
    composition?.contextMenu?.onOpen?.(currentState.item, context);
    focusFirstMenuElement(menuContent);
    queueMicrotask(() => {
      if (menuContent == null || !menuContent.isConnected) {
        return;
      }

      if (document.activeElement !== menuContent) {
        return;
      }

      focusFirstMenuElement(menuContent);
    });

    return () => {
      slotHost?.clearSlotContent(CONTEXT_MENU_SLOT_NAME);
    };
  }, [activeContextMenuKey, composition?.contextMenu, slotHost]);

  useLayoutEffect(() => {
    if (
      contextMenuState != null &&
      controller.getItem(contextMenuState.path) == null
    ) {
      closeContextMenu();
    }
  }, [closeContextMenu, contextMenuState, controller]);

  useLayoutEffect(() => {
    if (contextMenuState == null) {
      return;
    }

    const rootNode = rootRef.current?.getRootNode();
    const host =
      rootNode instanceof ShadowRoot ? rootNode.host : rootRef.current;
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }

      if (isEventInContextMenu(event)) {
        return;
      }

      if (contextMenuAnchorRef.current?.contains(target) === true) {
        return;
      }

      if (host?.contains(target) === true) {
        return;
      }

      closeContextMenu();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeContextMenu();
      }
    };

    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [closeContextMenu, contextMenuState]);

  useLayoutEffect(() => {
    const scrollElement = scrollRef.current;
    const rootElement = rootRef.current;
    if (scrollElement == null || rootElement == null) {
      previousFocusedPathRef.current = focusedPath;
      return;
    }

    const focusedButton =
      focusedPath == null
        ? null
        : (rowButtonRefs.current.get(focusedPath) ?? null);
    const activeTreeElement = getActiveTreeElement(rootElement);
    const activeTreeElementPath = activeTreeElement?.dataset.itemPath ?? null;
    // A recycled button can keep DOM focus as its path changes, so the new
    // path never gets a focusin event.
    if (focusedPath != null && activeTreeElementPath === focusedPath) {
      setActiveItemPath(focusedPath);
    }
    const renameInputOwnsFocus =
      isRenaming && renameInputRef.current === activeTreeElement;
    const searchInputOwnsFocus =
      searchEnabled && searchInputRef.current === activeTreeElement;
    const shouldRestoreTreeFocusAfterSearchClose =
      restoreTreeFocusAfterSearchCloseRef.current && !isSearchOpen;
    const preservedViewportOffset =
      restoreTreeFocusViewportOffsetRef.current ?? 0;
    const pendingStickyFocusPath = pendingStickyFocusPathRef.current;
    const pendingStickyKeyboardFocusPath =
      pendingStickyKeyboardFocusPathRef.current;
    const pendingStickyKeyboardViewportOffset =
      pendingStickyKeyboardViewportOffsetRef.current;
    const pendingStickyKeyboardScrollTop =
      pendingStickyKeyboardScrollTopRef.current;
    const focusWithinTree = activeTreeElement != null;
    const shouldOwnDomFocus = domFocusOwnerRef.current || focusWithinTree;
    const focusedPathChanged = previousFocusedPathRef.current !== focusedPath;
    const shouldPreserveStickyKeyboardFocusViewport =
      pendingStickyKeyboardFocusPath != null &&
      pendingStickyKeyboardFocusPath === focusedPath &&
      focusedPath != null;
    let shouldSuppressDomFocusForScrollRequest = false;
    let shouldUpdateViewportForScrollRequest = false;
    if (
      scrollRequest != null &&
      scrollRequest.id !== processedScrollRequestIdRef.current
    ) {
      processedScrollRequestIdRef.current = scrollRequest.id;
      const scrollRequestIndex = scrollRequest.visibleIndex;
      const scrollRequestRow =
        controller.getVisibleRows(scrollRequestIndex, scrollRequestIndex)[0] ??
        null;
      if (scrollRequestRow != null) {
        const scrollRequestTopInset = stickyFolders
          ? Math.max(
              0,
              Math.min(
                scrollRequestRow.ancestorPaths.length * itemHeight,
                Math.max(0, resolvedViewportHeight - itemHeight)
              )
            )
          : stickyOverlayHeight;
        shouldSuppressDomFocusForScrollRequest = true;
        shouldUpdateViewportForScrollRequest = scrollFocusedRowToOffset(
          scrollElement,
          scrollRequestIndex,
          itemHeight,
          resolvedViewportHeight,
          totalScrollableHeight,
          scrollRequest.offset,
          scrollRequestTopInset
        );
      }
      controller.clearScrollRequest(scrollRequest.id);
    }

    const shouldRestoreFocusedRowViewportOffset =
      !shouldSuppressDomFocusForScrollRequest &&
      shouldRestoreTreeFocusAfterSearchClose &&
      scrollFocusedRowToViewportOffset(
        scrollElement,
        focusedIndex,
        itemHeight,
        resolvedViewportHeight,
        totalScrollableHeight,
        preservedViewportOffset
      );
    const shouldRestoreStickyFocusedRowViewportOffset =
      !shouldSuppressDomFocusForScrollRequest &&
      pendingStickyFocusPath != null &&
      pendingStickyFocusPath === focusedPath &&
      scrollFocusedRowToViewportOffset(
        scrollElement,
        focusedIndex,
        itemHeight,
        resolvedViewportHeight,
        totalScrollableHeight,
        stickyOverlayHeight
      );
    const shouldRestoreStickyKeyboardViewportOffset =
      !shouldSuppressDomFocusForScrollRequest &&
      pendingStickyKeyboardViewportOffset != null &&
      pendingStickyKeyboardViewportOffset.path === focusedPath &&
      scrollFocusedRowToViewportOffset(
        scrollElement,
        focusedIndex,
        itemHeight,
        resolvedViewportHeight,
        totalScrollableHeight,
        pendingStickyKeyboardViewportOffset.viewportOffset
      );
    const shouldRestoreStickyKeyboardScrollTop =
      !shouldSuppressDomFocusForScrollRequest &&
      pendingStickyKeyboardScrollTop != null &&
      pendingStickyKeyboardScrollTop.path === focusedPath &&
      treeScrollTop(scrollElement) !== pendingStickyKeyboardScrollTop.scrollTop;
    if (shouldRestoreStickyKeyboardScrollTop) {
      setTreeScrollTop(scrollElement, pendingStickyKeyboardScrollTop.scrollTop);
    }

    if (
      shouldRestoreStickyKeyboardScrollTop ||
      shouldUpdateViewportForScrollRequest ||
      shouldRestoreStickyFocusedRowViewportOffset ||
      shouldRestoreStickyKeyboardViewportOffset ||
      shouldRestoreFocusedRowViewportOffset ||
      (shouldOwnDomFocus &&
        focusedPathChanged &&
        // A pointer can focus the clipped edge of a visible row. Preserve
        // its viewport while keyboard navigation still reveals new rows.
        !(initialTop != null && activeTreeElementPath === focusedPath) &&
        pendingStickyFocusPath !== focusedPath &&
        !shouldPreserveStickyKeyboardFocusViewport &&
        scrollFocusedRowIntoView(
          scrollElement,
          focusedIndex,
          itemHeight,
          resolvedViewportHeight,
          stickyOverlayHeight
        ))
    ) {
      updateViewportRef.current();
    }

    if (shouldSuppressDomFocusForScrollRequest) {
      previousFocusedPathRef.current = focusedPath;
      return;
    }

    if (!shouldOwnDomFocus) {
      previousFocusedPathRef.current = focusedPath;
      return;
    }

    if (renameInputOwnsFocus) {
      previousFocusedPathRef.current = focusedPath;
      return;
    }

    if (searchInputOwnsFocus && !shouldRestoreTreeFocusAfterSearchClose) {
      previousFocusedPathRef.current = focusedPath;
      return;
    }

    if (focusedButton == null) {
      if (shouldRestoreTreeFocusAfterSearchClose && focusedIndex >= 0) {
        scrollFocusedRowToViewportOffset(
          scrollElement,
          focusedIndex,
          itemHeight,
          resolvedViewportHeight,
          totalScrollableHeight,
          preservedViewportOffset
        );
        updateViewportRef.current();
      }
      previousFocusedPathRef.current = focusedPath;
      return;
    }

    if (
      focusedPathChanged ||
      shouldRestoreTreeFocusAfterSearchClose ||
      pendingStickyFocusPath === focusedPath ||
      pendingStickyKeyboardFocusPath === focusedPath ||
      pendingStickyKeyboardViewportOffset?.path === focusedPath ||
      pendingStickyKeyboardScrollTop?.path === focusedPath ||
      activeTreeElementPath == null ||
      activeTreeElementPath !== focusedPath
    ) {
      focusElement(focusedButton);
      if (pendingStickyFocusPath === focusedPath) {
        pendingStickyFocusPathRef.current = null;
      }
      if (pendingStickyKeyboardFocusPath === focusedPath) {
        pendingStickyKeyboardFocusPathRef.current = null;
      }
      if (pendingStickyKeyboardViewportOffset?.path === focusedPath) {
        pendingStickyKeyboardViewportOffsetRef.current = null;
      }
      if (pendingStickyKeyboardScrollTop?.path === focusedPath) {
        pendingStickyKeyboardScrollTopRef.current = null;
      }
      restoreTreeFocusAfterSearchCloseRef.current = false;
      restoreTreeFocusViewportOffsetRef.current = null;
    }
    previousFocusedPathRef.current = focusedPath;
  }, [
    controller,
    focusedIndex,
    focusedPath,
    focusedRowIsMounted,
    itemHeight,
    isRenaming,
    isSearchOpen,
    range,
    resolvedViewportHeight,
    searchEnabled,
    scrollRequest,
    stickyFolders,
    stickyOverlayHeight,
    totalScrollableHeight,
    initialTop,
    visibleRows,
  ]);

  const focusedRowIsVisible =
    focusedIndex >= 0 &&
    focusedIndex >= layoutSnapshot.visible.startIndex &&
    focusedIndex <= layoutSnapshot.visible.endIndex;
  const focusedRowIsSticky =
    focusedPath != null &&
    stickyRows.some((entry) => getFileTreeRowPath(entry.row) === focusedPath);
  const focusedRowHasVisibleAnchor = focusedRowIsVisible || focusedRowIsSticky;
  const focusTriggerPath =
    contextMenuButtonTriggerEnabled &&
    domFocusOwnerRef.current === true &&
    focusedRowHasVisibleAnchor
      ? focusedPath
      : null;
  const pointerTriggerPath =
    lastContextMenuInteraction === 'pointer' ? contextHoverPath : null;
  const triggerPath =
    contextMenuState?.path ??
    debugContextMenuTriggerPathRef.current ??
    pointerTriggerPath ??
    focusTriggerPath ??
    contextHoverPath;
  const isPointerContextMenuOpen = contextMenuState?.source === 'right-click';

  // Firefox can restore :hover after scroll suppression without sending
  // pointerover. Hit-test the last pointer position once on settle, while
  // the pointer still has priority and is inside this tree.
  useLayoutEffect(() => {
    if (scrollSettledRevision === lastHoverRevisionRef.current) return;
    lastHoverRevisionRef.current = scrollSettledRevision;
    if (
      isScrollingRef.current ||
      !hasMenuButton ||
      lastContextMenuInteraction !== 'pointer'
    )
      return;
    const { x, y } = contextMenuPointerRef.current;
    const root = rootRef.current;
    if (x == null || y == null || root == null) return;
    const surface = root.getRootNode() as Document | ShadowRoot;
    const row = surface
      .elementFromPoint?.(x, y)
      ?.closest<HTMLElement>('[data-type="item"]');
    if (row != null && root.contains(row))
      setContextHoverPath(row.dataset.itemPath ?? null);
  }, [hasMenuButton, lastContextMenuInteraction, scrollSettledRevision]);

  useLayoutEffect(() => {
    if (isScrollingRef.current && contextMenuState == null) {
      return;
    }

    updateTriggerPosition(getTriggerAnchorButton(triggerPath));
  }, [
    contextMenuState,
    getTriggerAnchorButton,
    range,
    resolvedViewportHeight,
    scrollSettledRevision,
    stickyRows,
    triggerPath,
    updateTriggerPosition,
    visibleRows,
  ]);

  const handleTreePointerHover = useCallback(
    (event: PointerEvent): void => {
      const isMove = event.type === 'pointermove';
      if (isMove && event.pointerType === 'touch') {
        return;
      }

      // WebKit sends pointermove when a row changes under a stationary cursor.
      // Only physical movement gives the pointer priority over keyboard focus.
      const point = contextMenuPointerRef.current;
      const moved =
        point.x == null ||
        point.x !== event.clientX ||
        point.y !== event.clientY;
      point.x = event.clientX;
      point.y = event.clientY;
      if (
        isScrollingRef.current ||
        (isMove &&
          contextHoverPath != null &&
          lastContextMenuInteraction === 'pointer') ||
        !(event.target instanceof HTMLElement) ||
        isEventInContextMenu(event)
      ) {
        return;
      }

      const row = event.target.closest<HTMLElement>('[data-type="item"]');
      const path = row?.dataset.itemPath ?? null;
      if (path != null && moved) {
        setLastContextMenuInteraction('pointer');
      }
      setContextHoverPath(path);
    },
    [contextHoverPath, lastContextMenuInteraction]
  );

  const handleTreePointerLeave = useCallback((): void => {
    contextMenuPointerRef.current = {};
    setContextHoverPath(null);
  }, []);

  useLayoutEffect(() => {
    if (!dragAndDropEnabled) {
      return;
    }

    const handleWindowDragEnd = (): void => {
      clearTouchDragResources();
      controller.cancelDrag();
    };

    window.addEventListener('dragend', handleWindowDragEnd);
    return () => {
      window.removeEventListener('dragend', handleWindowDragEnd);
      clearTouchDragResources();
      controller.cancelDrag();
    };
  }, [controller, dragAndDropEnabled]);

  const handleTreeDragOver = (event: DragEvent): void => {
    if (
      !dragAndDropEnabled ||
      controller.getDragSession() == null ||
      touchDragActiveRef.current
    ) {
      return;
    }

    const nextTarget = resolveDropTargetFromElement(
      event.target instanceof HTMLElement ? event.target : null
    );
    controller.setDragTarget(nextTarget);
    const resolvedTarget = controller.getDragSession()?.target ?? null;
    scheduleDragHoverOpen(resolvedTarget);
    updateDragPoint(event.clientX, event.clientY);
    if (event.dataTransfer != null) {
      event.dataTransfer.dropEffect = 'move';
    }
    event.preventDefault();
  };

  const handleTreeDragLeave = (event: DragEvent): void => {
    if (
      !dragAndDropEnabled ||
      controller.getDragSession() == null ||
      touchDragActiveRef.current
    ) {
      return;
    }

    const nextTarget = event.relatedTarget;
    if (
      nextTarget instanceof Node &&
      rootRef.current?.contains(nextTarget) === true
    ) {
      return;
    }

    clearDragHoverOpen();
    stopDragAutoScroll();
    controller.setDragTarget(null);
  };

  const handleTreeDrop = (event: DragEvent): void => {
    if (
      !dragAndDropEnabled ||
      controller.getDragSession() == null ||
      touchDragActiveRef.current
    ) {
      return;
    }
    event.preventDefault();
    syncDropTargetFromPoint(event.clientX, event.clientY);
    controller.completeDrag();
    clearDragPreview();
    clearDragHoverOpen();
    stopDragAutoScroll();
    dragRowSnapshotRef.current = null;
  };

  // Center the loading label in the visible part of the reserved tail.
  // Overscanned rows above the viewport still count toward the window offset.
  const gapStart = Math.max(
    controller.getVisibleCount(),
    layoutSnapshot.visible.startIndex
  );
  const gapEnd = layoutSnapshot.visible.endIndex;
  const windowHeight = layoutSnapshot.window.height;
  const windowOffsetTop =
    layoutSnapshot.window.offsetTop - (layoutState.scrollOrigin ?? 0);
  // The virtualized window is usually taller than the viewport once overscan
  // is included, so a negative sticky inset lets the overscanned slice hang
  // above and below the scroll container without pinning the element during
  // normal scrolling. Both edges together catch the window when React falls
  // behind a fast scroll in either direction, which is what keeps the list
  // from blanking mid-flick.
  //
  // The bottom edge gets the `stickyOverlayHeight` allowance because sticky
  // folders can bump `windowOffsetTop` below `scrollTop`; loosening only that
  // edge keeps the synced window from being pulled upward. The top edge stays
  // tied to the viewport bottom so a lagging window still fills the view while
  // the user scrolls quickly downward.
  const windowStickyTopInset = Math.min(
    0,
    resolvedViewportHeight - windowHeight
  );
  const windowStickyBottomInset = Math.min(
    0,
    resolvedViewportHeight - windowHeight - stickyOverlayHeight
  );
  const shouldRenderParkedFocusedRow =
    activeItemPath === focusedPath ||
    restoreTreeFocusAfterSearchCloseRef.current;
  const parkedFocusedRow =
    focusedPath != null &&
    shouldRenderParkedFocusedRow &&
    !focusedRowIsMounted &&
    pinnedPress?.row.index !== focusedIndex &&
    focusedIndex >= 0
      ? (visibleRows[focusedIndex] ??
        controller.getVisibleRows(focusedIndex, focusedIndex)[0] ??
        null)
      : null;
  const parkedFocusedRowOffset =
    parkedFocusedRow == null
      ? null
      : getParkedFocusedRowOffset(
          focusedIndex,
          itemHeight,
          range,
          windowHeight
        );
  const draggedRowSnapshot = dragRowSnapshotRef.current;
  const draggedRowIsMounted =
    draggedPrimaryPath != null &&
    draggedRowSnapshot != null &&
    draggedRowSnapshot.path === draggedPrimaryPath &&
    draggedRowSnapshot.index >= range.start &&
    draggedRowSnapshot.index <= range.end;
  const parkedDraggedRow =
    draggedPrimaryPath != null &&
    draggedRowSnapshot != null &&
    draggedRowSnapshot.path === draggedPrimaryPath &&
    !draggedRowIsMounted &&
    draggedRowSnapshot.path !== parkedFocusedRow?.path
      ? draggedRowSnapshot
      : null;
  const parkedDraggedRowOffset =
    parkedDraggedRow == null
      ? null
      : getParkedFocusedRowOffset(
          parkedDraggedRow.index,
          itemHeight,
          range,
          windowHeight
        );
  const focusedVisibleRow =
    focusedIndex >= 0
      ? (visibleRows[focusedIndex] ??
        controller.getVisibleRows(focusedIndex, focusedIndex)[0] ??
        null)
      : null;
  const guideStyleText = getFileTreeGuideStyleText(
    focusedVisibleRow?.ancestorPaths.at(-1) ?? null
  );
  onServerGuideStyleText?.(guideStyleText);
  // The focused folder's guide goes in a shadow root stylesheet
  // (setShadowStyle) instead of a <style> rendered here, since a CSP without
  // 'unsafe-inline' blocks that.
  useLayoutEffect(() => {
    const shadowRoot = rootRef.current?.getRootNode();
    if (!(shadowRoot instanceof ShadowRoot)) {
      return;
    }
    if (guideStyleText === '') {
      removeShadowStyle(shadowRoot, FILE_TREE_GUIDE_STYLE_ATTRIBUTE);
    } else {
      setShadowStyle(
        shadowRoot,
        FILE_TREE_GUIDE_STYLE_ATTRIBUTE,
        guideStyleText
      );
    }
  }, [guideStyleText]);
  useLayoutEffect(() => {
    const shadowRoot = rootRef.current?.getRootNode();
    return () => {
      if (shadowRoot instanceof ShadowRoot) {
        removeShadowStyle(shadowRoot, FILE_TREE_GUIDE_STYLE_ATTRIBUTE);
      }
    };
  }, []);
  const activeDescendantId =
    isSearchOpen && focusedPath != null
      ? getFileTreeFocusedRowDomId(
          instanceId,
          focusedPath,
          !focusedRowIsMounted
        )
      : undefined;
  const visualFocusPath =
    contextMenuState?.path ?? (isSearchOpen ? focusedPath : activeItemPath);
  const visualContextHoverPath = contextMenuState?.path ?? contextHoverPath;
  const triggerButton = getTriggerAnchorButton(triggerPath);
  const triggerButtonVisible =
    hasMenuButton &&
    !isPointerContextMenuOpen &&
    !isRenaming &&
    triggerButton != null &&
    contextMenuAnchorTop != null &&
    triggerPath != null;
  const contextMenuAnchorVisible =
    contextMenuEnabled && (triggerButtonVisible || contextMenuState != null);
  const pointerAnchorRect = contextMenuState?.anchorRect;
  const rowAnchorTop =
    pointerAnchorRect == null &&
    triggerButton != null &&
    contextMenuAnchorTop != null &&
    (contextMenuState != null || triggerButtonVisible)
      ? contextMenuAnchorTop
      : null;
  const contextMenuAnchorStyle =
    pointerAnchorRect != null
      ? {
          left: `${pointerAnchorRect.left}px`,
          position: 'fixed',
          right: 'auto',
          top: `${pointerAnchorRect.top}px`,
        }
      : rowAnchorTop != null
        ? {
            top: `${rowAnchorTop}px`,
          }
        : undefined;
  const contextMenuTriggerStyle = isPointerContextMenuOpen
    ? {
        opacity: '0',
      }
    : undefined;

  // pointerup and keyup can scroll the tree before the browser delivers click.
  // Keep each press on its original button until its click or cancellation.
  const getRowPresses = (
    target: EventTarget | null
  ): RowPresses | undefined => {
    const button = getEventRowButton(target);
    if (button == null) {
      return undefined;
    }
    let presses = pendingRowClicks.get(button);
    if (presses == null) {
      presses = new Map();
      pendingRowClicks.set(button, presses);
    }
    return presses;
  };

  const trackRowActivationKey = (event: KeyboardEvent): void => {
    if (isSpaceSelectionKey(event)) {
      const presses = getRowPresses(event.target);
      const keyDown = presses?.get('Space');
      if (event.type === 'keydown') {
        // Changing modifiers during key repeat can cancel a later keydown
        // while an earlier one can still produce a click.
        if (keyDown == null || keyDown.defaultPrevented) {
          presses?.set('Space', event);
        }
      } else if (
        presses?.delete('Space') === true &&
        keyDown?.defaultPrevented === false
      ) {
        // Enter can click while Space is held. Space only clicks after keyup.
        presses.set('keyboard-click', null);
      }
      if (event.type === 'keyup') {
        for (const button of rowButtonRefs.current.values()) {
          pendingRowClicks.get(button)?.delete('Space');
        }
      }
    } else if (event.key === 'Enter' && event.type === 'keydown') {
      getRowPresses(event.target)?.set('keyboard-click', null);
    }
  };

  const handleRowClick = useCallback(
    (
      event: MouseEvent,
      row: FileTreeVisibleRow,
      targetPath: string,
      mode: FileTreeRenderedRowMode
    ): void => {
      const plan = computeFileTreeRowClickPlan({
        event: {
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        },
        isDirectory: row.kind === 'directory',
        isSearchOpen,
        mode,
      });

      const shouldToggleDirectory =
        plan.toggleDirectory && row.kind === 'directory';
      const mountedDirectoryPath = shouldToggleDirectory
        ? controller.resolveMountedDirectoryPathFromInput(targetPath)
        : null;
      if (shouldToggleDirectory && mountedDirectoryPath == null) {
        return;
      }
      const actionTargetPath = mountedDirectoryPath ?? targetPath;

      switch (plan.selection.kind) {
        case 'range':
          controller.selectPathRange(actionTargetPath, plan.selection.additive);
          break;
        case 'toggle':
          controller.togglePathSelectionFromInput(actionTargetPath);
          break;
        case 'single':
          controller.selectOnlyMountedPathFromInput(actionTargetPath);
          break;
      }

      const clickedElement =
        event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
      if (clickedElement != null && event.isTrusted) {
        const presses = pendingRowClicks.get(clickedElement);
        if (event.detail === 0) {
          presses?.delete('keyboard-click');
        } else if (
          'pointerId' in event &&
          typeof event.pointerId === 'number'
        ) {
          presses?.delete(event.pointerId);
        }
      }
      const clickedRowIsVisible =
        row.index >= layoutSnapshot.visible.startIndex &&
        row.index <= layoutSnapshot.visible.endIndex;
      const shouldExposeFocusedTrigger =
        mode === 'flow' &&
        clickedRowIsVisible &&
        clickedElement != null &&
        clickedElement.dataset.itemParked !== 'true';

      controller.focusMountedPathFromInput(actionTargetPath);
      if (shouldExposeFocusedTrigger) {
        domFocusOwnerRef.current = true;
        setActiveItemPath((previousPath) =>
          previousPath === actionTargetPath ? previousPath : actionTargetPath
        );
        setLastContextMenuInteraction('focus');
      }
      if (shouldToggleDirectory) {
        controller.toggleMountedDirectoryFromInput(actionTargetPath);
      }
      if (plan.closeSearch) {
        controller.closeSearch();
      }
      if (plan.revealCanonical) {
        revealCanonicalRowAtStickyOffset(actionTargetPath, {
          targetOffset: 'sticky-parents',
        });
      }
    },
    [
      controller,
      isSearchOpen,
      layoutSnapshot.visible.endIndex,
      layoutSnapshot.visible.startIndex,
      pendingRowClicks,
      revealCanonicalRowAtStickyOffset,
    ]
  );

  const openMenuFromTrigger = (): void => {
    if (isScrollingRef.current) {
      return;
    }

    if (!contextMenuButtonTriggerEnabled) {
      return;
    }

    if (triggerPath == null || triggerButton == null) {
      return;
    }

    const triggerItem = controller.getItem(triggerPath);
    if (triggerItem == null) {
      return;
    }

    // Match the other menu triggers without reading the decorated aria-label.
    // A sticky folder can be mounted outside the virtualized window.
    const triggerItemPath = triggerItem.getPath();
    const row =
      stickyRows.find(
        (entry) => getFileTreeRowPath(entry.row) === triggerItemPath
      )?.row ??
      controller
        .getVisibleRows(range.start, range.end)
        .find((item) => getFileTreeRowPath(item) === triggerItemPath);
    if (row == null) return;

    updateTriggerPosition(triggerButton);
    shouldRestoreContextMenuFocusRef.current = true;
    setContextMenuState({
      anchorRect: null,
      item: createContextMenuItem(row, triggerItemPath),
      path: triggerItemPath,
      source: 'button',
      token: nextContextMenuToken(triggerItemPath, 'button'),
    });
  };

  // Everything renderStyledRow needs that does not vary per row. Splitting
  // sticky vs flow here means the two paths share an identical contract except
  // for where each ref is registered, which is the invariant sticky reuse
  // depends on.
  const flowRowFrame: FileTreeRenderRowFrame = {
    preserveScrollOnPointerFocus: initialTop != null,
    nameTruncationPriority,
    canReuseRows,
    getRowAttributes: viewProps.getRowAttributes,
    slots: slotsRef.current,
    isPressed:
      dragSession == null
        ? (element) => {
            return (
              (pendingRowClicks.get(element)?.size ?? 0) > 0 ||
              touchedButtonsRef.current.has(element)
            );
          }
        : undefined,
    contextHoverPath: visualContextHoverPath,
    contextMenuButtonTriggerEnabled,
    contextMenuButtonVisibility,
    contextMenuEnabled,
    contextMenuRightClickEnabled,
    contextMenuTriggerMode,
    controller,
    directoriesWithGitChanges,
    dragAndDropEnabled,
    draggedPathSet,
    dragTarget,
    gitLaneActive,
    gitStatusByPath,
    handleRowDragEnd,
    handleRowDragStart,
    handleRowTouchStart,
    ignoredGitDirectories,
    ignoredInheritanceCache,
    instanceId,
    itemHeight,
    labels,
    onKeyDown: handleTreeKeyDown,
    onRowClick: handleRowClick,
    openContextMenuForRow,
    registerButton: registerRowButton,
    registerRenameInput,
    renameView,
    renderDecorationForRow,
    resolveIcon,
    shouldSuppressContextMenu,
    visualFocusPath,
  };
  const stickyRowFrame: FileTreeRenderRowFrame = {
    ...flowRowFrame,
    registerButton: registerStickyRowButton,
  };

  return (
    <div
      ref={rootRef}
      id={treeDomId}
      data-file-tree-context-menu-button-visibility={
        hasMenuButton ? contextMenuButtonVisibility : undefined
      }
      data-file-tree-context-menu-trigger-mode={
        contextMenuEnabled ? contextMenuTriggerMode : undefined
      }
      data-file-tree-has-context-menu-action-lane={
        hasMenuButton ? 'true' : undefined
      }
      data-file-tree-has-git-lane={gitLaneActive ? 'true' : undefined}
      data-flattened-truncation={flattenedSegmentsTruncation}
      data-file-tree-virtualized-root="true"
      data-file-tree-interactive-scroll={initialTop != null || undefined}
      onDragLeave={dragAndDropEnabled ? handleTreeDragLeave : undefined}
      onDragOver={dragAndDropEnabled ? handleTreeDragOver : undefined}
      onDrop={dragAndDropEnabled ? handleTreeDrop : undefined}
      onKeyDown={handleTreeKeyDown}
      onPointerLeave={contextMenuEnabled ? handleTreePointerLeave : undefined}
      onPointerMove={hasMenuButton ? handleTreePointerHover : undefined}
      onPointerOver={contextMenuEnabled ? handleTreePointerHover : undefined}
      role="tree"
      tabIndex={-1}
      style={{
        outline: 'none',
        position: 'relative',
      }}
    >
      <slot name={HEADER_SLOT_NAME} data-type="header-slot" />
      {searchEnabled ? (
        <div
          data-file-tree-search-container
          data-open={isSearchOpen ? 'true' : 'false'}
        >
          <input
            ref={searchInputRef}
            aria-activedescendant={activeDescendantId}
            aria-controls={treeDomId}
            aria-label={labels.searchAriaLabel}
            placeholder={labels.searchPlaceholder}
            data-file-tree-search-input
            data-file-tree-search-input-fake-focus={
              fakeSearchFocusActive ? 'true' : undefined
            }
            value={searchValue}
            onBlur={() => {
              // With `retain`, only protect against blurs that happen before
              // the user has engaged with the input (typically the mount-time
              // focus cascade when multiple trees initialize). Once the user
              // has focused or typed, the normal close-on-blur behavior
              // resumes.
              if (
                searchBlurBehavior === 'keep' ||
                (searchBlurBehavior === 'retain' &&
                  !searchInputUserInteractedRef.current)
              ) {
                return;
              }
              controller.closeSearch();
            }}
            onFocus={markSearchInputInteracted}
            onPointerDown={markSearchInputInteracted}
            onInput={(event) => {
              markSearchInputInteracted();
              const target = event.currentTarget;
              controller.setSearch(target.value);
            }}
          />
        </div>
      ) : null}
      <div
        ref={scrollRef}
        data-file-tree-virtualized-scroll="true"
        onPointerDownCapture={(event) => {
          if (initialTop == null || event.button !== 0) return;
          const button = getEventRowButton(event.target);
          if (button != null) {
            const path = button.dataset.itemPath;
            pressedRowRef.current =
              button.dataset.fileTreeStickyRow === 'true'
                ? stickyRows.find(({ row }) => getFileTreeRowPath(row) === path)
                    ?.row
                : windowRows.find((row) => getFileTreeRowPath(row) === path);
          }
          stickyPressRef.current =
            button?.dataset.fileTreeStickyRow === 'true'
              ? button.dataset.itemPath
              : undefined;
          // At the top a speculative overlay can time out without any
          // scroll event. Retain its pressed button until native click.
          if (
            stickyPressRef.current != null &&
            event.currentTarget.scrollTop === 0
          )
            updateViewportRef.current();
        }}
      >
        {stickyFolders && hasStickyUiMount && stickyRows.length > 0 ? (
          <div aria-hidden="true" data-file-tree-sticky-overlay="true">
            <div
              data-file-tree-sticky-overlay-content="true"
              style={{
                height: `${retainedRow == null ? overlayRowsHeight : stickyOverlayHeight}px`,
                // After a reversal, a pressed header can return to the
                // flow while its original button still owns the click.
                // Extend the desktop wheel boundary to cover that button
                // without painting over any intervening rows.
                ...(retainedRow == null || outside
                  ? {}
                  : {
                      boxSizing: 'content-box',
                      backgroundClip: 'content-box',
                      paddingBottom: `${Math.max(0, (retainedRow.index + 1) * itemHeight - layoutSnapshot.physical.scrollTop - stickyOverlayHeight)}px`,
                    }),
              }}
            >
              {stickyRows.map((entry, index) => {
                const key = `sticky:${getFileTreeRowPath(entry.row)}`;
                return (
                  <WindowRow
                    key={key}
                    slot={key}
                    frame={stickyRowFrame}
                    row={entry.row}
                    position={entry.top}
                    stickyZIndex={stickyRows.length - index}
                    pressedCopy={pinnedPress?.row === entry.row}
                    // A pushed child can slide under the pointer-transparent
                    // parent. Keep its covered pixels out of hit testing so
                    // the original pressed flow row receives the release.
                    occludedHeight={
                      pinnedPress != null &&
                      pinnedPress.row.index < entry.row.index
                        ? pinnedPress.top + itemHeight - entry.top
                        : undefined
                    }
                  />
                );
              })}
            </div>
          </div>
        ) : null}
        <div
          ref={listRef}
          data-file-tree-virtualized-list="true"
          onContextMenuCapture={(event) => {
            if (
              event.button === 2 &&
              (event.buttons & 1) === 0 &&
              'pointerId' in event &&
              typeof event.pointerId === 'number'
            ) {
              getRowPresses(event.target)?.delete(event.pointerId);
            }
          }}
          onPointerDownCapture={(event) => {
            // Only flow rows reach this listener. Keep this row mounted
            // until scrolling one row would move it out from under the
            // pointer. At zero also suppress the hidden sticky preview.
            const button = getEventRowButton(event.target);
            if (
              initialTop != null &&
              showStickyFolders &&
              event.button === 0 &&
              scrollRef.current != null &&
              button != null
            ) {
              flowPressRef.current = button.dataset.itemPath;
              if (button.dataset.itemType === 'folder') {
                protectedTopRef.current = scrollRef.current.scrollTop;
                pressedFlowPathRef.current = button.dataset.itemPath;
                if (protectedTopRef.current === 0) setPreserveHit(true);
              }
            }
            if (event.pointerType === 'touch') {
              // Multi-finger taps can end without a click. Once another finger
              // lands, release the rows still waiting for those clicks.
              for (const [pointerId, presses] of releasedTouches) {
                presses.delete(pointerId);
              }
              releasedTouches.clear();
            }
            getRowPresses(event.target)?.set(event.pointerId, null);
          }}
          onPointerUpCapture={(event) => {
            if (event.pointerType === 'touch') {
              const presses = getRowPresses(event.target);
              if (presses != null) {
                releasedTouches.set(event.pointerId, presses);
              }
            }
          }}
          onPointerMoveCapture={(event) => {
            // Pressing the primary button while another is held sends pointermove.
            if (
              event.button === 0 &&
              event.buttons > 1 &&
              (event.buttons & 1) !== 0
            ) {
              getRowPresses(event.target)?.set(event.pointerId, null);
            }
          }}
          onPointerCancelCapture={(event) => {
            getRowPresses(event.target)?.delete(event.pointerId);
          }}
          onKeyDownCapture={trackRowActivationKey}
          onKeyUpCapture={trackRowActivationKey}
          style={{
            height: `${Math.min(totalScrollableHeight, MAX_SPACER_HEIGHT)}px`,
          }}
        >
          <div
            data-file-tree-virtualized-sticky-offset="true"
            aria-hidden="true"
            style={{ height: `${windowOffsetTop}px` }}
          />
          <div
            data-file-tree-virtualized-sticky="true"
            style={{
              height: `${windowHeight}px`,
              top: `${windowStickyTopInset}px`,
              bottom: `${windowStickyBottomInset}px`,
            }}
          >
            {renderFlowRows(
              flowRowFrame,
              windowRows,
              stickyRowPathSet,
              rowKeyOffset,
              pinnedPress,
              layoutSnapshot.window.offsetTop -
                layoutSnapshot.physical.scrollTop
            )}
            {estimatedVisibleRowCount > 0 && gapEnd >= gapStart && (
              <div
                data-file-tree-stream-gap=""
                role="status"
                style={{
                  position: 'absolute',
                  insetInline: '12px',
                  textAlign: 'center',
                  top: `${((gapStart + gapEnd) / 2 - range.start) * itemHeight}px`,
                  lineHeight: `${itemHeight}px`,
                  opacity: 0.65,
                }}
              >
                {labels.folderLoading}
              </div>
            )}
            {parkedFocusedRow != null && parkedFocusedRowOffset != null
              ? renderStyledRow(
                  flowRowFrame,
                  parkedFocusedRow,
                  `parked:${parkedFocusedRow.path}`,
                  {
                    isParked: true,
                    style: {
                      left: '0',
                      opacity: '0',
                      pointerEvents:
                        draggedPrimaryPath === parkedFocusedRow.path
                          ? 'none'
                          : undefined,
                      position: 'absolute',
                      right: '0',
                      top: `${parkedFocusedRowOffset}px`,
                    },
                  }
                )
              : null}
            {parkedDraggedRow != null && parkedDraggedRowOffset != null
              ? renderStyledRow(
                  flowRowFrame,
                  parkedDraggedRow,
                  `parked-drag:${parkedDraggedRow.path}`,
                  {
                    isParked: true,
                    style: {
                      left: '0',
                      opacity: '0',
                      pointerEvents: 'none',
                      position: 'absolute',
                      right: '0',
                      top: `${parkedDraggedRowOffset}px`,
                    },
                  }
                )
              : null}
          </div>
        </div>
      </div>
      {contextMenuEnabled ? (
        <div
          ref={contextMenuAnchorRef}
          data-type="context-menu-anchor"
          data-visible={contextMenuAnchorVisible ? 'true' : 'false'}
          style={contextMenuAnchorStyle}
        >
          <button
            ref={contextMenuTriggerRef}
            type="button"
            data-type={CONTEXT_MENU_TRIGGER_TYPE}
            aria-label={labels.contextMenuTrigger}
            aria-haspopup="menu"
            aria-expanded={contextMenuState != null ? 'true' : 'false'}
            data-visible={triggerButtonVisible ? 'true' : 'false'}
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (contextMenuState != null) {
                closeContextMenu();
                return;
              }

              openMenuFromTrigger();
            }}
            tabIndex={-1}
            style={contextMenuTriggerStyle}
          >
            <Icon {...resolveIcon('file-tree-icon-ellipsis')} />
          </button>
          {contextMenuState != null ? (
            <slot name={CONTEXT_MENU_SLOT_NAME} />
          ) : null}
        </div>
      ) : null}

      {contextMenuState != null ? (
        <div
          data-type="context-menu-wash"
          aria-hidden="true"
          onMouseDownCapture={(event) => {
            event.preventDefault();
            closeContextMenu();
          }}
          onTouchStartCapture={(event) => {
            event.preventDefault();
            event.stopPropagation();
            closeContextMenu();
          }}
          onTouchMoveCapture={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onWheelCapture={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        />
      ) : null}
    </div>
  );
}
