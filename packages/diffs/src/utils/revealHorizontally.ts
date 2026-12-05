// Reveal a match or caret in its code column. A caret includes horizontal
// padding so it stays clear of the gutter. Return false before layout so
// the caller can retry once the column mounts.
export function revealHorizontally(
  target: Range | HTMLElement,
  padding = 0
): boolean {
  const element =
    'startContainer' in target ? target.startContainer.parentElement : target;
  const code = element?.closest<HTMLElement>('[data-code]');
  if (code == null || code.clientWidth === 0) return false;
  if (code.scrollWidth <= code.clientWidth) return true;
  const rect = target.getBoundingClientRect();
  const viewport = code.getBoundingClientRect();
  const gutter = code.querySelector<HTMLElement>(':scope > [data-gutter]');
  const left =
    Math.max(
      viewport.left + code.clientLeft,
      gutter?.getBoundingClientRect().right ?? viewport.left
    ) + padding;
  const right = viewport.left + code.clientLeft + code.clientWidth - padding;
  const delta =
    rect.left < left || rect.width > right - left
      ? rect.left - left
      : Math.max(0, rect.right - right);
  code.scrollTo({ left: code.scrollLeft + delta, behavior: 'instant' });
  return true;
}
