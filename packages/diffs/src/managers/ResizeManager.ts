import type { ObservedAnnotationNodes, ObservedGridNodes } from '../types';
import { layoutHeight, observedLayoutSize } from '../utils/cssZoom';

interface CodeColumnUpdate {
  codeInlineSize?: number;
  numberInlineSize?: number;
  measuredNumberInlineSize?: number;
}

interface CodeColumnVariableChanges {
  codeWidthChanged: boolean;
  numberWidthChanged: boolean;
}

type CodeUpdateMap = Map<ObservedGridNodes, CodeColumnUpdate>;

export type ResizeManagerColumnVariableMode = 'apply' | 'measure';

export interface ResizeManagerSetupOptions {
  disableAnnotations: boolean;
  columnVariables?: ResizeManagerColumnVariableMode;
  onGeometryChange?(): void;
}

interface AnnotationSetup {
  child1: HTMLElement;
  child2: HTMLElement;
  item: ObservedAnnotationNodes;
  newHeight: number;
}

export class ResizeManager {
  // Shared static resizeObserver that all ResizeManagers use
  private static resizeObserver: ResizeObserver | undefined;
  private static managersByElement = new Map<Element, ResizeManager>();

  private static getResizeObserver(): ResizeObserver {
    const resizeObserver =
      ResizeManager.resizeObserver ??
      new ResizeObserver(ResizeManager.handleSharedResizeEntries);
    ResizeManager.resizeObserver = resizeObserver;
    return resizeObserver;
  }

  private static handleSharedResizeEntries(entries: ResizeObserverEntry[]) {
    // First we need to batch all elements by manager, so callbacks are
    // properly aligned with a per-instance ResizeManager
    const entriesByManager = new Map<ResizeManager, ResizeObserverEntry[]>();
    for (const entry of entries) {
      const manager = ResizeManager.managersByElement.get(entry.target);
      if (manager == null) {
        continue;
      }
      const managerEntries = entriesByManager.get(manager);
      if (managerEntries == null) {
        entriesByManager.set(manager, [entry]);
      } else {
        managerEntries.push(entry);
      }
    }

    for (const [manager, managerEntries] of entriesByManager) {
      manager.handleResizeEntries(managerEntries);
    }
  }

  private observedNodes = new Map<
    HTMLElement,
    ObservedAnnotationNodes | ObservedGridNodes
  >();
  private geometryNodes = new Set<HTMLElement>();
  private onGeometryChange: (() => void) | undefined;

