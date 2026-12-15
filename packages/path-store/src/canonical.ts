import {
  appendVisibleChild,
  applyChildAggregateDelta,
  createLazyDirectoryChildIndex,
  ensureChildIdByNameId,
  ensureChildPositions,
  PATH_STORE_CHILD_INDEX_CHUNK_THRESHOLD_EXTERNAL,
  rebuildDirectoryChildAggregates,
  rebuildVisibleChildChunks,
  updateChildPositionsFrom,
} from './child-index';
import { createAddEvent, createMoveEvent, createRemoveEvent } from './events';
import {
  collectFlattenedDirectoryChainIds,
  getFlattenedChildDirectoryId,
  getFlattenedTerminalDirectoryId,
} from './flatten';
import {
  addNodeFlag,
  createNodeDepthAndFlags,
  getNodeDepth,
  getNodeKind,
  hasNodeFlag,
  isDirectoryNode,
  setNodeDepth,
} from './internal-types';
import type {
  DirectoryChildIndex,
  NodeId,
  PathStoreNode,
} from './internal-types';
import { PATH_STORE_NODE_FLAG_EXPLICIT } from './internal-types';
import { PATH_STORE_NODE_FLAG_REMOVED } from './internal-types';
import { PATH_STORE_NODE_FLAG_ROOT } from './internal-types';
import { PATH_STORE_NODE_KIND_DIRECTORY } from './internal-types';
import { withBenchmarkPhase } from './internal/benchmarkInstrumentation';
import { parseInputPath, parseLookupPath } from './path';
import type {
  PathStoreAddEvent,
  PathStoreCollisionStrategy,
  PathStoreCompareEntry,
  PathStoreMoveEvent,
  PathStoreMoveOptions,
  PathStoreRemoveEvent,
  PathStoreRemoveOptions,
} from './public-types';
import { getSegmentValue, internSegment } from './segments';
import { compareSegmentSortKeys, getSegmentSortKey } from './sort';
import { clearDirectoryLoadInfo, isDirectoryExpanded } from './state';
import type { MoveTarget, PathStoreState } from './state';

export function listPaths(state: PathStoreState, path?: string): string[] {
  const nodeId = path == null ? state.snapshot.rootId : findNodeId(state, path);
  if (nodeId == null) {
    return [];
  }

  return collectCanonicalEntries(state, nodeId);
}

// Each value is the length of the still-sorted prefix in that directory.
export type PendingChildOrder = Map<DirectoryChildIndex, number>;

export function addPath(
  state: PathStoreState,
  path: string,
  pending?: PendingChildOrder
): PathStoreAddEvent {
  const preparedPath = parseInputPath(path);
  const parentSegments = preparedPath.isDirectory
    ? preparedPath.segments
    : preparedPath.segments.slice(0, -1);
  const previousProjectionSignature = getCollapsedProjectionSignature(
    state,
    findDeepestExistingDirectoryId(state, parentSegments)
  );
  const { createdNodeIds, directoryId } = ensureDirectoryChain(
    state,
    parentSegments,
    pending
  );

  const affectedNodeIds = new Set<NodeId>(createdNodeIds);
  let addedNodeId = directoryId;

  if (preparedPath.isDirectory) {
    const directoryNode = requireNode(state, directoryId);
    if (hasNodeFlag(directoryNode, PATH_STORE_NODE_FLAG_EXPLICIT)) {
      throw new Error(`Path already exists: "${path}"`);
    }

    addNodeFlag(directoryNode, PATH_STORE_NODE_FLAG_EXPLICIT);
    state.pathCacheByNodeId.set(directoryId, {
      path,
      version: state.pathCacheVersion,
    });
    affectedNodeIds.add(directoryId);
  } else {
    addedNodeId = createFileNode(
      state,
      directoryId,
      preparedPath.basename,
      pending
    );
    affectedNodeIds.add(addedNodeId);
  }

  recomputeCountsUpwardFrom(state, directoryId);
  const nextProjectionSignature = getCollapsedProjectionSignature(
    state,
    directoryId
  );
  return createAddEvent({
    affectedAncestorIds: collectAncestorIds(state, addedNodeId),
    affectedNodeIds: [...affectedNodeIds],
    path,
    projectionChanged: didProjectionChange(
      previousProjectionSignature,
      nextProjectionSignature
    ),
  });
}

export function removePath(
  state: PathStoreState,
  path: string,
  options: PathStoreRemoveOptions
): PathStoreRemoveEvent {
  const nodeId = findNodeId(state, path);
  if (nodeId == null) {
    throw new Error(`Path does not exist: "${path}"`);
  }

  const node = requireNode(state, nodeId);
  if (hasNodeFlag(node, PATH_STORE_NODE_FLAG_ROOT)) {
    throw new Error('The root node cannot be removed');
  }

  if (
    isDirectoryNode(node) &&
    getDirectoryIndex(state, nodeId).childIds.length > 0 &&
    options.recursive !== true
  ) {
    throw new Error(
      `Cannot remove a non-empty directory without recursive: "${path}"`
    );
  }

  const parentId = node.parentId;
  const previousProjectionSignature = getCollapsedProjectionSignature(
    state,
    parentId
  );
  const removedNodeIds = removeSubtree(state, nodeId);
  removeChildReference(state, parentId, nodeId, node.nameId);
  promoteEmptyAncestorsToExplicit(state, parentId);
  recomputeCountsUpwardFrom(state, parentId);
  const nextProjectionSignature = getCollapsedProjectionSignature(
    state,
    parentId
  );

  return createRemoveEvent({
    affectedAncestorIds: collectAncestorIds(state, parentId),
    affectedNodeIds: removedNodeIds,
    path,
    projectionChanged: didProjectionChange(
      previousProjectionSignature,
      nextProjectionSignature
    ),
    recursive: options.recursive === true,
  });
}

