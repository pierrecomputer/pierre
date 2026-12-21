# Core API

This reference lists every export from `@pierre/trees` and every public
`FileTree` member.

## Contents

- [Runtime values](#runtime-values)
- [`FileTree` members](#filetree-members)
- [Choosing options](#choosing-options)
- [Configuration and state types](#configuration-and-state-types)
- [Async listings and engines](#async-listings-and-engines)
- [Experimental worker loading](#experimental-worker-loading)
- [Mutation types](#mutation-types)
- [Interaction types](#interaction-types)
- [Presentation types](#presentation-types)
- [Constants](#constants)

## Runtime values

| Export                          | Kind     | Purpose                                                           |
| ------------------------------- | -------- | ----------------------------------------------------------------- |
| `FileTree`                      | Class    | Owns the tree model, renders it, and exposes path-based controls. |
| `compareFileTreeEntries`        | Function | Compares entries in default folder-first, natural order.          |
| `prepareFileTreeInput`          | Function | Prepares and optionally sorts a path list for reuse.              |
| `preparePresortedFileTreeInput` | Function | Prepares a path list that already has final order.                |
| `encodePresortedFileTreePaths`  | Function | Encodes presorted paths into transferable bytes.                  |
| `preparePresortedFileTreeBytes` | Function | Validates bytes for synchronous construction or reset.            |
| `preloadFileTree`               | Function | Creates server-rendered tree markup and hydration data.           |
| `serializeFileTreeSsrPayload`   | Function | Joins an SSR payload into one host markup string.                 |
| `themeToTreeStyles`             | Function | Maps a resolved theme to tree host CSS properties.                |
| `getBuiltInSpriteSheet`         | Function | Gets the SVG sprite for a built-in icon set.                      |
| `createFileTreeIconResolver`    | Function | Creates an icon resolver from an icon configuration.              |

For workers or servers, import the comparator and the four input helpers from
`@pierre/trees/input` to avoid loading the renderer.

## `FileTree` members

| Member                                                        | Purpose                                                     |
| ------------------------------------------------------------- | ----------------------------------------------------------- |
| `new FileTree(options)`                                       | Creates a model from paths or prepared input.               |
| `FileTree.LoadedCustomComponent`                              | Reports whether the file-tree custom element module loaded. |
| `render(props)`                                               | Mounts the tree into a wrapper or host element.             |
| `hydrate(props)`                                              | Attaches the model to preloaded host markup.                |
| `unmount()`                                                   | Removes the mounted view and keeps the model.               |
| `cleanUp()`                                                   | Removes the view and destroys model resources.              |
| `getFileTreeContainer()`                                      | Gets the mounted host element.                              |
| `getItem(path)`                                               | Gets a path handle or `null`.                               |
| `getVisibleCount()`, `getVisibleRows(start, end)`             | Reads committed visible rows. Both endpoints are inclusive. |
| `getFocusedIndex()`                                           | Gets the focused row's visible index.                       |
| `focusFirstItem()`, `focusLastItem()`                         | Moves focus to an end of the committed range.               |
| `focusNextItem()`, `focusPreviousItem()`, `focusParentItem()` | Moves focus relative to the current row.                    |
| `getExpandedPaths()`, `setExpandedPaths(paths)`               | Reads or replaces the expansion state.                      |
| `loadCompactPaths(source, options)`                           | Builds a compact Wasm index (experimental).                 |
| `findFirstFile(query, signal)`                                | Finds the first file in Wasm tree order (experimental).     |
| `restoreSelection(paths, anchor)`                             | Restores selection and the range anchor (experimental).     |
| `streamPaths(source, options?)`                               | Appends an ordered listing in cancellable batches.          |
| `loadOnExpand(loader)`                                        | Fetches pages for open unloaded directories.                |
| `markDirectoryUnloaded(path)`                                 | Marks a known empty folder for later loading.               |
| `beginChildLoad(path)`                                        | Gets a manual child-page handle.                            |
| `replaceChildren(directory, listing)`                         | Applies a complete listing of direct children.              |
| `getDirectoryLoadState(path)`                                 | Reads the current directory load state.                     |
| `setLabels(labels?)`                                          | Replaces label overrides.                                   |
| `getFocusedItem()`                                            | Gets the focused item handle or `null`.                     |
| `getFocusedPath()`                                            | Gets the focused path or `null`.                            |
| `getSelectedPaths()`                                          | Gets the selected paths.                                    |
| `getComposition()`                                            | Gets the current header and context-menu configuration.     |
| `getItemHeight()`                                             | Gets the resolved row height.                               |
| `getDensityFactor()`                                          | Gets the resolved density factor.                           |
| `subscribe(listener)`                                         | Subscribes to model changes.                                |
| `focusPath(path)`                                             | Focuses a path.                                             |
| `focusNearestPath(path)`                                      | Focuses and returns the nearest available path.             |
| `scrollToPath(path, options?)`                                | Scrolls to a visible row and focuses it by default.         |
| `add(path)`                                                   | Adds one path.                                              |
| `remove(path, options?)`                                      | Removes one path.                                           |
| `move(from, to, options?)`                                    | Moves one path.                                             |
| `batch(operations)`                                           | Applies several path mutations together.                    |
| `resetPaths(paths, options?)`                                 | Replaces the full path set.                                 |
| `onMutation(type, handler)`                                   | Subscribes to mutation events.                              |
| `setSearch(value)`                                            | Sets or clears the search query.                            |
| `openSearch(initialValue?)`                                   | Opens the search session.                                   |
| `closeSearch()`                                               | Closes the search session.                                  |
| `isSearchOpen()`                                              | Tests whether search is open.                               |
| `getSearchValue()`                                            | Gets the search query.                                      |
| `getSearchMatchingPaths()`                                    | Gets paths that match the query.                            |
| `focusNextSearchMatch()`                                      | Focuses the next search match.                              |
| `focusPreviousSearchMatch()`                                  | Focuses the previous search match.                          |
| `startRenaming(path?, options?)`                              | Starts inline rename and reports whether it started.        |
| `setGitStatus(status?)`                                       | Replaces all git status entries.                            |
| `applyGitStatusPatch(patch)`                                  | Applies a partial git status update.                        |
| `setIcons(icons?)`                                            | Replaces the icon configuration.                            |
| `setComposition(composition?)`                                | Replaces header and context-menu configuration.             |

## Choosing options

Use these settings with `new FileTree`, `useFileTree` or `preloadFileTree`. See
[all options](https://trees.software/docs#shared-concepts-shared-option-groups).

- For small lists pass `paths`. For a large unsorted list pass `preparedInput`
  from `prepareFileTreeInput`. Use `preparePresortedFileTreeInput` only for
  known tree order. It trusts the input. Raw `paths` with `presorted: true`
  check order and throw on unsorted input, including on reset.
- Use `rootOrder: ['src', 'README.md']` to pin exact top-level names without
  slashes. Keep the original unpinned order in prepared and streamed data. Pins
  survive resets and work with Wasm. A custom `sort` requires JavaScript and
  disables `streamPaths`. Use the same comparator for preparation and
  construction. `compareFileTreeEntries` supplies the default ordering.
- Set `initialExpansion` to `'closed'`, `'open'` or a depth. Supply
  `initialExpandedPaths` and `initialSelectedPaths` to restore specific paths.
  Set `flattenEmptyDirectories: false` to split single-child chains.
  `stickyFolders: true` pins visible ancestors during scrolling.
- Use `search: true` for the built-in field. For a custom field leave it off,
  call `setSearch(query || null)` and observe `onSearchChange`. Use
  `initialSearchQuery` for an initial filter. `fileTreeSearchMode` defaults to
  `'hide-non-matches'` and also accepts `'collapse-non-matches'` and
  `'expand-matches'`. `searchFakeFocus` draws a demo ring only.
- Subscribe to `onSelectionChange` or inspect a `getItem(path)` handle with
  `isDirectory()`, `isSelected()`, `isFocused()` or directory-only
  `isExpanded()`. Open parents before `scrollToPath`. Clear any search hiding
  the item.
- Use a stable `id` and matching settings when hydrating. Give the host a
  height. `initialVisibleRowCount` budgets the first render and `overscan`
  extends the rendered window. `density` presets set height and spacing. Numeric
  density changes spacing alone. Set `itemHeight` for custom heights.
- Keep extensions visible with `nameTruncationPriority: 'end'` (default) or
  preserve the start with `'start'`. `flattenedSegmentsTruncation` accepts
  `'per-segment'` (default), `'keep-last'` or `'end'`.
- Use `getRowAttributes` and `unsafeCSS` for row styling. Use
  `renderRowDecoration` for badges and `gitStatus` for repository state. See
  [the interaction recipe](recipe-interactions.md).

## Configuration and state types

| Export                     | Purpose                                                         |
| -------------------------- | --------------------------------------------------------------- |
| `FileTreeOptions`          | Defines input, behavior, rendering, and presentation options.   |
| `FileTreePreparedInput`    | Holds a reusable prepared path list.                            |
| `FileTreeInitialExpansion` | Selects closed (default), open, or depth-based expansion.       |
| `FileTreeSortComparator`   | Compares two path entries.                                      |
| `FileTreeSortEntry`        | Describes one path for a sort comparator.                       |
| `FileTreeRenderOptions`    | Configures row height, row count, overscan, and sticky folders. |
| `FileTreeRenderProps`      | Selects the wrapper or existing host for `render`.              |
| `FileTreeHydrationProps`   | Selects the host for `hydrate`.                                 |
| `FileTreeVisibleRow`       | Describes one visible tree row.                                 |
| `FileTreeItemHandle`       | Represents a file or directory item.                            |
| `FileTreeFileHandle`       | Controls one file item.                                         |
| `FileTreeDirectoryHandle`  | Controls one directory item and its expansion.                  |
| `FileTreeListener`         | Defines a model subscription callback.                          |
| `FileTreeSsrPayload`       | Holds the host and shadow markup for server output.             |

## Async listings and engines

Import the following types from `@pierre/trees`.

- `FileTreePathSource` receives `{ signal, after }` and returns an async
  iterable of arrays in strictly increasing default tree order. Each chunk adds
  new paths. Existing directories can serve as parents.
- `FileTreePathStreamOptions` accepts `after` and `estimatedVisibleRowCount`.
  Count visible folders as well as files. Only the view reserves space.
- `FileTreePathStream` exposes `cancel()` and `done`. The
  `FileTreePathStreamResult` reports status, committed count and last path. On
  error, inspect `error`. Resume the same listing after `lastPath`.
- `FileTreeChildLoader` receives a directory and `{ cursor, signal }`. A
  `FileTreeChildPageResult` adds an optional `nextCursor` to a
  `FileTreeChildPage` of direct child paths and optional `unloadedDirectories`.
  `FileTreeLoadConnection` exposes `retry(path)` and `dispose()`. Retry on the
  same connection to resume a failed page. Disposing discards cursors and keeps
  committed children. Before replaying a partial listing on a new connection,
  reset to an unloaded seed or fetch a complete listing separately and apply it
  with `replaceChildren()`.
- `FileTreeChildLoad` exposes `signal`, `append(page)`, `complete()` and
  `fail(message?)`. `FileTreeDirectoryLoadState` is `unloaded`, `loading`,
  `loaded` or `error`. Mark known empty folders in `unloadedDirectories`.
- Use `append(page)` for new entries only. Pass a complete, current listing to
  `replaceChildren(directory, listing)`, with `null` for the root. Missing
  children are removed recursively. Retained folders keep their subtrees and
  load state. An empty listing clears the folder.
- Pass `onExpandedChange(path, expanded)` to track individual toggles. Bulk
  restores and toggles during a nonempty query do not emit these callbacks.
- To reveal an unloaded file, connect the loader and clear any search. Add every
  ancestor to the current expansion with `setExpandedPaths()`. Check
  `getItem(path)` now and on model updates. Once the file exists and its parents
  are open, unsubscribe and call `scrollToPath(path)`. Stop waiting if the
  listing fails, omits the file or the user cancels.
- Set `searchBlurBehavior: 'keep'` to keep filtering after typing and blur.
  Escape or `closeSearch()` ends the session. Use `labels.searchAriaLabel` for
  the accessible name of the field. `FileTreeLabelsOption` overrides entries in
  `FileTreeLabels`, including `folderLoading` and `folderLoadError`.

Import `wasmEngine` from `@pierre/trees/wasm` and pass it as the
`FileTreeEngine` option `engine`. Use a nonempty presorted prepared input with
the default sort. Unsupported inputs and environments use JavaScript. The engine
is selected at construction or reset. Both engines commit streamed paths on the
model's thread. `FileTreePathBytes` is the transferable payload for a complete
presorted listing.

## Experimental worker loading

Check the installed package first. Trees 1.4.0 does not include
`@pierre/trees/worker` or these experimental methods. Prefer `streamPaths` for
incremental updates. For a full snapshot, follow the
[worker example and format](https://trees.software/docs#load-a-tree-in-a-worker-experimental).

- Use `loadCompactPaths(source, options)` with a nonempty, fully loaded Wasm
  preview up to 8,192 nodes. The snapshot must include that prefix. Omit
  `rootOrder`, custom sorting and connected folder loaders.
- `FileTreeCompactSource` takes `{ signal }` and yields uncompressed byte
  chunks. `FileTreeCompactOptions` specifies `version: 1`, `nodeCount`,
  `pathCount`, optional `estimatedVisibleRowCount` and optional
  `worker: { create, input }`. Create a new trusted worker from the same build.
  In it, use `self.onmessage = compactWorker(readBytes)` from
  `@pierre/trees/worker`. Without shared memory, the ordinary source runs on the
  main thread. Check `run.done` for errors. A failed load retains the preview.
- `await model.findFirstFile(query, signal)` searches the available Wasm index,
  including closed folders. It returns a path or `null` and can reject on edits
  or cancellation.
- Only for a custom interactive preview, call `restoreSelection(paths, anchor)`
  and `focusPath(path)` before
  `render({ fileTreeContainer, preview: { scrollTop, hasFocus } })`. Restore DOM
  focus separately if the preview owned it.

## Mutation types

`remove(path, { recursive: true })` deletes a nonempty directory.
`move(from, to, { collision })` defaults to `'error'`. `'skip'` preserves both
paths. `'replace'` requires a destination of the same kind and refuses nonempty
directories. For `batch`, use `{ type: 'add', path }`,
`{ type: 'remove', path, recursive }` or
`{ type: 'move', from, to, collision }`. `onMutation('*', listener)` returns an
unsubscribe function. Inspect `event.operation` and process `event.events` for a
batch.

| Export                              | Purpose                                                        |
| ----------------------------------- | -------------------------------------------------------------- |
| `FileTreeMutationHandle`            | Defines the public path mutation methods.                      |
| `FileTreeBatchOperation`            | Describes one add, remove, or move in a batch.                 |
| `FileTreeCollisionStrategy`         | Selects error, replace, or skip behavior for a move collision. |
| `FileTreeMoveOptions`               | Configures move collision behavior.                            |
| `FileTreeRemoveOptions`             | Configures recursive removal.                                  |
| `FileTreeResetOptions`              | Configures a path reset and optional prepared input.           |
| `FileTreeResetPreparedOptions`      | Configures a reset that uses prepared input.                   |
| `FileTreeMutationEvent`             | Represents any mutation event.                                 |
| `FileTreeMutationSemanticEvent`     | Represents an add, remove, move, or reset event.               |
| `FileTreeMutationEventType`         | Names a mutation operation.                                    |
| `FileTreeMutationEventForType`      | Selects the event shape for an operation name.                 |
| `FileTreeMutationEventInvalidation` | Describes the state invalidation from a mutation.              |
| `FileTreeAddEvent`                  | Describes one add result.                                      |
| `FileTreeRemoveEvent`               | Describes one remove result.                                   |
| `FileTreeMoveEvent`                 | Describes one move result.                                     |
| `FileTreeResetEvent`                | Describes one reset result.                                    |
| `FileTreeBatchEvent`                | Describes one batch result.                                    |

## Interaction types

| Export                            | Purpose                                            |
| --------------------------------- | -------------------------------------------------- |
| `FileTreeSelectionChangeListener` | Receives the selected path list.                   |
| `FileTreeExpandedChangeListener`  | Receives a folder path and its new expanded state. |
| `FileTreeSearchChangeListener`    | Receives the current search query.                 |
| `FileTreeSearchSessionHandle`     | Defines search session methods.                    |
| `FileTreeSearchMode`              | Selects how nonmatching rows appear.               |
| `FileTreeSearchBlurBehavior`      | Selects search behavior after focus leaves.        |
| `FileTreeScrollOffset`            | Selects top, center, or nearest scroll alignment.  |
| `FileTreeScrollToPathOptions`     | Configures focus and alignment for `scrollToPath`. |
| `FileTreeDragAndDropConfig`       | Configures drag rules and completion callbacks.    |
| `FileTreeDropTarget`              | Describes the current drop target.                 |
| `FileTreeDropContext`             | Describes dragged paths and their target.          |
| `FileTreeDropResult`              | Describes the completed move or batch operation.   |
| `FileTreeRenamingConfig`          | Configures rename rules and callbacks.             |
| `FileTreeRenamingItem`            | Describes the item offered to a rename rule.       |
| `FileTreeRenameEvent`             | Describes a completed rename.                      |

## Presentation types

| Export                             | Purpose                                                     |
| ---------------------------------- | ----------------------------------------------------------- |
| `FileTreeCompositionOptions`       | Configures header and context-menu composition.             |
| `FileTreeHeaderCompositionOptions` | Supplies header HTML or a header renderer.                  |
| `ContextMenuItem`                  | Describes the file or directory for a context menu.         |
| `ContextMenuOpenContext`           | Supplies menu position, close, and focus controls.          |
| `ContextMenuAnchorRect`            | Describes the menu anchor rectangle.                        |
| `ContextMenuTriggerMode`           | Selects right-click, button, or both triggers.              |
| `ContextMenuButtonVisibility`      | Selects when the row menu button appears.                   |
| `FileTreeRowDecoration`            | Describes text or icon content in the decoration lane.      |
| `FileTreeRowAttributes`            | Describes custom data attributes for one row.               |
| `FileTreeRowDecorationContext`     | Supplies the item and visible row to a decoration renderer. |
| `FileTreeRowDecorationRenderer`    | Produces one row decoration.                                |
| `GitStatus`                        | Names a supported git status.                               |
| `GitStatusEntry`                   | Assigns a git status to one path.                           |
| `FileTreeGitStatusPatch`           | Adds, changes, or removes git status entries.               |
| `FileTreeBuiltInIconSet`           | Names a built-in icon set.                                  |
| `FileTreeIconConfig`               | Configures built-in and custom icon rules.                  |
| `FileTreeFolderIcon`               | A static icon or a pair for open and closed folders.        |
| `FileTreeIcons`                    | Accepts an icon set name or icon configuration.             |
| `RemappedIcon`                     | Names or defines a replacement SVG symbol.                  |
| `FileTreeDensity`                  | Accepts a density keyword or numeric factor.                |
| `FileTreeDensityKeyword`           | Names compact, default, or relaxed density.                 |
| `FileTreeDensityPreset`            | Holds a density factor and row height.                      |
| `TreeThemeInput`                   | Defines the resolved theme accepted by `themeToTreeStyles`. |
| `TreeThemeStyles`                  | Maps tree CSS property names to values.                     |

Use `icons.byPath` for exact file overrides and `folder` or `byFolderName` for
folder icons. Set `icons.set` explicitly to keep built-in file mappings
alongside custom sprites or file overrides. Enable the `pierre-trees-minimal`
resolution condition in both builds to omit standard and complete artwork.

## Constants

| Export                                         | Purpose                                                      |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `FILE_TREE_TAG_NAME`                           | Provides the `file-tree-container` element name.             |
| `FILE_TREE_STYLE_ATTRIBUTE`                    | Provides the core style marker attribute.                    |
| `FILE_TREE_UNSAFE_CSS_ATTRIBUTE`               | Provides the custom style marker attribute.                  |
| `FILE_TREE_SCROLLBAR_MEASURE_ATTRIBUTE`        | Provides the scrollbar measurement attribute.                |
| `FILE_TREE_SCROLLBAR_GUTTER_STYLE_ATTRIBUTE`   | Provides the measured scrollbar style attribute.             |
| `FILE_TREE_SCROLLBAR_GUTTER_MEASURED_PROPERTY` | Provides the measured scrollbar CSS property.                |
| `FILE_TREE_DEFAULT_ITEM_HEIGHT`                | Provides the default row height.                             |
| `DEFAULT_FILE_TREE_LABELS`                     | Provides the built-in labels.                                |
| `FILE_TREE_DENSITY_PRESETS`                    | Maps each density keyword to its preset.                     |
| `FLATTENED_PREFIX`                             | Deprecated. Flattened rows use the canonical directory path. |
| `HEADER_SLOT_NAME`                             | Provides the header slot name.                               |
| `CONTEXT_MENU_SLOT_NAME`                       | Provides the context-menu slot name.                         |
| `CONTEXT_MENU_TRIGGER_TYPE`                    | Provides the context-menu trigger type.                      |
