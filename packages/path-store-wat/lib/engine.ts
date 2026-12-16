// Thin typed wrapper over the wasm instance: typed-array views of the node,
// directory, segment, and output tables, refreshed whenever a block moved,
// plus the string encode/decode helpers every store call needs.

import { escapePath, pathByteChunkEnd, unescapePath } from '@pierre/path-store';

/** Array ids, in the order of `$A.*` in src/memory.wat. */
export const ArrayId = {
  parent: 0,
  name: 1,
  meta: 2,
  subtree: 3,
  visible: 4,
  dir: 5,
  pos: 6,
  dNode: 7,
  dChildBase: 8,
  dChildCount: 9,
  dChildCap: 10,
  dTotalSubtree: 11,
  dTotalVisible: 12,
  dChunk: 13,
  segOff: 14,
  segLen: 15,
  segBytes: 16,
  segHash: 17,
  pool: 18,
  chHash: 19,
  out: 20,
  stack: 21,
  input: 22,
  scratch: 23,
  paths: 24,
} as const;
export type ArrayId = (typeof ArrayId)[keyof typeof ArrayId];

const DESC_BASE = 64;
const DESC_SIZE = 16;
const GENERATION_ADDRESS = 60;
const RESULT_SLOTS = 16;
const INPUT_CHUNK = 1024;
const INPUT_CHARS = 256 * 1024;

/** Node meta flags, mirroring `$F.*` in src/state.wat. */
export const FLAG_EXPLICIT = 1;
export const FLAG_ROOT = 2;
export const FLAG_REMOVED = 4;
export const FLAG_DIR = 8;
export const DEPTH_SHIFT = 8;
export const SEG_LEN_MASK = 0x7fffffff;

/** Error codes written by the ingest routines (`$E.*` in src/ingest.wat). */
export const ERROR_DUPLICATE = 1;
export const ERROR_UNSORTED = 6;

export interface EngineExports {
  /** Present only in the module used for worker handoff. */
  releaseHeap?(): number;
  acquireHeap?(): void;
  activeNodeCount(): number;
  addFlag(id: number, flag: number): void;
  collapsedOverrides(): number;
  collapseNewDirs(): number;
  collectRows(start: number, count: number): void;
  compact(): void;
  compareRootPriority(a: number, b: number): number;
  compareSiblings(a: number, b: number): number;
  configure(flatten: number, defaultExpansion: number, hostSort: number): void;
  createFile(parent: number, ptr: number, len: number): number;
  deepestExistingDir(ptr: number, len: number): number;
  defaultExpansion(): number;
  ensureDirChain(ptr: number, len: number): number;
  expandedDirCount(): number;
  findChild(parent: number, name: number): number;
  findInsertIndex(directory: number, child: number, end: number): number;
  finishIngest(): void;
  indexDirs(start: number, end: number): void;
  allocateChildren(): void;
  fillChildren(start: number, end: number): void;
  finishLinks(): void;
  countRange(start: number, end: number): void;
  flattenChain(id: number): void;
  flattenedChild(id: number): number;
  flattenTerminal(id: number): number;
  ingest(ptr: number, len: number, validate: number): number;
  initCounts(): void;
  preorder(ptr: number, len: number): number;
  inputBegin(len: number): number;
  inputDrop(): void;
  internSegment(ptr: number, len: number): number;
  isAncestor(ancestor: number, id: number): number;
  isExpanded(id: number): number;
  listPaths(id: number): void;
  liveDirCount(): number;
  lookup(ptr: number, len: number, requireDir: number): number;
  memory: WebAssembly.Memory;
  moveNode(source: number, targetParent: number, targetName: number): number;
  nodeCount(): number;
  nodePath(id: number): void;
  openAll(): void;
  recomputeUpward(id: number): void;
  reindexChildren(directory: number, from: number): void;
  removeNode(id: number): void;
  reset(): void;
  resolveExpandedPaths(ptr: number, len: number): number;
  rowContext(index: number): void;
  scratchBegin(len: number): number;
  segmentCount(): number;
  setRootRanks(unlisted: number, empty: number): void;
  segmentsAscii(): number;
  setCollapseNewDirs(value: number): void;
  setExpanded(id: number, value: number): void;
  signature(id: number): void;
  storeInit(lines: number): void;
  visibleCount(): number;
  visibleIndexOf(id: number): number;
  compactSegments(): void;
  recomputeAllCounts(): void;
  trimTrailingRemoved(): void;
}

/** Host callbacks for sibling comparison and deferred batch ordering. */
export interface EngineHost {
  compareNodes(a: number, b: number): number;
  compareSegmentBytes(
    aPtr: number,
    aLen: number,
    bPtr: number,
    bLen: number
  ): number;
  compareSegments(a: number, b: number): number;
  deferChildOrder(directory: number, sortedCount: number): number;
}

