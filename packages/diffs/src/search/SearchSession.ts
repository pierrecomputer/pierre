import type { SearchPanelState } from './index';
import type { SearchPanelContext } from './SearchPanelWidget';

interface SearchSessionActions extends SearchPanelContext {
  /**
   * Attach to the element wrapping all Find and Replace controls inside a portal.
   * This allows CodeView to properly manage focus changes.
   */
  panelRef(element: HTMLElement | null): void;
}

/** Actions and observable state for one opening of Find. */
export interface SearchSession extends SearchSessionActions {
  getSnapshot(): Readonly<SearchPanelState>;
  /** Listen for every new snapshot. Read getSnapshot() for the initial state. */
  subscribe(listener: (state: Readonly<SearchPanelState>) => void): () => void;
  /** Listen for changes to the selected value. Read getSnapshot() for its initial value. */
  subscribe<T>(
    selector: (state: Readonly<SearchPanelState>) => T,
    listener: (value: T) => void,
    isEqual?: (previous: T, next: T) => boolean
  ): () => void;
}

interface CreateSearchSessionReturn {
  session: SearchSession;
  publish(next: SearchPanelState): void;
  dispose(): void;
}

export function createSearchSession(
  initial: SearchPanelState,
  actions: SearchSessionActions
): CreateSearchSessionReturn {
  let snapshot = Object.freeze(initial);
  let active: SearchSessionActions | undefined = actions;
  const listeners = new Set<() => void>();
  const session: SearchSession = {
    panelRef: (element) => active?.panelRef(element),
    setState: (patch) => active?.setState(patch),
    navigate: (direction) => active?.navigate(direction),
    replace: () => active?.replace(),
    replaceAll: () => active?.replaceAll(),
    close: () => active?.close(),
    getSnapshot: () => snapshot,
    subscribe<T>(
      selectorOrListener: (state: Readonly<SearchPanelState>) => T,
      listener?: (value: T) => void,
      isEqual: (previous: T, next: T) => boolean = Object.is
    ) {
      if (listener == null) {
        return session.subscribe((state) => state, selectorOrListener);
      }
      if (active == null) return () => {};
      let selected = selectorOrListener(snapshot);
      const notify = () => {
        const next = selectorOrListener(snapshot);
        if (isEqual(selected, next)) return;
        selected = next;
        listener(next);
      };
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };

  return {
    session,
    publish(next: SearchPanelState) {
      if (active == null || sameState(snapshot, next)) return;
      snapshot = Object.freeze(next);
      for (const notify of listeners) {
        // A nested action may already have delivered a newer snapshot.
        if (snapshot !== next) break;
        notify();
      }
    },
    dispose() {
      active = undefined;
      listeners.clear();
    },
  };
}

function sameState(a: SearchPanelState, b: SearchPanelState): boolean {
  for (const key of Object.keys(b) as (keyof SearchPanelState)[]) {
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}
