'use client';

import { wasmEngine } from '@pierre/trees/wasm';
import { useSearchParams } from 'next/navigation';
import { useMemo } from 'react';

import { createPresortedPreparedInput } from './createPresortedPreparedInput';
import { getRequestedEngineMode } from './workloadMeta';

export function useDemoEngineMode() {
  const searchParams = useSearchParams();
  return getRequestedEngineMode({
    engine: searchParams.get('engine') ?? undefined,
  });
}

// Fixtures arrive in tree order. Both engines consume the same input, and
// the server preview always stays on JavaScript.
export function useDemoInput(paths: readonly string[]) {
  const engineMode = useDemoEngineMode();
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
