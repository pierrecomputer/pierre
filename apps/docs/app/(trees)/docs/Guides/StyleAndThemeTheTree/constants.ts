import { docsCodeSnippet } from '@/lib/docsCodeSnippet';

export const STYLE_THEME_HOST_STYLING = docsCodeSnippet(
  'host-styling.tsx',
  `<FileTree
  model={model}
  className="h-96 rounded-xl border"
  style={{
    backgroundColor: 'var(--panel)',
    borderColor: 'var(--border)',
  }}
/>`
);

export const STYLE_THEME_CSS_VARIABLES = docsCodeSnippet(
  'css-variables.tsx',
  `<FileTree
  model={model}
  style={
    {
      '--trees-selected-bg-override':
        'color-mix(in oklab, var(--accent) 24%, transparent)',
      '--trees-bg-muted-override':
        'color-mix(in oklab, var(--accent) 12%, transparent)',
      '--trees-focus-ring-color-override': 'var(--accent)',
    } as React.CSSProperties
  }
/>`
);

export const STYLE_THEME_TO_TREE_STYLES = docsCodeSnippet(
  'theme-to-tree-styles.tsx',
  `import { themeToTreeStyles } from '@pierre/trees';

const treeStyles = themeToTreeStyles(theme);

<FileTree
  model={model}
  style={
    {
      ...treeStyles,
      '--trees-selected-bg-override':
        'color-mix(in oklab, var(--accent) 28%, transparent)',
    } as React.CSSProperties
  }
/>;`
);

export const STYLE_THEME_UNSAFE_CSS = docsCodeSnippet(
  'unsafe-css.ts',
  `const fileTree = new FileTree({
  paths,
  getRowAttributes: (row) =>
    row.path.endsWith('.test.ts') ? { 'data-test-file': '' } : undefined,
  unsafeCSS: \`
    [data-type="item"][data-test-file][data-item-focused] {
      font-style: italic;
    }
  \`,
});`
);
