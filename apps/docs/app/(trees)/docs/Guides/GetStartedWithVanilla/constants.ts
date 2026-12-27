import { docsCodeSnippet } from '@/lib/docsCodeSnippet';

export const VANILLA_QUICKSTART_INSTALL = docsCodeSnippet(
  'install.sh',
  `pnpm add @pierre/trees
# npm: npm install @pierre/trees
# bun: bun add @pierre/trees
# yarn: yarn add @pierre/trees`
);

export const VANILLA_QUICKSTART_MOUNT_PROJECT_TREE = docsCodeSnippet(
  'mount-project-tree.ts',
  `import { FileTree, type FileTreePreparedInput } from '@pierre/trees';

export function mountProjectTree(
  container: HTMLElement,
  preparedInput: FileTreePreparedInput
) {
  const fileTree = new FileTree({
    preparedInput,
    search: true,
    initialExpandedPaths: ['src', 'src/components'],
  });

  container.style.height = '320px';
  fileTree.render({ fileTreeContainer: container });
  return fileTree;
}`
);

export const VANILLA_QUICKSTART_IMPERATIVE_USAGE = docsCodeSnippet(
  'imperative-usage.ts',
  `const fileTree = new FileTree({
  paths: ['README.md', 'src/index.ts', 'src/components/Button.tsx'],
  initialExpandedPaths: ['src/'],
  search: true,
});

container.style.height = '320px';
fileTree.render({ fileTreeContainer: container });
fileTree.focusPath('src/index.ts');
const focusedPath = fileTree.getFocusedPath(); // 'src/index.ts'

fileTree.openSearch('button');
const matchingPaths = fileTree.getSearchMatchingPaths();
fileTree.getItem('src/components/Button.tsx')?.select();
const selectedPaths = fileTree.getSelectedPaths();`
);