export function movePath(
  state: PathStoreState,
  fromPath: string,
  toPath: string,
  options: PathStoreMoveOptions
): PathStoreMoveEvent | null {
  const sourceNodeId = findNodeId(state, fromPath);
  if (sourceNodeId == null) {
    throw new Error(`Source path does not exist: "${fromPath}"`);
  }

  const sourceNode = requireNode(state, sourceNodeId);
  if (hasNodeFlag(sourceNode, PATH_STORE_NODE_FLAG_ROOT)) {
    throw new Error('The root node cannot be moved');
  }

  const collision = options.collision ?? 'error';
  const moveTarget = resolveMoveTarget(state, sourceNodeId, toPath);
  const previousSourceProjectionSignature = getCollapsedProjectionSignature(
    state,
    sourceNode.parentId
  );
  const previousTargetProjectionSignature = getCollapsedProjectionSignature(
    state,
    moveTarget.parentId
  );
  const sourceName = getSegmentValue(
    state.snapshot.segmentTable,
    sourceNode.nameId
  );
  const targetNameId = internSegment(
    state.snapshot.segmentTable,
    moveTarget.basename
  );

  if (
    moveTarget.parentId === sourceNode.parentId &&
    sourceName === moveTarget.basename
  ) {
    return null;
  }

  if (
    isDirectoryNode(sourceNode) &&
    isAncestor(state, sourceNodeId, moveTarget.parentId)
  ) {
    throw new Error('Cannot move a directory into one of its descendants');
  }

  const siblingCollisionId = ensureChildIdByNameId(
    state.snapshot.nodes,
    getDirectoryIndex(state, moveTarget.parentId)
  ).get(targetNameId);
  const collisionNodeId =
    moveTarget.existingNodeId ?? siblingCollisionId ?? null;
  if (collisionNodeId != null && collisionNodeId !== sourceNodeId) {
    const resolvedCollision = handleMoveCollision(
      state,
      collisionNodeId,
      collision,
      getNodeKind(sourceNode)
    );
    if (resolvedCollision === 'skip') {
      return null;
    }
  }

  const previousParentId = sourceNode.parentId;

  removeChildReference(
    state,
    previousParentId,
    sourceNodeId,
    sourceNode.nameId
  );

  sourceNode.parentId = moveTarget.parentId;
  sourceNode.nameId = targetNameId;
  state.pathCacheByNodeId.delete(sourceNodeId);
  recomputeDepths(state, sourceNodeId);
  insertChildReference(state, moveTarget.parentId, sourceNodeId);
  promoteEmptyAncestorsToExplicit(state, previousParentId);
  state.pathCacheVersion++;
  recomputeCountsUpwardFrom(state, previousParentId);
  if (moveTarget.parentId !== previousParentId) {
    recomputeCountsUpwardFrom(state, moveTarget.parentId);
  }
  const nextSourceProjectionSignature = getCollapsedProjectionSignature(
    state,
    previousParentId
  );
  const nextTargetProjectionSignature = getCollapsedProjectionSignature(
    state,
    moveTarget.parentId
  );

  return createMoveEvent({
    affectedAncestorIds: [
      ...new Set([
        ...collectAncestorIds(state, previousParentId),
        ...collectAncestorIds(state, moveTarget.parentId),
      ]),
    ],
    affectedNodeIds: [sourceNodeId],
    from: fromPath,
    projectionChanged: didAnyProjectionChange(
      [previousSourceProjectionSignature, previousTargetProjectionSignature],
      [nextSourceProjectionSignature, nextTargetProjectionSignature]
    ),
    to: materializeNodePath(state, sourceNodeId),
  });
}

function getCachedNodePath(
  state: PathStoreState,
  nodeId: NodeId
): string | null {
  const cachedEntry = state.pathCacheByNodeId.get(nodeId);
  return cachedEntry != null && cachedEntry.version === state.pathCacheVersion
    ? cachedEntry.path
    : null;
}

function setCachedNodePath(
  state: PathStoreState,
  nodeId: NodeId,
  path: string
): string {
  state.pathCacheByNodeId.set(nodeId, {
    path,
    version: state.pathCacheVersion,
  });
  return path;
}

