'use client';

import { type FileTreeOptions, prepareFileTreeInput } from '@pierre/trees';
import { FileTree, useFileTree } from '@pierre/trees/react';
import { type CSSProperties, type SyntheticEvent, useState } from 'react';

import { useTreesDevSettings } from '../_components/TreesDevSettingsProvider';
import { useDemoInput } from '../_lib/useDemoInput';

interface Cases {
  title: string;
  hint: string;
  paths: readonly string[];
  rows?: number;
  flattened?: boolean;
  gitStatus?: FileTreeOptions['gitStatus'];
}

const comparisonFolder = 'app-component-library/layout/NavigationBar/';
const changedFile =
  'src/features/settings/preferences/appearance/selected-color-scheme.tsx';

const examples: Cases[] = [
  {
    title: 'Filenames & extensions',
    hint: 'Compare the final extension with the first few characters. Names under 5 characters stay in one piece. The extension cutoff is 10 characters.',
    paths: prepareFileTreeInput([
      'a',
      'a.ts',
      'ab.ts',
      'README',
      'Hello world',
      '.gitignore',
      '.environment.production.local',
      'archive.production.2026.tar.gz',
      'useFileTreeKeyboardNavigation.test.tsx',
      'GeneratedDeclarations.d.ts',
      'schema.1234567890',
      'schema.12345678901',
      'ends-in-a-dot.',
      'very-long-extensionless-identifier-v2',
    ]).paths,
  },
  {
    title: 'Flattened folders',
    hint: 'Compare the highlighted NavigationBar row. Per folder shortens each segment. Keep last favors NavigationBar. Whole path cuts off the end. At very narrow widths all three use a single ellipsis.',
    flattened: true,
    rows: 18,
    paths: prepareFileTreeInput([
      'src/ui/forms/index.ts',
      'components/layout/NavigationBar/index.tsx',
      `${comparisonFolder}index.tsx`,
      'v2/api/extra-long-generated-client-directory/index.ts',
      'workspace/packages/utility/functions/formatters/adapters/legacy/index.ts',
      'packages/really-long-component-directory/core/index.ts',
      'a/b/c/d/e/f/g/h/i/j/leaf.ts',
      'one/two/three/four/five/six/seven/eight/nine/ten/eleven/twelve/thirteen/leaf.ts',
      'application-configuration/build-tools/generated-artifacts/output.json',
    ]).paths,
  },
  {
    title: 'Glyph widths & whitespace',
    hint: 'Step through widths one pixel at a time. Check that spaces survive the split and letter edges stay clear.',
    paths: prepareFileTreeInput([
      'iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii.txt',
      'WWWWWWWWWWWWWWWWWWWWWWWW.txt',
      'iiWWiiWWiiWWiiWWiiWWiiWWiiWW.txt',
      'office-affinity-final-draft.pdf',
      '  leading and trailing  ',
      'one  two   three    four.txt',
      'hello world wide web',
      'report (2026) [final]!.md',
      'a-very-long-name-with-numbers-00123',
    ]).paths,
  },
  {
    title: 'Unicode & text direction',
    hint: 'Look for detached accents, split emoji, reordered brackets and reversed digits. Widen the trees to compare with the full path.',
    paths: prepareFileTreeInput([
      'cafe\u0301-cafe\u0301-cafe\u0301-cafe\u0301',
      'ab👩🏽‍💻xyz',
      'family-👨‍👩‍👧‍👦-2026',
      '🇯🇵🇨🇦🇮🇹🇬🇧🇰🇷🇧🇷',
      '日本語のとても長いファイル名です.ts',
      '사용자설정및환경구성파일.json',
      'إعدادات-المستخدم-الجديدة.ts',
      'קובץ-בדיקה-ארוך-123.txt',
      'ملف.الإعدادات',
      'report-(בדיקה)-2026.pdf',
    ]).paths,
  },
  {
    title: 'Indentation & Git status',
    hint: 'Check the space left beside status icons, including when a deeply nested label has no room. Try selection and keyboard focus on a translucent background.',
    rows: 10,
    paths: prepareFileTreeInput([
      changedFile,
      'src/features/settings/preferences/defaults.ts',
      'src/features/settings/index.ts',
      'src/features/index.ts',
      'src/index.ts',
    ]).paths,
    gitStatus: [
      { path: changedFile, status: 'modified' },
      {
        path: 'src/features/settings/preferences/defaults.ts',
        status: 'added',
      },
    ],
  },
];

type PreviewMode = Pick<
  FileTreeOptions,
  'nameTruncationPriority' | 'flattenedSegmentsTruncation'
> & { label: string };

const nameModes: PreviewMode[] = [
  { label: 'Keep end · Default', nameTruncationPriority: 'end' },
  { label: 'Keep start', nameTruncationPriority: 'start' },
];
const folderModes: PreviewMode[] = [
  { label: 'Per folder · Default', flattenedSegmentsTruncation: 'per-segment' },
  { label: 'Keep last', flattenedSegmentsTruncation: 'keep-last' },
  { label: 'Whole path', flattenedSegmentsTruncation: 'end' },
];

function Preview({
  example,
  mode,
  flatten,
  style,
}: {
  example: Cases;
  mode: PreviewMode;
  flatten: boolean;
  style: CSSProperties;
}) {
  const input = useDemoInput(example.paths);
  const { model } = useFileTree({
    ...input,
    initialExpansion: 'open',
    initialSelectedPaths:
      example.flattened === true
        ? [comparisonFolder]
        : example.gitStatus != null
          ? [changedFile]
          : undefined,
    flattenEmptyDirectories: flatten,
    nameTruncationPriority: mode.nameTruncationPriority,
    flattenedSegmentsTruncation: mode.flattenedSegmentsTruncation,
    gitStatus: example.gitStatus,
    renaming: true,
    dragAndDrop: true,
  });
  return (
    <div className="max-w-full min-w-0">
      <h3 className="mb-2 text-xs font-medium">{mode.label}</h3>
      <div className="overflow-auto rounded-lg border">
        <FileTree
          model={model}
          style={{
            ...style,
            height:
              (example.rows ?? example.paths.length) * model.getItemHeight() +
              16,
          }}
        />
      </div>
    </div>
  );
}

