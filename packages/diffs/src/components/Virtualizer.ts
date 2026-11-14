import {
  dequeueRender,
  queueRender,
} from '../managers/UniversalRenderingManager';
import type { ScrollRequestResult, VirtualWindowSpecs } from '../types';
import { areVirtualWindowSpecsEqual } from '../utils/areVirtualWindowSpecsEqual';
import { createWindowFromScrollPosition } from '../utils/createWindowFromScrollPosition';
import { getCSSZoom } from '../utils/cssZoom';
import { isUserScrollInput } from '../utils/isUserScrollInput';
import { isFirefox, isSafari } from '../utils/platform';
import { roundToDevicePixel } from '../utils/roundToDevicePixel';

interface SubscribedInstance {
  readonly scale?: number;
  onRender(dirty: boolean): boolean;
  flushManagers(): void;
  measureSemanticConnectors?(): void;
  drawSemanticConnectors?(): void;
  __emitPostRender(): void;
  reconcileHeights(): boolean;
  setVisibility(visible: boolean): void;
}

// A pending request to scroll a vertical span, such as a line, into view.
export interface SpanScrollRequest {
  // Read again after every render pass, since edits and anchor fixes move it.
  resolveSpan(): { top: number; height: number } | undefined;
  align: ScrollLogicalPosition;
  onDone(result: ScrollRequestResult): void;
}

// User input that takes over scrolling from a pending span scroll.
const USER_SCROLL_EVENTS = [
  'wheel',
  'touchstart',
  'pointerdown',
  'keydown',
] as const;

interface ScrollAnchor {
  rectScale: number;
  fileElement: HTMLElement;
  fileTypeOffset: 'top' | 'bottom';
  fileOffset: number;
  lineIndex: string | undefined;
  lineOffset: number | undefined;
}

// 800 seems like the healthy overscan required to
// keep safari from blanking... if we catch it tho, maybe 900
const DEFAULT_OVERSCROLL_SIZE = 1000;
const INTERSECTION_OBSERVER_MARGIN = DEFAULT_OVERSCROLL_SIZE * 4;
const INTERSECTION_OBSERVER_THRESHOLD = [0, 0.000001, 0.99999, 1];

export interface VirtualizerConfig {
  /** Extra pixels rendered above and below the viewport to reduce blanking during fast scrolls. */
  overscrollSize: number;
  /** Margin used by IntersectionObserver to decide when items should be considered visible. */
  intersectionObserverMargin: number;
  /** Enables development-only resize logs to help tune metrics and investigate scroll jitter. */
  resizeDebugging: boolean;
}

export interface VirtualizerScrollOptions {
  top: number;
  behavior?: ScrollBehavior;
}

const DEFAULT_VIRTUALIZER_CONFIG: VirtualizerConfig = {
  overscrollSize: DEFAULT_OVERSCROLL_SIZE,
  intersectionObserverMargin: INTERSECTION_OBSERVER_MARGIN,
  resizeDebugging: false,
};

let lastSize = 0;

let instance = -1;

export class Virtualizer {
  static __STOP: boolean = false;
  static __lastScrollPosition = 0;

  public readonly __id: string = `virtualizer-${++instance}`;
  public readonly config: VirtualizerConfig;
  public type = 'simple' as const;
  private intersectionObserver: IntersectionObserver | undefined;
  private scrollTop: number = 0;
  private height: number = 0;
  private scrollHeight: number = 0;
  private windowSpecs: VirtualWindowSpecs = { top: 0, bottom: 0 };
  private root: HTMLElement | Document | undefined;
  private contentContainer: HTMLElement | undefined;

  private resizeObserver: ResizeObserver | undefined;
  private observers: Map<HTMLElement, SubscribedInstance> = new Map();
  private visibleInstances: Map<HTMLElement, SubscribedInstance> = new Map();
  private visibleInstancesDirty: boolean = false;
  private instancesChanged: Set<SubscribedInstance> = new Set();
  // Instances whose content was (re)painted outside a virtualizer-driven
  // onRender — host/React render calls, async highlight completions — and
  // still need a measured-height reconciliation pass. See
  // requestHeightReconcile.
  private reconcileQueue: Set<SubscribedInstance> = new Set();

