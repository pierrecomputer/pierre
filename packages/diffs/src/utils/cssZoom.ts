import { getFirefoxVersion } from './platform';

// Convert between viewport rectangles and layout pixels. Before standardized
// CSS zoom, Chromium and Safari already returned unscaled rectangles.
export function getCSSZoom(element: Element): number {
  return element.currentCSSZoom ?? 1;
}

// Firefox 126–140 included CSS zoom in ResizeObserver box sizes.
// https://bugzilla.mozilla.org/show_bug.cgi?id=1967762
export function observedLayoutSize(target: Element, size: number): number {
  const version = getFirefoxVersion();
  return version >= 126 && version < 141 ? size / getCSSZoom(target) : size;
}

// Preserve fractional rows without caching floating-point noise from zoom.
export function layoutHeight(
  element: Element,
  zoom: number = getCSSZoom(element)
): number {
  const measured = element.getBoundingClientRect().height;
  if (zoom === 1) {
    return measured;
  }
  const height = measured / zoom;
  const rounded = Math.round(height);
  return Math.abs(height - rounded) < 0.0001 ? rounded : height;
}

// A zoomed grid track can differ from its configured height by a fraction
// of a layout pixel. Keep ordinary rows out of the per-line exception cache.
export function rowHeightDelta(measured: number, standard: number): number {
  const delta = measured - standard;
  return Math.abs(delta) < 1 / 32 ? 0 : delta;
}
