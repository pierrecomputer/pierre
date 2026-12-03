import type { SearchPanelView } from './SearchPanelWidget';
import type { SearchSession } from './SearchSession';

/** Stable destination for controls rendered by a framework during one Find session. */
export interface SearchPanelSlot {
  element: HTMLElement;
  search: SearchSession;
  inputRef: (node: HTMLInputElement | null) => void;
}

// Focus can be requested before the framework has committed the input.
// Attaching the input fulfills that request once, without waiting for a frame.
export function createSearchPanelSlot(
  search: SearchSession,
  onCleanup?: () => void
): SearchPanelSlot & SearchPanelView {
  let input: HTMLInputElement | null = null;
  let focusPending = false;
  const focus = () => {
    focusPending = input == null;
    input?.focus({ preventScroll: true });
    input?.select();
  };
  return {
    element: document.createElement('div'),
    search,
    inputRef(node) {
      input = node;
      if (node != null && focusPending) focus();
    },
    focus,
    cleanup() {
      focusPending = false;
      input = null;
      onCleanup?.();
    },
  };
}