/** Only compilation and linking may signal an unavailable Wasm runtime. */
export class WasmUnavailableError extends Error {}

export function initializeWasm<T>(initialize: () => T): T {
  try {
    return initialize();
  } catch (error) {
    if (
      error instanceof WebAssembly.CompileError ||
      error instanceof WebAssembly.LinkError ||
      (error instanceof Error && error.name === 'SecurityError')
    ) {
      throw new WasmUnavailableError('WebAssembly initialization blocked', {
        cause: error,
      });
    }
    throw error;
  }
}

// The module uses signed i32 addresses. Check before coercion at the Wasm
// call boundary, even for a single unusually long path.
function utf8Capacity(text: string): number {
  const capacity = text.length * 3 + 1;
  if (capacity > 0x7fffffff - 64) {
    throw new RangeError('Path is too large for the WebAssembly store');
  }
  return capacity;
}

export class Engine {
  readonly exports: EngineExports;
  readonly memory: WebAssembly.Memory;

  readonly #encoder = new TextEncoder();
  readonly #decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  #buffer: ArrayBuffer;
  #u8: Uint8Array;
  #ctl: Int32Array;
  #desc: Int32Array;
  #generation = -1;
  #views: Int32Array[] = [];

  constructor(
    module: WebAssembly.Module,
    host: EngineHost,
    memory?: WebAssembly.Memory
  ) {
    const instance = initializeWasm(
      () =>
        new WebAssembly.Instance(module, {
          env: {
            ...(memory == null ? {} : { memory }),
            compareNodes: host.compareNodes,
            compareSegmentBytes: host.compareSegmentBytes,
            compareSegments: host.compareSegments,
            deferChildOrder: host.deferChildOrder,
          },
        })
    );
    // The export object is untyped; EngineExports documents the wasm ABI.
    this.exports = instance.exports as unknown as EngineExports;
    this.memory = this.exports.memory;
    this.#buffer = this.memory.buffer;
    this.#u8 = new Uint8Array(this.#buffer);
    this.#ctl = new Int32Array(this.#buffer, 0, RESULT_SLOTS);
    this.#desc = new Int32Array(this.#buffer, DESC_BASE, (DESC_SIZE / 4) * 32);
  }