// Materializes canonical paths only for nodes the caller actually touches, so
// folder moves stay local instead of rewriting descendant strings eagerly.
export function materializeNodePath(
  state: PathStoreState,
  nodeId: NodeId
): string {
  const node = requireNode(state, nodeId);
  const cachedPath = getCachedNodePath(state, nodeId);
  if (cachedPath != null) {
    return cachedPath;
  }

  if (hasNodeFlag(node, PATH_STORE_NODE_FLAG_ROOT)) {
    return setCachedNodePath(state, nodeId, '');
  }

  const parentPath = materializeNodePath(state, node.parentId);
  const nodeName = getSegmentValue(state.snapshot.segmentTable, node.nameId);
  const path = parentPath.length === 0 ? nodeName : `${parentPath}${nodeName}`;
  return setCachedNodePath(
    state,
    nodeId,
    isDirectoryNode(node) ? `${path}/` : path
  );
}

export function recomputeCountsUpwardFrom(
  state: PathStoreState,
  startNodeId: NodeId
): void {
  const instrumentation = state.instrumentation;
  if (instrumentation == null) {
    recomputeCountsUpwardFromNow(state, startNodeId);
    return;
  }

  withBenchmarkPhase(instrumentation, 'store.recomputeCountsUpwardFrom', () =>
    recomputeCountsUpwardFromNow(state, startNodeId)
  );
}

// Iterative post-order traversal that recomputes subtree and visible counts
// bottom-up. Uses an explicit stack to avoid recursive function-call overhead
// while preserving tree-order traversal for cache locality.
export function recomputeCountsRecursive(
  state: PathStoreState,
  nodeId: NodeId
): void {
  // Stack frames: [nodeId, childOffset].  When childOffset equals the child
  // count, all children have been processed and we recompute this node.
  const stack: Array<[NodeId, number]> = [[nodeId, 0]];
  const { nodes, directories } = state.snapshot;

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    const nid = frame[0];
    const node = nodes[nid];

    if (node == null || !isDirectoryNode(node)) {
      // File or unknown — recompute immediately and pop.
      recomputeNodeCounts(state, nid, node, true);
      stack.pop();
      continue;
    }

    const dirIndex = directories.get(nid);
    if (dirIndex == null || frame[1] >= dirIndex.childIds.length) {
      // All children processed — recompute this directory and pop.
      recomputeNodeCounts(state, nid, node, true);
      stack.pop();
      continue;
    }

    // Push next child for processing.
    const childId = dirIndex.childIds[frame[1]++];
    stack.push([childId, 0]);
  }
}

export function collectAncestorIds(
  state: PathStoreState,
  nodeId: NodeId
): NodeId[] {
  const ancestorIds: NodeId[] = [];
  let currentNodeId: NodeId | null = nodeId;

  while (currentNodeId != null) {
    const currentNode = requireNode(state, currentNodeId);
    ancestorIds.push(currentNodeId);
    if (currentNodeId === state.snapshot.rootId) {
      break;
    }

    currentNodeId = currentNode.parentId;
  }

  return ancestorIds;
}

export function findNodeId(state: PathStoreState, path: string): NodeId | null {
  if (path.length === 0) {
    return state.snapshot.rootId;
  }

  const lookupPath = parseLookupPath(path);
  return findNodeIdBySegments(
    state,
    lookupPath.segments,
    lookupPath.requiresDirectory
  );
}

export function findNodeIdBySegments(
  state: PathStoreState,
  segments: readonly string[],
  requireDirectory: boolean
): NodeId | null {
  let currentNodeId = state.snapshot.rootId;

  for (const segment of segments) {
    const segmentId = state.snapshot.segmentTable.idByValue.get(segment);
    if (segmentId === undefined) {
      return null;
    }

    // A known segment can occur elsewhere, even if this parent is a file.
    const currentIndex = state.snapshot.directories.get(currentNodeId);
    if (currentIndex == null) return null;
    const nextNodeId = ensureChildIdByNameId(
      state.snapshot.nodes,
      currentIndex
    ).get(segmentId);
    if (nextNodeId === undefined) {
      return null;
    }

    currentNodeId = nextNodeId;
  }

  const currentNode = requireNode(state, currentNodeId);
  if (requireDirectory && !isDirectoryNode(currentNode)) {
    return null;
  }

  return currentNodeId;
}

export function getDirectoryIndex(
  state: PathStoreState,
  directoryId: NodeId
): DirectoryChildIndex {
  const directoryIndex = state.snapshot.directories.get(directoryId);
  if (directoryIndex === undefined) {
    throw new Error(
      `Unknown directory child index for node ${String(directoryId)}`
    );
  }

  return directoryIndex;
}

export function requireNode(
  state: PathStoreState,
  nodeId: NodeId
): PathStoreNode {
  const node = state.snapshot.nodes[nodeId];
  if (node === undefined || hasNodeFlag(node, PATH_STORE_NODE_FLAG_REMOVED)) {
    throw new Error(`Unknown node ID: ${String(nodeId)}`);
  }

  return node;
}

