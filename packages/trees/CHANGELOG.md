# Changelog

## Unreleased

- Add `@pierre/trees/wasm`: `wasmEngine` builds and mutates the tree inside
  WebAssembly memory for faster ingestion of large path lists, and
  `preparePresortedFileTreeBytes` ingests newline-delimited UTF-8 paths without
  a per-path string copy. Pass `engine: wasmEngine` to `FileTree`.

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
