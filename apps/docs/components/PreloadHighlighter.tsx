'use client';
import { preloadHighlighter } from '@pierre/diffs';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

import { getPreferredHighlighter } from '@/lib/preferredHighlighter';

export function PreloadHighlighter() {
  // Preloading here could conflict with the playground's selected backend.
  // Streaming demos don't highlight code. Let their worker and UI use the
  // bandwidth and CPU that loading themes and language grammars would take.
  const pathname = usePathname();
  const skipPreload =
    pathname.startsWith('/playground') || pathname === '/trees-dev/streaming';
  useEffect(() => {
    if (skipPreload) return;
    void preloadHighlighter({
      preferredHighlighter: getPreferredHighlighter(),
      themes: [
        'pierre-dark',
        'pierre-dark-soft',
        'pierre-light',
        'pierre-light-soft',
      ],
      langs: ['zig', 'rust', 'typescript', 'tsx', 'bash'],
    }).catch((error: unknown) => console.error(error));
  }, [skipPreload]);
  return null;
}