// Canonical list output only includes files and explicit empty directories so
// the result can round-trip back into an equivalent store.
function collectCanonicalEntries(
  state: PathStoreState,
  nodeId: NodeId
): string[] {
  const rootNode = state.snapshot.nodes[nodeId];
  if (
    rootNode === undefined ||
    hasNodeFlag(rootNode, PATH_STORE_NODE_FLAG_REMOVED)
  ) {
    return [];
  }

  if (!isDirectoryNode(rootNode)) {
    return [materializeNodePath(state, nodeId)];
  }

  if (getDirectoryIndex(state, nodeId).childIds.length === 0) {
    return hasNodeFlag(rootNode, PATH_STORE_NODE_FLAG_EXPLICIT) &&
      !hasNodeFlag(rootNode, PATH_STORE_NODE_FLAG_ROOT)
      ? [materializeNodePath(state, nodeId)]
      : [];
  }

  const entries: string[] = [];

  const stack: Array<{ childIndex: number; nodeId: NodeId }> = [
    { childIndex: 0, nodeId },
  ];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame == null) {
      break;
    }

    const currentNode = state.snapshot.nodes[frame.nodeId];
    if (
      currentNode === undefined ||
      hasNodeFlag(currentNode, PATH_STORE_NODE_FLAG_REMOVED)
    ) {
      stack.pop();
      continue;
    }

    if (!isDirectoryNode(currentNode)) {
      entries.push(materializeNodePath(state, frame.nodeId));
      stack.pop();
      continue;
    }

    const currentIndex = getDirectoryIndex(state, frame.nodeId);
    if (currentIndex.childIds.length === 0) {
      if (
        hasNodeFlag(currentNode, PATH_STORE_NODE_FLAG_EXPLICIT) &&
        !hasNodeFlag(currentNode, PATH_STORE_NODE_FLAG_ROOT)
      ) {
        entries.push(materializeNodePath(state, frame.nodeId));
      }

      stack.pop();
      continue;
    }

    const nextChildId = currentIndex.childIds[frame.childIndex];
    if (nextChildId == null) {
      stack.pop();
      continue;
    }

    frame.childIndex++;
    stack.push({ childIndex: 0, nodeId: nextChildId });
  }

  return entries;
}

function ensureDirectoryChain(
  state: PathStoreState,
  directorySegments: readonly string[],
  pending?: PendingChildOrder
): { createdNodeIds: NodeId[]; directoryId: NodeId } {
  const createdNodeIds: NodeId[] = [];
  let currentDirectoryId = state.snapshot.rootId;

  for (const segment of directorySegments) {
    const segmentId = internSegment(state.snapshot.segmentTable, segment);
    const currentIndex = getDirectoryIndex(state, currentDirectoryId);
    const existingChildId = ensureChildIdByNameId(
      state.snapshot.nodes,
      currentIndex
    ).get(segmentId);

    if (existingChildId !== undefined) {
      const existingChild = requireNode(state, existingChildId);
      if (!isDirectoryNode(existingChild)) {
        throw new Error(
          `Cannot create a directory that collides with an existing file: "${segment}"`
        );
      }

      currentDirectoryId = existingChildId;
      continue;
    }

    currentDirectoryId = createDirectoryNode(
      state,
      currentDirectoryId,
      segmentId,
      pending
    );
    createdNodeIds.push(currentDirectoryId);
  }

  return { createdNodeIds, directoryId: currentDirectoryId };
}

function createDirectoryNode(
  state: PathStoreState,
  parentId: NodeId,
  nameId: number,
  pending?: PendingChildOrder
): NodeId {
  const parentNode = requireNode(state, parentId);
  const nodeId = state.snapshot.nodes.length;
  state.snapshot.nodes.push({
    depthAndFlags: createNodeDepthAndFlags(
      getNodeDepth(parentNode) + 1,
      0,
      PATH_STORE_NODE_KIND_DIRECTORY
    ),
    nameId,
    parentId,
    subtreeNodeCount: 1,
    visibleSubtreeCount: 1,
  });
  state.snapshot.directories.set(nodeId, createLazyDirectoryChildIndex());
  insertChildReference(state, parentId, nodeId, pending);
  if (state.collapseNewDirectoriesByDefault) {
    state.collapsedDirectoryIds.add(nodeId);
    state.hasCollapsedDirectoryOverrides = true;
  }
  state.activeNodeCount++;
  return nodeId;
}

function createFileNode(
  state: PathStoreState,
  parentId: NodeId,
  basename: string,
  pending?: PendingChildOrder
): NodeId {
  const nameId = internSegment(state.snapshot.segmentTable, basename);
  const parentIndex = getDirectoryIndex(state, parentId);
  if (ensureChildIdByNameId(state.snapshot.nodes, parentIndex).has(nameId)) {
    throw new Error(
      `Path already exists: "${buildPathPreview(state, parentId, basename)}"`
    );
  }

  const parentNode = requireNode(state, parentId);
  const nodeId = state.snapshot.nodes.length;
  state.snapshot.nodes.push({
    depthAndFlags: createNodeDepthAndFlags(getNodeDepth(parentNode) + 1, 0),
    nameId,
    parentId,
    subtreeNodeCount: 1,
    visibleSubtreeCount: 1,
  });

  insertChildReference(state, parentId, nodeId, pending);
  state.activeNodeCount++;
  return nodeId;
}

