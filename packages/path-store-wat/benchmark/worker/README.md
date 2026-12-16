# Worker and streaming experiments

This browser benchmark compares Wasm store placement and ingestion. The
[FileTree demo](#filetree-demo) below uses a subset of these experiments. Run
from the repo root with the workspace's Playwright Chromium installed. The
harness serves generated fixtures on loopback with cross-origin isolation and
closes the browser and server.

```sh
export AGENT=1
moon run wat-tools:build
LIMIT=8192 LIVE=1 BENCH_RUNS=1 moon run path-store-wat:bench-worker
moon run path-store-wat:bench-worker
SHARDS=1 moon run path-store-wat:bench-worker

# Optional local fixture, with presorted paths in a compact JSON array
export AOSP_JSON_GZ="$PWD/apps/docs/public/trees-dev/aosp-files.json.gz"
LIVE=1 moon run path-store-wat:bench-worker
SHARDS=1 moon run path-store-wat:bench-worker
```

The default input is Linux × 10. `CHANNEL` selects an installed Playwright
browser channel. `ONLY` filters case labels by regular expression and keeps the
JSON reference. The default is five runs in alternating order. Use medians of
the per-run values. All times are milliseconds and sizes are bytes.

## Comparisons

| Case               | Work done                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `json`, `split`    | Inflate one listing, materialize full path strings from JSON or escaped lines, prepare and build.                                                             |
| `prepared`         | Transfer one inflated full-path buffer to main, validate it with the existing byte helper and build synchronously.                                            |
| `lines`, `compact` | Feed complete records into Wasm as they arrive. Compact records identify each directory once.                                                                 |
| `checked`          | Also decode UTF-8 in fatal mode and check order and duplicate names in each child list.                                                                       |
| `yield`            | Build compact input on main, yielding around every 3 ms and between final passes.                                                                             |
| `pool1`, `pool3`   | Inflate independent 1 MiB blocks in helper workers. Transfer each buffer to one builder in order with bounded lookahead.                                      |
| `copy`, `shared`   | Build in a worker and adopt the finished store on main. Copy the live heap out and back in, or import the same shared memory.                                 |
| `preview-*`        | Use one inflater, build a local 1,024-file preview, replay one collapse by path after adoption, then reopen for parity checks.                                |
| `live`             | Feed the demo's JSON parser into the controller's stream validation and 128-path commits. Sample viewport reads once per frame.                               |
| `SHARDS=1`         | Build up to four contiguous root groups serially or concurrently in independent workers. Check paths and depths across boundaries against one complete store. |

The first word in a label locates the builder. Retained workers return up to 64
materialized rows, counts and ancestor context. A toggle returns its replacement
viewport in the same reply. Handed-off stores answer locally. The regular suite
compares 100 jumps and a collapse/expand pair against the JSON reference, checks
repeated toggles, and tests an edit after adoption.

## Reading the output

- `first` times the first sampled view. `ready` ends at receipt of the first
  view of the complete tree. Only live commits grow the queryable prefix.
  Preview cases assume the first page is already available as in SSR.
- `gap` is the largest interval between main-thread animation callbacks during
  loading. `frameMs` includes replacing simple DOM rows and waiting through a
  rendering opportunity. Neither measures FileTree paint or input latency.
- `finish` times the final passes in streaming bulk builds. `publish` and
  `attach` time preparation and adoption of the heap. `allocated` measures Wasm
  memory capacity at build completion. `heap` ends at the allocator's high-water
  mark after the build. Neither includes JS, temporary transfer buffers or later
  growth.
- `read95` and `toggle95` include materialization and any worker round trip.
  `busy95` and `busyMax` sample the top viewport during live commits. `queued`
  measures one read submitted immediately behind a full list. Only the list
  count is sent back.

Timers include fresh workers, local fetch and gzip decompression. Fixture
generation, module compilation, seed download and full UI rendering are
excluded. JSON contains just the paths. All cases use default order, all folders
open and flattening enabled.

## Boundaries

Use only trusted presorted fixtures. Each compact record has an ASCII depth byte
(32 through 126), a kind (`/` implicit directory, `+` explicit directory or `.`
file), an escaped UTF-8 basename and LF. The parser carries its parent stack
between reads. Empty segments and deeper trees are unsupported. Even the checked
case lacks canonical escape validation and resource limits.

The browser bundle instruments the private engine and saves mutable globals in
its reserved control block. Adoption assumes the same build and a fresh store
without pending loads or JS state. Never accept a heap image from an untrusted
source. Shared adoption keeps the builder idle through the edit probe because
immediate termination triggered a Chromium 134 renderer crash. String codecs use
temporary private views for shared memory.

The shard probe checks static row composition. IDs, root sibling positions,
ancestor indexes and edits would require a global mapping. The probe retains an
extra reference store outside the timed build for verification.

## FileTree demo

Run `moonx docs:dev-trees --ignore-ci-checks` and open
`/trees-dev/streaming?engine=wasm&bulk=1`. The link above the tree switches
between compact and progressive loading. Hydrate both AOSP gzip assets with Git
LFS. If only the JSON gzip is available, run
`bun apps/docs/scripts/generateAospArtifacts.ts --compact-only` from the root.

The experimental `model.loadCompactPaths(source, options)` requires a fully
loaded Wasm preview in default order, limited to 8,192 nodes. Supply an async
iterable of uncompressed bytes from `source({ signal })` and a manifest with
`version: 1`, `pathCount`, `nodeCount` and optionally
`estimatedVisibleRowCount`. Use the preorder encoding above with explicit
directories only for empty leaves. Stream the entire snapshot including the
exact preview prefix. Limits are 256 KiB per chunk, 128 MiB total, 4 million
nodes and 16 KiB per encoded path. The path count includes empty directories.
The node count includes all directories and excludes the root.

The compact demo includes a small renderer in its server markup. It handles
clicks, scroll and keyboard input before React starts. The first rows are
followed by two further ranges for users who collapse large folders. These
ranges cover 7,168 AOSP files in total. When a jump or several folds exhaust
them, the demo keeps real rows pinned, disables those stale targets and shows a
loading indicator until it can honor the requested position. Both before and
after publication, scrollbar drags must keep the viewport covered even before
JavaScript handles the next scroll event. Run
`bun apps/docs/scripts/generateAospArtifacts.ts --preview-only` and format the
resulting JSON to refresh the preview without rewriting the gzip files. This
preview renderer is specific to the demo.

The demo worker fetches one gzip asset. Before reporting EOF it verifies the
seed revision, the SHA-256 of the concatenated SHA-256 digests of the
uncompressed 256 KiB pages. The model validates encoding, framing, order,
collisions, counts and the prefix. Sources other than the demo are responsible
for checking their own revision.

On a cross-origin-isolated page, the optional `worker: { create, input }`
argument supplies a trusted, single-use worker running `compactWorker` from
`@pierre/trees/worker`. It builds and validates the entire index in shared Wasm
memory. The main thread terminates the worker and adopts the heap, keeping
subsequent viewport reads synchronous. The compact demo opts into COOP
`same-origin` and COEP `credentialless` on direct navigation. Check opener
relationships and cross-origin resource credentials before adopting these
headers elsewhere. Client-side navigation may retain the previous page's
isolation state.

Without isolation or shared memory support, the demo transfers pages with
one-page lookahead to a private Wasm instance on main. Index and count passes
visit ranges of 32,768 nodes and yield at task boundaries. Completion publishes
one reset, preserving preview selection, focus and expansion. New folders use
the configured expansion defaults. No intermediate prefix is published. The
returned handle supports `cancel()` and `done`, with `committed` counting only
new paths. Structural edits and lazy loads cancel the replacement. Invalid input
leaves the preview intact. The ordinary `streamPaths` API still supports
progressive commits.

The separate experimental `model.findFirstFile(query, signal)` scans the Wasm
child lists cooperatively in tree order, including collapsed folders. It returns
a canonical file path or null and rejects stale or aborted reads. The demo opens
ancestors and jumps to the result. This lookup leaves the existing all-matches
filter unchanged.

Set `TREES_AOSP_BENCH=1` for the full-asset tests in
`apps/docs/test/e2e/trees-dev-streaming.pw.ts`. The matched end-jump cases time
network release until the loaded count and final row are in the DOM.
`TREES_AOSP_CPU_RATE=4` enables Chromium CPU throttling.
