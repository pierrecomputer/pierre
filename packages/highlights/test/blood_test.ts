import { expect, test } from 'bun:test';

import { assertLineFedParity, tokenKinds } from './_util';

test('blood: comments, shebang, attributes, and declarations', () => {
  expect(
    tokenKinds(
      'blood',
      '#!/usr/bin/env blood\n/// doc\n// line\nnamespace shop.cart\n@budget(max_heap_allocs: 0)\n@#pin\npub fn add(mut a: u64, b: view Self) -> bool {\n  let x = 1 /* not comment */\n  return self.ok(a, b, x.field)\n}'
    )
  ).toEqual([
    ['#!/usr/bin/env blood', 'comment'],
    ['/// doc', 'comment.doc'],
    ['// line', 'comment'],
    ['namespace', 'keyword.declaration'],
    ['shop', 'namespace'],
    ['.', 'punctuation.delimiter'],
    ['cart', 'namespace'],
    ['@budget', 'attribute'],
    ['(', 'punctuation.bracket'],
    ['max_heap_allocs', 'variable'],
    [':', 'punctuation.delimiter'],
    ['0', 'number'],
    [')', 'punctuation.bracket'],
    ['@#pin', 'attribute'],
    ['pub', 'keyword'],
    ['fn', 'keyword.declaration'],
    ['add', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['mut', 'keyword'],
    ['a', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['u64', 'type.builtin'],
    [',', 'punctuation.delimiter'],
    ['b', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['view', 'keyword'],
    ['Self', 'type.builtin'],
    [')', 'punctuation.bracket'],
    ['->', 'operator'],
    ['bool', 'type.builtin'],
    ['{', 'punctuation.bracket'],
    ['let', 'keyword.declaration'],
    ['x', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
    ['/*', 'operator'],
    ['not comment', 'variable'],
    ['*/', 'operator'],
    ['return', 'keyword.control'],
    ['self', 'variable.special'],
    ['.', 'punctuation.delimiter'],
    ['ok', 'function.method'],
    ['(', 'punctuation.bracket'],
    ['a', 'variable'],
    [',', 'punctuation.delimiter'],
    ['b', 'variable'],
    [',', 'punctuation.delimiter'],
    ['x', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['field', 'property'],
    [')', 'punctuation.bracket'],
    ['}', 'punctuation.bracket'],
  ]);
});

test('blood: companion functions, generic signature commas, and tuple indexes', () => {
  expect(
    tokenKinds(
      'blood',
      'pub fn Line.total(l: Line) -> u64 { l.total() + l.qty * 3 }\nfn f(x: Map<Key, Value>, y: Value) { let z = t.0.0 + t. 0.1 + 0.5 }'
    )
  ).toEqual([
    ['pub', 'keyword'],
    ['fn', 'keyword.declaration'],
    ['Line', 'type'],
    ['.', 'punctuation.delimiter'],
    ['total', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['l', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Line', 'type'],
    [')', 'punctuation.bracket'],
    ['->', 'operator'],
    ['u64', 'type.builtin'],
    ['{', 'punctuation.bracket'],
    ['l', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['total', 'function.method'],
    ['()', 'punctuation.bracket'],
    ['+', 'operator'],
    ['l', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['qty', 'property'],
    ['*', 'operator'],
    ['3', 'number'],
    ['}', 'punctuation.bracket'],
    ['fn', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Map', 'type'],
    ['<', 'operator'],
    ['Key', 'type'],
    [',', 'punctuation.delimiter'],
    ['Value', 'type'],
    ['>', 'operator'],
    [',', 'punctuation.delimiter'],
    ['y', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['Value', 'type'],
    [') {', 'punctuation.bracket'],
    ['let', 'keyword.declaration'],
    ['z', 'variable'],
    ['=', 'operator'],
    ['t', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['0', 'number'],
    ['.', 'punctuation.delimiter'],
    ['0', 'number'],
    ['+', 'operator'],
    ['t', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['0', 'number'],
    ['.', 'punctuation.delimiter'],
    ['1', 'number'],
    ['+', 'operator'],
    ['0.5', 'number'],
    ['}', 'punctuation.bracket'],
  ]);
});

test('blood: contextual keywords, prelude types, and where/while pair', () => {
  expect(
    tokenKinds(
      'blood',
      'fn f<T>(v: simd<f32, 4>, b: buf<u8>) where T: Trait {\n  while ok { scope { fork { a() } all { b() } race { c() } race_ok { d() } } }\n  with_timeout(10u64) { ok() }\n  let scope = fork + all + race + simd + buf\n}'
    )
  ).toEqual([
    ['fn', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['<', 'operator'],
    ['T', 'type'],
    ['>', 'operator'],
    ['(', 'punctuation.bracket'],
    ['v', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['simd', 'type.builtin'],
    ['<', 'operator'],
    ['f32', 'type.builtin'],
    [',', 'punctuation.delimiter'],
    ['4', 'number'],
    ['>', 'operator'],
    [',', 'punctuation.delimiter'],
    ['b', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['buf', 'type.builtin'],
    ['<', 'operator'],
    ['u8', 'type.builtin'],
    ['>', 'operator'],
    [')', 'punctuation.bracket'],
    ['where', 'keyword'],
    ['T', 'type'],
    [':', 'punctuation.delimiter'],
    ['Trait', 'type'],
    ['{', 'punctuation.bracket'],
    ['while', 'keyword.control'],
    ['ok', 'variable'],
    ['{', 'punctuation.bracket'],
    ['scope', 'keyword.control'],
    ['{', 'punctuation.bracket'],
    ['fork', 'keyword.control'],
    ['{', 'punctuation.bracket'],
    ['a', 'function'],
    ['() }', 'punctuation.bracket'],
    ['all', 'keyword.control'],
    ['{', 'punctuation.bracket'],
    ['b', 'function'],
    ['() }', 'punctuation.bracket'],
    ['race', 'keyword.control'],
    ['{', 'punctuation.bracket'],
    ['c', 'function'],
    ['() }', 'punctuation.bracket'],
    ['race_ok', 'keyword.control'],
    ['{', 'punctuation.bracket'],
    ['d', 'function'],
    ['() } } }', 'punctuation.bracket'],
    ['with_timeout', 'keyword.control'],
    ['(', 'punctuation.bracket'],
    ['10u64', 'number'],
    [') {', 'punctuation.bracket'],
    ['ok', 'function'],
    ['() }', 'punctuation.bracket'],
    ['let', 'keyword.declaration'],
    ['scope', 'variable'],
    ['=', 'operator'],
    ['fork', 'variable'],
    ['+', 'operator'],
    ['all', 'variable'],
    ['+', 'operator'],
    ['race', 'variable'],
    ['+', 'operator'],
    ['simd', 'variable'],
    ['+', 'operator'],
    ['buf', 'variable'],
    ['}', 'punctuation.bracket'],
  ]);
});

test('blood: strings, escapes, nested/repeated interpolation, and quote holes', () => {
  expect(
    tokenKinds(
      'blood',
      'let s = "hi $name $$ ${a + 1}\\n"\nlet b = b"raw $x\\0"\nlet c = c"hi\\t"\nlet r = r#"no $x \\n "#\nlet ch = \'\\n\'\nlet q = quote { $hole $(splice) ${expr} }'
    )
  ).toEqual([
    ['let', 'keyword.declaration'],
    ['s', 'variable'],
    ['=', 'operator'],
    ['"hi', 'string'],
    ['$name', 'variable'],
    ['$$', 'string.escape'],
    ['${', 'punctuation.special'],
    ['a', 'variable'],
    ['+', 'operator'],
    ['1', 'number'],
    ['}', 'punctuation.special'],
    ['\\n', 'string.escape'],
    ['"', 'string'],
    ['let', 'keyword.declaration'],
    ['b', 'variable'],
    ['=', 'operator'],
    ['b"raw $x', 'string'],
    ['\\0', 'string.escape'],
    ['"', 'string'],
    ['let', 'keyword.declaration'],
    ['c', 'variable'],
    ['=', 'operator'],
    ['c"hi', 'string'],
    ['\\t', 'string.escape'],
    ['"', 'string'],
    ['let', 'keyword.declaration'],
    ['r', 'variable'],
    ['=', 'operator'],
    ['r#"no $x \\n "#', 'string'],
    ['let', 'keyword.declaration'],
    ['ch', 'variable'],
    ['=', 'operator'],
    ["'", 'string'],
    ['\\n', 'string.escape'],
    ["'", 'string'],
    ['let', 'keyword.declaration'],
    ['q', 'variable'],
    ['=', 'operator'],
    ['quote', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['$hole $(splice)', 'string.special.symbol'],
    ['${', 'punctuation.special'],
    ['expr', 'variable'],
    ['} }', 'punctuation.bracket'],
  ]);
  // nested braces inside one interpolation
  expect(tokenKinds('blood', 'let n = "v=${if ok { 1 } else { 2 }}!"')).toEqual(
    [
      ['let', 'keyword.declaration'],
      ['n', 'variable'],
      ['=', 'operator'],
      ['"v=', 'string'],
      ['${', 'punctuation.special'],
      ['if', 'keyword.control'],
      ['ok', 'variable'],
      ['{', 'punctuation.bracket'],
      ['1', 'number'],
      ['}', 'punctuation.bracket'],
      ['else', 'keyword.control'],
      ['{', 'punctuation.bracket'],
      ['2', 'number'],
      ['}', 'punctuation.bracket'],
      ['}', 'punctuation.special'],
      ['!"', 'string'],
    ]
  );
  // nested interpolated strings inside `${...}`
  expect(tokenKinds('blood', 'let s = "nested: ${"a ${b}"}"')).toEqual([
    ['let', 'keyword.declaration'],
    ['s', 'variable'],
    ['=', 'operator'],
    ['"nested:', 'string'],
    ['${', 'punctuation.special'],
    ['"a', 'string'],
    ['${', 'punctuation.special'],
    ['b', 'variable'],
    ['}', 'punctuation.special'],
    ['"', 'string'],
    ['}', 'punctuation.special'],
    ['"', 'string'],
  ]);
  // repeated adjacent braced interpolations stay linear and accurate
  const repeated = `let s = "${'${x}'.repeat(1000)}"`;
  const repeatedTokens = tokenKinds('blood', repeated);
  expect(repeatedTokens.filter(([, kind]) => kind === 'variable').length).toBe(
    1001
  );
});

test('blood: deeply nested interpolations preserve the enclosing string', () => {
  for (const depth of [5, 6, 9, 10, 128]) {
    const nested = '"${'.repeat(depth) + '\nfoo("a\\"b")' + '}"'.repeat(depth);
    const code = `let s = ${nested}\nlet after = true`;
    const tokens = tokenKinds('blood', code);
    expect(tokens).toContainEqual(['foo', 'function']);
    expect(tokens).toContainEqual(['\\"', 'string.escape']);
    expect(tokens.slice(-4)).toEqual([
      ['let', 'keyword.declaration'],
      ['after', 'variable'],
      ['=', 'operator'],
      ['true', 'boolean'],
    ]);
    assertLineFedParity('blood', code);
  }
});

test('blood: exceeding the interpolation limit preserves outer frames', () => {
  const inner = '"${'.repeat(128) + '\nx' + '}"'.repeat(128);
  const code = 'let s = """${' + inner + ' + y} "tail" """\nlet after = true';
  const tokens = tokenKinds('blood', code);
  expect(tokens).toContainEqual(['y', 'variable']);
  expect(tokens).toContainEqual(['"tail" """', 'string']);
  expect(tokens).toContainEqual(['after', 'variable']);
  assertLineFedParity('blood', code);
});

test('blood: ordinary, byte and C strings span LF and CRLF', () => {
  for (const prefix of ['', 'b', 'c']) {
    for (const eol of ['\n', '\r\n']) {
      const code = `let s = ${prefix}"first${eol}second"; let x = 1`;
      expect(tokenKinds('blood', code)).toEqual([
        ['let', 'keyword.declaration'],
        ['s', 'variable'],
        ['=', 'operator'],
        [`${prefix}"first`, 'string'],
        ['second"', 'string'],
        [';', 'punctuation.delimiter'],
        ['let', 'keyword.declaration'],
        ['x', 'variable'],
        ['=', 'operator'],
        ['1', 'number'],
      ]);
      assertLineFedParity('blood', code + eol);
    }
  }
});

test('blood: raw ids, variants, and streaming', () => {
  expect(
    tokenKinds(
      'blood',
      'fn r#test() { if x is .Blood { let v = Point(0xFFu8, 0b1010, 0o77, 1_000, 3.14f64); MAX_LEN + v.r#type } }'
    )
  ).toEqual([
    ['fn', 'keyword.declaration'],
    ['r#test', 'function.definition'],
    ['() {', 'punctuation.bracket'],
    ['if', 'keyword.control'],
    ['x', 'variable'],
    ['is', 'keyword'],
    ['.', 'punctuation.delimiter'],
    ['Blood', 'constructor'],
    ['{', 'punctuation.bracket'],
    ['let', 'keyword.declaration'],
    ['v', 'variable'],
    ['=', 'operator'],
    ['Point', 'constructor'],
    ['(', 'punctuation.bracket'],
    ['0xFFu8', 'number'],
    [',', 'punctuation.delimiter'],
    ['0b1010', 'number'],
    [',', 'punctuation.delimiter'],
    ['0o77', 'number'],
    [',', 'punctuation.delimiter'],
    ['1_000', 'number'],
    [',', 'punctuation.delimiter'],
    ['3.14f64', 'number'],
    [')', 'punctuation.bracket'],
    [';', 'punctuation.delimiter'],
    ['MAX_LEN', 'constant'],
    ['+', 'operator'],
    ['v', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['r#type', 'property'],
    ['} }', 'punctuation.bracket'],
  ]);
  for (const code of [
    'let r = r#"\n  line 1\n  line 2\n"#\nlet x = 1\n',
    'let b = """\n  hello $name\n  value: ${\n    a + 1\n  }\n"""\nlet y = true\n',
    'let n = "outer ${\n  "inner ${x}"\n}"\nlet z = 1\n',
    'fn make(\n  mut first: str,\n  second: Map<Key, Value>,\n) -> bool {\n  first == ""\n}\n',
  ]) {
    assertLineFedParity('blood', code);
  }
});
