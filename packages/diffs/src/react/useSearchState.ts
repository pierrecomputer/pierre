'use client';

import { useEffect, useMemo, useSyncExternalStore } from 'react';

import type { SearchPanelState, SearchSession } from '../search';

type Snapshot = Readonly<SearchPanelState>;
type Selector<T> = (state: Snapshot) => T;
type Equality<T> = (previous: T, next: T) => boolean;

const selectSnapshot = (state: Snapshot) => state;

/** Subscribe a component to the full state of the open panel. */
export function useSearchState(search: SearchSession): Snapshot;
/** Subscribe a component to the value its selector derives from the open panel. */
export function useSearchState<T>(
  search: SearchSession,
  selector: Selector<T>,
  isEqual?: Equality<T>
): T;
export function useSearchState(
  search: SearchSession,
  selector: Selector<unknown> = selectSnapshot,
  isEqual: Equality<unknown> = Object.is
): unknown {
  const store = useMemo(() => createSelectionStore(search), [search]);
  const read = useMemo(
    () => store.reader(selector, isEqual),
    [store, selector, isEqual]
  );
  const value = useSyncExternalStore(store.subscribe, read, read);
  useEffect(() => store.commit(value), [store, value]);
  return value;
}

// Each selector gets its own cache for concurrent renders. A new inline
// selector can reuse the last committed value when its result compares equal.
function createSelectionStore<T>(search: SearchSession) {
  let committed: { value: T } | undefined;
  return {
    subscribe: (notify: () => void) => search.subscribe(notify),
    commit(value: T) {
      committed = { value };
    },
    reader(selector: Selector<T>, isEqual: Equality<T>) {
      let cached: { snapshot: Snapshot; value: T } | undefined;
      return () => {
        const snapshot = search.getSnapshot();
        if (cached?.snapshot === snapshot) return cached.value;
        const next = selector(snapshot);
        const previous = cached ?? committed;
        const value =
          previous != null && isEqual(previous.value, next)
            ? previous.value
            : next;
        cached = { snapshot, value };
        return value;
      };
    },
  };
}
