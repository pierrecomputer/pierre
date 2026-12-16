import { preparePresortedPathBytes, unescapePath } from '@pierre/path-store';

import { ArrayId, type Engine } from '../../lib/engine';
import { PathStore } from '../../lib/store';
import { records } from './format';

// This package targets Bun without lib.dom. Only the browser probe renders.
declare const document: {
  body: { replaceChildren(...children: { textContent: string }[]): void };
  createElement(tag: string): { textContent: string };
};
declare function requestAnimationFrame(callback: () => void): number;

interface Options {
  count: number;
  blocks: number;
  runs: number;
  live: boolean;
  only?: string;
  shards?: number[];
}
interface Control {
  releaseHeap(): number;
  acquireHeap(): void;
  preorder(ptr: number, len: number): number;
}
type Model = PathStore & { probe: Engine & { exports: Control } };
interface Image {
  memory?: WebAssembly.Memory;
  bytes?: ArrayBuffer;
}
interface Result extends Image {
  allocated: number;
  finish: number;
  publish: number;
  heap: number;
}
const now = () => performance.now();
let model: Model | undefined;
const load = (file: string) => import('/' + file + '.js');

function create(
  module: WebAssembly.Module,
  memory?: WebAssembly.Memory,
  attach = false,
  paths?: string[]
) {
  const options = {
    module,
    memory,
    attach,
    initialExpansion: 'open' as const,
    preparedInput:
      paths == null ? undefined : PathStore.preparePresortedInput(paths),
  };
  model = new PathStore(options) as Model;
  return model.probe.exports;
}

// One owner, serial writes. A toggle and its replacement viewport take
// just one round trip. Use the real materialized rows (including flattened
// segments) and the first row's ancestor context.
function query(start: number, toggle?: string) {
  if (model == null) throw new Error('Store unavailable');
  if (toggle) {
    if (model.isExpanded(toggle)) model.collapse(toggle);
    else model.expand(toggle);
  }
  const count = model.getVisibleCount();
  const index = Math.max(0, Math.min(count - 1, start));
  return {
    count,
    nodes: model.getNodeCount(),
    rows: model.getVisibleSlice(index, index + 63),
    context: model.getVisibleRowContext(index),
  };
}
type View = ReturnType<typeof query>;

async function inflate(file: string) {
  const response = await fetch('/' + file);
  if (!response.ok || response.body == null) throw new Error(file);
  return response.body.pipeThrough(new DecompressionStream('gzip'));
}

type Request =
  | {
      type: 'build';
      module: WebAssembly.Module;
      mode: string;
      options: Options;
    }
  | { type: 'query'; start: number; toggle?: string }
  | { type: 'inflate'; block: number }
  | { type: 'bytes' }
  | { type: 'next' }
  | { type: 'list' };

// Benchmark callers bound concurrency. Identify requests so that a viewport
// can complete while a progressive build is still awaiting input.
class Peer {
  worker = new Worker('/client.js', { type: 'module' });
  sequence = 0;
  pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  constructor() {
    this.worker.onmessage = ({ data }) => {
      const call = this.pending.get(data.id)!;
      this.pending.delete(data.id);
      if (data.error != null) call.reject(new Error(data.error));
      else call.resolve(data.value);
    };
    this.worker.onerror = (e) => {
      for (const call of this.pending.values())
        call.reject(new Error(e.message));
    };
  }
  call<T>(request: Request): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = this.sequence++;
      this.pending.set(id, { resolve: (v) => resolve(v as T), reject });
      this.worker.postMessage({ id, request });
    });
  }
  close() {
    this.worker.terminate();
  }
}

