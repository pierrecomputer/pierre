# @pierre/path-store-wat

`@pierre/path-store-wat` is a private engine package: the same `PathStore` API
as `@pierre/path-store`, with the tree built and mutated inside WebAssembly
memory. `@pierre/trees` exposes it as `wasmEngine` from `@pierre/trees/wasm`;
nothing else should import it directly.

## Why

Ingestion of large presorted path lists is the metric. The JS builder pays for a
string slice, a `Map` lookup, and an object allocation per path segment; the
wasm engine scans the input bytes once, interns names in an open addressing
hash, and appends to struct-of-arrays tables.

The Trees entry point compiles lazily and creates a separate instance per store.
Only nonempty, default-sort presorted prepared inputs are eligible. They can
contain strings or validated path bytes. The JavaScript store handles other
inputs and environments where compilation or linking is blocked. Use the
benchmarks below to compare runtimes on your own hardware.

## Layout

- `src/*.wat` — the engine. `memory.wat` owns the heap (bump allocation,
  relocating growth, `$compact`), `segments.wat` the name table, `ingest.wat`
  the presorted ingest and CSR child lists, `state.wat` expansion and counts,
  `lookup.wat` path resolution and canonical listing, `projection.wat` the
  visible-row walks, `mutate.wat` add/remove/move, and `compare.wat` the natural
  sort order.
- `lib/engine.ts` — typed wrapper over the instance: table views that are
  rebuilt when a block moves, string encode/decode.
- `lib/store.ts` — `PathStore`: turns node ids into rows, paths, and events.
  Prepared inputs, the sort comparator for non-ASCII names, and the public types
  come from `@pierre/path-store`, so prepared inputs work with either engine.

## Verification

```bash
moonx path-store-wat:test        # smoke tests + path-store's suites against this engine
moonx path-store-wat:typecheck
moonx path-store-wat:bench       # both engines, Bun
moonx path-store-wat:bench-node  # both engines, Node/V8
moonx path-store-wat:bench-bytes
moonx path-store-wat:bench-bytes-node
```

`test/conformance.test.ts` runs `@pierre/path-store`'s own suites with the
`PathStore` export swapped for this engine, so the two stay behaviourally
identical.

## Known differences

- `StaticPathStore`, the scheduler, and `createVisibleTreeProjection` are not
  reimplemented; `@pierre/trees` does not use them.
- Benchmark instrumentation (`withBenchmarkPhase`) is not wired.
