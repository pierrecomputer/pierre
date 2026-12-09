# Changelog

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