// Independent gzip members can inflate concurrently. Hand off each ordinary
// ArrayBuffer once and consume in order, with one pending block per helper.
async function* chunks(
  mode: string,
  blocks: number,
  turn?: () => Promise<void>
) {
  const helpers =
    mode === 'pool3'
      ? 3
      : mode === 'pool1' || mode.startsWith('preview')
        ? 1
        : 0;
  if (helpers === 0) {
    const reader = (
      await inflate(
        mode === 'lines' || mode.startsWith('shard') ? mode : 'compact'
      )
    ).getReader();
    let deadline = now() + 3;
    for (;;) {
      const part = await reader.read();
      if (part.done) return;
      yield part.value;
      if (turn != null && now() >= deadline) {
        await turn();
        deadline = now() + 3;
      }
    }
  }
  const pool = Array.from(
    { length: Math.min(helpers, blocks) },
    () => new Peer()
  );
  const pull = (i: number) =>
    pool[i % pool.length].call<ArrayBuffer>({ type: 'inflate', block: i });
  try {
    const queue = pool.map((_, i) => pull(i));
    for (let i = 0; i < blocks; i++) {
      const slot = i % pool.length;
      const data = await queue[slot];
      if (i + pool.length < blocks) queue[slot] = pull(i + pool.length);
      yield new Uint8Array(data);
    }
  } finally {
    for (const peer of pool) peer.close();
  }
}

async function* pages(): AsyncGenerator<string[]> {
  const { readAospPages } = await load('aospPages');
  yield* readAospPages(
    (await inflate('json')).pipeThrough(new TextDecoderStream())
  );
}
const listing = pages();

// Use the demo's parser and the controller's actual validation, mutation and
// task scheduler. Both locations get an independent producer one page ahead.
async function progressive(module: WebAssembly.Module) {
  const { startPathStream } = await load('pathStream');
  const { ReadyCommits } = await load('readyCommits');
  const producer = new Peer();
  const next = () => producer.call<string[] | undefined>({ type: 'next' });
  try {
    const seed = await next();
    if (seed == null) throw new Error('Empty preview');
    create(module, undefined, false, seed);
    const budget = new ReadyCommits(() => true) as {
      wait(signal: AbortSignal): Promise<void>;
    };
    async function* source() {
      let pending = next();
      for (;;) {
        const page = await pending;
        if (page == null) return;
        pending = next();
        yield page;
      }
    }
    const target = model!;
    const result = await startPathStream(
      target,
      source,
      seed.at(-1),
      (signal: AbortSignal) => budget.wait(signal),
      (commit: () => void) => target.batch(commit),
      () => {}
    ).done;
    if (result.status !== 'complete') throw result.error;
  } finally {
    producer.close();
  }
}

// Validate once on the finished CSR tables. Interned IDs also detect
// file/directory conflicts, which may be far apart in directory-first order.
function checkChildren(engine: Engine) {
  const seen = new Uint32Array(engine.exports.segmentCount());
  const names = engine.i32(ArrayId.name);
  const pool = engine.i32(ArrayId.pool);
  const offsets = engine.i32(ArrayId.dChildBase);
  const counts = engine.i32(ArrayId.dChildCount);
  for (let d = 0; d < counts.length; d++) {
    for (let j = 0; j < counts[d]; j++) {
      const at = offsets[d] + j;
      const id = pool[at];
      if (
        seen[names[id]] === d + 1 ||
        (j > 0 && engine.exports.compareSiblings(pool[at - 1], id) >= 0)
      )
        throw new Error('Invalid sibling order or duplicate');
      seen[names[id]] = d + 1;
    }
  }
}

