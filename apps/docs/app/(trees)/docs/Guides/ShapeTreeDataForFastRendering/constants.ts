import { docsCodeSnippet } from '@/lib/docsCodeSnippet';

export const SHAPE_TREE_DATA_PREPARE_LOADER = docsCodeSnippet(
  'load-project-tree-input.ts',
  `import { prepareFileTreeInput } from '@pierre/trees/input';

export async function loadProjectTreeInput(projectId: string) {
  const paths = await fetchProjectPaths(projectId);

  return prepareFileTreeInput(paths);
}`
);

export const SHAPE_TREE_DATA_REACT_TREE = docsCodeSnippet(
  'react-tree.tsx',
  `import { FileTree, useFileTree } from '@pierre/trees/react';
import type { FileTreePreparedInput } from '@pierre/trees';

export function ReactTree({
  preparedInput,
}: {
  preparedInput: FileTreePreparedInput;
}) {
  const { model } = useFileTree({ preparedInput });
  return <FileTree model={model} style={{ height: '320px' }} />;
}`
);

export const SHAPE_TREE_DATA_VANILLA_MOUNT = docsCodeSnippet(
  'mount-vanilla-tree.ts',
  `import { FileTree, type FileTreePreparedInput } from '@pierre/trees';

export function mountVanillaTree(
  container: HTMLElement,
  preparedInput: FileTreePreparedInput
) {
  const fileTree = new FileTree({ preparedInput });
  container.style.height = '320px';
  fileTree.render({ fileTreeContainer: container });
  return fileTree;
}`
);

export const SHAPE_TREE_DATA_PROJECT_EXPLORER = docsCodeSnippet(
  'project-explorer.ts',
  `import { FileTree } from '@pierre/trees';

const fileTree = new FileTree({
  paths: ['docs/intro.md', 'src/app10.ts', 'src/app2.ts', 'README.md'],
  rootOrder: ['src', 'README.md'],
  stickyFolders: true,
  initialExpandedPaths: ['src/'],
});

const host = document.getElementById('project-tree');
if (host) {
  host.style.height = '320px';
  fileTree.render({ fileTreeContainer: host });
}`
);

export const SHAPE_TREE_DATA_PRESORTED = docsCodeSnippet(
  'presorted.ts',
  `import { preparePresortedFileTreeInput } from '@pierre/trees';

const preparedInput = preparePresortedFileTreeInput([
  'src/components/Button.tsx',
  'src/index.ts',
  'README.md',
]);`
);
