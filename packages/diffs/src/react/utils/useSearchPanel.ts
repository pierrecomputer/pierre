'use client';

import {
  createElement,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import type { EditorOptions } from '../../edit';
import type { EditorType } from '../../editor/types';
import type { SearchSession } from '../../search';
import {
  createSearchPanelSlot,
  type SearchPanelSlot,
} from '../../search/SearchPanelSlot';
import type { SearchPanelRenderer } from '../types';

interface UseSearchPanelReturn<EType extends EditorType, LAnnotation, Caret> {
  editorOptions: EditorOptions<EType, LAnnotation, Caret> | undefined;
  portal: ReactNode;
}

// Give the standalone editor a slot to mount and React a portal into that slot.
export function useSearchPanel<EType extends EditorType, LAnnotation, Caret>(
  render: SearchPanelRenderer | undefined,
  editorOptions: EditorOptions<EType, LAnnotation, Caret> | undefined
): UseSearchPanelReturn<EType, LAnnotation, Caret> {
  const [panel, setPanel] = useState<SearchPanelSlot>();
  const mount = useCallback((search: SearchSession) => {
    const slot = createSearchPanelSlot(search, () => {
      setPanel((current) => (current?.search === search ? undefined : current));
    });
    setPanel(slot);
    return slot;
  }, []);
  return {
    editorOptions:
      render != null
        ? { ...editorOptions, renderSearchPanel: mount }
        : editorOptions,
    portal: renderSearchPanelPortal(panel, render),
  };
}

export function renderSearchPanelPortal(
  slot: SearchPanelSlot | undefined,
  render: SearchPanelRenderer | undefined
): ReactNode {
  if (slot == null || render == null) return null;
  const controls = render(slot.search, slot.inputRef);
  return createPortal(
    process.env.NODE_ENV === 'development'
      ? createElement(CheckedSearchPanel, { slot }, controls)
      : controls,
    slot.element
  );
}

interface CheckedSearchPanelProps {
  slot: SearchPanelSlot;
  children?: ReactNode;
}

// In development, check that a panel rendered in a portal attaches
// ref={search.panelRef} to the element around its Find and Replace controls.
function CheckedSearchPanel({ slot, children }: CheckedSearchPanelProps) {
  useLayoutEffect(() => slot.validateMount(), [slot]);
  return children;
}
