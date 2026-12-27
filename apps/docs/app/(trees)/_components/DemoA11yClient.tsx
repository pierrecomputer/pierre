'use client';

import { IconFolders, IconTableRowHeader } from '@pierre/icons';
import {
  FileTree,
  type FileTreePreloadedData,
  useFileTree,
} from '@pierre/trees/react';
import { type CSSProperties, useState } from 'react';

import { sampleFileList } from '../_lib/demo-data';
import { TREE_NEW_VIEWPORT_HEIGHTS } from '../_lib/dimensions';
import { getDefaultFileTreePanelClass } from './tree-examples/demo-data';
import { TreeExampleSection } from './tree-examples/TreeExampleSection';
import { FeatureHeader } from '@/components/FeatureHeader';
import { ShortcutKeys } from '@/components/Shortcut';
import { ButtonGroup, ButtonGroupItem } from '@/components/ui/button-group';

const a11yStyle: CSSProperties = {
  colorScheme: 'dark',
  height: TREE_NEW_VIEWPORT_HEIGHTS.a11y,
};
const PRESELECTED_PATH = 'package.json';

interface KeyboardShortcut {
  // Keys shown in order, each as its own `<kbd>`; the last is the main key.
  keys: readonly string[];
  description: string;
  // When true, lead with the platform modifier (Cmd on macOS, Ctrl elsewhere),
  // resolved client-side by `ShortcutKeys`.
  mod?: boolean;
}

const KEYBOARD_SHORTCUTS: readonly KeyboardShortcut[] = [
  { keys: ['↑', '↓'], description: 'Move focus between items' },
  { keys: ['→'], description: 'Expand folder or focus next row' },
  { keys: ['←'], description: 'Collapse folder or move to parent' },
  {
    keys: ['Enter', 'Space'],
    description: 'Select focused item; toggle folder',
  },
  {
    keys: ['Space'],
    mod: true,
    description: 'Add or remove focused item from selection',
  },
  { keys: ['a–z'], description: 'Start a search' },
  {
    keys: ['Tab'],
    description: 'Focus in/out of tree, between search and tree',
  },
];

interface DemoA11yClientProps {
  preloadedData: FileTreePreloadedData;
}

export function DemoA11yClient({ preloadedData }: DemoA11yClientProps) {
  const [mobileView, setMobileView] = useState<'tree' | 'shortcuts'>('tree');
  const { model } = useFileTree({
    flattenEmptyDirectories: true,
    id: 'file-tree-a11y-demo',
    initialExpandedPaths: ['src', 'src/components'],
    initialSelectedPaths: [PRESELECTED_PATH],
    paths: sampleFileList,
    search: true,
    initialVisibleRowCount: TREE_NEW_VIEWPORT_HEIGHTS.a11y / 30,
  });

  return (
    <TreeExampleSection>
      <FeatureHeader
        id="a11y"
        title="Accessible from the start"
        description={
          <>
            Trees manages keyboard focus and exposes each row’s level, position
            and sibling count to screen readers.{' '}
            <a
              className="inline-link"
              href="/docs#navigate-selection-focus-and-search-keyboard-shortcuts"
            >
              All keyboard shortcuts
            </a>
          </>
        }
      />
      <ButtonGroup
        className="md:hidden"
        value={mobileView}
        onValueChange={(value) => setMobileView(value as 'tree' | 'shortcuts')}
      >
        <ButtonGroupItem value="tree">
          <IconFolders /> Tree
        </ButtonGroupItem>
        <ButtonGroupItem value="shortcuts">
          <IconTableRowHeader /> Shortcuts
        </ButtonGroupItem>
      </ButtonGroup>
      <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2">
        <div className={mobileView === 'tree' ? undefined : 'hidden md:block'}>
          <FileTree
            className={getDefaultFileTreePanelClass()}
            model={model}
            preloadedData={preloadedData}
            style={a11yStyle}
          />
        </div>
        <div
          className={
            mobileView === 'shortcuts'
              ? 'overflow-hidden rounded-lg border border-[var(--color-border)]'
              : 'hidden overflow-hidden rounded-lg border border-[var(--color-border)] md:block'
          }
        >
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50 border-b border-[var(--color-border)]">
                <th className="px-4 py-2.5 text-left font-medium">Key</th>
                <th className="px-4 py-2.5 text-left font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {KEYBOARD_SHORTCUTS.map(({ keys, mod, description }) => (
                <tr
                  key={keys.join('+')}
                  className="border-b border-[var(--color-border)] last:border-b-0"
                >
                  <td className="px-4 py-2">
                    <ShortcutKeys keys={keys} mod={mod} />
                  </td>
                  <td className="text-muted-foreground px-4 py-2">
                    {description}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </TreeExampleSection>
  );
}