  private scrollDirty = true;
  private heightDirty = true;
  private scrollHeightDirty = true;
  private renderedObservers = 0;
  private connectQueue: Map<HTMLElement, SubscribedInstance> = new Map();
  private spanScrollRequest: SpanScrollRequest | undefined;

  constructor(config?: Partial<VirtualizerConfig>) {
    this.config = { ...DEFAULT_VIRTUALIZER_CONFIG, ...config };
  }

  setup(root: HTMLElement | Document, contentContainer?: Element): void {
    if (this.root != null) {
      return;
    }
    this.root = root;
    this.resizeObserver = new ResizeObserver(this.handleContainerResize);
    this.intersectionObserver = new IntersectionObserver(
      this.handleIntersectionChange,
      {
        root: this.root,
        threshold: INTERSECTION_OBSERVER_THRESHOLD,
        rootMargin: `${this.config.intersectionObserverMargin}px 0px ${this.config.intersectionObserverMargin}px 0px`,
        // FIXME(amadeus): Figure out the other settings we'll want in here, or
        // if we should make them configurable...
      }
    );
    if (root instanceof Document) {
      this.setupWindow();
    } else {
      this.setupElement(contentContainer);
    }
    const inputTarget = root instanceof Document ? window : root;
    for (const type of USER_SCROLL_EVENTS) {
      inputTarget.addEventListener(type, this.handleUserScrollInput, {
        passive: true,
      });
    }

    if (
      typeof process !== 'undefined' &&
      process.env.NODE_ENV === 'development'
    ) {
      window.__INSTANCE = this;
      window.__TOGGLE = () => {
        if (Virtualizer.__STOP) {
          Virtualizer.__STOP = false;
          const scroller = this.getScrollContainerElement() ?? window;
          scroller.scrollTo({ top: Virtualizer.__lastScrollPosition });
          queueRender(this.computeRenderRangeAndEmit);
        } else {
          Virtualizer.__lastScrollPosition = this.getScrollTop();
          Virtualizer.__STOP = true;
        }
      };
    }
    for (const [container, instance] of this.connectQueue.entries()) {
      this.connect(container, instance);
    }
    this.connectQueue.clear();
    this.markDOMDirty();
    queueRender(this.computeRenderRangeAndEmit);
  }

  instanceChanged(instance: SubscribedInstance, domDirty: boolean): void {
    this.instancesChanged.add(instance);
    if (domDirty) {
      this.markDOMDirty();
    }
    queueRender(this.computeRenderRangeAndEmit);
  }

  // The render loop only reconciles heights for instances it repainted
  // itself, but content can also land outside a virtualizer pass (a
  // host/React-driven render call, an async highlight completion). Those
  // renders queue themselves here so their measured line deltas — wrapped
  // lines, annotation heights — are re-captured; otherwise a layout reset
  // (e.g. an edit-session exit recompute) leaves the instance stuck on its
  // baseline estimate and its placeholder renders the wrong height.
  requestHeightReconcile(instance: SubscribedInstance): void {
    this.reconcileQueue.add(instance);
    queueRender(this.computeRenderRangeAndEmit);
  }

  // Keep the file origin fixed and express distances from it in file pixels.
  getWindowSpecs(fileTop = 0, scale = 1): VirtualWindowSpecs {
    if (this.windowSpecs.top === 0 && this.windowSpecs.bottom === 0) {
      this.windowSpecs = createWindowFromScrollPosition({
        scrollTop: this.getScrollTop(),
        height: this.getHeight(),
        scrollHeight: this.getScrollHeight(),
        overscrollSize: this.config.overscrollSize,
      });
    }
    if (scale === 1) {
      return this.windowSpecs;
    }
    return {
      top: fileTop + (this.windowSpecs.top - fileTop) / scale,
      bottom: fileTop + (this.windowSpecs.bottom - fileTop) / scale,
    };
  }

  getRoot(): HTMLElement | Document | undefined {
    return this.root;
  }

  isInstanceVisible(elementTop: number, elementHeight: number): boolean {
    const scrollTop = this.getScrollTop();
    const height = this.getHeight();
    const margin = this.config.intersectionObserverMargin;
    const top = scrollTop - margin;
    const bottom = scrollTop + height + margin;
    return !(elementTop < top - elementHeight || elementTop > bottom);
  }

