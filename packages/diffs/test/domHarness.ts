import { jest } from 'bun:test';
import { JSDOM } from 'jsdom';

import type { CodeView } from '../src/components/CodeView';
import { preloadHighlighter } from '../src/highlighter/shared_highlighter';
import { i18n } from '../src/i18n/I18n';
import { clearRenderQueue } from '../src/managers/UniversalRenderingManager';
import type { CodeViewItem, FileContents } from '../src/types';
import { resetPlatformDetection } from '../src/utils/platform';

export interface InstallDomNavigatorOptions {
  maxTouchPoints?: number;
  platform?: string;
  userAgent?: string;
}

export interface InstallDomOptions {
  /**
   * Overrides applied to the jsdom navigator clone. Used by mobile-Safari
   * detection tests; note that CodeView's MOBILE_SAFARI constant is evaluated
   * once at module load, so tests that need it re-evaluated must re-import the
   * module with a cache-busting query (see CodeView.pointerEvents.test.ts).
   */
  navigator?: InstallDomNavigatorOptions;
}

export interface DomHandle {
  window: JSDOM['window'];
  /** Wait for pending animation frames, including frames queued by a render. */
  flushFrames(): Promise<void>;
  cleanup(): void;
  /**
   * Registers the element that document.elementFromPoint(x, y) returns for an
   * exact coordinate pair. jsdom performs no layout, so hit-testing tests
   * (e.g. gutter drag selection) must declare their targets explicitly.
   */
  setElementFromPoint(x: number, y: number, element: Element): void;
  /** Delivers a visibility change to observers currently watching `target`. */
  triggerIntersectionObserver(target: Element, isIntersecting: boolean): void;
  triggerResizeObserver(target: Element): void;
}