function findChildInsertIndex(
  state: PathStoreState,
  parentIndex: DirectoryChildIndex,
  childId: NodeId,
  high = parentIndex.childIds.length
): number {
  let low = 0;
  const last = parentIndex.childIds[high - 1];
  if (
    last != null &&
    state.snapshot.options.sort === 'default' &&
    compareSiblingNodes(state, childId, last) >= 0
  ) {
    return high;
  }

  while (low < high) {
    const middle = (low + high) >>> 1;
    const existingChildId = parentIndex.childIds[middle];
    if (existingChildId == null) {
      high = middle;
      continue;
    }

    if (compareSiblingNodes(state, childId, existingChildId) < 0) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }

  return low;
}

function insertChildReference(
  state: PathStoreState,
  parentId: NodeId,
  childId: NodeId,
  pending?: PendingChildOrder
): void {
  const parentIndex = getDirectoryIndex(state, parentId);
  const childNode = requireNode(state, childId);
  ensureChildIdByNameId(state.snapshot.nodes, parentIndex).set(
    childNode.nameId,
    childId
  );
  parentIndex.totalChildSubtreeNodeCount += childNode.subtreeNodeCount;
  parentIndex.totalChildVisibleSubtreeCount += childNode.visibleSubtreeCount;

  const { childIds } = parentIndex;
  if (pending?.has(parentIndex) === true) {
    childIds.push(childId);
    return;
  }

  const insertIndex = findChildInsertIndex(state, parentIndex, childId);
  if (insertIndex === childIds.length) {
    appendVisibleChild(
      state.snapshot.nodes,
      parentIndex,
      childId,
      childNode.visibleSubtreeCount
    );
    return;
  }
  if (
    pending != null &&
    childIds.length >= PATH_STORE_CHILD_INDEX_CHUNK_THRESHOLD_EXTERNAL
  ) {
    pending.set(parentIndex, childIds.length);
    parentIndex.childVisibleChunkSums = null;
    childIds.push(childId);
    return;
  }

  childIds.splice(insertIndex, 0, childId);
  updateChildPositionsFrom(parentIndex, insertIndex);
  rebuildVisibleChildChunks(state.snapshot.nodes, parentIndex);
}

// Sort only the new suffix, then merge backwards so each displaced sibling
// moves once. Binary searches avoid materializing sort keys for an entire
// presorted directory when only a few new children belong near its start.
export function flushChildOrder(
  state: PathStoreState,
  pending: PendingChildOrder
): void {
  for (const [index, sortedCount] of pending) {
    const { childIds } = index;
    const added = childIds.slice(sortedCount);
    added.sort((left, right) => compareSiblingNodes(state, left, right));
    let end = sortedCount;
    for (let i = added.length - 1; i >= 0; i--) {
      const childId = added[i];
      const position = findChildInsertIndex(state, index, childId, end);
      if (position < end) {
        childIds.copyWithin(position + i + 1, position, end);
      }
      childIds[position + i] = childId;
      end = position;
    }
    updateChildPositionsFrom(index, end);
    rebuildVisibleChildChunks(state.snapshot.nodes, index);
  }
  pending.clear();
}

function removeChildReference(
  state: PathStoreState,
  parentId: NodeId,
  childId: NodeId,
  childNameId: number
): void {
  const parentIndex = getDirectoryIndex(state, parentId);
  const positions = ensureChildPositions(parentIndex);
  const childIndex = positions.get(childId) ?? -1;
  ensureChildIdByNameId(state.snapshot.nodes, parentIndex).delete(childNameId);
  positions.delete(childId);
  const childNode = state.snapshot.nodes[childId];
  if (childNode != null) {
    applyChildAggregateDelta(
      parentIndex,
      childId,
      -childNode.subtreeNodeCount,
      -childNode.visibleSubtreeCount
    );
  }

  if (childIndex >= 0) {
    parentIndex.childIds.splice(childIndex, 1);
    updateChildPositionsFrom(parentIndex, childIndex);
    rebuildVisibleChildChunks(state.snapshot.nodes, parentIndex);
  }
}

// Input preparation and streaming use their usual order. A stable sort of
// just the root IDs preserves that order for siblings of equal priority.
export function applyRootOrder(
  state: PathStoreState,
  compare: NonNullable<PathStoreState['compareRootNames']>
): void {
  state.compareRootNames = compare;
  const index = getDirectoryIndex(state, state.snapshot.rootId);
  index.childIds.sort((left, right) =>
    compareRoots(state, requireNode(state, left), requireNode(state, right))
  );
  updateChildPositionsFrom(index, 0);
}

function compareRoots(
  state: PathStoreState,
  left: PathStoreNode,
  right: PathStoreNode
): number {
  const { segmentTable } = state.snapshot;
  return state.compareRootNames!(
    getSegmentValue(segmentTable, left.nameId),
    getSegmentValue(segmentTable, right.nameId)
  );
}