async function build(
  module: WebAssembly.Module,
  mode: string,
  options: Options
): Promise<Result> {
  let finish = 0;
  const shared = mode.endsWith('shared');
  if (mode === 'live') await progressive(module);
  else if (mode === 'prepared') {
    const producer = new Peer();
    try {
      const data = await producer.call<ArrayBuffer>({ type: 'bytes' });
      const preparedInput = preparePresortedPathBytes(
        { version: 1, pathCount: options.count, data },
        true
      );
      model = new PathStore({
        module,
        preparedInput,
        initialExpansion: 'open',
      }) as Model;
    } finally {
      producer.close();
    }
  } else if (mode === 'split') {
    const text = await new Response(await inflate('lines')).text();
    create(
      module,
      undefined,
      false,
      text.slice(0, -1).split('\n').map(unescapePath)
    );
  } else if (mode === 'json') {
    const { paths } = (await new Response(await inflate('json')).json()) as {
      paths: string[];
    };
    create(module, undefined, false, paths);
  } else {
    // Compare moving the work with simply yielding between short batches
    // and between the three otherwise uninterrupted finalization passes.
    let turn: (() => Promise<void>) | undefined;
    if (mode === 'yield') {
      const { ReadyCommits } = await load('readyCommits');
      const budget = new ReadyCommits(() => true) as {
        wait(signal: AbortSignal): Promise<void>;
      };
      const signal = new AbortController().signal;
      turn = () => budget.wait(signal);
    }
    const memory = shared
      ? new WebAssembly.Memory({ initial: 4, maximum: 32767, shared: true })
      : undefined;
    const ex = create(module, memory);
    ex.reset();
    ex.storeInit(options.count);
    let count = 0;
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    await records(chunks(mode, options.blocks, turn), (bytes) => {
      if (mode.includes('checked')) decoder.decode(bytes);
      const ptr = ex.inputBegin(bytes.length);
      new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
      if (mode === 'lines') {
        if (ex.ingest(ptr, bytes.length, 0) !== 0)
          throw new Error('Invalid path');
      } else count += ex.preorder(ptr, bytes.length);
    });
    if (mode !== 'lines' && count !== options.count)
      throw new Error('Truncated listing');
    const start = now();
    if (turn != null) await turn();
    ex.finishIngest();
    ex.configure(1, 1, 0);
    if (turn != null) await turn();
    ex.initCounts();
    if (turn != null) await turn();
    ex.compact();
    model!.probe.sync();
    if (mode.includes('checked')) checkChildren(model!.probe);
    finish = now() - start;
  }
  const ex = model!.probe.exports;
  const start = now();
  const heap = ex.releaseHeap();
  const image: Image = {};
  if (mode.endsWith('copy')) image.bytes = ex.memory.buffer.slice(0, heap);
  if (shared) image.memory = ex.memory;
  return {
    ...image,
    allocated: ex.memory.buffer.byteLength,
    finish,
    heap,
    publish: now() - start,
  };
}

function adopt(module: WebAssembly.Module, image: Image) {
  const ex = create(module, image.memory, true);
  if (image.bytes != null) {
    const pages = Math.ceil(image.bytes.byteLength / 65536);
    if (pages > 4) ex.memory.grow(pages - 4);
    new Uint8Array(ex.memory.buffer).set(new Uint8Array(image.bytes));
  }
  ex.acquireHeap();
  model!.probe.sync();
}

if (typeof document === 'undefined') {
  const worker = globalThis as unknown as {
    onmessage: (event: MessageEvent) => Promise<void>;
    postMessage: (message: unknown, transfer: ArrayBuffer[]) => void;
  };
  worker.onmessage = async ({
    data: { request, id },
  }: MessageEvent<{ request: Request; id: number }>) => {
    try {
      let value: unknown;
      let transfer: ArrayBuffer[] = [];
      switch (request.type) {
        case 'list':
          value = model!.list().length;
          break;
        case 'next':
          value = (await listing.next()).value;
          break;
        case 'bytes':
        case 'inflate': {
          const bytes = await new Response(
            await inflate(
              request.type === 'bytes' ? 'lines' : 'block' + request.block
            )
          ).arrayBuffer();
          value = bytes;
          transfer = [bytes];
          break;
        }
        case 'build': {
          const result = await build(
            request.module,
            request.mode,
            request.options
          );
          value = result;
          if (result.bytes != null) transfer = [result.bytes];
          break;
        }
        case 'query':
          value =
            model == null ? undefined : query(request.start, request.toggle);
          break;
      }
      worker.postMessage({ value, id }, transfer);
    } catch (e) {
      worker.postMessage({ error: String(e), id }, []);
    }
  };
}

const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
function p95(times: number[]) {
  return times.length > 0
    ? times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]
    : 0;
}
function present(view: View) {
  document.body.replaceChildren(
    ...view.rows.map((row) => {
      const element = document.createElement('div');
      element.textContent = row.path;
      return element;
    })
  );
}