// Installs a jsdom-backed DOM environment on globalThis for component tests.
// Always installs the same superset of globals: per-file subsets drifted apart
// in the past and caused harness bugs, while unused extras are harmless. The
// returned cleanup() restores (or deletes) every global it touched.
export function installDom(options: InstallDomOptions = {}): DomHandle {
  clearRenderQueue();
  // Components a previous test left mounted belong to a DOM that is gone.
  i18n.__clearSubscribers();
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    url: 'http://localhost',
  });
  // jsdom supplies real DOM ranges but no Custom Highlight API. Model its
  // range sets so component tests exercise native painting and cleanup.
  class MockHighlight extends Set<AbstractRange> {
    priority = 0;
  }
  Object.defineProperties(dom.window, {
    Highlight: { value: MockHighlight },
    CSS: {
      value: {
        ...dom.window.CSS,
        highlights: new Map<string, MockHighlight>(),
        registerProperty: () => {},
      },
    },
  });
  const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'navigator'
  );
  const originalValues = {
    addEventListener: Reflect.get(globalThis, 'addEventListener'),
    removeEventListener: Reflect.get(globalThis, 'removeEventListener'),
    postMessage: Reflect.get(globalThis, 'postMessage'),
    cancelAnimationFrame: Reflect.get(globalThis, 'cancelAnimationFrame'),
    document: Reflect.get(globalThis, 'document'),
    Document: Reflect.get(globalThis, 'Document'),
    DocumentFragment: Reflect.get(globalThis, 'DocumentFragment'),
    Element: Reflect.get(globalThis, 'Element'),
    Event: Reflect.get(globalThis, 'Event'),
    getComputedStyle: Reflect.get(globalThis, 'getComputedStyle'),
    HTMLButtonElement: Reflect.get(globalThis, 'HTMLButtonElement'),
    HTMLCanvasElement: Reflect.get(globalThis, 'HTMLCanvasElement'),
    HTMLDivElement: Reflect.get(globalThis, 'HTMLDivElement'),
    HTMLElement: Reflect.get(globalThis, 'HTMLElement'),
    HTMLPreElement: Reflect.get(globalThis, 'HTMLPreElement'),
    HTMLStyleElement: Reflect.get(globalThis, 'HTMLStyleElement'),
    IntersectionObserver: Reflect.get(globalThis, 'IntersectionObserver'),
    matchMedia: Reflect.get(globalThis, 'matchMedia'),
    MouseEvent: Reflect.get(globalThis, 'MouseEvent'),
    MutationObserver: Reflect.get(globalThis, 'MutationObserver'),
    Node: Reflect.get(globalThis, 'Node'),
    NodeFilter: Reflect.get(globalThis, 'NodeFilter'),
    PointerEvent: Reflect.get(globalThis, 'PointerEvent'),
    requestAnimationFrame: Reflect.get(globalThis, 'requestAnimationFrame'),
    ResizeObserver: Reflect.get(globalThis, 'ResizeObserver'),
    ShadowRoot: Reflect.get(globalThis, 'ShadowRoot'),
    SVGElement: Reflect.get(globalThis, 'SVGElement'),
    SVGSVGElement: Reflect.get(globalThis, 'SVGSVGElement'),
    window: Reflect.get(globalThis, 'window'),
  };

  // jsdom does not implement PointerEvent; tests dispatch this MouseEvent
  // subclass instead, carrying the pointer fields InteractionManager reads.
  class MockPointerEvent extends dom.window.MouseEvent {
    pointerId: number;
    pointerType: string;

    constructor(type: string, init: PointerEventInit = {}) {
      super(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        ...init,
      });
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }

  const resizeObservers = new Set<MockResizeObserver>();
  class MockResizeObserver {
    #callback: ResizeObserverCallback;
    #targets = new Set<Element>();

    constructor(callback: ResizeObserverCallback) {
      this.#callback = callback;
      resizeObservers.add(this);
    }

    observe(target: Element): void {
      this.#targets.add(target);
    }

    unobserve(target: Element): void {
      this.#targets.delete(target);
    }

    disconnect(): void {
      this.#targets.clear();
      resizeObservers.delete(this);
    }

    // Delivers an entry shaped like a browser's, with the sizes taken from the
    // target's rect (zero unless a test stubbed it).
    trigger(target: Element): void {
      if (!this.#targets.has(target)) {
        return;
      }
      const rect = target.getBoundingClientRect();
      const size = [{ inlineSize: rect.width, blockSize: rect.height }];
      const entry = {
        target,
        contentRect: rect,
        borderBoxSize: size,
        contentBoxSize: size,
        devicePixelContentBoxSize: size,
      } as unknown as ResizeObserverEntry;
      this.#callback([entry], this);
    }
  }

  // jsdom does not implement IntersectionObserver either; observation
  // bookkeeping is enough for components (e.g. the Virtualizer) to construct
  // and manage observers. Entries never intersect on their own; tests deliver
  // visibility changes through triggerIntersectionObserver when needed.
  const intersectionObservers = new Set<MockIntersectionObserver>();
  class MockIntersectionObserver {
    observed = new Set<Element>();
    constructor(public callback: IntersectionObserverCallback) {
      intersectionObservers.add(this);
    }
    observe(target: Element): void {
      this.observed.add(target);
    }
    unobserve(target: Element): void {
      this.observed.delete(target);
    }
    disconnect(): void {
      this.observed.clear();
    }
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }

  const matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener(): void {},
    removeEventListener(): void {},
    addListener(): void {},
    removeListener(): void {},
    dispatchEvent(): boolean {
      return true;
    },
  })) as typeof window.matchMedia;

  const {
    maxTouchPoints = 0,
    platform = 'MacIntel',
    userAgent,
  } = options.navigator ?? {};
  // Bun defines globalThis.navigator as a non-writable accessor, so the
  // override has to go through defineProperty and be restored from the saved
  // property descriptor rather than plain assignment.
  const navigator = Object.create(dom.window.navigator) as Navigator;
  Object.defineProperties(navigator, {
    maxTouchPoints: {
      configurable: true,
      value: maxTouchPoints,
    },
    platform: {
      configurable: true,
      value: platform,
    },
    userAgent: {
      configurable: true,
      value: userAgent ?? dom.window.navigator.userAgent,
    },
  });

  // Bun has no requestAnimationFrame; back frames with setTimeout so renders
  // scheduled via rAF run on the macrotask queue and wait(0) can flush them.
  let nextFrameId = 0;
  const frames = new Map<number, ReturnType<typeof setTimeout>>();

  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: (contextId: string) => {
      if (contextId !== '2d') {
        return null;
      }
      return {
        font: '',
        measureText: (text: string) => ({ width: text.length * 8 }),
      };
    },
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: () => {},
  });

  const pointTargets = new Map<string, Element>();
  Object.defineProperty(dom.window.document, 'elementFromPoint', {
    configurable: true,
    value: (x: number, y: number): Element | null =>
      pointTargets.get(`${x},${y}`) ?? null,
  });

  Object.assign(globalThis, {
    addEventListener: dom.window.addEventListener.bind(dom.window),
    removeEventListener: dom.window.removeEventListener.bind(dom.window),
    postMessage: (message: unknown) => dom.window.postMessage(message, '*'),
    cancelAnimationFrame: (id: number) => {
      const timeout = frames.get(id);
      if (timeout != null) {
        clearTimeout(timeout);
        frames.delete(id);
      }
    },
    document: dom.window.document,
    Document: dom.window.Document,
    DocumentFragment: dom.window.DocumentFragment,
    Element: dom.window.Element,
    Event: dom.window.Event,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLCanvasElement: dom.window.HTMLCanvasElement,
    HTMLDivElement: dom.window.HTMLDivElement,
    HTMLElement: dom.window.HTMLElement,
    HTMLPreElement: dom.window.HTMLPreElement,
    HTMLStyleElement: dom.window.HTMLStyleElement,
    IntersectionObserver: MockIntersectionObserver,
    matchMedia,
    MouseEvent: dom.window.MouseEvent,
    MutationObserver: dom.window.MutationObserver,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    ShadowRoot: dom.window.ShadowRoot,
    PointerEvent: MockPointerEvent,
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = ++nextFrameId;
      const timeout = setTimeout(() => {
        frames.delete(id);
        callback(performance.now());
      }, 0);
      frames.set(id, timeout);
      return id;
    },
    ResizeObserver: MockResizeObserver,
    SVGElement: dom.window.SVGElement,
    SVGSVGElement: dom.window.SVGSVGElement,
    window: dom.window,
  });
  Object.assign(dom.window, {
    matchMedia,
    PointerEvent: MockPointerEvent,
    IntersectionObserver: MockIntersectionObserver,
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: navigator,
  });
  // Platform detection memoizes on first call; reset it so it re-runs against
  // the navigator just installed above rather than a value an earlier test
  // cached under a different platform.
  resetPlatformDetection();

  return {
    window: dom.window,
    async flushFrames() {
      await wait();
      await waitFor(() => frames.size === 0, { interval: 1 });
    },
    setElementFromPoint(x: number, y: number, element: Element): void {
      pointTargets.set(`${x},${y}`, element);
    },
    triggerIntersectionObserver(
      target: Element,
      isIntersecting: boolean
    ): void {
      for (const intersectionObserver of intersectionObservers) {
        if (!intersectionObserver.observed.has(target)) {
          continue;
        }
        intersectionObserver.callback(
          [{ isIntersecting, target } as IntersectionObserverEntry],
          intersectionObserver as unknown as IntersectionObserver
        );
      }
    },
    triggerResizeObserver(target: Element): void {
      for (const resizeObserver of resizeObservers) {
        resizeObserver.trigger(target);
      }
    },
    cleanup() {
      clearRenderQueue();
      i18n.__clearSubscribers();
      i18n.set();
      for (const timeout of frames.values()) {
        clearTimeout(timeout);
      }
      frames.clear();
      intersectionObservers.clear();
      resizeObservers.clear();

      for (const [key, value] of Object.entries(originalValues)) {
        if (value === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.assign(globalThis, { [key]: value });
        }
      }
      if (originalNavigatorDescriptor == null) {
        Reflect.deleteProperty(globalThis, 'navigator');
      } else {
        Object.defineProperty(
          globalThis,
          'navigator',
          originalNavigatorDescriptor
        );
      }
      dom.window.close();
    },
  };
}