function compareSiblingNodes(
  state: PathStoreState,
  leftId: NodeId,
  rightId: NodeId
): number {
  const leftNode = requireNode(state, leftId);
  const rightNode = requireNode(state, rightId);
  if (
    state.compareRootNames != null &&
    leftNode.parentId === state.snapshot.rootId
  ) {
    const priority = compareRoots(state, leftNode, rightNode);
    if (priority !== 0) return priority;
  }

  const sort = state.snapshot.options.sort;
  if (sort !== 'default') {
    return sort(
      createCompareEntry(state, leftId),
      createCompareEntry(state, rightId)
    );
  }

  const leftIsDirectory = isDirectoryNode(leftNode);
  const rightIsDirectory = isDirectoryNode(rightNode);
  if (leftIsDirectory !== rightIsDirectory) {
    return leftIsDirectory ? -1 : 1;
  }

  const leftSortKey = getSegmentSortKey(
    state.snapshot.segmentTable,
    leftNode.nameId
  );
  const rightSortKey = getSegmentSortKey(
    state.snapshot.segmentTable,
    rightNode.nameId
  );
  const comparison = compareSegmentSortKeys(leftSortKey, rightSortKey);
  if (comparison !== 0) {
    return comparison;
  }

  const leftName = getSegmentValue(
    state.snapshot.segmentTable,
    leftNode.nameId
  );
  const rightName = getSegmentValue(
    state.snapshot.segmentTable,
    rightNode.nameId
  );
  if (leftName !== rightName) {
    return leftName < rightName ? -1 : 1;
  }

  return leftId < rightId ? -1 : 1;
}

function createCompareEntry(
  state: PathStoreState,
  nodeId: NodeId
): PathStoreCompareEntry {
  const node = requireNode(state, nodeId);
  const path = materializeNodePath(state, nodeId);
  const isDirectory = isDirectoryNode(node);
  const normalizedPath = isDirectory ? path.slice(0, -1) : path;

  return {
    basename: getSegmentValue(state.snapshot.segmentTable, node.nameId),
    depth: getNodeDepth(node),
    isDirectory,
    path,
    segments: normalizedPath.length === 0 ? [] : normalizedPath.split('/'),
  };
}

function resolveMoveTarget(
  state: PathStoreState,
  sourceNodeId: NodeId,
  toPath: string
): MoveTarget {
  const sourceNode = requireNode(state, sourceNodeId);
  const existingDestinationId = findNodeId(state, toPath);
  if (existingDestinationId != null) {
    const existingDestination = requireNode(state, existingDestinationId);
    if (isDirectoryNode(existingDestination)) {
      return {
        basename: getSegmentValue(
          state.snapshot.segmentTable,
          sourceNode.nameId
        ),
        existingNodeId: null,
        parentId: existingDestinationId,
      };
    }

    const destinationSegments = parseLookupPath(toPath).segments;
    return {
      basename: destinationSegments[destinationSegments.length - 1] ?? '',
      existingNodeId: existingDestinationId,
      parentId: existingDestination.parentId,
    };
  }

  const destinationLookup = parseLookupPath(toPath);
  const basename =
    destinationLookup.segments[destinationLookup.segments.length - 1] ?? '';
  const parentSegments = destinationLookup.segments.slice(0, -1);
  const parentId =
    parentSegments.length === 0
      ? state.snapshot.rootId
      : findNodeIdBySegments(state, parentSegments, true);
  if (parentId == null) {
    throw new Error(`Destination parent does not exist: "${toPath}"`);
  }

  return {
    basename,
    existingNodeId: null,
    parentId,
  };
}

function handleMoveCollision(
  state: PathStoreState,
  collisionNodeId: NodeId,
  strategy: PathStoreCollisionStrategy,
  sourceKind: number
): 'handled' | 'skip' {
  if (strategy === 'skip') {
    return 'skip';
  }

  if (strategy === 'error') {
    throw new Error(
      `Destination already exists: "${materializeNodePath(state, collisionNodeId)}"`
    );
  }

  const collisionNode = requireNode(state, collisionNodeId);
  if (getNodeKind(collisionNode) !== sourceKind) {
    throw new Error(
      'replace collision requires the same source and destination kinds'
    );
  }

  if (
    isDirectoryNode(collisionNode) &&
    getDirectoryIndex(state, collisionNodeId).childIds.length > 0
  ) {
    throw new Error('replace collision does not support non-empty directories');
  }

  const collisionParentId = collisionNode.parentId;
  const collisionNameId = collisionNode.nameId;
  removeSubtree(state, collisionNodeId);
  removeChildReference(
    state,
    collisionParentId,
    collisionNodeId,
    collisionNameId
  );
  promoteEmptyAncestorsToExplicit(state, collisionParentId);
  recomputeCountsUpwardFrom(state, collisionParentId);
  return 'handled';
}

