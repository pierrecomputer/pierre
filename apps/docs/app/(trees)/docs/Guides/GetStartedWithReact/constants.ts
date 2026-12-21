import { docsCodeSnippet } from '@/lib/docsCodeSnippet';

export const REACT_QUICKSTART_INSTALL = docsCodeSnippet(
  'install.sh',
  `pnpm add @pierre/trees
# npm: npm install @pierre/trees
# bun: bun add @pierre/trees
# yarn: yarn add @pierre/trees`
);

export const REACT_QUICKSTART_PROJECT_TREE = docsCodeSnippet(
  'project-tree.tsx',
  `import { FileTree, useFileTree } from '@pierre/trees/react';
import type { FileTreePreparedInput } from '@pierre/trees';

interface ProjectTreeProps {
  preparedInput: FileTreePreparedInput;
}

export function ProjectTree({ preparedInput }: ProjectTreeProps) {
  const { model } = useFileTree({
    preparedInput,
    search: true,
    initialExpandedPaths: ['src', 'src/components'],
  });

  return (
    <FileTree
      model={model}
      className="rounded-lg border"
      style={{ height: '320px' }}
    />
  );
}`
);

export const REACT_QUICKSTART_SEARCHABLE_TREE = docsCodeSnippet(
  'searchable-tree.tsx',
  `import {
  FileTree,
  useFileTree,
  useFileTreeSearch,
  useFileTreeSelection,
} from '@pierre/trees/react';

export function SearchableTree({ paths }: { paths: readonly string[] }) {
  const { model } = useFileTree({
    paths,
    fileTreeSearchMode: 'hide-non-matches',
    search: false,
  });
  const selectedPaths = useFileTreeSelection(model);
  const search = useFileTreeSearch(model);

  return (
    <div className="space-y-3">
      <input
        value={search.value}
        onChange={(event) => search.setValue(event.target.value || null)}
        aria-label="Search files"
        placeholder="Search files"
        onKeyDown={(event) => {
          if (event.key === 'Escape') search.close();
        }}
      />
      <p>{selectedPaths.length} item(s) selected.</p>
      <FileTree model={model} style={{ height: 320 }} />
    </div>
  );
}`
);
