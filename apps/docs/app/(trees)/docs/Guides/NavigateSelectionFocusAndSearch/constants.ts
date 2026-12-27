import { docsCodeSnippet } from '@/lib/docsCodeSnippet';

export const NAVIGATE_REACT_SEARCH = docsCodeSnippet(
  'search-panel.tsx',
  `import {
  FileTree,
  useFileTree,
  useFileTreeSearch,
  useFileTreeSelection,
} from '@pierre/trees/react';

export function SearchPanel({ paths }: { paths: readonly string[] }) {
  const { model } = useFileTree({
    paths,
    search: false,
    fileTreeSearchMode: 'hide-non-matches',
  });
  const selectedPaths = useFileTreeSelection(model);
  const search = useFileTreeSearch(model);

  return (
    <div className="space-y-3">
      <label className="block">
        <span>Search</span>
        <input
          value={search.value}
          onChange={(event) => search.setValue(event.target.value || null)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') search.close();
            if (event.key === 'ArrowDown') search.focusNextMatch();
            if (event.key === 'ArrowUp') search.focusPreviousMatch();
          }}
        />
      </label>
      <p>{selectedPaths.length} selected</p>
      <FileTree model={model} style={{ height: 320 }} />
    </div>
  );
}`
);

export const NAVIGATE_VANILLA_SEARCH = docsCodeSnippet(
  'vanilla-search.ts',
  `const fileTree = new FileTree({
  paths,
  search: false,
  fileTreeSearchMode: 'hide-non-matches',
});

container.style.height = '320px';
fileTree.render({ fileTreeContainer: container });
searchInput.addEventListener('input', () => {
  fileTree.setSearch(searchInput.value || null);
});
searchInput.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    searchInput.value = '';
    fileTree.closeSearch();
  }
});`
);
