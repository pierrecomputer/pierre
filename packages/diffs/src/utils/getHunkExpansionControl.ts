import type { ExpansionDirections } from '../types';

export type HunkExpansionControl = ExpansionDirections | 'label' | 'all';

// Identify the control before Shift or a label click changes the direction
// passed to expandHunk. The label and the two-way icon both expand both ways.
export function getHunkExpansionControl(
  element: HTMLElement
): HunkExpansionControl | undefined {
  if (element.hasAttribute('data-unmodified-lines')) {
    return 'label';
  }
  if (!element.hasAttribute('data-expand-button')) {
    return undefined;
  }
  if (element.hasAttribute('data-expand-up')) {
    return 'up';
  }
  if (element.hasAttribute('data-expand-down')) {
    return 'down';
  }
  return element.hasAttribute('data-expand-all-button') ? 'all' : 'both';
}
