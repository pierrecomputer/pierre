/// <reference lib="es2024.arraybuffer" />
import type { ElementContent, Properties } from 'hast';

import { setDeferredArrayItem } from '../utils/setDeferredArrayItem';

const HOLE = 0;
const TEXT = 1;
const ELEMENT = 2;
const OTHER = 3;
const UNDEFINED = 0;
const NULL = 1;
const TRUE = 2;
const FALSE = 3;
const STRING = 4;
const INTEGER = 5;
const EXTRA = 6;
const PRIMITIVES = [undefined, null, true, false];
const MAX_CHUNK_LENGTH = 65536;
const WIDE_GROWTH_BYTES = 1024 * 1024;
const WIDE_BYTES_PER_LINE = 1024;
const MAX_WIDE_BYTES = 256 * WIDE_GROWTH_BYTES;

type InstructionChunk = Uint16Array<ArrayBuffer> | Int32Array<ArrayBuffer>;

export interface EncodedHastLines {
  ops: Uint8Array<ArrayBuffer> | InstructionChunk;
  offsets: Uint32Array<ArrayBuffer>;
  strings: string[];
  text: string;
  extras: unknown[];
}

// File and diff rows carry source line numbers. If the last one needs
// 32 bits, write directly into a resizable transfer buffer. The reservation
// bounds address space, not input size: denser results continue in chunks.
function createWideBuffer(
  lines: ElementContent[],
  capacity: number
): ArrayBuffer | undefined {
  const last = lines[lines.length - 1];
  const lineNumber =
    last?.type === 'element' ? last.properties?.['data-line'] : undefined;
  if (
    typeof lineNumber !== 'number' ||
    lineNumber < 65536 ||
    (lineNumber | 0) !== lineNumber ||
    typeof ArrayBuffer.prototype.resize !== 'function'
  ) {
    return undefined;
  }
  try {
    return new ArrayBuffer(capacity * 4, {
      maxByteLength: Math.min(
        MAX_WIDE_BYTES,
        lines.length * WIDE_BYTES_PER_LINE
      ),
    });
  } catch (error) {
    // A runtime may support resizing but lack room for this reservation.
    if (!(error instanceof RangeError)) throw error;
    return undefined;
  }
}

