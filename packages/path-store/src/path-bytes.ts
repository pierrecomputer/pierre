/** Default tree order, with a trailing slash for explicit directories. */
export interface PresortedPathBytes {
  readonly version: 1;
  readonly pathCount: number;
  readonly data: ArrayBuffer;
}

const CHUNK_BYTES = 256 * 1024;

// LF separates records, and UTF-8 cannot represent a lone surrogate.
// Escape those code units and the marker itself. The non-ASCII marker routes
// Wasm sort comparisons through the host, which sees the original JS strings.
const NON_ASCII_ESCAPES = /[\ud800-\udfff\ue000]/u;

export function escapePath(path: string): string {
  // Keep the LF test separate so the Unicode regexp can skip one-byte strings.
  return path.includes('\n') || NON_ASCII_ESCAPES.test(path)
    ? path.replace(
        /[\n\ud800-\udfff\ue000]/gu,
        (unit) => '\ue000' + unit.charCodeAt(0).toString(16).padStart(4, '0')
      )
    : path;
}

export function unescapePath(path: string): string {
  return path.includes('\ue000')
    ? path.replace(/\ue000([0-9a-f]{4})/g, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16))
      )
    : path;
}

/** End a chunk at a record boundary, even if a single record exceeds the target. */
export function pathByteChunkEnd(bytes: Uint8Array, start: number): number {
  const limit = start + CHUNK_BYTES;
  if (limit >= bytes.length) return bytes.length;
  const last = bytes.lastIndexOf(10, limit - 1);
  if (last >= start) return last + 1;
  const next = bytes.indexOf(10, limit);
  if (next < 0) throw new TypeError('Presorted path bytes must end with LF');
  return next + 1;
}

/** Encode in batches to avoid building a string the size of the entire tree. */
export function encodePresortedPathBytes(
  paths: readonly string[]
): PresortedPathBytes {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (let i = 0; i < paths.length; ) {
    const batch: string[] = [];
    let units = 0;
    while (i < paths.length && units < CHUNK_BYTES) {
      const path = escapePath(paths[i++]);
      batch.push(path);
      units += path.length + 1;
    }
    const chunk = encoder.encode(batch.join('\n') + '\n');
    chunks.push(chunk);
    length += chunk.length;
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return { version: 1, pathCount: paths.length, data: output.buffer };
}

// Some JS-only hosts lack TextDecoder. decodeURIComponent also rejects
// malformed UTF-8, and preserves a leading BOM as part of the first name.
function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder === 'function') {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes
    );
  }
  let encoded = '';
  for (const byte of bytes) {
    encoded +=
      byte < 128 && byte !== 37
        ? String.fromCharCode(byte)
        : '%' + byte.toString(16).padStart(2, '0');
  }
  return decodeURIComponent(encoded);
}

// Every name must have one representation. In particular, a pair of
// surrogates is a single Unicode scalar and must be encoded as ordinary UTF-8.
function validateEscapes(text: string): void {
  const invalidEscape = /\ue000(?!(?:000a|e000|d[89a-f][0-9a-f]{2}))/;
  const escapedPair = /\ue000d[89ab][0-9a-f]{2}\ue000d[c-f][0-9a-f]{2}/;
  if (invalidEscape.test(text) || escapedPair.test(text)) {
    throw new TypeError('Non-canonical escape in presorted path bytes');
  }
}

/** Check framing and encoding without building a path list. Order is trusted. */
export function validatePresortedPathBytes(input: PresortedPathBytes): void {
  const { data, pathCount, version } = input;
  if (version !== 1 || !Number.isSafeInteger(pathCount) || pathCount < 0) {
    throw new TypeError('Invalid presorted path byte version or count');
  }
  if (
    !(data instanceof ArrayBuffer) ||
    Object.getPrototypeOf(data) !== ArrayBuffer.prototype ||
    Reflect.get(ArrayBuffer.prototype, 'resizable', data) === true
  ) {
    throw new TypeError('Presorted path bytes require a fixed ArrayBuffer');
  }
  // The native getter rejects spoofed or shared buffers. Constructing a
  // view also distinguishes a detached buffer from a valid empty one.
  const length = Reflect.get(ArrayBuffer.prototype, 'byteLength', data);
  const bytes = new Uint8Array(data);
  if (length > 0 && bytes[length - 1] !== 10) {
    throw new TypeError('Presorted path bytes must end with LF');
  }

  const view = new DataView(data);
  let count = 0;
  for (let start = 0; start < length; ) {
    const end = pathByteChunkEnd(bytes, start);
    let bits = 0;
    let i = start;
    // Skip four bytes at once when none is LF. Subtraction detects zero
    // bytes after XOR, but borrows can also flag a neighbor. Count exact
    // matches individually and retain the high bits to detect non-ASCII.
    for (; i + 4 <= end; i += 4) {
      const word = view.getUint32(i, true);
      bits |= word;
      const x = word ^ 0x0a0a0a0a;
      if (((x - 0x01010101) & ~x & 0x80808080) !== 0) {
        if ((word & 255) === 10) count++;
        if (((word >>> 8) & 255) === 10) count++;
        if (((word >>> 16) & 255) === 10) count++;
        if (word >>> 24 === 10) count++;
      }
    }
    for (; i < end; i++) {
      bits |= bytes[i];
      if (bytes[i] === 10) count++;
    }
    if ((bits & 0x80808080) !== 0) {
      validateEscapes(decodeUtf8(bytes.subarray(start, end)));
    }
    start = end;
  }
  if (count !== pathCount) {
    throw new TypeError('Presorted path byte count does not match the records');
  }
}

/** Materialize a validated handle only when callers or the JS store need strings. */
export function decodePresortedPathBytes(input: PresortedPathBytes): string[] {
  const bytes = new Uint8Array(input.data);
  const paths: string[] = [];
  for (let start = 0; start < bytes.length; ) {
    const end = pathByteChunkEnd(bytes, start);
    const text = decodeUtf8(bytes.subarray(start, end - 1));
    for (const path of text.split('\n')) {
      paths.push(unescapePath(path));
    }
    start = end;
  }
  return paths;
}
