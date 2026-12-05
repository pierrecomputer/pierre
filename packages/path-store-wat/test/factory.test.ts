import { PathStore as JSStore } from '@pierre/path-store';
import { describe, expect, test } from 'bun:test';

import { createStoreFactory } from '../lib/factory';
import { compileEngine } from './_engine';

const preparedInput = JSStore.preparePresortedInput(['src/a.ts']);

describe('Wasm store selection', () => {
  test('skips unsupported inputs before compilation and shares only the module', () => {
    let loads = 0;
    const create = createStoreFactory(() => {
      loads++;
      return compileEngine();
    });
    expect(create({ paths: ['b', 'a'] })).toBeNull();
    expect(create({ preparedInput: JSStore.prepareInput(['a']) })).toBeNull();
    expect(create({ preparedInput, sort: () => 0 })).toBeNull();
    expect(create({ preparedInput, initialExpansion: 2 ** 32 })).toBeNull();
    expect(loads).toBe(0);
    const first = create({ preparedInput });
    const second = create({ preparedInput: structuredClone(preparedInput) });
    expect(loads).toBe(1);
    expect(first).not.toBeNull();
    first?.add('b');
    expect(second?.list()).toEqual(['src/a.ts']);
  });

  test('caches blocked compilation', () => {
    let loads = 0;
    const create = createStoreFactory(() => {
      loads++;
      throw new WebAssembly.CompileError('blocked');
    });
    expect(create({ preparedInput })).toBeNull();
    expect(create({ preparedInput })).toBeNull();
    expect(loads).toBe(1);
  });

  test('falls back for link errors but propagates unexpected initialization failures', () => {
    const instance = WebAssembly.Instance;
    const compiledModule = compileEngine();
    try {
      for (const error of [
        new WebAssembly.LinkError('blocked'),
        new WebAssembly.RuntimeError('trap'),
        new RangeError('out of memory'),
      ]) {
        WebAssembly.Instance = new Proxy(instance, {
          construct() {
            throw error;
          },
        });
        const create = createStoreFactory(() => compiledModule);
        if (error instanceof WebAssembly.LinkError) {
          expect(create({ preparedInput })).toBeNull();
        } else {
          expect(() => create({ preparedInput })).toThrow(error);
        }
      }
    } finally {
      WebAssembly.Instance = instance;
    }
  });

  test('a path error propagates and a later build still uses Wasm', () => {
    const create = createStoreFactory(compileEngine);
    expect(() =>
      create({
        preparedInput: JSStore.preparePresortedInput(['a', 'a']),
      })
    ).toThrow('Duplicate path');
    expect(create({ preparedInput })?.list()).toEqual(['src/a.ts']);
  });
});