  setup(
    pre: HTMLPreElement,
    {
      disableAnnotations,
      columnVariables = 'apply',
      onGeometryChange,
    }: ResizeManagerSetupOptions
  ): void {
    const annotationUpdates = new Set<AnnotationSetup>();
    const geometryNodes = new Set<HTMLElement>();
    this.onGeometryChange = onGeometryChange;
    if (onGeometryChange != null) {
      geometryNodes.add(pre);
    }
    const applyColumnVariables = columnVariables === 'apply';
    let columnCount = 0;
    const observedNodes = new Map(this.observedNodes);
    this.observedNodes.clear();

    for (const element of pre.children) {
      if (columnCount === 2) {
        break;
      }
      const codeElement: HTMLElement | undefined = (() => {
        if (element instanceof HTMLElement && element.tagName === 'CODE') {
          return element;
        }
        return undefined;
      })();
      if (codeElement == null) {
        continue;
      }
      columnCount++;
      // CODE has no box in wrap mode; its content box still reports height changes.
      if (onGeometryChange != null) {
        for (const child of codeElement.children) {
          if (
            child instanceof HTMLElement &&
            child.hasAttribute('data-content')
          ) {
            geometryNodes.add(child);
            break;
          }
        }
      }
      let item: ObservedGridNodes | ObservedAnnotationNodes | undefined =
        observedNodes.get(codeElement);
      if (item != null && item.type !== 'code') {
        throw new Error(
          'ResizeManager.setup: somehow a code node is being used for an annotation, should be impossible'
        );
      }

      let numberElement = codeElement.firstElementChild;
      if (!(numberElement instanceof HTMLElement)) {
        numberElement = null;
      }
      if (item != null) {
        this.observedNodes.set(codeElement, item);
        observedNodes.delete(codeElement);
        if (item.numberElement !== numberElement) {
          if (item.numberElement != null) {
            this.unobserve(item.numberElement);
            observedNodes.delete(item.numberElement);
          }
          if (numberElement != null) {
            this.observe(numberElement);
            observedNodes.delete(numberElement);
            this.observedNodes.set(numberElement, item);
          }
          item.numberElement = numberElement;
          item.numberWidth = 0;
        } else if (item.numberElement != null) {
          observedNodes.delete(item.numberElement);
          this.observedNodes.set(item.numberElement, item);
          // If there is a resize, let the resize handler handle it...
        } else {
          item.numberWidth = 0;
        }
        syncColumnVariableMode(item, applyColumnVariables);
      } else {
        item = {
          type: 'code',
          codeElement,
          numberElement,
          codeWidth: 'auto',
          numberWidth: 0,
          applyColumnVariables,
        };
        this.observedNodes.set(codeElement, item);
        this.observe(codeElement);
        if (numberElement != null) {
          this.observedNodes.set(numberElement, item);
          this.observe(numberElement);
        }
      }
    }

    if (columnCount > 1 && !disableAnnotations) {
      const annotationElements = pre.querySelectorAll(
        '[data-line-annotation*=","]'
      );

      const elementMap = new Map<string, HTMLElement[]>();
      // Iterate through all the matched elements and organize them into pairs
      // based on the data-line-annotation attribute
      for (const element of annotationElements) {
        if (!(element instanceof HTMLElement)) {
          continue;
        }
        const lineAnnotation =
          element.getAttribute('data-line-annotation') ?? '';
        if (!/^-?\d+,-?\d+$/.test(lineAnnotation)) {
          console.error(
            'DiffFileRenderer.setupResizeObserver: Invalid element or annotation',
            { lineAnnotation, element }
          );
          continue;
        }
        let pairs = elementMap.get(lineAnnotation);
        if (pairs == null) {
          pairs = [];
          elementMap.set(lineAnnotation, pairs);
        }
        pairs.push(element);
      }

      for (const [key, pair] of elementMap) {
        if (pair.length !== 2) {
          console.error(
            'DiffFileRenderer.setupResizeObserver: Bad Pair',
            key,
            pair
          );
          continue;
        }
        const [container1, container2] = pair;
        const child1 = container1.firstElementChild;
        const child2 = container2.firstElementChild;
        if (
          !(container1 instanceof HTMLElement) ||
          !(container2 instanceof HTMLElement) ||
          !(child1 instanceof HTMLElement) ||
          !(child2 instanceof HTMLElement)
        ) {
          continue;
        }

        let item = observedNodes.get(child1);

        if (item != null) {
          if (item.type !== 'annotations') {
            throw new Error(
              'ResizeManager.setup: an annotation child is observed as a code node'
            );
          }
          this.observedNodes.set(child1, item);
          this.observedNodes.set(child2, item);
          observedNodes.delete(child1);
          observedNodes.delete(child2);
          // A row patched in place keeps its elements, so a height the render
          // changed is measured now, in this frame, rather than when the
          // observer reports it a frame later.
          const child1Height = layoutHeight(child1);
          const child2Height = layoutHeight(child2);
          if (
            child1Height !== item.column1.childHeight ||
            child2Height !== item.column2.childHeight
          ) {
            item.column1.childHeight = child1Height;
            item.column2.childHeight = child2Height;
            annotationUpdates.add({
              child1,
              child2,
              item,
              newHeight: Math.max(child1Height, child2Height),
            });
          }
          continue;
        }

        const child1Height = layoutHeight(child1);
        const child2Height = layoutHeight(child2);
        item = {
          type: 'annotations',
          column1: {
            container: container1,
            child: child1,
            childHeight: child1Height,
          },
          column2: {
            container: container2,
            child: child2,
            childHeight: child2Height,
          },
          currentHeight: 'auto',
        };
        annotationUpdates.add({
          child1,
          child2,
          item,
          newHeight: Math.max(child1Height, child2Height),
        });
      }

      // Measure all annotation heights first, then apply the paired min-height
      // styles after the read phase so setup does not bounce between layout
      // reads and writes for every annotation pair.
      for (const pendingUpdate of annotationUpdates) {
        this.applyNewHeight(pendingUpdate.item, pendingUpdate.newHeight);
        this.observedNodes.set(pendingUpdate.child1, pendingUpdate.item);
        this.observedNodes.set(pendingUpdate.child2, pendingUpdate.item);
        this.observe(pendingUpdate.child1);
        this.observe(pendingUpdate.child2);
      }
      annotationUpdates.clear();
    }

    // Cleanup any old nodes that might still be observed. A row whose
    // annotation content was rewritten keeps its container, which a new item
    // now owns, so only containers no item uses lose their paired height.
    const pairedContainers = new Set<HTMLElement>();
    for (const item of this.observedNodes.values()) {
      if (item.type === 'annotations') {
        pairedContainers.add(item.column1.container);
        pairedContainers.add(item.column2.container);
      }
    }
    for (const [element, item] of observedNodes) {
      this.unobserve(element);
      if (item.type === 'code') {
        cleanupStaleCodeItem(item);
      } else {
        cleanupStaleAnnotationItem(item, pairedContainers);
      }
    }
    observedNodes.clear();

    for (const element of this.geometryNodes) {
      if (!geometryNodes.has(element)) {
        this.unobserve(element);
      }
    }
    for (const element of geometryNodes) {
      if (!this.geometryNodes.has(element)) {
        this.observe(element);
      }
    }
    this.geometryNodes = geometryNodes;
  }