export interface CreateRootOptions {
  width?: number;
  height?: number;
}

// Creates a scroll-container div with a stubbed scrollTo and a fixed
// bounding rect, since jsdom performs no layout. Appends it to document.body.
// Read registered ranges belonging to a surface, including its shadow roots,
// in document order so tests can inspect matches without decoration elements.
export function getSearchHighlightRanges(root: Node, current = false): Range[] {
  const names = current
    ? ['diffs-search-current']
    : ['diffs-search-match', 'diffs-search-current'];
  return names
    .flatMap((name) => [...(window.CSS.highlights.get(name) ?? [])] as Range[])
    .filter((range) => {
      let node: Node | null = range.startContainer;
      while (node != null) {
        if (node === root) return true;
        node =
          node.parentNode ??
          (node instanceof window.ShadowRoot ? node.host : null);
      }
      return false;
    })
    .sort((a, b) => {
      const aRoot = a.startContainer.getRootNode();
      const bRoot = b.startContainer.getRootNode();
      if (aRoot === bRoot)
        return a.compareBoundaryPoints(window.Range.START_TO_START, b);
      const aHost =
        aRoot instanceof window.ShadowRoot ? aRoot.host : a.startContainer;
      const bHost =
        bRoot instanceof window.ShadowRoot ? bRoot.host : b.startContainer;
      return (aHost.compareDocumentPosition(bHost) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0
        ? -1
        : 1;
    });
}

export function createRoot(options: CreateRootOptions = {}): HTMLDivElement {
  const { width = 1000, height = 800 } = options;
  const root = document.createElement('div');
  root.scrollTo = (scrollOptions?: ScrollToOptions | number, y?: number) => {
    root.scrollTop =
      typeof scrollOptions === 'number'
        ? (y ?? 0)
        : (scrollOptions?.top ?? root.scrollTop);
  };
  Object.defineProperty(root, 'clientHeight', {
    configurable: true,
    value: height,
  });

  Object.defineProperty(root, 'getBoundingClientRect', {
    value: () => ({
      bottom: height,
      height,
      left: 0,
      right: width,
      top: 0,
      width,
      x: 0,
      y: 0,
      toJSON() {
        return {};
      },
    }),
  });
  document.body.appendChild(root);
  return root;
}

// Poll the same clock as the code under test. In fake time the timeout
// below would never resolve unless the test advanced the clock itself.
export function wait(ms = 0): Promise<void> {
  if (jest.isFakeTimers()) {
    jest.advanceTimersByTime(ms);
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A missed readiness condition can leave later assertions inspecting stale
// rows. Report the predicate that expired, even if those assertions would pass.
export async function waitFor(
  predicate: () => boolean,
  { timeout = 1000, interval = 5 }: { timeout?: number; interval?: number } = {}
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${timeout}ms waiting for ${String(predicate)}`
      );
    }
    await wait(interval);
  }
}

// A file or unified diff has one column. A split diff edits the new file.
const editableColumn = '[data-code]:not([data-deletions]) > [data-content]';

export function findAdditionContent(
  container: HTMLElement
): HTMLElement | undefined {
  return (
    container.shadowRoot?.querySelector<HTMLElement>(editableColumn) ??
    undefined
  );
}

// The editor assigns contentEditable. jsdom does not mirror that property to
// the attribute, so an attribute-only poll always consumes its entire budget.
export async function waitForEditableContent(
  container: HTMLElement,
  selector: string = editableColumn
): Promise<HTMLElement> {
  let content: HTMLElement | null | undefined;
  await waitFor(
    () => {
      content = container.shadowRoot?.querySelector<HTMLElement>(selector);
      return (
        content?.contentEditable === 'true' ||
        content?.getAttribute('contenteditable') === 'true'
      );
    },
    { timeout: 2000, interval: 1 }
  );
  return content!;
}

export function dispatchScroll(root: HTMLElement): void {
  root.dispatchEvent(new window.Event('scroll'));
}

export function makeFile(name: string, lineCount = 20): FileContents {
  return {
    name,
    contents: Array.from(
      { length: lineCount },
      (_, index) => `line ${index + 1}`
    ).join('\n'),
  };
}

export function makeFileItem(
  id: string,
  lineCount = 20
): CodeViewItem<undefined> {
  return {
    id,
    type: 'file',
    file: makeFile(`${id}.ts`, lineCount),
  };
}

// CodeView skips renders until the shared highlighter loads. Files that assert
// right after a render call this in beforeAll, so they don't depend on an
// earlier test file having loaded it. CI file order changes between runs.
export function preloadTestHighlighter(): Promise<void> {
  return preloadHighlighter({
    themes: ['pierre-dark', 'pierre-light'],
    langs: ['typescript'],
  });
}

// Pushes items into the viewer and flushes the rAF-scheduled render pass.
export async function renderItems<LAnnotation, Caret>(
  viewer: CodeView<LAnnotation, Caret>,
  items: readonly CodeViewItem<LAnnotation>[]
): Promise<void> {
  viewer.setItems(items);
  viewer.render(true);
  await wait(0);
}
