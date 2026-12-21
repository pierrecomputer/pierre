# Changelog

## 1.5.0

### Experimental loading and search

- Use `loadCompactPaths()` to keep a small Wasm preview interactive while Trees
  builds a complete index from a compact snapshot. On cross-origin isolated
  pages, use `compactWorker` from `@pierre/trees/worker` to build the index in a
  dedicated worker. Without isolation, Trees builds on the main thread. See the
  [worker guide](https://trees.software/docs#load-a-tree-in-a-worker-experimental)
  for React and vanilla examples.
- When replacing a custom preview, use `restoreSelection()` to restore selected
  paths and the Shift-click anchor. Pass `preview` to `render()` to preserve the
  scroll position and mount the focused row.
- Use `findFirstFile()` on a Wasm tree to find the first matching file, even
  inside collapsed folders, without changing the current filter.

## 1.4.0

- Pin top-level files or folders with `rootOrder: ['src', 'README.md']`.
  Unlisted roots and descendants keep their usual order. Pinned names stay in
  place as paths arrive or reset.
- Git status updates do less work on long paths and files in the same directory.
  Existing calls to `setGitStatus()` and `applyGitStatusPatch()` benefit
  automatically.

## 1.3.0

### Row customization and sorting

- Use `getRowAttributes(row)` to add string-valued `data-*` attributes to rows,
  including sticky copies. Combine them with Trees' selection and focus
  selectors in `unsafeCSS`.
- Add a `leadingIcon` to a text decoration returned by `renderRowDecoration`.
  When a multipart decoration has a spoken summary, screen readers announce the
  summary once.
- Import path preparation helpers from `@pierre/trees/input` without loading the
  renderer or either path store. Use `compareFileTreeEntries` from that entry
  point or the package root to preserve natural, folders-first ordering within a
  custom sort. Initial folder expansion now respects custom ordering.

### Large and remote trees

- Save and restore folder expansion without listing every file in either engine.
  Short Shift-click selections no longer build the full row list.
- Adding paths skips remapping existing selections. Folder refreshes that only
  add children can update search results incrementally.
- Moving a folder preserves pending expansion requests for its descendants.
  Disposing a loader during the first loading notification prevents the request
  from starting.

### Interaction fixes

- Resetting paths ends drags and temporary renames. Canceling a rename can no
  longer remove an item that replaced the original at the same path.
- Shift-click ignores a selection anchor hidden by search. Nearest-item focus
  respects visible siblings and their sort order.
- Setting `composition.contextMenu.enabled` to `false` disables the menu even
  when callbacks are present. React's `renderContextMenu` prop still enables the
  menu for that view.
- In Firefox, the menu button follows the row under a stationary pointer after
  scrolling stops. Keyboard focus keeps priority until the pointer moves.

## 1.2.0

### Large and remote trees

- Render a preview and append ordered paths with `streamPaths()`. Streams
  support backpressure, cancellation and resume. Use `estimatedVisibleRowCount`
  to reserve scroll space while the listing arrives.
- Mark empty folders in `unloadedDirectories`. Fetch pages with
  `loadOnExpand()`, retry failed requests, or publish direct children with
  `beginChildLoad()`. Ready pages for visible, open folders take priority
  between stream commits. A retry after a move resumes after the last committed
  page.
- Refresh a folder with `replaceChildren(directory, listing)`, or pass `null`
  for the root. Supply a complete listing of direct children. Missing entries
  are removed in one batch, and an empty listing clears the folder. Retained
  folders keep their children, expansion and load state.
- Opt into `wasmEngine` from `@pierre/trees/wasm` for nonempty presorted
  prepared input with the default sort. JavaScript remains the default and
  fallback. Transfer presorted data with `encodePresortedFileTreePaths()` and
  `preparePresortedFileTreeBytes()`. Prepared input can cross a React Server
  Component boundary. Import the engine on the client.
- Save and restore expansion with `getExpandedPaths()` and `setExpandedPaths()`.
  Observe individual toggles with `onExpandedChange`. Temporary toggles during
  search stay out of saved expansion.
- Reduce rendering work and layout shifts while scrolling. Rows and pinned
  folders that stay in view skip redundant renders. Large scroll jumps reuse row
  buttons.

### Icons, search and accessibility

- Override file icons by exact path with `icons.byPath`. Use `icons.folder` and
  `icons.byFolderName` for static or open/closed folder icons.
- Update built-in artwork to `@pierre/vscode-icons` 0.0.14. The complete icon
  set now uses the package's MCP artwork and `.mcp` file association. Enable the
  `pierre-trees-minimal` resolution condition to omit the standard and complete
  artwork.
- Set `searchBlurBehavior: 'keep'` to keep filtering after focus leaves the
  input. Search survives resets. Most file additions update matches
  incrementally, including when the query matches a parent folder.
- Name the search field with `labels.searchAriaLabel` and localize folder
  loading and failure messages. Screen readers announce row annotations and Git
  status. Ignored folders, including flattened chains, still indicate explicitly
  changed descendants. Context menu names agree across triggers.

### Fixes

- Prevent a WebKit crash when selecting rows with multiple trees on the page.
  Keep context menu button clicks on the button in WebKit.
- Prevent a click from selecting a different file if scrolling or an edit
  changes the row under the pointer before the mouse button is released.
- Treat paths beneath a file as missing in the JavaScript engine. Looking up
  such a path no longer throws when the child name exists elsewhere in the tree.
- Escape directory names in focus-guide CSS to prevent style injection.
- Keep row projection bounded during navigation, resets and edits. Preserve
  depth-based expansion when moving folders and reach the last row even when the
  tree exceeds the browser's scroll height limit.
- Validate inline renames without listing the whole tree. Preserve literal `f::`
  prefixes in filenames. The exported `FLATTENED_PREFIX` is deprecated.
- Preserve custom element registration when bundling a side-effect-only import
  of `@pierre/trees/web-components`.

## 1.1.1

- Speed up `FileTree.add()` and `FileTree.batch()` when adding many paths to the
  same directory in sorted order. With the default sort, `FileTree.batch()` also
  handles out-of-order additions more efficiently.
  [#1357](https://github.com/pierrecomputer/pierre/pull/1357)

## 1.1.0

- Use the browser's native ellipsis for file and folder names. It follows the
  text color and works on translucent backgrounds. The gap after an ellipsis can
  vary with the width of the hidden letters.
- Set `nameTruncationPriority` to `'start'` to favor the beginning of a name.
  The default, `'end'`, favors the extension or the end of the name.
- Flattened folders still truncate individually by default. Set
  `flattenedSegmentsTruncation` to `'keep-last'` to shorten parents first or
  `'end'` to truncate the whole path. Very narrow rows and chains longer than 12
  folders use a single ellipsis.
- Flattened folder labels and context-menu names now read `a/b`. CSS keeps 2 px
  on each side of the slash. Canonical paths are unchanged, and screen readers
  get the full name even when the text is clipped.

### Upgrading custom styles

If you use `unsafeCSS`, remove overrides for the retired `--truncate-*`
properties. Row decorations now sit inside the content section. Select
`[data-item-section='decoration']` without requiring it to be a direct child of
the row.

## 1.0.0

- Move `@pierre/trees` out of beta into its first stable release.
- Support React 18.3.1 and React 19, vanilla rendering, and SSR hydration
  through the four public entry points: `@pierre/trees`, `@pierre/trees/react`,
  `@pierre/trees/ssr`, and `@pierre/trees/web-components`.
- Remove the beta notice from the documentation overview.