  cleanUp(): void {
    this.onGeometryChange = undefined;
    for (const element of this.observedNodes.keys()) {
      this.unobserve(element);
    }
    this.observedNodes.clear();
    for (const element of this.geometryNodes) {
      this.unobserve(element);
    }
    this.geometryNodes.clear();
  }

  private observe(element: HTMLElement): void {
    const { managersByElement } = ResizeManager;
    const owner = managersByElement.get(element);
    // Already registered
    if (owner === this) {
      return;
    }
    // If we've already somehow registered with another manager, we in for a
    // world of pain, so complain loudly
    else if (owner != null && owner !== this) {
      throw new Error(
        'ResizeManager.observe: element is already owned by another ResizeManager'
      );
    }
    managersByElement.set(element, this);
    ResizeManager.getResizeObserver().observe(element);
  }

  private unobserve(element: HTMLElement): void {
    const { managersByElement, resizeObserver } = ResizeManager;
    const owner = managersByElement.get(element);
    if (owner == null) {
      return;
    } else if (owner !== this) {
      throw new Error(
        'ResizeManager.unobserve: element is owned by another ResizeManager'
      );
    }

    managersByElement.delete(element);
    resizeObserver?.unobserve(element);
    if (resizeObserver != null && managersByElement.size === 0) {
      resizeObserver.disconnect();
      ResizeManager.resizeObserver = undefined;
    }
  }

  private handleResizeEntries(entries: ResizeObserverEntry[]) {
    const codeUpdates: CodeUpdateMap = new Map();
    const annotationUpdates: Set<ObservedAnnotationNodes> = new Set();
    for (const entry of entries) {
      const { target, borderBoxSize, contentBoxSize } = entry;
      if (!(target instanceof HTMLElement)) {
        console.error(
          'ResizeManager.handleResizeEntries: Invalid element for ResizeObserver',
          entry
        );
        continue;
      }
      if (this.geometryNodes.has(target)) {
        continue;
      }
      const item = this.observedNodes.get(target);
      if (item == null) {
        console.error(
          'ResizeManager.handleResizeEntries: Not a valid observed node',
          entry
        );
        continue;
      }
      if (item.type === 'annotations') {
        const column = (() => {
          if (target === item.column1.child) {
            return item.column1;
          }
          if (target === item.column2.child) {
            return item.column2;
          }
          return undefined;
        })();

        if (column == null) {
          console.error(
            `ResizeManager.handleResizeEntries: Couldn't find a column for`,
            { item, target }
          );
          continue;
        }

        column.childHeight = observedLayoutSize(
          target,
          borderBoxSize[0].blockSize
        );
        annotationUpdates.add(item);
      } else if (item.type === 'code') {
        const update = codeUpdates.get(item) ?? {};
        const inlineSize = observedLayoutSize(
          target,
          contentBoxSize[0].inlineSize
        );
        if (target === item.codeElement) {
          update.codeInlineSize = inlineSize;
        } else if (target === item.numberElement) {
          update.numberInlineSize = inlineSize;
        }
        codeUpdates.set(item, update);
      }
    }
    this.applyAnnotationUpdates(annotationUpdates);
    annotationUpdates.clear();
    this.applyColumnUpdates(codeUpdates);
    codeUpdates.clear();
    this.onGeometryChange?.();
  }

