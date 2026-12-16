import { expect, test } from 'bun:test';

import { assertLineFedParity, tokenKinds } from './_util';

test('mojo: struct, trait, and binding declarations', () => {
  const code =
    'struct Pair[T: Copyable](Movable):\n    var first: T\n    comptime size = 2\n    alias Twin = Pair[T]\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['struct', 'keyword.declaration'],
    ['Pair', 'type.class'],
    ['[', 'punctuation.bracket'],
    ['T', 'type'],
    [':', 'punctuation.delimiter'],
    ['Copyable', 'type'],
    ['](', 'punctuation.bracket'],
    ['Movable', 'type'],
    [')', 'punctuation.bracket'],
    [':', 'punctuation.delimiter'],
    ['var', 'keyword.declaration'],
    ['first', 'variable'],
    [':', 'punctuation.delimiter'],
    ['T', 'type'],
    ['comptime', 'keyword.declaration'],
    ['size', 'variable'],
    ['=', 'operator'],
    ['2', 'number'],
    ['alias', 'keyword.declaration'],
    ['Twin', 'type'],
    ['=', 'operator'],
    ['Pair', 'type'],
    ['[', 'punctuation.bracket'],
    ['T', 'type'],
    [']', 'punctuation.bracket'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: argument conventions are keywords only before a parameter name', () => {
  expect(
    tokenKinds(
      'mojo',
      'fn swap(mut self, out result: Int, deinit other: Self, read: Int) raises:'
    )
  ).toEqual([
    ['fn', 'keyword.declaration'],
    ['swap', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['mut', 'keyword'],
    ['self', 'variable.special'],
    [',', 'punctuation.delimiter'],
    ['out', 'keyword'],
    ['result', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Int', 'type.builtin'],
    [',', 'punctuation.delimiter'],
    ['deinit', 'keyword'],
    ['other', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Self', 'variable.special'],
    [',', 'punctuation.delimiter'],
    ['read', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Int', 'type.builtin'],
    [')', 'punctuation.bracket'],
    ['raises', 'keyword'],
    [':', 'punctuation.delimiter'],
  ]);
  // outside a parameter list the convention words are ordinary names
  expect(tokenKinds('mojo', 'out = 1\nvar read = out')).toEqual([
    ['out', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
    ['var', 'keyword.declaration'],
    ['read', 'variable'],
    ['=', 'operator'],
    ['out', 'variable'],
  ]);
});

test('mojo: compile-time parameter lists, var and ref arguments, SIMD types', () => {
  expect(
    tokenKinds(
      'mojo',
      'fn f[mut: Bool](var x: Int8, ref y: UInt64) -> Float32 where mut:'
    )
  ).toEqual([
    ['fn', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['[', 'punctuation.bracket'],
    ['mut', 'variable'],
    [':', 'punctuation.delimiter'],
    ['Bool', 'type.builtin'],
    ['](', 'punctuation.bracket'],
    ['var', 'keyword.declaration'],
    ['x', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Int8', 'type.builtin'],
    [',', 'punctuation.delimiter'],
    ['ref', 'keyword'],
    ['y', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['UInt64', 'type.builtin'],
    [')', 'punctuation.bracket'],
    ['->', 'operator'],
    ['Float32', 'type.builtin'],
    ['where', 'keyword'],
    ['mut', 'variable'],
    [':', 'punctuation.delimiter'],
  ]);
});

test('mojo: MLIR builtins and backtick names', () => {
  const code =
    'x = __mlir_op.`index.add`(a, b)\ny = `unclosed\nz = type_of(x)\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['x', 'variable'],
    ['=', 'operator'],
    ['__mlir_op', 'keyword'],
    ['.', 'punctuation.delimiter'],
    ['`index.add`', 'property'],
    ['(', 'punctuation.bracket'],
    ['a', 'variable'],
    [',', 'punctuation.delimiter'],
    ['b', 'variable'],
    [')', 'punctuation.bracket'],
    ['y', 'variable'],
    ['=', 'operator'],
    ['`', null],
    ['unclosed', 'variable'],
    ['z', 'variable'],
    ['=', 'operator'],
    ['type_of', 'function'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: a trait method stub does not hide the next fn', () => {
  expect(
    tokenKinds(
      'mojo',
      'trait Shape:\n    fn area(self) -> Float64: ...\n\nfn main():\n    pass'
    ).slice(10, 13)
  ).toEqual([
    [': ...', 'punctuation.delimiter'],
    ['fn', 'keyword.declaration'],
    ['main', 'function.definition'],
  ]);
});

test('mojo: Mojo words do not change Python highlighting', () => {
  expect(
    tokenKinds('python', 'fn struct var comptime Int Self raises')
  ).toEqual([
    ['fn struct var comptime', 'variable'],
    ['Int Self', 'type'],
    ['raises', 'variable'],
  ]);
  expect(tokenKinds('python', 'x = `y`')).toEqual([
    ['x', 'variable'],
    ['=', 'operator'],
    ['`', null],
    ['y', 'variable'],
    ['`', null],
  ]);
});
