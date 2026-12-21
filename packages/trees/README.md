# @pierre/trees

Virtualized file trees for React and vanilla JavaScript, with server rendering,
ordered streaming and on-demand folder loading.

[Documentation](https://trees.software/docs) ·
[Release notes](https://github.com/pierrecomputer/pierre/blob/main/packages/trees/CHANGELOG.md)

Choose the entry points you need.

- `@pierre/trees` — vanilla model, mounting API, prepared input helpers, icons,
  theming, and core types
- `@pierre/trees/input` — prepared input helpers and the default comparator,
  without loading the store or renderer
- `@pierre/trees/react` — React hooks and `<FileTree model={...} />`
- `@pierre/trees/ssr` — preload helpers for declarative-shadow-DOM SSR
- `@pierre/trees/web-components` — custom-element registration side effect
- `@pierre/trees/wasm` — optional WebAssembly store
- `@pierre/trees/worker` — experimental compact listing builder for a dedicated
  worker

The tree renders inside a shadow root and keeps public state keyed by canonical
path strings, not internal numeric IDs.

## Install

```bash
pnpm add @pierre/trees
```

## Agent skill

Install the agent skill for this package with the
[Skills CLI](https://skills.sh/docs/cli):

```bash
npx skills add pierrecomputer/pierre --skill trees
```

## Vanilla usage

```ts
import { FileTree } from '@pierre/trees';

const mount = document.getElementById('mount')!;
mount.style.height = '320px';

const tree = new FileTree({
  flattenEmptyDirectories: true,
  initialExpansion: 'open',
  paths: ['README.md', 'src/index.ts', 'src/components/Button.tsx'],
  search: true,
});

tree.render({ containerWrapper: mount });
```

Common model methods include:

- `tree.add(path)`, `tree.move(fromPath, toPath)`, `tree.remove(path)`, and
  `tree.resetPaths(paths)`
- `tree.openSearch()`, `tree.setSearch(value)`, and `tree.closeSearch()`
- `tree.setGitStatus(entries)`, `tree.applyGitStatusPatch({ remove, set })` and
  `tree.setIcons(config)`
- `tree.getItem(path)`, `tree.getSelectedPaths()`, `tree.getFocusedPath()`, and
  `tree.scrollToPath(path, { focus: false })`
- `tree.cleanUp()`

## Expansion and search

Observe folder toggles with `onExpandedChange(path, expanded)`. Save a full
snapshot with `tree.getExpandedPaths()` and restore it with
`tree.setExpandedPaths(paths)`. Include parents to reveal nested folders.
Restoring a snapshot and toggling folders during a nonempty search do not emit
individual changes.

With `search: true`, set `searchBlurBehavior: 'keep'` to keep filtering when
focus leaves the field. Escape or `tree.closeSearch()` ends the session. Use
`labels.searchAriaLabel` for the input's accessible name and
`labels.folderLoading` and `labels.folderLoadError` for folder status text.

For an external search box, leave `search` off. Call
`tree.setSearch(input.value || null)` on input. The model filters without moving
focus to a built-in field. See
[keyboard shortcuts](https://trees.software/docs#navigate-selection-focus-and-search-keyboard-shortcuts)
for the built-in controls.

Use `stickyFolders: true` to keep ancestor rows visible while scrolling. Expand
the parents before selecting or scrolling to a nested file.
[Reveal a file](https://trees.software/docs#navigate-selection-focus-and-search-reveal-a-selected-file)

## Editing paths

Use `tree.batch(operations)` to apply several edits. Removing a nonempty folder
requires `{ recursive: true }`. A move to an occupied path throws by default.
Choose `collision: 'skip'` to leave both paths intact or `'replace'` for a file
or empty directory of the same kind. Observe all edits with
`tree.onMutation('*', listener)` and inspect `event.events` for batches.
[Examples and event fields](https://trees.software/docs#vanilla-api-editing-paths)

## Prepared input

Prepare large or frequently reloaded path lists once, then pass the prepared
result to `FileTree`.

```ts
import { FileTree, preparePresortedFileTreeInput } from '@pierre/trees';

const paths = ['src/', 'src/index.ts', 'README.md'];
const preparedInput = preparePresortedFileTreeInput(paths);

const tree = new FileTree({ preparedInput });
```

Use `prepareFileTreeInput(paths)` for unsorted input.
`preparePresortedFileTreeInput(paths)` trusts tree order without checking it. To
check order on raw paths, pass `{ paths, presorted: true }`. This skips sorting
and throws if the paths are out of order.

Pass `rootOrder` to pin top-level names in the order listed. For example, this
puts `src` above `docs` and keeps `app2.ts` before `app10.ts`.

```ts
import { FileTree } from '@pierre/trees';

const tree = new FileTree({
  paths: ['docs/intro.md', 'src/app10.ts', 'src/app2.ts'],
  rootOrder: ['src'],
});
```

Use exact names without a trailing slash. A name can refer to a file or a
folder, including one added later. Unlisted roots and all descendants keep their
usual order. The setting survives `resetPaths`. Prepare paths and feed
`streamPaths` in the same order you would use without pinned roots.

For other ordering rules, pass a custom `sort` to both `prepareFileTreeInput`
and `new FileTree`. Use `compareFileTreeEntries` from `@pierre/trees/input` as a
fallback for natural ordering. A nonempty `rootOrder` takes precedence at the
root. On its own it keeps fast batch insertion and ordered streams available.

## WebAssembly engine

For large presorted lists, opt into a synchronous WebAssembly path store. The
default entry point stays JavaScript-only.

```ts
import { FileTree, preparePresortedFileTreeInput } from '@pierre/trees';
import { wasmEngine } from '@pierre/trees/wasm';

const tree = new FileTree({
  engine: wasmEngine,
  preparedInput: preparePresortedFileTreeInput(paths),
});
```

The engine tries WebAssembly when building or resetting a tree from a nonempty
presorted prepared input with the default sort, including trees with
`rootOrder`. It uses JavaScript for other inputs and when the runtime or Content
Security Policy blocks WebAssembly. Compilation is lazy and the compiled module
is reused. Each tree owns its store, and its mutations stay on that store until
the next reset.

An empty tree that starts on JavaScript stays on JavaScript as paths stream in.
Choosing Wasm does not start a worker. Inspect `data-file-tree-engine` on the
mounted host to see whether the active store is `js` or `wasm`.

For React Server Components, pass the prepared data across the boundary and
import `wasmEngine` where the tree is created. The engine handle contains a
function and cannot be serialized.

### Transferable presorted input

When the source and the tree run in different contexts, encode once at the
source and transfer the payload. For paths already in memory on the main thread,
keep using `preparePresortedFileTreeInput(paths)`.

```ts
import {
  encodePresortedFileTreePaths,
  FileTree,
  preparePresortedFileTreeBytes,
} from '@pierre/trees';
import { wasmEngine } from '@pierre/trees/wasm';

const payload = encodePresortedFileTreePaths(['src/index.ts', 'README.md']);
// postMessage(payload, [payload.data]) uses the same transfer semantics.
const received = structuredClone(payload, { transfer: [payload.data] });
const preparedInput = preparePresortedFileTreeBytes(received, {
  transfer: true,
});
const tree = new FileTree({ engine: wasmEngine, preparedInput });
```

The receiver validates the format and copies the buffer by default.
`{ transfer: true }` takes ownership after validation and detaches the source
buffer. Reuse the prepared handle for synchronous resets. With eligible input,
Wasm copies whole records into its input buffer without materializing the path
list. JavaScript fallback, reading `.paths`, serializing the handle, or also
supplying raw `paths` decodes the list. Transfer the payload before preparing it
to keep the data in byte form.

`FileTreePathBytes` version 1 contains `version`, `pathCount`, and a fixed
`ArrayBuffer` called `data`. Every path ends with one LF byte, including the
final path. Zero paths use an empty buffer. A trailing slash in a path marks an
explicit directory. In UTF-8, encode LF, U+E000 and lone UTF-16 surrogates as
U+E000 followed by four lowercase hexadecimal digits for the original code unit.
Preserve all other characters, including U+FEFF.

The source must provide paths in default tree order, just as for presorted
strings. Preparation checks encoding, framing and count. It does not sort or
verify ordering. The store rejects duplicate paths during construction.

## Stream an ordered listing

Mount a small prefix and stream the rest. Each chunk must add new paths in
Trees' default order (directories first, natural sibling order), including
across chunk boundaries. Each chunk can contain up to 4,096 paths and 262,144
UTF-16 code units. Each path can have up to 256 nonempty segments. Existing
directories can serve as parents. This example has three files and one open
folder.

```ts
import { FileTree, type FileTreePathSource } from '@pierre/trees';

const model = new FileTree({
  paths: ['src/a.ts'],
  initialExpansion: 'open',
});
model.render({ containerWrapper: document.getElementById('mount')! });

const source: FileTreePathSource = async function* ({ after, signal }) {
  const listing = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
  const start = after == null ? 0 : listing.indexOf(after) + 1;
  if (!signal.aborted) yield listing.slice(start);
};
const run = model.streamPaths(source, {
  after: 'src/a.ts',
  estimatedVisibleRowCount: 4,
});
const result = await run.done;
```

The optional estimate reserves scroll space for the final visible rows,
including folders. It never creates selectable items. A distant jump waits for
the ordered stream to catch up. Without an estimate the range grows as paths
arrive. Both engines commit on the thread that owns the model. A source can
fetch and decode pages in a worker.

Call `run.cancel()` to stop. Check `result.status` for `complete`, `cancelled`
or `error`. Each result includes the number of paths committed by this run and
the last committed path. Resume the same listing with `after: result.lastPath`
and pass the estimate again if needed. Reset, move, removal and `cleanUp()` stop
the stream. Reconcile conflicting edits before resuming.

### Load a compact snapshot (experimental)

This requires a build that exports `@pierre/trees/worker`. Trees 1.4.0 doesn't
include it. See
[the worker guide](https://trees.software/docs#load-a-tree-in-a-worker-experimental)
for React and vanilla examples.

Use `loadCompactPaths` when the server can supply one complete listing in
default tree order. Start with a nonempty, fully loaded Wasm preview of at most
8,192 nodes. Custom sorts, pinned root order and connected folder loaders are
unsupported. The preview stays queryable during the build. The snapshot must
contain its exact prefix. A successful load publishes one reset and preserves
expansion, focus and selection. Invalid input leaves the preview intact.
Structural edits cancel the load.

```ts
import { FileTree, preparePresortedFileTreeInput } from '@pierre/trees';
import { wasmEngine } from '@pierre/trees/wasm';

const tree = new FileTree({
  engine: wasmEngine,
  preparedInput: preparePresortedFileTreeInput(['src/a.ts']),
});
const run = tree.loadCompactPaths(
  async function* () {
    yield new TextEncoder().encode(' /src\n!.a.ts\n!.b.ts\n');
  },
  { version: 1, pathCount: 2, nodeCount: 3 }
);
const result = await run.done;
if (result.status === 'error') throw result.error;
```

Each UTF-8 record contains the zero-based depth plus 32 as one ASCII byte, the
kind (`/` for a parent, `+` for an empty directory, `.` for a file), the
basename and LF. Emit each parent once before its descendants. Escape LF, lone
surrogates and U+E000 as U+E000 followed by four lowercase hex digits for that
UTF-16 code unit. Maximum depth is 94. Encoded paths must be shorter than 16 KiB
excluding the final directory slash. Supply nonempty chunks up to 256 KiB each,
totaling at most 128 MiB. `pathCount` counts files and empty directories.
`nodeCount` also counts their parents, excludes the root and must be at most 4
million. Verify any application-specific revision before ending the iterable.
`result.committed` counts paths added beyond the preview.

To build off-thread, supply `worker: { create, input }` in the options.
`create()` must return a new, trusted module worker from the same Trees release.
Its entry point sets `self.onmessage = compactWorker(readBytes)`, importing
`compactWorker` from `@pierre/trees/worker`. The worker's `readBytes(input)`
returns the same uncompressed listing as the ordinary source. The worker owns
shared Wasm memory until the handoff. Subsequent viewport reads are synchronous.
Without cross-origin isolation or shared memory, the ordinary source receives an
abort signal and the Wasm builder yields on the calling thread. Worker data
errors fail the load.

`tree.findFirstFile(query, signal)` searches the Wasm model in tree order,
including collapsed folders, without constructing the full path list. It returns
a path or `null` and rejects on cancellation or structural edits.

The demo's pre-hydration renderer is specific to the demo. If replacing your own
interactive preview, restore selection with `restoreSelection(paths, anchor)`
and call `render({ fileTreeContainer, preview: { scrollTop, hasFocus } })` on
first mount. This keeps pointer targets active during scrolling. Set model focus
before mounting and restore DOM focus if your preview owned it.

## Load folders on demand

Start with an empty directory in both `paths` and `unloadedDirectories`. Attach
a loader to fetch direct children when the folder opens.

```ts
const model = new FileTree({
  paths: ['src/'],
  unloadedDirectories: ['src/'],
});
const connection = model.loadOnExpand(async (directory, { cursor, signal }) => {
  const query = new URLSearchParams({ directory });
  if (cursor != null) query.set('cursor', cursor);
  const response = await fetch('/folders?' + query, { signal });
  if (!response.ok) throw new Error(response.statusText);
  return response.json();
});
```

Return full paths in `paths`, mark new empty folders in `unloadedDirectories`,
and omit `nextCursor` on the final page. Use `connection.retry(path)` to resume
a failed page. Disposing the connection keeps committed children but discards
cursors. Replaying those children on a new connection fails with duplicate
paths. Reset to an unloaded seed before restarting pagination, or fetch a
complete listing separately.

For manual pagination, use `model.beginChildLoad(path)` and `append(page)` on
the returned handle. For a complete, current listing of direct children, use
`model.replaceChildren(directory, { paths })`. Pass `null` for the root.
Retained folders keep their subtrees. Omitted children are removed recursively,
so never pass a single page of a larger listing.

The same methods are available on the model from `useFileTree()`. Start
client-side work in an effect and cancel the stream or dispose the connection in
its cleanup.

## React usage

```tsx
'use client';

import { FileTree, useFileTree } from '@pierre/trees/react';

export function Example({ paths }: { paths: string[] }) {
  const { model } = useFileTree({
    initialExpansion: 'open',
    paths,
    search: true,
  });

  return (
    <FileTree
      model={model}
      header={<strong>Project files</strong>}
      renderContextMenu={(item) => <div>Menu for {item.path}</div>}
      style={{ height: '320px' }}
    />
  );
}
```

`@pierre/trees/react` exports `FileTree`, `useFileTree`, `useFileTreeSearch`,
`useFileTreeSelection`, and `useFileTreeSelector`.

## SSR

```tsx
import { preloadFileTree } from '@pierre/trees/ssr';
import { FileTree, useFileTree } from '@pierre/trees/react';

const preloadedData = preloadFileTree({
  id: 'docs-tree',
  initialExpansion: 'open',
  paths: ['README.md', 'src/index.ts'],
  initialVisibleRowCount: 8,
});

export function HydratedTree() {
  const { model } = useFileTree({
    id: 'docs-tree',
    initialExpansion: 'open',
    paths: ['README.md', 'src/index.ts'],
    initialVisibleRowCount: 8,
  });

  return (
    <FileTree
      model={model}
      preloadedData={preloadedData}
      style={{ height: '240px' }}
    />
  );
}
```

For vanilla SSR, import `serializeFileTreeSsrPayload` from `@pierre/trees/ssr`.
Use `serializeFileTreeSsrPayload(preloadedData)` in an HTML response or
`serializeFileTreeSsrPayload(preloadedData, 'dom')` for DOM insertion.
[SSR and hydration](https://trees.software/docs#ssr)

## Styling

Use `density: 'compact'` for 24px rows with tighter spacing. A numeric
`density: 0.8` changes spacing and keeps the 30px default row height. Use
`itemHeight` to set a different height.
[Search CSS overrides](https://trees.software/docs#styling-and-theming-css-custom-property-families)

The host element and shadow root read CSS variables such as:

- `--trees-selected-bg-override`
- `--trees-border-color-override`
- `--trees-fg-override`
- `--trees-theme-*`

Translate a Shiki or VS Code theme into tree CSS with `themeToTreeStyles()`:

```ts
import { themeToTreeStyles } from '@pierre/trees';

const styles = themeToTreeStyles(theme);
```

If CSS variables are not enough, `unsafeCSS` injects raw CSS into the tree
shadow root:

```ts
const tree = new FileTree({
  paths,
  unsafeCSS: `
    button[data-type='item'][data-item-selected] {
      border-radius: 999px;
    }
  `,
});
```

Treat `unsafeCSS` as an escape hatch. Start with host styles, CSS variables, and
`themeToTreeStyles()` first.

Use `getRowAttributes(row)` to style rows based on application data.

```ts
const reviewed = new Set(['src/index.ts']);
const tree = new FileTree({
  paths,
  getRowAttributes: (row) =>
    reviewed.has(row.path) ? { 'data-reviewed': '' } : undefined,
  unsafeCSS: `
    [data-reviewed] [data-item-section='content'] {
      font-style: italic;
    }
  `,
});
```

Return string values or use `undefined` to omit an attribute. Names must start
with `data-` followed by a lowercase ASCII letter or digit, then lowercase
letters, digits or hyphens. Trees ignores other props and reserves `data-type`,
`data-flattened-truncation`, `data-item-*`, `data-file-tree-*`, `data-icon-*`
and `data-truncate-*`.

The callback runs during rendering, including server rendering and sticky
copies. Use the same data when hydrating. If external data changes, call
`tree.render({})` on the mounted model to refresh its rows. In React,
`useFileTree` keeps the original callback, so read changing data through a ref.

Import the web-components entry point only when you need the custom element
registration side effect:

```ts
import '@pierre/trees/web-components';
```

## Icons, git status, and composition

The root package exports icon, git-status, context-menu, drag/drop, mutation,
and row-decoration types. Directory paths end in `/`. Rename callbacks omit that
slash and report `isFolder`.

Use `icons.byPath` for exact, case-sensitive file overrides. Use `icons.folder`
and `icons.byFolderName` for a single glyph or an `{ open, closed }` pair. Set
`icons.set` explicitly to keep built-in file icons alongside custom sprites and
file rules. To exclude the standard and complete artwork from the bundle, enable
the `pierre-trees-minimal` resolution condition in both server and client
builds. [Icon configuration](https://trees.software/docs#icons)

```ts
const tree = new FileTree({
  composition: {
    contextMenu: {
      enabled: true,
    },
  },
  paths,
});
```

When the context menu is enabled without an explicit `triggerMode`, it defaults
to `'right-click'`. Set `triggerMode` to `'button'` or `'both'` for the
dedicated right-side action lane. In button-capable modes, `buttonVisibility`
defaults to `'when-needed'`; set it to `'always'` to show decorative per-row
affordances while the tree still uses one floating trigger button and one
slotted menu surface.

When rendering a menu in a portal, put `data-file-tree-context-menu-root="true"`
on the portaled menu so its clicks stay inside the menu. See
[context menu integration](https://trees.software/docs#rename-drag-and-trigger-item-actions-add-a-context-menu-as-an-optional-command-surface).

`renderRowDecoration` owns a flexible row lane. Built-in git status uses the
next fixed lane, so custom decoration content, git status, and the context-menu
affordance can appear on the same row.

A text decoration can include a `leadingIcon` before its text or colored
`parts`. For example, return
`{ leadingIcon: 'file-tree-icon-lock', text: 'Read only' }`. The icon is
decorative. Trees adds the `title` or, if blank, the `text` to the row’s
accessible name.

## Development

From anywhere in the repo:

```bash
moonx trees:test
moonx trees:test-e2e
moonx trees:benchmark
moonx trees:benchmark-file-tree-get-item
moonx trees:profile-file-tree
moonx trees:typecheck
moonx trees:build
```
