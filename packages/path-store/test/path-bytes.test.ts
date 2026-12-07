import { describe, expect, test } from 'bun:test';

import {
  decodePresortedPathBytes,
  encodePresortedPathBytes,
  pathByteChunkEnd,
  type PresortedPathBytes,
  validatePresortedPathBytes,
} from '../src/path-bytes';

function payload(data: ArrayBuffer, pathCount = 1): PresortedPathBytes {
  return { data, pathCount, version: 1 };
}

function roundTrip(paths: string[]): void {
  const input = encodePresortedPathBytes(paths);
  validatePresortedPathBytes(input);
  expect(decodePresortedPathBytes(input)).toEqual(paths);
}

describe('presorted path bytes', () => {
  test('uses canonical UTF-8 and terminates every record, including empty names', () => {
    const paths = ['\ufeffdir/', 'dir/a\nb', '\ue000', '\ud800', '😀', ''];
    const input = encodePresortedPathBytes(paths);
    expect(input.pathCount).toBe(paths.length);
    expect(new Uint8Array(input.data)).toEqual(
      new TextEncoder().encode(
        '\ufeffdir/\ndir/a\ue000000ab\n\ue000e000\n\ue000d800\n😀\n\n'
      )
    );
    roundTrip(paths);
    roundTrip([]);
    roundTrip(['']);
    roundTrip(['\udbff', '\udc00', '\udfff\ud800', '\ue000d800', '\ufffd']);
    roundTrip(['\v', '', '\v\v', '\0', '\r', '\ue000\ue000', 'Å10', 'å2']);
  });

  test('ends batches at LF even around UTF-8, escapes and oversized records', () => {
    const limit = 256 * 1024;
    const paths = [
      'a'.repeat(limit - 3),
      '\ufeff😀',
      'b'.repeat(limit - 4) + '\ud800',
      'end',
    ];
    const input = encodePresortedPathBytes(paths);
    const bytes = new Uint8Array(input.data);
    const first = pathByteChunkEnd(bytes, 0);
    const second = pathByteChunkEnd(bytes, first);
    const third = pathByteChunkEnd(bytes, second);
    expect(first).toBe(limit - 2);
    expect(second).toBe(first + 8);
    expect(third).toBeGreaterThan(second + limit);
    expect(pathByteChunkEnd(bytes, third)).toBe(bytes.length);
    validatePresortedPathBytes(input);
    expect(decodePresortedPathBytes(input)).toEqual(paths);
  });

  test('rejects count, framing and shape errors', () => {
    const input = encodePresortedPathBytes(['a', '']);
    for (const invalid of [
      null,
      {},
      { ...input, version: 2 },
      ...[-1, 1, 1.5, 3, NaN, Infinity, '2'].map((pathCount) => ({
        ...input,
        pathCount,
      })),
      payload(new Uint8Array([10, 65]).buffer),
      payload(new ArrayBuffer(0)),
      { ...input, data: new Uint8Array(input.data) },
      { ...input, data: Object.create(ArrayBuffer.prototype) },
      { ...input, data: new SharedArrayBuffer(0), pathCount: 0 },
      { ...input, data: new (class extends ArrayBuffer {})(0), pathCount: 0 },
    ]) {
      expect(() =>
        validatePresortedPathBytes(invalid as PresortedPathBytes)
      ).toThrow();
    }
  });

  test('accepts a transferred copy and rejects detached or resizable storage', () => {
    const input = encodePresortedPathBytes([]);
    const copy = structuredClone(input, { transfer: [input.data] });
    validatePresortedPathBytes(copy);
    expect(() => validatePresortedPathBytes(input)).toThrow();
    const resizable = Reflect.construct(ArrayBuffer, [0, { maxByteLength: 4 }]);
    expect(() => validatePresortedPathBytes(payload(resizable, 0))).toThrow();
  });

  test('rejects malformed UTF-8 and noncanonical escapes', () => {
    for (const invalid of [
      [0x80],
      [0xc0, 0xaf],
      [0xed, 0xa0, 0x80],
      [0xf4, 0x90, 0x80, 0x80],
      [0xe2, 0x82],
    ]) {
      const input = payload(new Uint8Array([...invalid, 10]).buffer);
      expect(() => validatePresortedPathBytes(input)).toThrow();
    }
    for (const invalid of [
      '\ue000',
      '\ue000d800\ue000dc00',
      '\ue000dbff\ue000dfff',
      '\ue0000041',
      '\ue000000A',
      '\ue000D800',
      '\ue000d700',
      '\ue000d8xx',
    ]) {
      const input = payload(new TextEncoder().encode(invalid + '\n').buffer);
      expect(() => validatePresortedPathBytes(input)).toThrow();
    }
  });

  test('preserves names and rejects invalid UTF-8 even without TextDecoder', () => {
    const paths = ['\ufeff雪%', 'a%20b', '😀\udfff\n', ''];
    const input = encodePresortedPathBytes(paths);
    const decoder = globalThis.TextDecoder;
    try {
      Reflect.set(globalThis, 'TextDecoder', undefined);
      validatePresortedPathBytes(input);
      expect(decodePresortedPathBytes(input)).toEqual(paths);
      expect(() =>
        validatePresortedPathBytes(payload(new Uint8Array([0x80, 10]).buffer))
      ).toThrow();
    } finally {
      globalThis.TextDecoder = decoder;
    }
  });
});
