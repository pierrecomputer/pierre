'use client';

import { wasmEngine } from '@pierre/trees/wasm';
import { useMemo } from 'react';

import { useTreesDevSettings } from '../_components/TreesDevSettingsProvider';
import { createPresortedPreparedInput } from './createPresortedPreparedInput';

// Fixtures arrive in tree order. Both engines consume the same input, and
// the server preview always stays on JavaScript.
export function useDemoInput(paths: readonly string[]) {
  const { engineMode } = useTreesDevSettings();
  return useMemo(
    () => ({
      engine:
        engineMode === 'wasm' && typeof window !== 'undefined'
          ? wasmEngine
          : undefined,
      paths: undefined,
      preparedInput: createPresortedPreparedInput(paths),
    }),
    [engineMode, paths]
  );
}
