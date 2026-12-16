import { encodePresortedPathBytes } from '@pierre/path-store';
import { getVirtualizationWorkload } from '@pierre/tree-test-data';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { gunzipSync, gzipSync } from 'node:zlib';

import { handoffEngine, sharedEngine, transformWat } from '../../scripts/build';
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
const wasm = handoffEngine(source);
put('engine', wasm, 'application/wasm');
put('shared', sharedEngine(wasm), 'application/wasm');

// Expose the raw engine only to this benchmark's trusted fixture readers.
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
          { filter: /path-store-wat\/lib\/store\.ts$/ },
          ({ path }) => {
            const source = readFileSync(path, 'utf8');
            const contents = source
              .replace('shared?.memory', 'options.memory')
              .replace(
                'this.#build(options);',
                '{ this.probe=this.#engine; if(!options.attach) this.#build(options); }'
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