async function trial(
  label: string,
  module: WebAssembly.Module,
  options: Options,
  regular: WebAssembly.Module,
  seed: string[]
) {
  const [owner, mode] = label.split('/');
  let peer: Peer | undefined;
  let retired: Peer | undefined;
  const read = async (start: number, toggle?: string) => {
    const view =
      peer != null
        ? await peer.call<View>({ type: 'query', start, toggle })
        : query(start, toggle);
    // Match structured clone, which evaluates the lazy getter in the worker.
    void view?.context?.ancestorRows;
    return view;
  };
  await frame();
  const start = now();
  let last = start,
    gap = 0,
    first = 0,
    done = false;
  const busy: number[] = [];
  const tick = async () => {
    do {
      await frame();
      const t = now();
      gap = Math.max(gap, t - last);
      last = t;
    } while (!done);
  };
  const heartbeat = tick();
  try {
    if (owner === 'worker') peer = new Peer();
    const pending =
      peer != null
        ? peer.call<Result>({ type: 'build', module, mode, options })
        : build(module, mode, options);
    // The demo embeds its first page in the HTML. Keep just that small
    // store interactive on main, then replay one expansion edit by path.
    let collapsed: string | undefined;
    if (mode.startsWith('preview')) {
      create(regular, undefined, false, seed);
      const preview = query(0);
      first = now() - start;
      present(preview);
      collapsed = preview.rows.find((row) => row.hasChildren)?.path;
      if (collapsed) present(query(0, collapsed));
    }
    const sample = async () => {
      while (!done) {
        await frame();
        if (done) return;
        if (peer == null && model == null) continue;
        const t = now();
        const view = await read(0);
        if (view == null) continue;
        busy.push(now() - t);
        if (first === 0) {
          first = now() - start;
          present(view);
        }
      }
    };
    const sampling = mode === 'live' ? sample() : undefined;
    const result = await pending;
    let attach = 0;
    if (result.memory != null || result.bytes != null) {
      // Chromium 134 crashed during shared growth after immediate teardown.
      // Leave the old instance idle until the adoption and edit probes finish.
      if (result.memory != null) retired = peer;
      else peer!.close();
      peer = undefined;
      const t = now();
      adopt(module, result);
      attach = now() - t;
    }
    if (collapsed) {
      model!.collapse(collapsed);
      if (model!.isExpanded(collapsed))
        throw new Error('Preview replay failed');
      model!.expand(collapsed);
    }
    const initial = await read(0);
    const ready = now() - start;
    present(initial);
    done = true;
    await heartbeat;
    await sampling;
    await frame();
    const frameMs = now() - start;
    const { count } = initial;
    const signatures = [JSON.stringify(initial)];
    const reads: number[] = [],
      toggles: number[] = [];
    for (let i = 0; i < 100; i++) {
      const offset = Math.floor(((count - 1) * ((i * 37) % 100)) / 99);
      const t = now();
      const view = await read(offset);
      reads.push(now() - t);
      signatures.push(JSON.stringify(view));
    }
    const dir = initial.rows.find((row) => row.hasChildren);
    if (dir != null) {
      for (let i = 0; i < 40; i++) {
        const t = now();
        const view = await read(0, dir.path);
        toggles.push(now() - t);
        if (
          (i % 2 === 0 && view.count >= count) ||
          (i % 2 === 1 && view.count !== count)
        )
          throw new Error('Toggle failed');
        if (i < 2) signatures.push(JSON.stringify(view));
      }
    }
    const { allocated, heap, finish, publish } = result;
    // A synchronous list (e.g. a cold controller search) monopolizes
    // the owner. Queue a viewport immediately behind it, returning only
    // the list count, never sending the full path array to main.
    let queued: number | undefined;
    if (label === 'worker/compact') {
      const t = now();
      const listing = peer!.call<number>({ type: 'list' });
      await read(0);
      queued = now() - t;
      if ((await listing) !== options.count)
        throw new Error('Path count mismatch');
    }
    // A fresh JS wrapper must also survive a subsequent Wasm mutation.
    if (result.memory != null || result.bytes != null) {
      const path = '__pierre_bench__/new.txt';
      model!.add(path);
      if (model!.getPathInfo(path)?.kind !== 'file')
        throw new Error('Adopted edit failed');
      model!.remove(path);
      if (model!.getPathInfo(path) != null)
        throw new Error('Adopted removal failed');
    }
    const firstToggle = toggles[0];
    console.log(
      JSON.stringify(
        {
          label,
          first: first > 0 ? first : ready,
          ready,
          frameMs,
          gap,
          finish,
          publish,
          attach,
          count,
          allocated,
          heap,
          queued,
          firstToggle,
          read95: p95(reads),
          toggle95: p95(toggles),
          busy95: p95(busy),
          busyMax: busy.at(-1),
          busySamples: busy.length,
        },
        (_, v: unknown) =>
          typeof v === 'number' ? Math.round(v * 1000) / 1000 : v
      )
    );
    return signatures;
  } finally {
    done = true;
    peer?.close();
    retired?.close();
    model = undefined;
  }
}

