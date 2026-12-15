import { encodePresortedPathBytes } from '@pierre/path-store';
import { getVirtualizationWorkload } from '@pierre/tree-test-data';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus } from 'node:os';
import { gunzipSync, gzipSync } from 'node:zlib';

import {
  optimizeWasm,
  transformWat,
  wasmToText,
  wat2wasm,
} from '../../scripts/build';
import { encodePreorder, partition } from './format';

const location = (path: string) => new URL(path, import.meta.url).pathname;
const runs = Number(process.env.BENCH_RUNS ?? 5);
if (!Number.isSafeInteger(runs) || runs < 1)
  throw new Error('Invalid BENCH_RUNS');
const aosp = process.env.AOSP_JSON_GZ;
const paths: readonly string[] =
  aosp == null
    ? getVirtualizationWorkload('linux-10x').presortedFiles
    : JSON.parse(gunzipSync(readFileSync(aosp)).toString()).paths;
const fixture = process.env.LIMIT
  ? paths.slice(0, Number(process.env.LIMIT))
  : paths;
const assets = new Map<string, Blob>();
function put(
  path: string,
  data: Uint8Array | string,
  type = 'application/octet-stream'
) {
  assets.set('/' + path, new Blob([data], { type }));
}
function compress(path: string, data: Uint8Array) {
  const gz = gzipSync(data, { level: 6 });
  put(path, gz);
  return { raw: data.length, gzip: gz.length };
}
if (fixture.length === 0) throw new Error('Empty fixture');
const shards =
  process.env.SHARDS === '1'
    ? partition(fixture).map((paths, i) => {
        compress('shard' + i, encodePreorder(paths));
        return paths.length;
      })
    : undefined;
put('seed', JSON.stringify(fixture.slice(0, 1024)));
const compact = encodePreorder(fixture);
let blocks = 0;
let splitSize = 0;
for (let i = 0; i < compact.length; i += 1024 * 1024) {
  splitSize += compress(
    'block' + blocks++,
    compact.subarray(i, i + 1024 * 1024)
  ).gzip;
}
console.log(
  JSON.stringify({
    cpu: cpus()[0].model,
    paths: fixture.length,
    json: compress(
      'json',
      new TextEncoder().encode(JSON.stringify({ paths: fixture }))
    ),
    lines: compress(
      'lines',
      new Uint8Array(encodePresortedPathBytes(fixture).data)
    ),
    compact: compress('compact', compact),
    blocks,
    splitSize,
  })
);
put('', '<!doctype html><body></body>', 'text/html');

// Globals are instance-local even when memory is shared. Export the complete
// control state for same-build, single-writer adoption before any edits.
const source = transformWat(location('../../src/path-store.wat')).code;
const globals = Array.from(
  source.matchAll(/\(global (\$\w+) \(mut i32\)/g),
  (m) => m[1]
);
if (globals.length === 0 || globals.length * 4 > 960)
  throw new Error('Check reserved memory layout');
const save = globals.map(
  (g, i) => `(i32.store (i32.const ${1088 + i * 4}) (global.get ${g}))`
);
const restore = globals.map(
  (g, i) => `(global.set ${g} (i32.load (i32.const ${1088 + i * 4})))`
);
const wat =
  source.trimEnd().slice(0, -1) +
  `(func (export "save") (result i32) ${save.join(' ')} (global.get $heapTop))
   (func (export "restore") ${restore.join(' ')}))`;
const wasm = optimizeWasm(wat2wasm('worker.wat', wat));
put('engine', wasm, 'application/wasm');
// Assemble exactly the same optimized instructions with an imported shared
// memory. Use the workspace's WABT with threads enabled only for this probe.
const wabt = await createRequire(location('../../../wat-tools/package.json'))(
  'wabt'
)();
const shared = wasmToText(wasm)
  .replace(/\(memory \(;0;\) 4\)/, '')
  .replace(
    '(module',
    '(module (import "env" "memory" (memory 4 16384 shared))'
  );
const compiled = wabt.parseWat('shared.wat', shared, { threads: true });
compiled.validate({ threads: true });
put('shared', compiled.toBinary({}).buffer, 'application/wasm');
compiled.destroy();

// Instrument only this browser bundle. No experimental access to instance
// state, shared imports or unchecked input is shipped by the package.
const bundle = await Bun.build({
  entrypoints: [
    location('./client.ts'),
    location('../../../trees/src/model/pathStream.ts'),
    location('../../../trees/src/model/readyCommits.ts'),
    location('../../../../apps/docs/app/(trees)/trees-dev/_lib/aospPages.ts'),
  ],
  target: 'browser',
  naming: '[name].[ext]',
  plugins: [
    {
      name: 'benchmark-access',
      setup(build) {
        build.onLoad(
          { filter: /path-store-wat\/lib\/(engine|store)\.ts$/ },
          ({ path }) => {
            const source = readFileSync(path, 'utf8');
            const contents = source
              .replace('env: {', 'env: { memory:host.memory,')
              .replace(
                'this.memory = this.exports.memory;',
                `this.memory = this.exports.memory;
          if (host.memory) {
            const decode = this.#decoder.decode.bind(this.#decoder);
            this.#decoder.decode = bytes => decode(bytes.slice());
            this.#encoder.encodeInto = (text, target) => {
              const bytes = this.#encoder.encode(text);
              target.set(bytes);
              return {read:text.length, written:bytes.length};
            };
          }`
              )
              .replace(
                'new Engine(this.#module, {',
                'new Engine(this.#module, { memory:options.memory,'
              )
              .replace(
                'this.#build(options);',
                'this.probe=this.#engine; if(!options.attach) this.#build(options);'
              );
            if (contents === source)
              throw new Error('Missing benchmark hook ' + path);
            return { contents, loader: 'ts' };
          }
        );
      },
    },
  ],
});
for (const file of bundle.outputs)
  put(file.path.split('/').pop()!, await file.text(), 'text/javascript');
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const asset = assets.get(new URL(req.url).pathname);
    return new Response(asset, {
      status: asset != null ? 200 : 404,
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cache-Control': 'no-store',
      },
    });
  },
});
const options = {
  count: fixture.length,
  blocks,
  runs,
  shards,
  only: process.env.ONLY,
  live: process.env.LIVE === '1',
};
try {
  const child = Bun.spawn(
    [
      'node',
      location('./browser.ts'),
      server.url.href,
      JSON.stringify(options),
    ],
    { stdout: 'inherit', stderr: 'inherit' }
  );
  if ((await child.exited) !== 0) throw new Error('Browser probe failed');
} finally {
  await server.stop(true);
}