  private applyAnnotationUpdates(
    annotationUpdates: Set<ObservedAnnotationNodes>
  ) {
    for (const item of annotationUpdates) {
      this.applyNewHeight(
        item,
        Math.max(item.column1.childHeight, item.column2.childHeight)
      );
    }
  }

  private applyColumnUpdates = (queuedUpdates: CodeUpdateMap) => {
    for (const [item, update] of queuedUpdates) {
      const nextCodeWidth =
        update.codeInlineSize != null
          ? resolveCodeWidth(update.codeInlineSize)
          : item.codeWidth;
      const nextNumberWidth =
        update.numberInlineSize != null
          ? resolveNumberWidth(update.numberInlineSize)
          : item.numberWidth;
      const codeWidthChanged = nextCodeWidth !== item.codeWidth;
      const numberWidthChanged = nextNumberWidth !== item.numberWidth;

      if (!codeWidthChanged && !numberWidthChanged) {
        continue;
      }

      item.codeWidth = nextCodeWidth;
      item.numberWidth = nextNumberWidth;

      if (item.applyColumnVariables) {
        applyCodeColumnVariables(item, {
          codeWidthChanged,
          numberWidthChanged,
        });
      }
    }
  };

  private applyNewHeight(item: ObservedAnnotationNodes, newHeight: number) {
    if (newHeight !== item.currentHeight) {
      item.currentHeight = Math.max(newHeight, 0);
      item.column1.container.style.setProperty(
        '--diffs-annotation-min-height',
        `${item.currentHeight}px`
      );
      item.column2.container.style.setProperty(
        '--diffs-annotation-min-height',
        `${item.currentHeight}px`
      );
    }
  }
}

function resolveCodeWidth(inlineSize: number): number | 'auto' {
  const width = Math.max(Math.floor(inlineSize), 0);
  return width === 0 ? 'auto' : width;
}

function resolveNumberWidth(inlineSize: number): number {
  return Math.max(Math.ceil(inlineSize), 0);
}

function syncColumnVariableMode(
  item: ObservedGridNodes,
  applyColumnVariables: boolean
): void {
  if (item.applyColumnVariables === applyColumnVariables) {
    return;
  }

  item.applyColumnVariables = applyColumnVariables;
  if (applyColumnVariables) {
    applyCodeColumnVariables(item, {
      codeWidthChanged: true,
      numberWidthChanged: true,
    });
  } else {
    removeCodeColumnVariables(item);
  }
}

function applyCodeColumnVariables(
  item: ObservedGridNodes,
  { codeWidthChanged, numberWidthChanged }: CodeColumnVariableChanges
): void {
  const { codeElement, codeWidth, numberWidth } = item;
  if (codeWidthChanged) {
    codeElement.style.setProperty(
      '--diffs-column-width',
      `${typeof codeWidth === 'number' ? `${codeWidth}px` : 'auto'}`
    );
  }

  if (numberWidthChanged) {
    codeElement.style.setProperty(
      '--diffs-column-number-width',
      `${numberWidth === 0 ? 'auto' : `${numberWidth}px`}`
    );
  }

  if (codeWidthChanged || (numberWidthChanged && codeWidth !== 'auto')) {
    const targetWidth =
      typeof codeWidth === 'number' ? Math.max(codeWidth - numberWidth, 0) : 0;
    codeElement.style.setProperty(
      '--diffs-column-content-width',
      `${targetWidth > 0 ? `${targetWidth}px` : 'auto'}`
    );
  }
}

function removeCodeColumnVariables(item: ObservedGridNodes): void {
  item.codeElement.style.removeProperty('--diffs-column-content-width');
  item.codeElement.style.removeProperty('--diffs-column-number-width');
  item.codeElement.style.removeProperty('--diffs-column-width');
}

function cleanupStaleCodeItem(item: ObservedGridNodes): void {
  if (item.codeElement.isConnected) {
    removeCodeColumnVariables(item);
  }
}

function cleanupStaleAnnotationItem(
  item: ObservedAnnotationNodes,
  pairedContainers: ReadonlySet<HTMLElement>
): void {
  for (const { container } of [item.column1, item.column2]) {
    if (container.isConnected && !pairedContainers.has(container)) {
      container.style.removeProperty('--diffs-annotation-min-height');
    }
  }
}