function removeSubtree(state: PathStoreState, nodeId: NodeId): NodeId[] {
  const removedNodeIds: NodeId[] = [];
  const stack: Array<{ nodeId: NodeId; visitedChildren: boolean }> = [
    { nodeId, visitedChildren: false },
  ];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame == null) {
      break;
    }

    const node = requireNode(state, frame.nodeId);
    if (frame.visitedChildren || !isDirectoryNode(node)) {
      if (isDirectoryNode(node)) {
        state.snapshot.directories.delete(frame.nodeId);
      }

      addNodeFlag(node, PATH_STORE_NODE_FLAG_REMOVED);
      state.pathCacheByNodeId.delete(frame.nodeId);
      if (state.collapsedDirectoryIds.delete(frame.nodeId)) {
        state.hasCollapsedDirectoryOverrides =
          state.collapsedDirectoryIds.size > 0;
      }
      state.expandedDirectoryIds.delete(frame.nodeId);
      clearDirectoryLoadInfo(state, frame.nodeId);
      state.activeNodeCount--;
      removedNodeIds.push(frame.nodeId);
      continue;
    }

    stack.push({ nodeId: frame.nodeId, visitedChildren: true });

    const directoryIndex = getDirectoryIndex(state, frame.nodeId);
    for (
      let childIndex = directoryIndex.childIds.length - 1;
      childIndex >= 0;
      childIndex--
    ) {
      const childId = directoryIndex.childIds[childIndex];
      if (childId != null) {
        stack.push({ nodeId: childId, visitedChildren: false });
      }
    }
  }

  return removedNodeIds;
}

function promoteEmptyAncestorsToExplicit(
  state: PathStoreState,
  startDirectoryId: NodeId
): void {
  let currentDirectoryId: NodeId | null = startDirectoryId;

  while (currentDirectoryId != null) {
    const currentNode = requireNode(state, currentDirectoryId);
    if (
      !isDirectoryNode(currentNode) ||
      hasNodeFlag(currentNode, PATH_STORE_NODE_FLAG_ROOT)
    ) {
      return;
    }

    if (getDirectoryIndex(state, currentDirectoryId).childIds.length > 0) {
      return;
    }

    addNodeFlag(currentNode, PATH_STORE_NODE_FLAG_EXPLICIT);
    currentDirectoryId =
      currentNode.parentId === currentDirectoryId ? null : currentNode.parentId;
  }
}

function findDeepestExistingDirectoryId(
  state: PathStoreState,
  segments: readonly string[]
): NodeId {
  let currentDirectoryId = state.snapshot.rootId;

  for (const segment of segments) {
    const segmentId = state.snapshot.segmentTable.idByValue.get(segment);
    if (segmentId == null) {
      break;
    }

    const nextNodeId = ensureChildIdByNameId(
      state.snapshot.nodes,
      getDirectoryIndex(state, currentDirectoryId)
    ).get(segmentId);
    if (nextNodeId == null) {
      break;
    }

    const nextNode = requireNode(state, nextNodeId);
    if (!isDirectoryNode(nextNode)) {
      break;
    }

    currentDirectoryId = nextNodeId;
  }

  return currentDirectoryId;
}

function getCollapsedProjectionSignature(
  state: PathStoreState,
  startDirectoryId: NodeId
): string | null {
  const collapsedAncestorId = findNearestCollapsedAncestor(
    state,
    startDirectoryId
  );
  if (collapsedAncestorId == null) {
    return null;
  }

  const terminalDirectoryId = getFlattenedTerminalDirectoryId(
    state,
    collapsedAncestorId
  );
  const terminalNode = requireNode(state, terminalDirectoryId);
  const flattenedSegmentPaths =
    collapsedAncestorId === terminalDirectoryId
      ? null
      : collectFlattenedDirectoryChainIds(state, collapsedAncestorId).map(
          (nodeId) => materializeNodePath(state, nodeId)
        );

  return JSON.stringify({
    flattenedSegmentPaths,
    hasChildren:
      getDirectoryIndex(state, terminalDirectoryId).childIds.length > 0,
    path: materializeNodePath(state, terminalDirectoryId),
    terminalKind: getNodeKind(terminalNode),
  });
}

function didProjectionChange(
  previousProjectionSignature: string | null,
  nextProjectionSignature: string | null
): boolean {
  return didAnyProjectionChange(
    [previousProjectionSignature],
    [nextProjectionSignature]
  );
}

function didAnyProjectionChange(
  previousProjectionSignatures: readonly (string | null)[],
  nextProjectionSignatures: readonly (string | null)[]
): boolean {
  for (let index = 0; index < previousProjectionSignatures.length; index += 1) {
    const previousProjectionSignature = previousProjectionSignatures[index];
    const nextProjectionSignature = nextProjectionSignatures[index];
    if (
      previousProjectionSignature == null ||
      nextProjectionSignature == null ||
      previousProjectionSignature !== nextProjectionSignature
    ) {
      return true;
    }
  }

  return false;
}

function findNearestCollapsedAncestor(
  state: PathStoreState,
  startDirectoryId: NodeId
): NodeId | null {
  let currentDirectoryId: NodeId | null = startDirectoryId;

  while (currentDirectoryId != null) {
    const currentNode = requireNode(state, currentDirectoryId);
    if (
      !isDirectoryNode(currentNode) ||
      hasNodeFlag(currentNode, PATH_STORE_NODE_FLAG_ROOT)
    ) {
      return null;
    }

    if (!isDirectoryExpanded(state, currentDirectoryId, currentNode)) {
      return currentDirectoryId;
    }

    currentDirectoryId = currentNode.parentId;
  }

  return null;
}