  private handleContainerResize = (entries: ResizeObserverEntry[]) => {
    if (this.root == null) return;
    let shouldQueueUpdate = false;
    for (const entry of entries) {
      const blockSize = entry.borderBoxSize[0].blockSize;
      if (this.root instanceof Document) {
        if (blockSize !== this.scrollHeight) {
          this.scrollHeightDirty = true;
          shouldQueueUpdate = true;
          if (
            typeof process !== 'undefined' &&
            process.env.NODE_ENV === 'development' &&
            this.config.resizeDebugging
          ) {
            console.log('Virtualizer: content size change', this.__id, {
              sizeChange: blockSize - lastSize,
              newSize: blockSize,
            });
            lastSize = blockSize;
          }
        }
      } else {
        if (entry.target === this.root) {
          // Compare the same viewport size getHeight caches. Borders and
          // fractional observer sizes must not turn width changes into
          // height changes that schedule every subscribed file.
          if (this.root.clientHeight !== this.height) {
            this.heightDirty = true;
            shouldQueueUpdate = true;
          }
        } else if (entry.target === this.contentContainer) {
          this.scrollHeightDirty = true;
          shouldQueueUpdate = true;
          if (
            typeof process !== 'undefined' &&
            process.env.NODE_ENV === 'development' &&
            this.config.resizeDebugging
          ) {
            console.log('Virtualizer: scroller size change', this.__id, {
              sizeChange: blockSize - lastSize,
              newSize: blockSize,
            });
            lastSize = blockSize;
          }
        }
      }
    }

    if (shouldQueueUpdate) {
      queueRender(this.computeRenderRangeAndEmit);
    }
  };

  private setupWindow() {
    if (this.root == null || !(this.root instanceof Document)) {
      throw new Error('Virtualizer.setupWindow: Invalid setup method');
    }
    window.addEventListener('scroll', this.handleWindowScroll, {
      passive: true,
    });
    window.addEventListener('resize', this.handleWindowResize, {
      passive: true,
    });
    this.resizeObserver?.observe(this.root.documentElement);
  }

  private setupElement(contentContainer: Element | undefined) {
    if (this.root == null || this.root instanceof Document) {
      throw new Error('Virtualizer.setupElement: Invalid setup method');
    }
    this.root.addEventListener('scroll', this.handleElementScroll, {
      passive: true,
    });
    this.resizeObserver?.observe(this.root);
    contentContainer ??= this.root.firstElementChild ?? undefined;
    if (contentContainer instanceof HTMLElement) {
      this.contentContainer = contentContainer;
      this.resizeObserver?.observe(contentContainer);
    }
  }

  cleanUp(): void {
    dequeueRender(this.computeRenderRangeAndEmit);
    const inputTarget = this.root instanceof Document ? window : this.root;
    for (const type of USER_SCROLL_EVENTS) {
      inputTarget?.removeEventListener(type, this.handleUserScrollInput);
    }
    this.finishSpanScroll('cancelled');
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = undefined;
    this.root?.removeEventListener('scroll', this.handleElementScroll);
    window.removeEventListener('scroll', this.handleWindowScroll);
    window.removeEventListener('resize', this.handleWindowResize);
    this.root = undefined;
    this.contentContainer = undefined;
    this.observers.clear();
    this.visibleInstances.clear();
    this.instancesChanged.clear();
    this.reconcileQueue.clear();
    this.connectQueue.clear();
    this.visibleInstancesDirty = false;
    this.windowSpecs = { top: 0, bottom: 0 };
    this.scrollTop = 0;
    this.height = 0;
    this.scrollHeight = 0;
    this.scrollDirty = true;
    this.heightDirty = true;
    this.scrollHeightDirty = true;
  }

  getOffsetInScrollContainer(element: HTMLElement): number {
    return this.measureFile(element).top;
  }

  /** @internal Measure the file origin and relative zoom in scroll container pixels. */
  measureFile(
    element: HTMLElement,
    previousScale?: number
  ): { top: number; scale: number } {
    const root = this.getScrollContainerElement();
    const zoom = root == null ? 1 : getCSSZoom(root);
    const fileZoom = element.currentCSSZoom;
    const scale =
      fileZoom == null ? legacyFileZoom(element, root) : fileZoom / zoom;
    // A line request can precede resize delivery. Do not clamp the
    // current or requested position to the old scroll extent.
    if (
      this.spanScrollRequest != null &&
      previousScale != null &&
      previousScale !== scale
    ) {
      this.scrollDirty = true;
      this.scrollHeightDirty = true;
    }
    const top =
      this.getScrollTop() +
      getRelativeOffset(element, root, zoom, fileZoom == null ? scale : 1);
    return { top, scale };
  }