// Static partition probe. Stitch row paths across boundaries. IDs and
// ancestor contexts are still shard-local, so this is a throughput ceiling
// for independent subtrees, not a replacement for the controller.
async function sharded(
  module: WebAssembly.Module,
  options: Options,
  parallel: boolean
) {
  const counts = options.shards!;
  const start = now();
  const peers = counts.map(() => new Peer());
  let first = 0;
  async function part(count: number, i: number) {
    const result = await peers[i].call<Result>({
      type: 'build',
      module,
      mode: 'shard' + i,
      options: { ...options, count },
    });
    const view = await peers[i].call<View>({ type: 'query', start: 0 });
    if (i === 0) first = now() - start;
    return { count: view.count, allocated: result.allocated };
  }
  try {
    const parts = parallel ? await Promise.all(counts.map(part)) : [];
    if (!parallel)
      for (const [i, n] of counts.entries()) parts.push(await part(n, i));
    const ready = now() - start;
    const offsets = [0];
    let count = 0,
      allocated = 0;
    for (const part of parts) {
      count += part.count;
      offsets.push(count);
      allocated += part.allocated;
    }
    if (count !== model!.getVisibleCount())
      throw new Error('Shard count mismatch');
    const reads: number[] = [];
    const starts = offsets.map((n) => Math.max(0, n - 32));
    for (let i = 0; i < 100; i++)
      starts.push(Math.floor(((count - 1) * ((i * 37) % 100)) / 99));
    for (const start of starts) {
      const t = now();
      const pages = await Promise.all(
        peers.map((peer, i) =>
          offsets[i + 1] <= start || offsets[i] >= start + 64
            ? Promise.resolve(undefined)
            : peer.call<View>({
                type: 'query',
                start: Math.max(0, start - offsets[i]),
              })
        )
      );
      const rows = pages.flatMap((page) => page?.rows ?? []).slice(0, 64);
      reads.push(now() - t);
      const expected = query(start).rows;
      if (
        rows.length !== expected.length ||
        rows.some(
          (row, i) =>
            row.path !== expected[i].path || row.depth !== expected[i].depth
        )
      )
        throw new Error('Shard row mismatch');
    }
    console.log(
      JSON.stringify({
        label: parallel ? 'shards/parallel' : 'shards/serial',
        counts,
        first,
        ready,
        allocated,
        read95: p95(reads),
      })
    );
  } finally {
    for (const peer of peers) peer.close();
  }
}

export async function run(options: Options): Promise<void> {
  const regular = await WebAssembly.compileStreaming(fetch('/engine'));
  if (options.shards != null) {
    await build(regular, 'compact', options);
    for (let i = 0; i < options.runs; i++) {
      await sharded(regular, options, i % 2 === 0);
      await sharded(regular, options, i % 2 !== 0);
    }
    return;
  }
  const shared = await WebAssembly.compileStreaming(fetch('/shared'));
  const seed = (await (await fetch('/seed')).json()) as string[];
  const labels = [
    'main/json',
    'worker/json',
    'worker/split',
    'main/prepared',
    'main/lines',
    'worker/lines',
    'main/compact',
    'worker/compact',
    'worker/checked',
    'worker/copy',
    'worker/shared',
    'worker/pool1',
    'worker/pool3',
    'main/pool1',
    'worker/preview-copy',
    'worker/preview-shared',
    'main/yield',
    'worker/preview-checked-shared',
  ];
  if (options.live) labels.push('main/live', 'worker/live');
  let expected: string[] | undefined;
  for (let i = 0; i < options.runs; i++) {
    for (const label of i % 2 === 1 ? labels.slice().reverse() : labels) {
      if (
        options.only &&
        label !== 'main/json' &&
        !new RegExp(options.only).test(label)
      )
        continue;
      const actual = await trial(
        label,
        label.endsWith('shared') ? shared : regular,
        options,
        regular,
        seed
      );
      expected ??= actual;
      const mismatch = actual.findIndex((s, j) => s !== expected![j]);
      if (mismatch !== -1 || actual.length !== expected.length)
        throw new Error(`Viewport mismatch at ${label} sample ${mismatch}`);
    }
  }
  console.log('Matched counts, rows, ancestors and toggles');
}