export function encodeHastLines(lines: ElementContent[]): EncodedHastLines {
  let capacity = Math.max(32, Math.min(MAX_CHUNK_LENGTH, lines.length * 32));
  const wide = createWideBuffer(lines, capacity);
  let ops: InstructionChunk =
    wide != null ? new Int32Array(wide) : new Uint16Array(capacity);
  const chunks: InstructionChunk[] = [];
  let completed = 0;
  let usedBits = 0;
  let length = 0;
  const offsets = new Uint32Array(lines.length * 2);
  const strings: string[] = [];
  const stringIds = new Map<string, number>();
  const extras: unknown[] = [];
  let text = '';

  // Keep earlier chunks narrow even if a late signed or large operand
  // requires 32 bits. Copy each chunk only once, into the transfer buffer.
  function push(value: number): void {
    usedBits |= value;
    if (
      length === capacity ||
      (value >>> 16 !== 0 && ops instanceof Uint16Array)
    ) {
      if (wide != null && wide.byteLength < wide.maxByteLength) {
        const growth = Math.min(wide.byteLength, WIDE_GROWTH_BYTES);
        wide.resize(Math.min(wide.maxByteLength, wide.byteLength + growth));
        capacity = ops.length;
      } else {
        chunks.push(ops.subarray(0, length));
        completed += length;
        length = 0;
        capacity = Math.min(MAX_CHUNK_LENGTH, capacity * 2);
        ops =
          usedBits >>> 16 === 0
            ? new Uint16Array(capacity)
            : new Int32Array(capacity);
      }
    }
    ops[length++] = value;
  }

  function intern(value: string): number {
    let id = stringIds.get(value);
    if (id == null) {
      id = strings.length;
      strings.push(value);
      stringIds.set(value, id);
    }
    return id;
  }

  function encodeNode(node: ElementContent): void {
    let keys = 0;
    for (const _ in node) keys++;
    if (node?.type === 'text' && keys === 2) {
      push(TEXT);
      push(node.value.length);
      text += node.value;
    } else if (
      node?.type === 'element' &&
      keys === 4 &&
      node.properties != null &&
      Object.getPrototypeOf(node.properties) === Object.prototype
    ) {
      push(ELEMENT);
      push(intern(node.tagName));
      let count = 0;
      for (const _ in node.properties) count++;
      push(count);
      for (const key in node.properties) {
        const value = node.properties[key];
        push(intern(key));
        if (value === undefined) push(UNDEFINED);
        else if (value === null) push(NULL);
        else if (value === true) push(TRUE);
        else if (value === false) push(FALSE);
        else if (typeof value === 'string') {
          push(STRING);
          push(intern(value));
        } else if (
          typeof value === 'number' &&
          (value | 0) === value &&
          !Object.is(value, -0)
        ) {
          push(INTEGER);
          push(value);
        } else {
          push(EXTRA);
          push(extras.length);
          extras.push(value);
        }
      }
      push(node.children.length);
      for (let index = 0; index < node.children.length; index++) {
        if (index in node.children) encodeNode(node.children[index]);
        else push(HOLE);
      }
    } else {
      push(OTHER);
      push(extras.length);
      extras.push(node);
    }
  }

  for (let index = 0; index < lines.length; index++) {
    offsets[index * 2] = completed + length;
    offsets[index * 2 + 1] = text.length;
    if (index in lines) encodeNode(lines[index]);
    else push(HOLE);
  }
  // Deferred rows retain the entire backing store, including any unused space.
  const Words =
    usedBits >>> 8 === 0
      ? Uint8Array
      : usedBits >>> 16 === 0
        ? Uint16Array
        : Int32Array;
  if (chunks.length === 0 && ops instanceof Words) {
    if (wide != null && length !== capacity) wide.resize(length * 4);
    if (ops.length === length) return { ops, offsets, strings, text, extras };
  }
  const packed = new Words(completed + length);
  let start = 0;
  for (const chunk of chunks) {
    packed.set(chunk, start);
    start += chunk.length;
  }
  packed.set(ops.subarray(0, length), completed);
  return { ops: packed, offsets, strings, text, extras };
}

export function decodeHastLines(
  encoded: EncodedHastLines | ElementContent[]
): ElementContent[] {
  if (Array.isArray(encoded)) return encoded;
  const { ops, offsets, strings, text, extras } = encoded;
  const lines: ElementContent[] = new Array(offsets.length / 2);
  let position = 0;
  let textPosition = 0;

  function decodeNodes(count: number): ElementContent[] {
    const nodes: ElementContent[] = new Array(count);
    for (let index = 0; index < count; index++) {
      const kind = ops[position++];
      if (kind === HOLE) continue;
      if (kind === TEXT) {
        const end = textPosition + ops[position++];
        nodes[index] = { type: 'text', value: text.slice(textPosition, end) };
        textPosition = end;
      } else if (kind === ELEMENT) {
        const tagName = strings[ops[position++]];
        const properties: Properties = {};
        for (let remaining = ops[position++]; remaining > 0; remaining--) {
          const key = strings[ops[position++]];
          const type = ops[position++];
          const value =
            type === STRING
              ? strings[ops[position++]]
              : type === INTEGER
                ? ops[position++]
                : type === EXTRA
                  ? (extras[ops[position++]] as Properties[string])
                  : PRIMITIVES[type];
          if (key === '__proto__') {
            Object.defineProperty(properties, key, {
              value,
              enumerable: true,
              configurable: true,
              writable: true,
            });
          } else properties[key] = value;
        }
        nodes[index] = {
          type: 'element',
          tagName,
          properties,
          children: decodeNodes(ops[position++]),
        };
      } else nodes[index] = extras[ops[position++]] as ElementContent;
    }
    return nodes;
  }

  for (let index = 0; index < lines.length; index++) {
    if (ops[offsets[index * 2]] === HOLE) continue;
    // The encoded buffers outlive every row, so rows are re-decoded on read
    // rather than kept as a second copy of the whole result.
    setDeferredArrayItem(
      lines,
      index,
      () => {
        position = offsets[index * 2];
        textPosition = offsets[index * 2 + 1];
        return decodeNodes(1)[0];
      },
      { retain: false }
    );
  }
  return lines;
}