  connect(container: HTMLElement, instance: SubscribedInstance): () => void {
    if (this.observers.has(container)) {
      throw new Error('Virtualizer.connect: instance is already connected...');
    }
    // If we are racing against the intersectionObserver, then we should just
    // queue up the connection for when the observer does get set up
    if (this.intersectionObserver == null) {
      this.connectQueue.set(container, instance);
    } else {
      // FIXME(amadeus): Go through the connection phase a bit more closely...
      this.intersectionObserver.observe(container);
      this.observers.set(container, instance);
      this.instancesChanged.add(instance);
      this.markDOMDirty();
      queueRender(this.computeRenderRangeAndEmit);
    }
    return () => this.disconnect(container);
  }

  disconnect(container: HTMLElement): void {
    const instance = this.observers.get(container);
    this.connectQueue.delete(container);
    if (instance == null) {
      return;
    }
    this.intersectionObserver?.unobserve(container);
    this.observers.delete(container);
    this.instancesChanged.delete(instance);
    this.reconcileQueue.delete(instance);
    if (this.visibleInstances.delete(container)) {
      this.visibleInstancesDirty = true;
    }
    this.markDOMDirty();
    queueRender(this.computeRenderRangeAndEmit);
  }

  private handleWindowResize = () => {
    if (
      (typeof process !== 'undefined' &&
        process.env.NODE_ENV === 'development' &&
        Virtualizer.__STOP) ||
      window.innerHeight === this.height
    ) {
      return;
    }
    this.heightDirty = true;
    queueRender(this.computeRenderRangeAndEmit);
  };

  private handleWindowScroll = () => {
    if (
      (typeof process !== 'undefined' &&
        process.env.NODE_ENV === 'development' &&
        Virtualizer.__STOP) ||
      this.root == null ||
      !(this.root instanceof Document)
    ) {
      return;
    }
    this.scrollDirty = true;
    queueRender(this.computeRenderRangeAndEmit);
  };

  private handleElementScroll = () => {
    if (
      (typeof process !== 'undefined' &&
        process.env.NODE_ENV === 'development' &&
        Virtualizer.__STOP) ||
      this.root == null ||
      this.root instanceof Document
    ) {
      return;
    }
    this.scrollDirty = true;
    queueRender(this.computeRenderRangeAndEmit);
  };

