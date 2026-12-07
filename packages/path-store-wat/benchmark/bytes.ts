// Run moonx path-store-wat:bench-bytes or path-store-wat:bench-bytes-node.
// The default is linux-10x. Set AOSP_JSON_GZ=/path/to/aosp-files.json.gz
// to use AOSP. Fixture loading and Wasm compilation are outside the timers.
import {
  encodePresortedPathBytes,
  PathStore,
  preparePresortedPathBytes,
} from '@pierre/path-store';
import { getVirtualizationWorkload } from '@pierre/tree-test-data';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { createStoreFactory } from '../lib/factory';
import { optimizeWasm, transformWat, wat2wasm } from '../scripts/build';

const aosp = process.env.AOSP_JSON_GZ;
const runs = Number(process.env.BENCH_RUNS ?? 5);
assert(Number.isSafeInteger(runs) && runs > 0, 'BENCH_RUNS must be positive');
const paths: readonly string[] =
  aosp == null
    ? getVirtualizationWorkload('linux-10x').presortedFiles
    : JSON.parse(gunzipSync(readFileSync(aosp)).toString()).paths;
const source = new URL('../src/path-store.wat', import.meta.url);
const wasmModule = new WebAssembly.Module(
  optimizeWasm(wat2wasm(source.pathname, transformWat(source).code))
);
const wasm = createStoreFactory(() => wasmModule);
const unavailable = createStoreFactory(() => null);
const runtime =
  process.versions.bun != null
    ? `Bun ${process.versions.bun}`
    : `Node ${process.version}`;
console.log(`${runtime}, ${paths.length} presorted paths, open tree`);

// Reclaim the preceding store outside each timer. Report the first build
// separately because the JS fallback decodes strings only once per handle.
function measure<T>(fn: () => T): [T, number] {
  if (typeof Bun !== 'undefined') Bun.gc(true);
  else global.gc?.();
  const start = performance.now();
  const result = fn();
  return [result, performance.now() - start];
}

const [, cloneStrings] = measure(() => structuredClone(paths));
const [strings, prepare] = measure(() =>
  PathStore.preparePresortedInput(paths)
);
const [payload, encode] = measure(() => encodePresortedPathBytes(paths));
const byteLength = payload.data.byteLength;
const [received, transfer] = measure(() =>
  structuredClone(payload, { transfer: [payload.data] })
);
assert.equal(payload.data.byteLength, 0);
assert.equal(received.data.byteLength, byteLength);
const [bytes, validate] = measure(() =>
  preparePresortedPathBytes(received, true)
);
assert.equal(received.data.byteLength, 0);
console.log(`One-time preparation (${byteLength} bytes)`);
console.log(`  structuredClone strings      ${cloneStrings.toFixed(2)} ms`);
console.log(`  prepare strings              ${prepare.toFixed(2)} ms`);
console.log(`  encode payload               ${encode.toFixed(2)} ms`);
console.log(`  structuredClone transfer     ${transfer.toFixed(2)} ms`);
console.log(`  validate + take ownership    ${validate.toFixed(2)} ms`);

let expected: number[] | undefined;
console.log(`Build from a reused handle (first + ${runs} warm runs)`);
// Run fallback last so its cached strings never affect the Wasm cases.
for (const [label, preparedInput, factory] of [
  ['strings / JS', strings, unavailable],
  ['strings / Wasm', strings, wasm],
  ['bytes / Wasm', bytes, wasm],
  ['bytes / JS fallback', bytes, unavailable],
] as const) {
  const options = { preparedInput, initialExpansion: 'open' as const };
  const times: number[] = [];
  for (let run = 0; run <= runs; run++) {
    const [store, elapsed] = measure(
      () => factory(options) ?? new PathStore(options)
    );
    assert.equal(store instanceof PathStore, factory === unavailable);
    const counts = [
      store.getPathCount(),
      store.getNodeCount(),
      store.getVisibleCount(),
    ];
    expected ??= counts;
    assert.deepEqual(counts, expected);
    times.push(elapsed);
  }
  const first = times[0];
  const warm = times.slice(1).sort((a, b) => a - b);
  const median =
    (warm[Math.floor((runs - 1) / 2)] + warm[Math.floor(runs / 2)]) / 2;
  console.log(
    `  ${label.padEnd(22)} first ${first.toFixed(1)} ms   warm median ${median.toFixed(1)} ms`
  );
}
console.log('Matched counts (canonical paths, nodes, visible rows)', expected);
