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
      'def swap(mut self, out result: Int, deinit other: Self, read: Int) raises:'
    )
  ).toEqual([
    ['def', 'keyword.declaration'],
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
      'def f[mut: Bool](var x: Int8, ref y: UInt64) -> Float32 where mut:'
    )
  ).toEqual([
    ['def', 'keyword.declaration'],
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

// `fn` was removed in 1.1 but stays reserved, so older code still reads.
test('mojo: a trait method stub does not hide the next legacy fn', () => {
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

test('mojo: enum and union declare types, with case members', () => {
  const code =
    'enum Color:\n    case red\nunion Shape:\n    case rect(Int, Int)\n__enum Old:\n    pass\n__union U:\n    pass\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['enum', 'keyword.declaration'],
    ['Color', 'type.class'],
    [':', 'punctuation.delimiter'],
    ['case', 'keyword.control'],
    ['red', 'variable'],
    ['union', 'keyword.declaration'],
    ['Shape', 'type.class'],
    [':', 'punctuation.delimiter'],
    ['case', 'keyword.control'],
    ['rect', 'function'],
    ['(', 'punctuation.bracket'],
    ['Int', 'type.builtin'],
    [',', 'punctuation.delimiter'],
    ['Int', 'type.builtin'],
    [')', 'punctuation.bracket'],
    ['__enum', 'keyword.declaration'],
    ['Old', 'type.class'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
    ['__union', 'keyword.declaration'],
    ['U', 'type.class'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: union and enum stay names after a dot and after def', () => {
  const code = 's.union(t)\ndef union(self, other: Self) -> Self:\n    pass\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['s', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['union', 'function.method'],
    ['(', 'punctuation.bracket'],
    ['t', 'variable'],
    [')', 'punctuation.bracket'],
    ['def', 'keyword.declaration'],
    ['union', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['self', 'variable.special'],
    [',', 'punctuation.delimiter'],
    ['other', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Self', 'variable.special'],
    [')', 'punctuation.bracket'],
    ['->', 'operator'],
    ['Self', 'variable.special'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: guard, comptime guard, and the deprecated __guard', () => {
  const code =
    'guard x > 0 else:\n    return\ncomptime guard n > 0 else:\n    return\n__guard ok else: return\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['guard', 'keyword.control'],
    ['x', 'variable'],
    ['>', 'operator'],
    ['0', 'number'],
    ['else', 'keyword.control'],
    [':', 'punctuation.delimiter'],
    ['return', 'keyword.control'],
    ['comptime', 'keyword.declaration'],
    ['guard', 'keyword.control'],
    ['n', 'variable'],
    ['>', 'operator'],
    ['0', 'number'],
    ['else', 'keyword.control'],
    [':', 'punctuation.delimiter'],
    ['return', 'keyword.control'],
    ['__guard', 'keyword.control'],
    ['ok', 'variable'],
    ['else', 'keyword.control'],
    [':', 'punctuation.delimiter'],
    ['return', 'keyword.control'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: __async and __await', () => {
  const code = '__async def f():\n    __await g()\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['__async', 'keyword.control'],
    ['def', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['()', 'punctuation.bracket'],
    [':', 'punctuation.delimiter'],
    ['__await', 'keyword.control'],
    ['g', 'function'],
    ['()', 'punctuation.bracket'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: where clauses, conforms_to, and __mlir_region', () => {
  const code =
    'def f[T: AnyType]() where conforms_to(T, Sized) else "need Sized":\n    x = __mlir_region\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['def', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['[', 'punctuation.bracket'],
    ['T', 'type'],
    [':', 'punctuation.delimiter'],
    ['AnyType', 'type.builtin'],
    [']()', 'punctuation.bracket'],
    ['where', 'keyword'],
    ['conforms_to', 'function'],
    ['(', 'punctuation.bracket'],
    ['T', 'type'],
    [',', 'punctuation.delimiter'],
    ['Sized', 'type'],
    [')', 'punctuation.bracket'],
    ['else', 'keyword.control'],
    ['"need Sized"', 'string'],
    [':', 'punctuation.delimiter'],
    ['x', 'variable'],
    ['=', 'operator'],
    ['__mlir_region', 'keyword'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: function effects after a signature or function type', () => {
  const code =
    'def g(f: def(Int) thin -> None) abi(.c) raises:\n    pass\ndef h() abi("C") raises thin -> Int:\n    pass\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['def', 'keyword.declaration'],
    ['g', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['f', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['def', 'keyword.declaration'],
    ['(', 'punctuation.bracket'],
    ['Int', 'type.builtin'],
    [')', 'punctuation.bracket'],
    ['thin', 'keyword'],
    ['->', 'operator'],
    ['None', 'constant.builtin'],
    [')', 'punctuation.bracket'],
    ['abi', 'keyword'],
    ['(', 'punctuation.bracket'],
    ['.', 'punctuation.delimiter'],
    ['c', 'property'],
    [')', 'punctuation.bracket'],
    ['raises', 'keyword'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
    ['def', 'keyword.declaration'],
    ['h', 'function.definition'],
    ['()', 'punctuation.bracket'],
    ['abi', 'keyword'],
    ['(', 'punctuation.bracket'],
    ['"C"', 'string'],
    [')', 'punctuation.bracket'],
    ['raises thin', 'keyword'],
    ['->', 'operator'],
    ['Int', 'type.builtin'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: effect words are plain names outside effect position', () => {
  const code =
    'var thin = 1\nvar abi = thin\nvar raises = 2\ncapturing = escaping\nf(raises)\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['var', 'keyword.declaration'],
    ['thin', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
    ['var', 'keyword.declaration'],
    ['abi', 'variable'],
    ['=', 'operator'],
    ['thin', 'variable'],
    ['var', 'keyword.declaration'],
    ['raises', 'variable'],
    ['=', 'operator'],
    ['2', 'number'],
    ['capturing', 'variable'],
    ['=', 'operator'],
    ['escaping', 'variable'],
    ['f', 'function'],
    ['(', 'punctuation.bracket'],
    ['raises', 'variable'],
    [')', 'punctuation.bracket'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: the removed capturing effect still reads as an effect', () => {
  const code = 'def f() capturing -> None:\n    pass\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['def', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['()', 'punctuation.bracket'],
    ['capturing', 'keyword'],
    ['->', 'operator'],
    ['None', 'constant.builtin'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: alias is a keyword only at a statement head before a name', () => {
  const code =
    'alias Vec4 = SIMD[DType.float32, 4]\nvar alias = 1\nf(alias)\nalias = 3\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['alias', 'keyword.declaration'],
    ['Vec4', 'type'],
    ['=', 'operator'],
    ['SIMD', 'type.builtin'],
    ['[', 'punctuation.bracket'],
    ['DType', 'type.builtin'],
    ['.', 'punctuation.delimiter'],
    ['float32', 'property'],
    [',', 'punctuation.delimiter'],
    ['4', 'number'],
    [']', 'punctuation.bracket'],
    ['var', 'keyword.declaration'],
    ['alias', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
    ['f', 'function'],
    ['(', 'punctuation.bracket'],
    ['alias', 'variable'],
    [')', 'punctuation.bracket'],
    ['alias', 'variable'],
    ['=', 'operator'],
    ['3', 'number'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: match and case are hard keywords', () => {
  const code =
    'match x:\n    case 1:\n        pass\nif case Some(v) = opt:\n    pass\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['match', 'keyword.control'],
    ['x', 'variable'],
    [':', 'punctuation.delimiter'],
    ['case', 'keyword.control'],
    ['1', 'number'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
    ['if case', 'keyword.control'],
    ['Some', 'type'],
    ['(', 'punctuation.bracket'],
    ['v', 'variable'],
    [')', 'punctuation.bracket'],
    ['=', 'operator'],
    ['opt', 'variable'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: ref[origin], imm, and escaped argument names', () => {
  const code =
    'def f(ref[o] x: Int, imm y: StringSpan, var `my count`: Int):\n    ref v = x\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['def', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['ref', 'keyword'],
    ['[', 'punctuation.bracket'],
    ['o', 'variable'],
    [']', 'punctuation.bracket'],
    ['x', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Int', 'type.builtin'],
    [',', 'punctuation.delimiter'],
    ['imm', 'keyword'],
    ['y', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['StringSpan', 'type.builtin'],
    [',', 'punctuation.delimiter'],
    ['var', 'keyword.declaration'],
    ['`my count`', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Int', 'type.builtin'],
    [')', 'punctuation.bracket'],
    [':', 'punctuation.delimiter'],
    ['ref', 'keyword'],
    ['v', 'variable'],
    ['=', 'operator'],
    ['x', 'variable'],
  ]);
  assertLineFedParity('mojo', code);
});

// An effect position must not outlive its line: a stream chunk reuses the
// input buffer, so a stale address could match a later line's gap.
test('mojo: an effect position does not carry into the next streamed line', () => {
  const code = 'def f() raises:\n    var x    = thin\n';
  expect(tokenKinds('mojo', code).slice(-4)).toEqual([
    ['var', 'keyword.declaration'],
    ['x', 'variable'],
    ['=', 'operator'],
    ['thin', 'variable'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: an escaped name after struct or def is the declared name', () => {
  const code = 'struct `S`:\n    def `f`(x: Int): pass\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['struct', 'keyword.declaration'],
    ['`S`', 'type.class'],
    [':', 'punctuation.delimiter'],
    ['def', 'keyword.declaration'],
    ['`f`', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Int', 'type.builtin'],
    [')', 'punctuation.bracket'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: an argument convention may precede an escaped name', () => {
  const code = 'def f(imm `my count`: Int, out `r`: Int): pass\nimm `x` = 1\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['def', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['imm', 'keyword'],
    ['`my count`', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Int', 'type.builtin'],
    [',', 'punctuation.delimiter'],
    ['out', 'keyword'],
    ['`r`', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Int', 'type.builtin'],
    [')', 'punctuation.bracket'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
    ['imm `x`', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: an __accesses clause and a __generator_type literal', () => {
  const code =
    'def len[F: __generator_type[T: Sized] Sized](x: F) raises -> Int __accesses(none F.origin):\n    pass\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['def', 'keyword.declaration'],
    ['len', 'function.definition'],
    ['[', 'punctuation.bracket'],
    ['F', 'type'],
    [':', 'punctuation.delimiter'],
    ['__generator_type', 'keyword'],
    ['[', 'punctuation.bracket'],
    ['T', 'type'],
    [':', 'punctuation.delimiter'],
    ['Sized', 'type'],
    [']', 'punctuation.bracket'],
    ['Sized', 'type'],
    ['](', 'punctuation.bracket'],
    ['x', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['F', 'type'],
    [')', 'punctuation.bracket'],
    ['raises', 'keyword'],
    ['->', 'operator'],
    ['Int', 'type.builtin'],
    ['__accesses', 'keyword'],
    ['(', 'punctuation.bracket'],
    ['none', 'variable'],
    ['F', 'type'],
    ['.', 'punctuation.delimiter'],
    ['origin', 'property'],
    [')', 'punctuation.bracket'],
    [':', 'punctuation.delimiter'],
    ['pass', 'keyword.control'],
  ]);
  assertLineFedParity('mojo', code);
});

// The mode in brackets keeps the name from reading as a plain call.
test('mojo: __unsafe_assume_referent_lifetime is a built-in function', () => {
  const code =
    'x = __unsafe_assume_referent_lifetime[\n    __mlir_attr.`#lit.mode<initialize>`\n](r)\n';
  expect(tokenKinds('mojo', code)).toEqual([
    ['x', 'variable'],
    ['=', 'operator'],
    ['__unsafe_assume_referent_lifetime', 'function'],
    ['[', 'punctuation.bracket'],
    ['__mlir_attr', 'keyword'],
    ['.', 'punctuation.delimiter'],
    ['`#lit.mode<initialize>`', 'property'],
    ['](', 'punctuation.bracket'],
    ['r', 'variable'],
    [')', 'punctuation.bracket'],
  ]);
  assertLineFedParity('mojo', code);
});

test('mojo: names that differ from the long built-in by one byte stay plain', () => {
  const name = '__unsafe_assume_referent_lifetime';
  for (let i = 0; i < name.length; i++) {
    const other = `${name.slice(0, i)}x${name.slice(i + 1)}`;
    const kind = tokenKinds('mojo', `x = ${other}[m](r)`)[2];
    expect(kind).toEqual([other, 'variable']);
  }
});