  private computeRenderRangeAndEmit = () => {
    if (
      typeof process !== 'undefined' &&
      process.env.NODE_ENV === 'development' &&
      Virtualizer.__STOP
    ) {
      return;
    }
    let wrapperDirty = this.heightDirty || this.scrollHeightDirty;
    let instancesHaveChanged = this.instancesChanged.size > 0;

    // If we got an emitted update from a bunch of instances, we should skip
    // the window check first and attempt to render with existing logic first
    // and then queue up a corrected render after
    if (this.instancesChanged.size === 0) {
      const windowSpecs = createWindowFromScrollPosition({
        scrollTop: this.getScrollTop(),
        height: this.getHeight(),
        scrollHeight: this.getScrollHeight(),
        overscrollSize: this.config.overscrollSize,
      });
      if (
        !wrapperDirty &&
        areVirtualWindowSpecsEqual(this.windowSpecs, windowSpecs) &&
        this.renderedObservers === this.observers.size &&
        !this.visibleInstancesDirty &&
        this.reconcileQueue.size === 0
      ) {
        this.advanceSpanScroll(true);
        return;
      }
      this.windowSpecs = windowSpecs;
    }
    this.visibleInstancesDirty = false;
    this.renderedObservers = this.observers.size;
    // Skip anchoring while a span scroll is pending, otherwise the anchor fix
    // would undo the scroll it's making.
    const anchor =
      this.spanScrollRequest == null
        ? this.getScrollAnchor(this.height)
        : undefined;
    // The anchor scan can detect a zoom change before resize delivery.
    wrapperDirty ||= this.scrollHeightDirty;
    const updatedInstances = new Set<SubscribedInstance>();
    // NOTE(amadeus): If the wrapper is dirty, we need to force every component
    // to re-render
    for (const instance of wrapperDirty
      ? this.observers.values()
      : this.visibleInstances.values()) {
      if (instance.onRender(wrapperDirty)) {
        updatedInstances.add(instance);
      }
    }
    for (const instance of this.instancesChanged) {
      if (updatedInstances.has(instance)) continue;
      if (instance.onRender(wrapperDirty)) {
        updatedInstances.add(instance);
      }
    }

    // The renders above only wrote rows. Set up every instance's managers,
    // then measure every diff's connectors before any of them is drawn.
    for (const instance of updatedInstances) {
      instance.flushManagers();
    }
    for (const instance of updatedInstances) {
      instance.measureSemanticConnectors?.();
    }

    this.scrollFix(anchor);

    for (const instance of updatedInstances) {
      this.reconcileQueue.delete(instance);
      instance.reconcileHeights();
    }
    for (const instance of updatedInstances) {
      instance.drawSemanticConnectors?.();
    }
    // Reconcile externally-rendered instances that may have new heights
    for (const instance of this.reconcileQueue) {
      if (instance.reconcileHeights()) {
        instancesHaveChanged = true;
      }
    }
    this.reconcileQueue.clear();
    instancesHaveChanged ||= this.instancesChanged.size > 0;
    // This has to run before markDOMDirty below, otherwise its scroll reads
    // would clear the flags the next pass needs to re-render.
    this.advanceSpanScroll(!instancesHaveChanged && !wrapperDirty);

    // Reconciliation reads virtualized offsets and can consume dirty geometry
    // flags, so mark after it when an instance update needs a corrected pass.
    if (instancesHaveChanged) {
      this.markDOMDirty();
    }

    if (instancesHaveChanged || wrapperDirty) {
      queueRender(this.computeRenderRangeAndEmit);
    }
    this.instancesChanged.clear();
    // Last, so onPostRender sees the finished DOM, and an instance a callback
    // changes is kept for the next pass.
    for (const instance of updatedInstances) {
      instance.__emitPostRender();
    }
    updatedInstances.clear();
  };

  private scrollFix(anchor: ScrollAnchor | undefined) {
    if (anchor == null) {
      return;
    }
    const scrollContainer = this.getScrollContainerElement();
    const { lineIndex, lineOffset, fileElement, fileOffset, fileTypeOffset } =
      anchor;
    const zoom = scrollContainer == null ? 1 : getCSSZoom(scrollContainer);
    const { rectScale } = anchor;
    if (lineIndex != null && lineOffset != null) {
      const element = fileElement.shadowRoot?.querySelector(
        `[data-line][data-line-index="${lineIndex}"]`
      );
      if (element instanceof HTMLElement) {
        const top = getRelativeOffset(
          element,
          scrollContainer,
          zoom,
          rectScale
        );
        if (top !== lineOffset) {
          const scrollOffset = top - lineOffset;
          this.applyScrollFix(scrollOffset);
        }
        return;
      }
    }
    const offset = getRelativeOffset(
      fileElement,
      scrollContainer,
      zoom,
      rectScale,
      fileTypeOffset
    );
    if (offset !== fileOffset) {
      this.applyScrollFix(offset - fileOffset);
    }
  }

  private applyScrollFix(scrollOffset: number) {
    if (this.root == null || this.root instanceof Document) {
      window.scrollTo({
        top: window.scrollY + scrollOffset,
        behavior: 'instant',
      });
    } else if (isFirefox()) {
      // Older Firefox truncates scrollTop, losing fractions on every fix.
      this.root.scrollBy({ top: scrollOffset, behavior: 'instant' });
    } else {
      this.root.scrollTo({
        top: roundToDevicePixel(this.root.scrollTop + scrollOffset),
        behavior: 'instant',
      });
    }
    // Because we fixed our scroll positions, it means something resized or
    // moved around, so we should mark everything as dirty so the
    // next file measurement reads the updated scroll position.
    this.markDOMDirty();
  }

