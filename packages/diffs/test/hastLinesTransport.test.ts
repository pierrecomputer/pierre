import { describe, expect, test } from 'bun:test';
import type { Element, ElementContent } from 'hast';

import {
  decodeHastLines,
  encodeHastLines,
} from '../src/worker/hastLinesTransport';

describe('worker HAST transport', () => {
  test.each([
    [255, Uint8Array],
    [256, Uint16Array],
    [65535, Uint16Array],
    [65536, Int32Array],
    [-1, Int32Array],
    [2147483647, Int32Array],
  ] as const)(
    'packs a property of %i without spare capacity',
    (value, Words) => {
      const lines: ElementContent[] = [
        {
          type: 'element',
          tagName: 'span',
          properties: { style: 'color:red', 'data-line': value },
          children: [{ type: 'text', value: '雪' }],
        },
      ];
      const encoded = encodeHastLines(lines);
      expect(encoded.ops).toBeInstanceOf(Words);
      expect(encoded.ops.buffer.byteLength).toBe(encoded.ops.byteLength);
      expect(decodeHastLines(encoded)[0]).toEqual(lines[0]);
    }
  );

  test('keeps wide offsets into narrow instructions and widens for a late long token', () => {
    const lines: ElementContent[] = Array.from({ length: 32769 }, () => ({
      type: 'text',
      value: '🚀',
    }));
    const narrow = encodeHastLines(lines);
    expect(narrow.ops).toBeInstanceOf(Uint8Array);
    expect(narrow.offsets).toBeInstanceOf(Uint32Array);
    expect(Array.from(narrow.offsets.slice(-2))).toEqual([65536, 65536]);

    lines.push({ type: 'text', value: '雪'.repeat(65536) });
    lines.push({ type: 'text', value: 'end' });
    const wide = encodeHastLines(lines);
    expect(wide.ops).toBeInstanceOf(Int32Array);
    expect(wide.ops.buffer.byteLength).toBe(wide.ops.byteLength);
    const decoded = decodeHastLines(wide);
    expect(decoded.slice(-4)).toEqual(lines.slice(-4));
    expect(decoded[0]).toEqual(lines[0]);
  });

  test('grows and transfers a wide buffer for a short hunk at a high source line', () => {
    const lines: ElementContent[] = [65535, 65536].map((line) => ({
      type: 'element',
      tagName: 'div',
      properties: { 'data-line': line, style: 'color:red' },
      children: Array.from({ length: 30 }, () => ({
        type: 'text',
        value: '雪',
      })),
    }));
    const encoded = encodeHastLines(lines);
    expect(encoded.ops).toBeInstanceOf(Int32Array);
    expect(encoded.ops.buffer.resizable).toBe(true);
    expect(encoded.ops.byteLength).toBe(encoded.ops.buffer.byteLength);
    const transferred = structuredClone(encoded, {
      transfer: [encoded.ops.buffer, encoded.offsets.buffer],
    });
    expect(encoded.ops.byteLength).toBe(0);
    const decoded = decodeHastLines(transferred);
    expect(decoded[1]).toEqual(lines[1]);
    expect(decoded[0]).toEqual(lines[0]);
  });

  test('continues in chunks when dense rows exceed the wide reservation', () => {
    const lines: ElementContent[] = [
      {
        type: 'element',
        tagName: 'div',
        properties: {},
        children: Array.from({ length: 1024 }, () => ({
          type: 'text',
          value: 'a',
        })),
      },
      {
        type: 'element',
        tagName: 'div',
        properties: { 'data-line': 90000, 'data-alt-line': -1 },
        children: [{ type: 'text', value: 'last' }],
      },
    ];
    const encoded = encodeHastLines(lines);
    expect(encoded.ops).toBeInstanceOf(Int32Array);
    expect(encoded.ops.buffer.resizable).toBe(false);
    expect(encoded.ops.byteLength).toBe(encoded.ops.buffer.byteLength);
    expect(structuredClone(decodeHastLines(encoded))).toEqual(lines);
  });

  test('round-trips decorations, metadata, and property value types', () => {
    const line: Element = {
      type: 'element',
      tagName: 'div',
      properties: {
        'data-line': 42,
        'data-alt-line': undefined,
        'data-line-index': '0,1',
        'data-line-type': 'change-addition',
        className: ['line', 'highlighted'],
        hidden: false,
        disabled: true,
        title: null,
        style: '',
        'data-fraction': 0.5,
        'data-large': 2147483648,
        'data-negative': -2147483648,
        'data-infinity': Infinity,
        'data-nan': NaN,
        'data-zero': -0,
      },
      children: [
        {
          type: 'element',
          tagName: 'span',
          properties: { 'data-diff-span': '', 'data-char': 2 },
          children: [
            { type: 'text', value: '\ud800🚀<&雪' },
            {
              type: 'element',
              tagName: 'span',
              properties: { style: 'color:var(--token-keyword)' },
              children: [{ type: 'text', value: '\udc00' }],
            },
          ],
        },
        { type: 'comment', value: 'metadata' },
        {
          type: 'text',
          value: 'positioned',
          position: {
            start: { line: 1, column: 1, offset: 0 },
            end: { line: 1, column: 11, offset: 10 },
          },
          data: { marker: new Date(0), nested: { value: undefined } },
        },
        {
          type: 'element',
          tagName: 'template',
          properties: {},
          children: [],
          content: { type: 'root', children: [{ type: 'text', value: 'x' }] },
        },
      ],
    };
    Object.defineProperty(line.properties, '__proto__', {
      value: 'preserved',
      enumerable: true,
    });
    const lines: ElementContent[] = [line, { type: 'text', value: '' }];
    const encoded = encodeHastLines(lines);
    const transferred = structuredClone(encoded, {
      transfer: [encoded.ops.buffer, encoded.offsets.buffer],
    });
    expect(encoded.ops.byteLength).toBe(0);
    expect(encoded.offsets.byteLength).toBe(0);
    const decoded = decodeHastLines(transferred);
    expect(structuredClone(decoded)).toEqual(structuredClone(lines));
    if (decoded[0].type !== 'element') throw new Error('Expected element');
    expect(Object.getPrototypeOf(decoded[0].properties)).toBe(Object.prototype);
    expect(Object.hasOwn(decoded[0].properties, '__proto__')).toBe(true);
    expect(decoded[0].properties.__proto__).toBe('preserved');
  });

  test('preserves sparse rows and child arrays', () => {
    const lines: ElementContent[] = new Array(4);
    const children: ElementContent[] = new Array(3);
    children[1] = { type: 'text', value: 'nested' };
    lines[2] = { type: 'element', tagName: 'span', properties: {}, children };
    const decoded = decodeHastLines(structuredClone(encodeHastLines(lines)));
    expect(decoded.length).toBe(4);
    expect(Object.keys(decoded)).toEqual(['2']);
    expect(0 in decoded).toBe(false);
    expect(structuredClone(decoded)).toEqual(lines);
    if (decoded[2].type !== 'element') throw new Error('Expected element');
    expect(Object.keys(decoded[2].children)).toEqual(['1']);
  });

  test('decodes rows on read without retaining them and keeps array mutations', () => {
    const lines: ElementContent[] = Array.from({ length: 8 }, (_, index) => ({
      type: 'element',
      tagName: 'div',
      properties: { 'data-line': index + 1 },
      children: [{ type: 'text', value: `${index}:🚀` }],
    }));
    const decoded = decodeHastLines(structuredClone(encodeHastLines(lines)));
    expect(Array.isArray(decoded)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(decoded, '0')?.get).toBeDefined();
    expect(decoded[7]).toEqual(lines[7]);
    expect(decoded[2]).toEqual(lines[2]);
    // Each read decodes a fresh row; the decoded HAST is not kept alive by
    // the array, so a row stays a getter after it has been read.
    expect(decoded[2]).not.toBe(decoded[2]);
    expect(decoded[2]).toEqual(decoded[2]);
    expect(Object.getOwnPropertyDescriptor(decoded, '0')?.get).toBeDefined();
    expect(Object.getOwnPropertyDescriptor(decoded, '2')?.get).toBeDefined();
    expect(decoded.slice(3, 5)).toEqual(lines.slice(3, 5));
    const replacement: ElementContent = { type: 'text', value: 'replacement' };
    decoded[0] = replacement;
    lines[0] = replacement;
    expect(decoded[0]).toBe(replacement);
    decoded.splice(1, 2, replacement);
    lines.splice(1, 2, replacement);
    expect(structuredClone(decoded)).toEqual(lines);
    expect(JSON.stringify(decoded)).toBe(JSON.stringify(lines));
  });

  test('accepts legacy worker arrays and empty results', () => {
    const lines: ElementContent[] = [{ type: 'text', value: 'legacy' }];
    expect(decodeHastLines(lines)).toBe(lines);
    const empty = encodeHastLines([]);
    expect(empty.ops.buffer.byteLength).toBe(0);
    expect(decodeHastLines(empty)).toEqual([]);
  });

  test('frozen and sealed results decode rows out of order', () => {
    const lines: ElementContent[] = [
      { type: 'text', value: 'first 🚀' },
      { type: 'text', value: 'second 雪' },
    ];
    for (const lock of [Object.freeze, Object.seal]) {
      const decoded = decodeHastLines(structuredClone(encodeHastLines(lines)));
      lock(decoded);
      const second = decoded[1];
      expect(second).toEqual(lines[1]);
      expect(decoded[0]).toEqual(lines[0]);
      expect(decoded[1]).toEqual(second);
      expect(structuredClone(decoded)).toEqual(lines);
    }
  });

  test('assignments follow sealed and frozen array semantics', () => {
    const lines: ElementContent[] = [
      { type: 'text', value: 'first' },
      { type: 'text', value: 'second' },
    ];
    const replacement: ElementContent = { type: 'text', value: 'replacement' };

    const sealed = decodeHastLines(structuredClone(encodeHastLines(lines)));
    Object.seal(sealed);
    sealed[1] = replacement;
    expect(sealed[1]).toBe(replacement);
    expect(sealed[0]).toEqual(lines[0]);

    const frozen = decodeHastLines(structuredClone(encodeHastLines(lines)));
    Object.freeze(frozen);
    expect(() => {
      frozen[1] = replacement;
    }).toThrow(TypeError);
    expect(frozen[1]).toEqual(lines[1]);
  });

  test('retains custom HAST with absent or null properties', () => {
    for (const properties of [undefined, null]) {
      const line: Element = {
        type: 'element',
        tagName: 'div',
        properties: {},
        children: [],
      };
      Reflect.set(line, 'properties', properties);
      const decoded = decodeHastLines(structuredClone(encodeHastLines([line])));
      expect(structuredClone(decoded)).toEqual([line]);
    }
  });
});
