'use client';

import { WorkerPoolContext } from '@pierre/diffs/react';
import {
  getOrCreateWorkerPoolSingleton,
  type WorkerInitializationRenderOptions,
  type WorkerPoolManager,
  type WorkerPoolOptions,
} from '@pierre/diffs/worker';
import { type ReactNode, useState } from 'react';

import { themeController } from '@/components/themeController';
import { getPreferredDiffLib } from '@/lib/preferredDiffLib';
import { getPreferredHighlighter } from '@/lib/preferredHighlighter';
import { diffThemeProps } from '@/lib/theme/diffThemeProps';

// Files and diffs up to this many characters highlight on the main thread,
// where highlights finishes faster than a worker round trip.
const MAIN_THREAD_MAX_CHARACTERS = 100_000;

// Provides the diffs worker pool. With WebAssembly the pool runs highlights and
// keeps small files on the main thread. Without it highlights can't load, so
// the pool falls back to shiki-js and every highlight goes through a worker.
export function WorkerPoolProvider({ children }: { children: ReactNode }) {
  const [poolManager] = useState((): WorkerPoolManager | undefined => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    return getOrCreateWorkerPoolSingleton({
      poolOptions: getPoolOptions(),
      highlighterOptions: getHighlighterOptions(),
    });
  });
  return (
    <WorkerPoolContext.Provider value={poolManager}>
      {children}
    </WorkerPoolContext.Provider>
  );
}

function isMobileBrowser(): boolean {
  const navigator = global.navigator;
  if (navigator == null) {
    return false;
  }

  return (
    navigator.maxTouchPoints > 0 &&
    global.matchMedia?.('(max-width: 767px), (pointer: coarse)').matches ===
      true
  );
}

// Built lazily so the browser globals are only read when a pool is created.
function getPoolOptions(): WorkerPoolOptions {
  const isMobile = isMobileBrowser();
  return {
    poolSize: isMobile ? 1 : undefined,
    totalASTLRUCacheSize: isMobile ? 10 : 100,
    // The shiki-js fallback leaves this unset so every highlight goes through
    // a worker.
    mainThreadMaxCharacters:
      getPreferredHighlighter() === 'highlights'
        ? MAIN_THREAD_MAX_CHARACTERS
        : undefined,
    workerFactory() {
      return new Worker(
        new URL('@pierre/diffs/worker/worker.js', import.meta.url)
      );
    },
  };
}

// Start with the persisted theme so the viewer's first theme sync does not
// invalidate highlight tasks that were just queued against the pool.
function getHighlighterOptions(): WorkerInitializationRenderOptions {
  const { darkThemeName, lightThemeName, resolvedColorScheme } =
    themeController.getState();
  return {
    theme: diffThemeProps({
      colorScheme: resolvedColorScheme,
      darkThemeName,
      lightThemeName,
    }).theme,
    langs: [
      'cpp',
      'css',
      'go',
      'python',
      'rust',
      'sh',
      'swift',
      'tsx',
      'typescript',
      'zig',
    ],
    preferredDiffLib: getPreferredDiffLib(),
    preferredHighlighter: getPreferredHighlighter(),
  };
}