  // This function tries to figure out the closest file or line to the viewport
  // top that's visible to use as a relative marker for how to fix scroll
  // position after issuing dom updates
  private getScrollAnchor(viewportHeight: number): ScrollAnchor | undefined {
    if (this.visibleInstances.size === 0) {
      return undefined;
    }
    const scrollContainer = this.getScrollContainerElement();
    const zoom = scrollContainer != null ? getCSSZoom(scrollContainer) : 1;
    const portTop = getScrollportTop(scrollContainer, zoom);
    let bestAnchor: ScrollAnchor | undefined;
    // Share ancestor style reads only within this scan, before any DOM writes.
    let ancestorZooms: Map<Element, number> | undefined;

    for (const [fileElement, instance] of this.visibleInstances.entries()) {
      // Scroll can precede resize delivery. Use the same live rectangle
      // scale before and after rendering, even if cached file offsets lag.
      const fileZoom = fileElement.currentCSSZoom;
      let rectScale = 1;
      if (fileZoom == null) {
        if (this.visibleInstances.size > 1) {
          ancestorZooms ??= new Map();
        }
        rectScale = legacyFileZoom(fileElement, scrollContainer, ancestorZooms);
      }
      const scale = fileZoom == null ? rectScale : fileZoom / zoom;
      // A fixed-size wrapper can change zoom without a resize notification.
      if (instance.scale != null && instance.scale !== scale) {
        this.markDOMDirty();
      }
      const origin = rectOrigin(portTop, rectScale);
      const rect = fileElement.getBoundingClientRect();
      const fileTop = (rect.top * rectScale - origin) / zoom;
      const fileBottom = (rect.bottom * rectScale - origin) / zoom;

      // Determine file offset and type based on position
      // Only use bottom anchor when entire file is above viewport
      let fileOffset: number;
      let fileTypeOffset: 'top' | 'bottom';
      if (fileBottom <= 0) {
        // Entire file is above viewport - use bottom as anchor
        fileOffset = fileBottom;
        fileTypeOffset = 'bottom';
      } else {
        // File is at least partially visible or below - use top
        fileOffset = fileTop;
        fileTypeOffset = 'top';
      }

      // Find the best line (first fully visible) within this file
      let bestLineIndex: string | undefined;
      let bestLineOffset: number | undefined;

      // Only search for lines if file potentially intersects viewport
      if (fileBottom > 0 && fileTop < viewportHeight) {
        for (const line of fileElement.shadowRoot?.querySelectorAll(
          '[data-line][data-line-index]'
        ) ?? []) {
          if (!(line instanceof HTMLElement)) continue;
          const lineIndex = line.dataset.lineIndex;
          if (lineIndex == null) continue;

          const lineOffset =
            (line.getBoundingClientRect().top * rectScale - origin) / zoom;

          // Ignore lines with negative offsets (above viewport top)
          if (lineOffset < 0) continue;

          // First visible line in DOM order is the best one because
          // querySelectorAll will grab lines in order as they appear in the
          // DOM
          bestLineIndex = lineIndex;
          bestLineOffset = lineOffset;
          break;
        }
      }

      // If we already have an anchor with a visible line, skip files without one
      if (bestAnchor?.lineOffset != null && bestLineOffset == null) {
        continue;
      }

      // Decide if this file should become the new best anchor
      let shouldReplace = false;
      // If we don't already have an anchor we should set one
      if (bestAnchor == null) {
        shouldReplace = true;
      }
      // If we found a better line anchor, we should replace the old one
      else if (
        bestLineOffset != null &&
        (bestAnchor.lineOffset == null ||
          bestLineOffset < bestAnchor.lineOffset)
      ) {
        shouldReplace = true;
      }
      // Otherwise we need to compare file only anchors
      else if (bestLineOffset == null && bestAnchor.lineOffset == null) {
        // Favor files with their tops in view
        if (
          fileOffset >= 0 &&
          (bestAnchor.fileOffset < 0 || fileOffset < bestAnchor.fileOffset)
        ) {
          shouldReplace = true;
        }
        // Or the closest file
        else if (
          fileOffset < 0 &&
          bestAnchor.fileOffset < 0 &&
          fileOffset > bestAnchor.fileOffset
        ) {
          shouldReplace = true;
        }
      }

      if (shouldReplace) {
        bestAnchor = {
          rectScale,
          fileElement,
          fileTypeOffset,
          fileOffset,
          lineIndex: bestLineIndex,
          lineOffset: bestLineOffset,
        };
      }
    }

    return bestAnchor;
  }