  /** Re-derive every view after a call that may have moved a block. */
  sync(): void {
    if (this.memory.buffer !== this.#buffer) {
      this.#buffer = this.memory.buffer;
      this.#u8 = new Uint8Array(this.#buffer);
      this.#ctl = new Int32Array(this.#buffer, 0, RESULT_SLOTS);
      this.#desc = new Int32Array(
        this.#buffer,
        DESC_BASE,
        (DESC_SIZE / 4) * 32
      );
      this.#generation = -1;
    }
    const generation = this.#ctl[GENERATION_ADDRESS >> 2];
    if (generation === this.#generation) {
      return;
    }
    this.#generation = generation;
    this.#views.length = 0;
  }

  /** Scalar results of the last call (`$R.*` slots). */
  get result(): Int32Array {
    return this.#ctl;
  }

  get bytes(): Uint8Array {
    return this.#u8;
  }

  base(id: ArrayId): number {
    return this.#desc[id * 4];
  }

  length(id: ArrayId): number {
    return this.#desc[id * 4 + 1];
  }

  capacity(id: ArrayId): number {
    return this.#desc[id * 4 + 2];
  }

  /** Int32 view over the live elements of a shift-2 array. */
  i32(id: ArrayId): Int32Array {
    const cached = this.#views[id];
    if (cached !== undefined && cached.length === this.length(id)) {
      return cached;
    }
    const view = new Int32Array(this.#buffer, this.base(id), this.length(id));
    this.#views[id] = view;
    return view;
  }

  /** Byte view over the live bytes of a shift-0 array. */
  u8(id: ArrayId): Uint8Array {
    return this.#u8.subarray(this.base(id), this.base(id) + this.length(id));
  }

  /** The i32 records the last call wrote to `out`. */
  outI32(): Int32Array {
    return new Int32Array(
      this.#buffer,
      this.base(ArrayId.out),
      this.length(ArrayId.out) >> 2
    );
  }

  // Some engines reject shared views in the Encoding API. Access is
  // single-writer, so a private copy can also be used for those views.
  #decode(bytes: Uint8Array): string {
    return this.#decoder.decode(
      bytes.buffer instanceof ArrayBuffer ? bytes : bytes.slice()
    );
  }

  #encode(text: string, view: Uint8Array): number {
    if (view.buffer instanceof ArrayBuffer)
      return this.#encoder.encodeInto(text, view).written;
    const bytes = this.#encoder.encode(text);
    view.set(bytes);
    return bytes.length;
  }

  /** Decode the newline-delimited byte output of an array into strings. */
  lines(id: ArrayId): string[] {
    const view = this.u8(id);
    if (view.length === 0) {
      return [];
    }
    const text = this.#decode(view);
    const result = text.split('\n');
    if (text.endsWith('\n')) {
      result.pop();
    }
    if (text.includes('\ue000')) {
      for (let index = 0; index < result.length; index++) {
        result[index] = unescapePath(result[index]);
      }
    }
    return result;
  }

  /** Decode a single segment or complete path after separating records. */
  decodePath(bytes: Uint8Array): string {
    return unescapePath(this.#decode(bytes));
  }

  outText(): string {
    return this.decodePath(this.u8(ArrayId.out));
  }

  /**
   * Encode a path into scratch for a lookup-style call. Returns the address
   * and byte length; valid until the next call that allocates.
   */
  encodeScratch(path: string): { len: number; ptr: number } {
    const text = escapePath(path);
    const capacity = utf8Capacity(text);
    const ptr = this.exports.scratchBegin(capacity);
    this.sync();
    const len = this.#encode(text, this.#u8.subarray(ptr, ptr + capacity));
    return { len, ptr };
  }

  /**
   * Reuse one input block across the build. Joining small batches amortizes
   * encodeInto overhead without reserving the worst-case UTF-8 size of the
   * entire list. Terminate every record so an empty final name survives.
   */
  writeInputPaths(
    paths: readonly string[],
    consume: (ptr: number, len: number) => void
  ): void {
    // JSC copies ASCII faster than joining and encoding it. V8 and
    // SpiderMonkey benefit from the native encoder even for ASCII.
    const directAscii =
      typeof navigator !== 'undefined' &&
      'vendor' in navigator &&
      navigator.vendor === 'Apple Computer, Inc.';
    const batch: string[] = [];
    for (let index = 0; index < paths.length; ) {
      batch.length = 0;
      let size = 0;
      while (index < paths.length && batch.length < INPUT_CHUNK) {
        const path = paths[index++];
        batch.push(path);
        size += path.length;
        if (size >= INPUT_CHARS) {
          break;
        }
      }
      if (directAscii && size <= INPUT_CHARS) {
        const len = size + batch.length;
        const ptr = this.exports.inputBegin(len);
        this.sync();
        if (this.#copyAscii(batch, ptr)) {
          consume(ptr, len);
          continue;
        }
      }
      for (let i = 0; i < batch.length; i++) {
        batch[i] = escapePath(batch[i]);
      }
      const chunk = batch.join('\n');
      const capacity = utf8Capacity(chunk);
      const ptr = this.exports.inputBegin(capacity);
      this.sync();
      const len = this.#encode(chunk, this.#u8.subarray(ptr, ptr + capacity));
      this.#u8[ptr + len] = 10;
      consume(ptr, len + 1);
    }
  }

  // Validated records already match the ingest format. Copy whole records
  // into the reusable input block without decoding or joining paths.
  writeInputBytes(
    data: ArrayBuffer,
    consume: (ptr: number, len: number) => void
  ): void {
    const bytes = new Uint8Array(data);
    for (let start = 0; start < bytes.length; ) {
      const end = pathByteChunkEnd(bytes, start);
      const len = end - start;
      if (len > 0x7fffffff - 64) {
        throw new RangeError('Path is too large for the WebAssembly store');
      }
      const ptr = this.exports.inputBegin(len);
      this.sync();
      this.#u8.set(bytes.subarray(start, end), ptr);
      consume(ptr, len);
      start = end;
    }
  }

  // Nothing is consumed until the entire batch succeeds. If a path needs
  // escaping or UTF-8, the normal encoder overwrites this partial block.
  #copyAscii(batch: readonly string[], ptr: number): boolean {
    const bytes = this.#u8;
    for (const path of batch) {
      for (let i = 0; i < path.length; i++) {
        const code = path.charCodeAt(i);
        if (code > 127 || code === 10) {
          return false;
        }
        bytes[ptr++] = code;
      }
      bytes[ptr++] = 10;
    }
    return true;
  }

  /**
   * UTF-8 text of a segment. While every interned name is ASCII, byte
   * offsets are character offsets, so names slice out of one decoded copy
   * of the arena instead of paying a TextDecoder call each.
   */
  segmentText(segmentId: number): string {
    const off = this.i32(ArrayId.segOff)[segmentId];
    const len = this.i32(ArrayId.segLen)[segmentId] & SEG_LEN_MASK;
    if (
      this.#buffer instanceof ArrayBuffer &&
      this.exports.segmentsAscii() !== 0
    ) {
      if (off + len > this.#arenaText.length) {
        this.#arenaText = this.#decode(this.u8(ArrayId.segBytes));
      }
      return this.#arenaText.slice(off, off + len);
    }
    const start = this.base(ArrayId.segBytes) + off;
    return this.decodePath(this.#u8.subarray(start, start + len));
  }

  /** Forget the decoded arena after the segment table was rebuilt. */
  invalidateSegments(): void {
    this.#arenaText = '';
  }

  #arenaText = '';
}
