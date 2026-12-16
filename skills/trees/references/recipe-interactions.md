# Recipe: add file tree interactions

Enable only the interactions that the product exposes:

```ts
const tree = new FileTree({
  paths,
  search: true,
  renaming: {
    onRename(event) {
      renamePath(event.sourcePath, event.destinationPath);
    },
  },
  dragAndDrop: {
    canDrop({ target }) {
      return target.kind === 'directory';
    },
    onDropComplete(event) {
      saveMove(event);
    },
  },
  gitStatus,
});
```

Use `openSearch()` to open search from an application command. Use
`startRenaming(path)` to start rename from a menu. Use `setGitStatus()` or
`applyGitStatusPatch()` after repository state changes.

Directory paths end with `/`. The `canRename` and `onRename` callbacks omit that
slash and report `isFolder`. Observe `onMutation('move', handler)` for completed
moves. Use `startRenaming(path, { removeIfCanceled: true })` only for a
disposable new item.

- `dragAndDrop.openOnDropDelay` defaults to 800 ms. Use `0` to disable hover
  expansion. `target.directoryPath` is `null` at the root.
- `composition.contextMenu.triggerMode` supports `'right-click'`, `'button'` or
  `'both'`. Set `buttonVisibility: 'always'` for persistent affordances. Mark
  the portal root with `data-file-tree-context-menu-root="true"` and call
  `context.close({ restoreFocus: false })` before inline rename.
- `icons.byPath` uses exact paths. Use `icons.folder` or `icons.byFolderName`
  for folder symbols. Include custom symbols in `icons.spriteSheet` and set
  `icons.set` explicitly to keep the built-in artwork.

To mark files without changing Git status, add options like these.

```ts
const tree = new FileTree({
  paths,
  getRowAttributes: (row) =>
    row.path.endsWith('.test.ts') ? { 'data-test-file': '' } : undefined,
  unsafeCSS: '[data-test-file] { font-style: italic; }',
  renderRowDecoration: ({ item }) =>
    item.path.startsWith('vendor/')
      ? { leadingIcon: 'file-tree-icon-lock', text: 'Read only' }
      : null,
});
```

Keep callbacks pure for sticky copies and SSR. In React, read changing data
through a ref and call `model.render({})` after external changes.