  private handleIntersectionChange = (
    entries: IntersectionObserverEntry[]
  ): void => {
    this.scrollDirty = true;
    for (const { target, isIntersecting } of entries) {
      if (!(target instanceof HTMLElement)) {
        throw new Error(
          'Virtualizer.handleIntersectionChange: target not an HTMLElement'
        );
      }
      const instance = this.observers.get(target);
      // IntersectionObserver delivers entries asynchronously, so an entry can
      // arrive after the target was unobserved via disconnect() or releaseElement().
      if (instance == null) {
        continue;
      }
      if (isIntersecting && !this.visibleInstances.has(target)) {
        instance.setVisibility(true);
        this.visibleInstances.set(target, instance);
        this.visibleInstancesDirty = true;
      } else if (!isIntersecting && this.visibleInstances.has(target)) {
        instance.setVisibility(false);
        this.visibleInstances.delete(target);
        this.visibleInstancesDirty = true;
      }
    }

    if (this.visibleInstancesDirty) {
      // Since this call is already debounced, should we just call
      // computeRenderRangeAndEmit directly?
      queueRender(this.computeRenderRangeAndEmit);
    }
    // Debug logging for visible instances
    // console.log(
    //   'handleIntersectionChange',
    //   ...Array.from(this.visibleInstances.keys())
    // );
  };

  /** Return the logical vertical position for the scroll container */
  public getScrollTop(): number {
    if (!this.scrollDirty) {
      return this.scrollTop;
    }
    this.scrollDirty = false;
    let scrollTop = (() => {
      if (this.root == null) {
        return 0;
      }
      if (this.root instanceof Document) {
        return window.scrollY;
      }
      return this.root.scrollTop;
    })();

    // Lets always make sure to clamp scroll position cases of
    // over/bounce scroll
    scrollTop = this.clampScrollTop(scrollTop);
    this.scrollTop = scrollTop;
    return scrollTop;
  }

  /** Scroll to a logical vertical position and queue the normal render pass. */
  public scrollTo(options: VirtualizerScrollOptions): void {
    // The newest scroll request wins, so a pending span scroll is dropped.
    const { spanScrollRequest: replaced } = this;
    this.spanScrollRequest = undefined;
    this.writeScrollTop(options);
    replaced?.onDone('cancelled');
  }

  private writeScrollTop({
    top,
    behavior = 'auto',
  }: VirtualizerScrollOptions): void {
    const { root } = this;
    if (root == null) {
      return;
    }

    const scrollTop = this.clampScrollTop(top);
    if (root instanceof Document) {
      window.scrollTo({ top: scrollTop, behavior });
    } else {
      root.scrollTo({ top: scrollTop, behavior });
    }
    this.scrollDirty = true;
    queueRender(this.computeRenderRangeAndEmit);
  }

  /**
   * Scrolls toward a vertically defined region.
   * - 'nearest' will only scroll the minimum amount to bring the region into
   *   view, and do nothing if it's already showing.
   * - 'center' will attempt to center the region in the viewport.
   * - 'onDone' is called when the scrolling is done or cancelled. A newer
   *   request or user scroll input cancels an existing scroll
   */
  public scrollSpanIntoView(request: SpanScrollRequest): void {
    // Install the replacement before telling the replaced request it was
    // cancelled, so a callback that requests again supersedes it in turn.
    const { spanScrollRequest: replaced } = this;
    this.spanScrollRequest = request;
    // Read the current position during render even if no scroll event fired.
    this.scrollDirty = true;
    queueRender(this.computeRenderRangeAndEmit);
    replaced?.onDone('cancelled');
  }

  // Scroll toward the pending span's aligned position, or settle once it is
  // there (or can get no closer) and canSettle says this render is final.
  private advanceSpanScroll(canSettle: boolean): void {
    const request = this.spanScrollRequest;
    if (request == null) {
      return;
    }
    const span = request.resolveSpan();
    if (span == null) {
      this.finishSpanScroll('cancelled');
      return;
    }
    const scrollTop = this.getScrollTop();
    const viewportBottom = scrollTop + this.getHeight();
    const spanBottom = span.top + span.height;
    // A span that covers the whole viewport counts as in view for 'nearest'.
    let top = scrollTop;
    if (request.align === 'start') {
      top = span.top;
    } else if (request.align === 'end') {
      top = spanBottom - this.getHeight();
    } else if (request.align === 'center') {
      top = span.top - (this.getHeight() - span.height) / 2;
    } else if (span.top < scrollTop && spanBottom < viewportBottom) {
      top = span.top;
    } else if (span.top > scrollTop && spanBottom > viewportBottom) {
      top = spanBottom - this.getHeight();
    }
    if (Math.abs(top - scrollTop) >= 1) {
      this.writeScrollTop({ top, behavior: 'instant' });
      if (Math.abs(this.getScrollTop() - scrollTop) >= 1) {
        return;
      }
    }
    if (canSettle) {
      this.finishSpanScroll('settled');
    }
  }

