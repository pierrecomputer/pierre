import {
  checkDataSegments,
  expandEnumGetsAndStrings,
  expandEnums,
  flattenWat,
  optimizeWasm as optimize,
  resolveConsts,
  wasmToText,
  wat2wasm,
  wrapCompoundNegations,
} from '@pierre/wat-tools';
import type { EnumMap } from '@pierre/wat-tools';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

export { wasmToText, wat2wasm } from '@pierre/wat-tools';

/** Binaryen -O3 with the shrink level the other WAT packages use. */
export function optimizeWasm(wasmBytes: Uint8Array): Uint8Array {
  return optimize(wasmBytes, {
    filename: 'path-store.wat',
    shrinkLevel: 1,
  });
}

/** The expanded module text and resolved enums. */
export interface TransformedWat {
  code: string;
  enumMap: EnumMap;
  imports: string[];
}

/**
 * Transform WAT source: inline local imports, expand enums, resolve named
 * constants (`const`; see `src/memory.wat`), convert string operands of
 * `i32.const`/`i64.const`, and re-insert the lifted host imports.
 * `content` is the wat text; it is read from `url` when omitted.
 */
export function transformWat(
  url: string | URL,
  content?: string
): TransformedWat {
  // Node's URL and the global URL have different types under bun-types.
  if (typeof url === 'string') url = new URL(pathToFileURL(url).href);
  content ??= readFileSync(url, 'utf-8');
  const enumMap: EnumMap = new Map();
  const flattened = flattenWat(url, content);
  let code = expandEnums(flattened.code, enumMap);
  code = resolveConsts(code, url.pathname).code;
  code = expandEnumGetsAndStrings(code, enumMap, url.pathname);
  code = wrapCompoundNegations(code);
  // The control block is the only static region; data segments must stay
  // below the heap.
  checkDataSegments(code, url.pathname, 4096);
  if (flattened.imports.length > 0) {
    code = code.replace(
      /^\(module/,
      `(module\n${flattened.imports.join('\n')}`
    );
  }
  return { code, enumMap, imports: flattened.imports };
}

// The worker and owner instantiate the very same module. Export all mutable
// state to the reserved [1088,2048) bytes when relinquishing the heap.
// Keep this separate so ordinary stores still work without Wasm threads.
export function handoffEngine(code: string): Uint8Array {
  const globals = Array.from(
    code.matchAll(/\(global (\$\w+) \(mut i32\)/g),
    (match) => match[1]
  );
  if (
    globals.length === 0 ||
    globals.length * 4 > 960 ||
    globals.length !== code.match(/\(mut /g)?.length
  )
    throw new Error('Check shared path store control block');
  const save = globals.map(
    (name, index) =>
      `(i32.store (i32.const ${1088 + index * 4}) (global.get ${name}))`
  );
  const restore = globals.map(
    (name, index) =>
      `(global.set ${name} (i32.load (i32.const ${1088 + index * 4})))`
  );
  const builder =
    code.trimEnd().slice(0, -1) +
    `(func (export "releaseHeap") (result i32) ${save.join(' ')} (global.get $heapTop))
    (func (export "acquireHeap") ${restore.join(' ')}))`;
  return optimizeWasm(wat2wasm('builder.wat', builder));
}

// Import the owner's heap after optimization. The private version is
// also useful for comparing shared and copied handoffs in the benchmark.
export function sharedEngine(optimized: Uint8Array): Uint8Array {
  const shared = wasmToText(optimized)
    .replace(/\(memory \(;0;\) 4\)/, '')
    .replace(
      '(module',
      '(module (import "env" "memory" (memory 4 32767 shared))'
    );
  return wat2wasm('shared.wat', shared, true);
}

if (import.meta.main) {
  const start = performance.now();
  const moduleUrl = import.meta.url;
  const sourceUrl = new URL('../src/path-store.wat', moduleUrl);
  const { code } = transformWat(sourceUrl);
  const wasmBytes = optimizeWasm(wat2wasm(sourceUrl.pathname, code));
  mkdirSync(new URL('../dist/', moduleUrl), { recursive: true });
  writeFileSync(new URL('../dist/path-store.wasm', moduleUrl), wasmBytes);
  writeFileSync(
    new URL('../dist/path-store.wasm.mjs', moduleUrl),
    `export default "${Buffer.from(wasmBytes).toString('base64')}";\n`,
    'utf-8'
  );
  writeFileSync(
    new URL('../dist/path-store.wasm.shared.wasm.mjs', moduleUrl),
    `export default "${Buffer.from(sharedEngine(handoffEngine(code))).toString('base64')}";\n`,
    'utf-8'
  );
  console.log(
    `Done in ${Math.ceil(performance.now() - start)}ms (wasm: ${wasmBytes.length} bytes, gzipped: ${gzipSync(wasmBytes, { level: 9 }).length} bytes)`
  );
}
