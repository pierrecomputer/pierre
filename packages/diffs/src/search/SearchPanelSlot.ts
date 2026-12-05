import type { MountedSearchPanelView } from './SearchPanelWidget';
import type { SearchSession } from './SearchSession';

/** Stable destination for controls rendered by a framework during one Find session. */
export interface SearchPanelSlot {
  element: HTMLElement;
  search: SearchSession;
  inputRef: (node: HTMLInputElement | null) => void;
  validateMount(): void;
}

interface MountedSearchPanelSlot
  extends SearchPanelSlot, MountedSearchPanelView {}

// If Find opens before React mounts the controls, focus the input as soon
// as React attaches its ref and, for a portal, the panel ref.
export function createSearchPanelSlot(
  search: SearchSession,
  onCleanup?: () => void
): MountedSearchPanelSlot {
  let input: HTMLInputElement | null = null;
  const element = document.createElement('div');
  let controls: HTMLElement | null = null;
  let closed = false;
  let focusPending = false;
  // React attaches child refs before parent refs. Wait until the input belongs
  // to the registered controls so the panel owns the initial focus event.
  const applyFocus = () => {
    if (
      !focusPending ||
      input == null ||
      !(controls ?? element).contains(input)
    )
      return;
    focusPending = false;
    const target = input;
    target.focus({ preventScroll: true });
    if (target.matches(':focus')) {
      target.select();
    }
  };
  return {
    element,
    search,
    onPanelElementChange(node) {
      controls = node;
      applyFocus();
    },
    inputRef(node) {
      if (closed) return;
      input = node;
      applyFocus();
    },
    validateMount() {
      if (closed) return;
      if (
        (controls == null && element.firstElementChild == null) ||
        (input != null && !(controls ?? element).contains(input))
      ) {
        throw new Error(
          'Render the Find controls when the search panel opens. If you use a portal, attach ref={search.panelRef} to the element around its Find and Replace controls.'
        );
      }
    },
    focus() {
      if (closed) return;
      focusPending = true;
      applyFocus();
    },
    cleanup() {
      closed = true;
      focusPending = false;
      controls = null;
      input = null;
      onCleanup?.();
    },
  };
}