function Choice({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="grid gap-1 text-xs font-medium">
      {label}
      <select
        className="bg-background rounded border p-1.5 text-sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {choices.map((choice) => (
          <option key={choice}>{choice}</option>
        ))}
      </select>
    </label>
  );
}

export function TruncationDemoClient() {
  const { flattenEmptyDirectories } = useTreesDevSettings();
  const [folderReset, setFolderReset] = useState(0);
  const [width, setWidth] = useState(224);
  const [zoom, setZoom] = useState('100%');
  const [font, setFont] = useState('system-ui');
  const [size, setSize] = useState('13px');
  const [theme, setTheme] = useState('Light');
  const [path, setPath] = useState('');

  // Read the original path across the shadow boundary, including when the
  // browser has hidden most of the label or the user renamed a fixture.
  function inspect(event: SyntheticEvent) {
    for (const node of event.nativeEvent.composedPath()) {
      if (node instanceof HTMLElement && node.dataset.itemPath != null) {
        setPath(node.dataset.itemPath);
        return;
      }
    }
  }

  const style: CSSProperties & Record<`--${string}`, string> = {
    width,
    zoom,
    colorScheme: theme === 'Dark' ? 'dark' : 'light',
    '--trees-font-family-override': font,
    '--trees-font-size-override': size,
    ...(theme === 'Translucent' && {
      backgroundImage: 'linear-gradient(115deg, #fef3c7, #e0e7ff, #cdf5ef)',
      '--trees-bg-override': 'transparent',
      '--trees-bg-muted-override': 'rgb(80 70 160 / 15%)',
      '--trees-selected-bg-override': 'rgb(80 70 160 / 25%)',
      '--trees-selected-fg-override': '#30265d',
      '--trees-focus-ring-width-override': '2px',
    }),
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Truncation</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Resize all trees together. Hover or focus a row to see its full path.
          Reload to undo edits.
        </p>
      </header>
      <div className="bg-background z-20 rounded-xl border shadow-sm sm:sticky sm:top-2">
        <div className="flex flex-wrap items-end gap-4 p-4">
          <label className="grid min-w-40 flex-1 gap-1 text-xs font-medium">
            <span>
              Tree width <span className="ml-2 font-mono">{width} px</span>
            </span>
            <input
              className="h-8 w-full"
              type="range"
              aria-label="Tree width"
              min={48}
              max={720}
              value={width}
              onChange={(event) => setWidth(Number(event.target.value))}
            />
          </label>
          <Choice
            label="CSS zoom"
            choices={[
              '80%',
              '90%',
              '100%',
              '110%',
              '125%',
              '150%',
              '175%',
              '200%',
            ]}
            value={zoom}
            onChange={setZoom}
          />
          <Choice
            label="Font"
            choices={['system-ui', 'monospace', 'serif']}
            value={font}
            onChange={setFont}
          />
          <Choice
            label="Size"
            choices={['11px', '13px', '16px', '20px']}
            value={size}
            onChange={setSize}
          />
          <Choice
            label="Theme"
            choices={['Light', 'Dark', 'Translucent']}
            value={theme}
            onChange={setTheme}
          />
        </div>
        <div className="flex items-baseline gap-3 border-t px-4 py-2 text-xs">
          <span className="text-muted-foreground shrink-0">Full path</span>
          <code className="overflow-x-auto whitespace-pre" dir="ltr">
            {path === '' ? '—' : path}
          </code>
        </div>
      </div>
      {examples.map((example) => (
        <section
          key={example.title}
          id={example.flattened === true ? 'flattened-folders' : undefined}
          className="sm:scroll-mt-56 lg:scroll-mt-40"
          onPointerMove={inspect}
          onFocus={inspect}
          onKeyUp={inspect}
        >
          <h2 className="text-lg font-semibold">{example.title}</h2>
          <p className="text-muted-foreground mb-4 max-w-prose text-sm">
            {example.flattened === true && !flattenEmptyDirectories
              ? 'Enable Flatten Empty Dirs in the sidebar to compare these modes.'
              : example.hint}
          </p>
          {example.flattened === true && flattenEmptyDirectories && (
            <div className="mb-4 flex flex-wrap items-center gap-3 text-xs">
              <button
                type="button"
                className="bg-background rounded-md border px-3 py-1.5 font-medium"
                onClick={() => {
                  setWidth(248);
                  setFont('system-ui');
                  setSize('13px');
                  setZoom('100%');
                  setPath(comparisonFolder);
                  setFolderReset((count) => count + 1);
                }}
              >
                Show the difference
              </button>
              <span className="text-muted-foreground">
                Restores these folders at 248 px. Try dropping a file onto a
                folder or pressing F2 to rename.
              </span>
            </div>
          )}
          <div className="flex flex-wrap gap-4">
            {(example.flattened === true ? folderModes : nameModes).map(
              (mode) => (
                <Preview
                  key={`${flattenEmptyDirectories}-${mode.label}-${example.flattened === true ? folderReset : 0}`}
                  flatten={flattenEmptyDirectories}
                  example={example}
                  mode={mode}
                  style={style}
                />
              )
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
