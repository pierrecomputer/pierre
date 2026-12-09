// Browsers cap element heights. Keep the native spacer below that cap and
// translate between its pixels and the (possibly much taller) row layout.
export const MAX_SPACER_HEIGHT = 8_000_000;
const EDGE = 64_000;

interface ScrollSpace {
  nativeMax: number;
  logicalMax: number;
  lastTop: number;
  origin: number;
}
const spaces = new WeakMap<HTMLElement, ScrollSpace>();

// Preserve both ends pixel-for-pixel. Across the middle, a scrollbar jump
// should travel the same fraction of the native and logical ranges.
function translate(top: number, from: number, to: number): number {
  if (top <= EDGE) return top;
  if (top >= from - EDGE) return to - (from - top);
  return EDGE + ((top - EDGE) * (to - 2 * EDGE)) / (from - 2 * EDGE);
}

export function treeScrollTop(element: HTMLElement): number {
  return element.scrollTop + (spaces.get(element)?.origin ?? 0);
}

// Keep the fractional remainder in the origin even if the browser rounds
// scrollTop. Explicit focus and scrollToPath can then land on an exact row.
export function setTreeScrollTop(element: HTMLElement, top: number): void {
  const space = spaces.get(element);
  if (space == null) {
    element.scrollTop = top;
    return;
  }
  top = Math.max(0, Math.min(space.logicalMax, top));
  element.scrollTop = translate(top, space.logicalMax, space.nativeMax);
  space.lastTop = element.scrollTop;
  space.origin = top - space.lastTop;
}

// Keep wheel and touch deltas at their original speed. Recenter occasionally
// after sustained scrolling, or when additions change the scrollbar scale.
export function syncScrollSpace(
  element: HTMLElement,
  height: number,
  viewport: number
): number {
  let space = spaces.get(element);
  if (height <= MAX_SPACER_HEIGHT) {
    if (space != null) {
      const top = treeScrollTop(element);
      spaces.delete(element);
      element.scrollTop = Math.min(top, Math.max(0, height - viewport));
    }
    return 0;
  }

  const nativeMax = MAX_SPACER_HEIGHT - viewport;
  const logicalMax = height - viewport;
  const nativeTop = Math.max(0, Math.min(element.scrollTop, nativeMax));
  if (space == null) {
    space = { nativeMax, logicalMax, lastTop: nativeTop, origin: 0 };
    spaces.set(element, space);
  }
  const delta = nativeTop - space.lastTop;
  const jump = Math.abs(delta) > Math.max(4096, viewport * 4);
  const movedToEdge =
    nativeTop !== space.lastTop && (nativeTop === 0 || nativeTop === nativeMax);
  space.nativeMax = nativeMax;
  space.logicalMax = logicalMax;
  space.lastTop = nativeTop;
  if (jump || movedToEdge) {
    const mapped = translate(nativeTop, nativeMax, logicalMax) - nativeTop;
    // Local movement can leave the thumb ahead of or behind the scaled
    // position. Returning to that scale must never reverse a scroll delta.
    const previous = Math.max(
      0,
      Math.min(space.origin, logicalMax - nativeMax)
    );
    space.origin =
      delta > 0 ? Math.max(mapped, previous) : Math.min(mapped, previous);
  } else {
    const top = nativeTop + space.origin;
    const drift = translate(top, logicalMax, nativeMax) - nativeTop;
    if (
      top > logicalMax ||
      space.origin > logicalMax - nativeMax ||
      Math.abs(drift) > EDGE / 2 ||
      ((nativeTop < EDGE / 2 || nativeTop > nativeMax - EDGE / 2) &&
        Math.abs(drift) > 1)
    ) {
      setTreeScrollTop(element, top);
    }
  }
  return space.origin;
}