  private handleUserScrollInput = (event: Event): void => {
    if (isUserScrollInput(event)) {
      this.cancelScroll();
    }
  };

  // Drop the pending span scroll, reporting its request as cancelled. With
  // onDone, only while that request is still the pending one.
  public cancelScroll(onDone?: (result: ScrollRequestResult) => void): void {
    if (onDone != null && this.spanScrollRequest?.onDone !== onDone) {
      return;
    }
    this.finishSpanScroll('cancelled');
  }

  private finishSpanScroll(result: ScrollRequestResult): void {
    const { spanScrollRequest } = this;
    if (spanScrollRequest == null) {
      return;
    }
    this.spanScrollRequest = undefined;
    const { onDone } = spanScrollRequest;
    onDone(result);
  }

  private clampScrollTop(scrollTop: number): number {
    return Math.max(
      0,
      Math.min(scrollTop, this.getScrollHeight() - this.getHeight())
    );
  }

  private getScrollHeight() {
    if (!this.scrollHeightDirty) {
      return this.scrollHeight;
    }
    this.scrollHeightDirty = false;
    this.scrollHeight = (() => {
      if (this.root == null) {
        return 0;
      }
      if (this.root instanceof Document) {
        return this.root.documentElement.scrollHeight;
      }
      return this.root.scrollHeight;
    })();
    return this.scrollHeight;
  }

  private getHeight() {
    if (!this.heightDirty) {
      return this.height;
    }
    this.heightDirty = false;
    this.height = (() => {
      if (this.root == null) {
        return 0;
      }
      if (this.root instanceof Document) {
        return globalThis.innerHeight;
      }
      return this.root.clientHeight;
    })();
    return this.height;
  }

  markDOMDirty(): void {
    this.scrollDirty = true;
    this.scrollHeightDirty = true;
    this.heightDirty = true;
  }

  private getScrollContainerElement(): HTMLElement | undefined {
    return this.root == null || this.root instanceof Document
      ? undefined
      : this.root;
  }
}

// Read the viewport once per anchor scan. Document scrolling already uses
// viewport coordinates, so its origin is zero and its scale is one.
function getScrollportTop(
  container: HTMLElement | undefined,
  zoom: number
): number {
  return container == null
    ? 0
    : container.getBoundingClientRect().top + container.clientTop * zoom;
}

function getRelativeOffset(
  element: HTMLElement,
  container: HTMLElement | undefined,
  zoom: number,
  rectScale: number,
  edge: 'top' | 'bottom' = 'top'
): number {
  return (
    (element.getBoundingClientRect()[edge] * rectScale -
      rectOrigin(getScrollportTop(container, zoom), rectScale)) /
    zoom
  );
}

// Legacy WebKit subtracts the document scroll after unzooming rectangles.
// Undo that translation before scaling a file relative to its scrollport.
function rectOrigin(portTop: number, scale: number): number {
  return scale !== 1 && isSafari()
    ? portTop + window.scrollY * (1 - scale)
    : portTop;
}

// Without currentCSSZoom only the zoom below the scroll root matters.
function legacyFileZoom(
  file: HTMLElement,
  root: HTMLElement | undefined,
  ancestorZooms?: Map<Element, number>
): number {
  let scale = 1;
  let node: Element | null = file;
  while (node != null && node !== root) {
    let zoom = ancestorZooms?.get(node);
    if (zoom == null) {
      zoom = Number(getComputedStyle(node).zoom);
      if (node !== file) {
        ancestorZooms?.set(node, zoom);
      }
    }
    if (zoom > 0) scale *= zoom;
    const parent: Node | null = node.assignedSlot ?? node.parentNode;
    node =
      parent instanceof ShadowRoot
        ? parent.host
        : parent instanceof Element
          ? parent
          : null;
  }
  return scale;
}
