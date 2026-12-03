'use client';

import { type ReactNode, useCallback, useState } from 'react';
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
  return createPortal(render(slot.search, slot.inputRef), slot.element);
}
