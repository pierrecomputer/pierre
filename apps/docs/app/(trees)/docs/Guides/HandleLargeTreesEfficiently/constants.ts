import { docsCodeSnippet } from '@/lib/docsCodeSnippet';

export const LARGE_TREES_LOAD_WORKSPACE_TREE = docsCodeSnippet(
  'load-workspace-tree.ts',
  `import { preparePresortedFileTreeInput } from '@pierre/trees';

export async function loadWorkspaceTree() {
  const sortedPaths = await fetchSortedWorkspacePaths();
  return preparePresortedFileTreeInput(sortedPaths);
}`
);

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
  `import { FileTree, preparePresortedFileTreeInput } from '@pierre/trees';
import { wasmEngine } from '@pierre/trees/wasm';
import { readSnapshot } from './snapshot';

export function mountTree(container: HTMLElement) {
  const model = new FileTree({
    engine: wasmEngine,
    preparedInput: preparePresortedFileTreeInput(['src/a.ts']),
    initialExpansion: 'open',
  });
  model.render({ fileTreeContainer: container });
  const url = '/tree-v1.txt';
  const run = model.loadCompactPaths(
    ({ signal }) => readSnapshot(url, signal),
    {
      version: 1, pathCount: 2, nodeCount: 3,
      worker: {
        input: url,
        create: () => new Worker(new URL('./tree.worker.ts', import.meta.url), {
          type: 'module',
        }),
      },
    }
  );
  void run.done.then((result) => {
    if (result.status === 'error') console.error(result.error);
  });
  return () => {
    run.cancel();
    model.cleanUp();
  };
}`,
  { disableFileHeader: false }
);

export const LARGE_TREES_VIRTUALIZATION_KNOBS = docsCodeSnippet(
  'virtualization-knobs.tsx',
  `const { model } = useFileTree({
  preparedInput,
  initialVisibleRowCount: 14,
  itemHeight: 30,
  overscan: 8,
});`
);