// A depth limit can change expansion anywhere in the moved subtree.
// Refresh counts bottom-up before attaching it to the destination parent.
function recomputeDepths(state: PathStoreState, nodeId: NodeId): void {
  const node = requireNode(state, nodeId);
  const parentDepth =
    nodeId === state.snapshot.rootId
      ? -1
      : getNodeDepth(requireNode(state, node.parentId));
  if (getNodeDepth(node) === parentDepth + 1) {
    return;
  }
  setNodeDepth(node, parentDepth + 1);

  if (!isDirectoryNode(node)) {
    return;
  }

  const directoryIndex = getDirectoryIndex(state, nodeId);
  for (const childId of directoryIndex.childIds) {
    recomputeDepths(state, childId);
  }
  if (typeof state.defaultExpansion === 'number') {
    recomputeNodeCounts(state, nodeId, node, true);
  }
}

function isAncestor(
  state: PathStoreState,
  ancestorNodeId: NodeId,
  nodeId: NodeId
): boolean {
  let currentNodeId: NodeId | null = nodeId;

  while (currentNodeId != null) {
    if (currentNodeId === ancestorNodeId) {
      return true;
    }

    const currentNode = requireNode(state, currentNodeId);
    if (currentNodeId === state.snapshot.rootId) {
      return false;
    }

    currentNodeId = currentNode.parentId;
  }

  return false;
}

function recomputeNodeCounts(
  state: PathStoreState,
  nodeId: NodeId,
  currentNode = requireNode(state, nodeId),
  rebuildChildAggregates = false
): void {
  const instrumentation = state.instrumentation;
  if (instrumentation == null) {
    recomputeNodeCountsNow(state, nodeId, currentNode, rebuildChildAggregates);
    return;
  }

  withBenchmarkPhase(instrumentation, 'store.recomputeNodeCounts', () =>
    recomputeNodeCountsNow(state, nodeId, currentNode, rebuildChildAggregates)
  );
}

function recomputeCountsUpwardFromNow(
  state: PathStoreState,
  startNodeId: NodeId
): void {
  let currentNodeId: NodeId | null = startNodeId;

  while (currentNodeId != null) {
    const currentNode = requireNode(state, currentNodeId);
    const previousSubtreeNodeCount = currentNode.subtreeNodeCount;
    const previousVisibleSubtreeCount = currentNode.visibleSubtreeCount;
    recomputeNodeCounts(state, currentNodeId, currentNode);

    if (currentNodeId === state.snapshot.rootId) {
      return;
    }

    const subtreeNodeDelta =
      currentNode.subtreeNodeCount - previousSubtreeNodeCount;
    const visibleSubtreeDelta =
      currentNode.visibleSubtreeCount - previousVisibleSubtreeCount;
    const parentId = currentNode.parentId;

    if (subtreeNodeDelta !== 0 || visibleSubtreeDelta !== 0) {
      applyChildAggregateDelta(
        getDirectoryIndex(state, parentId),
        currentNodeId,
        subtreeNodeDelta,
        visibleSubtreeDelta
      );
    }

    currentNodeId = parentId;
  }
}

// Recomputes one node's stored subtree counts from its cached child aggregates.
function recomputeNodeCountsNow(
  state: PathStoreState,
  nodeId: NodeId,
  currentNode: PathStoreNode,
  rebuildChildAggregates: boolean
): void {
  if (!isDirectoryNode(currentNode)) {
    currentNode.subtreeNodeCount = 1;
    currentNode.visibleSubtreeCount = 1;
    return;
  }

  const currentIndex = getDirectoryIndex(state, nodeId);
  if (rebuildChildAggregates) {
    const instrumentation = state.instrumentation;
    if (instrumentation == null) {
      rebuildDirectoryChildAggregates(state.snapshot.nodes, currentIndex);
    } else {
      withBenchmarkPhase(
        instrumentation,
        'store.recomputeNodeCounts.rebuildChildAggregates',
        () =>
          rebuildDirectoryChildAggregates(state.snapshot.nodes, currentIndex)
      );
    }
  }
  const subtreeNodeCount = 1 + currentIndex.totalChildSubtreeNodeCount;
  const visibleChildCount = currentIndex.totalChildVisibleSubtreeCount;

  currentNode.subtreeNodeCount = subtreeNodeCount;
  if (hasNodeFlag(currentNode, PATH_STORE_NODE_FLAG_ROOT)) {
    currentNode.visibleSubtreeCount = visibleChildCount;
    return;
  }

  const flattenedChildDirectoryId = getFlattenedChildDirectoryId(state, nodeId);
  currentNode.visibleSubtreeCount =
    flattenedChildDirectoryId != null
      ? visibleChildCount
      : isDirectoryExpanded(state, nodeId, currentNode)
        ? 1 + visibleChildCount
        : 1;
}

function buildPathPreview(
  state: PathStoreState,
  parentId: NodeId,
  basename: string
): string {
  const parentPath = materializeNodePath(state, parentId);
  return parentPath.length === 0 ? basename : `${parentPath}${basename}`;
}
