import { docsCodeSnippet } from '@/lib/docsCodeSnippet';

export const COMPACT_SNAPSHOT_SOURCE = docsCodeSnippet(
  'snapshot.ts',
  `export async function* readSnapshot(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) {
    throw new Error('Snapshot request failed (' + response.status + ')');
  }
  const reader = response.body.getReader();
  const limit = 256 * 1024;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      for (let i = 0; i < value.length; i += limit) {
        yield value.subarray(i, i + limit);
      }
    }
  } finally {
    await reader.cancel();
  }
}`,
  { disableFileHeader: false }
);

export const COMPACT_SNAPSHOT_WORKER = docsCodeSnippet(
  'tree.worker.ts',
  `import { compactWorker } from '@pierre/trees/worker';
import { readSnapshot } from './snapshot';

self.onmessage = compactWorker((url) => {
  if (typeof url !== 'string') throw new Error('Expected a snapshot URL');
  return readSnapshot(url);
});`,
  { disableFileHeader: false }
);

export const COMPACT_SNAPSHOT_CLIENT = docsCodeSnippet(
  'tree.ts',
  `import { type FileTree, preparePresortedFileTreeInput } from '@pierre/trees';
import { wasmEngine } from '@pierre/trees/wasm';
import { readSnapshot } from './snapshot';

export const preview = {
  engine: wasmEngine,
  preparedInput: preparePresortedFileTreeInput(['src/a.ts']),
  initialExpansion: 'open',
} as const;

export function loadTree(model: FileTree) {
  const url = '/tree-v1.txt';
  const run = model.loadCompactPaths(
    ({ signal }) => readSnapshot(url, signal),
    {
      version: 1,
      pathCount: 2,
      nodeCount: 3,
      worker: {
        input: url,
        create: () =>
          new Worker(new URL('./tree.worker.ts', import.meta.url), {
            type: 'module',
          }),
      },
    }
  );
  void run.done.then((result) => {
    if (result.status === 'error') console.error(result.error);
  });
  return () => run.cancel();
}`,
  { disableFileHeader: false }
);

export const COMPACT_SNAPSHOT_REACT = docsCodeSnippet(
  'ProjectTree.tsx',
  `'use client';

import { FileTree, useFileTree } from '@pierre/trees/react';
import { useEffect } from 'react';

import { loadTree, preview } from './tree';

export function ProjectTree() {
  const { model } = useFileTree(preview);
  useEffect(() => loadTree(model), [model]);
  return <FileTree model={model} style={{ height: 320 }} />;
}`,
  { disableFileHeader: false }
);

export const COMPACT_SNAPSHOT_VANILLA = docsCodeSnippet(
  'mountTree.ts',
  `import { FileTree } from '@pierre/trees';
import { loadTree, preview } from './tree';

export function mountTree(container: HTMLElement) {
  const model = new FileTree(preview);
  container.style.height = '320px';
  model.render({ fileTreeContainer: container });
  const cancel = loadTree(model);
  return () => {
    cancel();
    model.cleanUp();
  };
}`,
  { disableFileHeader: false }
);
