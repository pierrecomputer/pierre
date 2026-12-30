import { expect, test } from 'bun:test';

import { codeToHtml, codeToTokens } from '../lib/core';
import { samples } from './_samples';
import {
  assertLineFedParity,
  checkInvariants,
  distinctTheme,
  exactColor,
  initFullModule,
  loadLang,
  makeRand,
  tokenKinds,
} from './_util';

test('rattle: contracts, clauses, attributes, and embedded AnTT Unicode symbols', () => {
  expect(
    tokenKinds(
      'rattle',
      '#[total]\npub fn find(items: &[u32], key: u32) -> Option<usize>\n    requires { 0 < length items.now }\n    ensures hit { (i : ℕ) → result ≡ Some i → item_at items.now i ≡ Some key }\n{'
    )
  ).toEqual([
    ['#', 'attribute'],
    ['[', 'punctuation.bracket'],
    ['total', 'attribute'],
    [']', 'punctuation.bracket'],
    ['pub', 'keyword'],
    ['fn', 'keyword.declaration'],
    ['find', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['items', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['&', 'operator'],
    ['[', 'punctuation.bracket'],
    ['u32', 'type.builtin'],
    [']', 'punctuation.bracket'],
    [',', 'punctuation.delimiter'],
    ['key', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['u32', 'type.builtin'],
    [')', 'punctuation.bracket'],
    ['->', 'operator'],
    ['Option', 'type'],
    ['<', 'operator'],
    ['usize', 'type.builtin'],
    ['>', 'operator'],
    ['requires', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['0', 'number'],
    ['<', 'operator'],
    ['length items', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['now', 'property'],
    ['}', 'punctuation.bracket'],
    ['ensures', 'keyword'],
    ['hit', 'variable'],
    ['{ (', 'punctuation.bracket'],
    ['i', 'variable'],
    [':', 'punctuation.delimiter'],
    ['ℕ', 'type.builtin'],
    [')', 'punctuation.bracket'],
    ['→', 'operator'],
    ['result', 'variable'],
    ['≡', 'operator'],
    ['Some', 'type'],
    ['i', 'variable'],
    ['→', 'operator'],
    ['item_at items', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['now', 'property'],
    ['i', 'variable'],
    ['≡', 'operator'],
    ['Some', 'type'],
    ['key', 'variable'],
    ['}', 'punctuation.bracket'],
    ['{', 'punctuation.bracket'],
  ]);
});

test('rattle: ghost, pin, asm fn, final fn, do/finally, i128/u128, and clause keywords', () => {
  expect(
    tokenKinds('rattle', 'ghost { from native.List use get_elem? as item_at };')
  ).toEqual([
    ['ghost', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['from native', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['List', 'property'],
    ['use', 'keyword.import'],
    ['get_elem?', 'variable'],
    ['as', 'keyword.operator'],
    ['item_at', 'variable'],
    ['}', 'punctuation.bracket'],
    [';', 'punctuation.delimiter'],
  ]);

  expect(
    tokenKinds(
      'rattle',
      'asm fn fast(x: &pin mut u128, y: i128) -> u128\n  total_if { ⊤ }\n  panics_only_if { ⊥ }\n  canceled { x.new ≡ x.old }\n  always io { ⊤ }\n  spec { λ run. ⊤ }\n{'
    )
  ).toEqual([
    ['asm', 'keyword'],
    ['fn', 'keyword.declaration'],
    ['fast', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['&', 'operator'],
    ['pin mut', 'keyword'],
    ['u128', 'type.builtin'],
    [',', 'punctuation.delimiter'],
    ['y', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['i128', 'type.builtin'],
    [')', 'punctuation.bracket'],
    ['->', 'operator'],
    ['u128', 'type.builtin'],
    ['total_if', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['⊤', 'constant'],
    ['}', 'punctuation.bracket'],
    ['panics_only_if', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['⊥', 'constant'],
    ['}', 'punctuation.bracket'],
    ['canceled', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['x', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['new', 'property'],
    ['≡', 'operator'],
    ['x', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['old', 'property'],
    ['}', 'punctuation.bracket'],
    ['always', 'keyword'],
    ['io', 'variable'],
    ['{', 'punctuation.bracket'],
    ['⊤', 'constant'],
    ['}', 'punctuation.bracket'],
    ['spec', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['λ', 'keyword.operator'],
    ['run', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['⊤', 'constant'],
    ['}', 'punctuation.bracket'],
    ['{', 'punctuation.bracket'],
  ]);

  expect(
    tokenKinds(
      'rattle',
      'final fn check() { do { prove! { x ≢ 0 }; } finally {} }'
    )
  ).toEqual([
    ['final', 'keyword'],
    ['fn', 'keyword.declaration'],
    ['check', 'function.definition'],
    ['() {', 'punctuation.bracket'],
    ['do', 'keyword.control'],
    ['{', 'punctuation.bracket'],
    ['prove', 'function'],
    ['!', 'operator'],
    ['{', 'punctuation.bracket'],
    ['x', 'variable'],
    ['≢', 'operator'],
    ['0', 'number'],
    ['}', 'punctuation.bracket'],
    [';', 'punctuation.delimiter'],
    ['}', 'punctuation.bracket'],
    ['finally', 'keyword.control'],
    ['{} }', 'punctuation.bracket'],
  ]);
});

test('rattle: contextual keywords never override valid identifiers, functions, methods, or macros', () => {
  expect(tokenKinds('rattle', 'fn asm() {}')).toEqual([
    ['fn', 'keyword.declaration'],
    ['asm', 'function.definition'],
    ['() {}', 'punctuation.bracket'],
  ]);

  expect(tokenKinds('rattle', 'fn pin(x: u8) {}')).toEqual([
    ['fn', 'keyword.declaration'],
    ['pin', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['u8', 'type.builtin'],
    [') {}', 'punctuation.bracket'],
  ]);

  expect(tokenKinds('rattle', 'fn pinned(pin x: u8) {}')).toEqual([
    ['fn', 'keyword.declaration'],
    ['pinned', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['pin', 'keyword'],
    ['x', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['u8', 'type.builtin'],
    [') {}', 'punctuation.bracket'],
  ]);

  expect(
    tokenKinds(
      'rattle',
      'let spec = 1; let always = true; let finally = 2; self.pin(x); Box::pin(x); pin!(x); t.spec;'
    )
  ).toEqual([
    ['let', 'keyword.declaration'],
    ['spec', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
    [';', 'punctuation.delimiter'],
    ['let', 'keyword.declaration'],
    ['always', 'variable'],
    ['=', 'operator'],
    ['true', 'boolean'],
    [';', 'punctuation.delimiter'],
    ['let', 'keyword.declaration'],
    ['finally', 'variable'],
    ['=', 'operator'],
    ['2', 'number'],
    [';', 'punctuation.delimiter'],
    ['self', 'variable.special'],
    ['.', 'punctuation.delimiter'],
    ['pin', 'function.method'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
    [';', 'punctuation.delimiter'],
    ['Box', 'type'],
    ['::', 'punctuation.delimiter'],
    ['pin', 'function'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
    [';', 'punctuation.delimiter'],
    ['pin', 'function'],
    ['!', 'operator'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
    [';', 'punctuation.delimiter'],
    ['t', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['spec', 'property'],
    [';', 'punctuation.delimiter'],
  ]);
});

test('rattle: embedded AnTT comments and primed identifiers do not corrupt following code', () => {
  const blockComment =
    'fn f() ensures { ⊤ {- " } {- nested -} -} } {}\nfn next() {}';
  expect(tokenKinds('rattle', blockComment)).toEqual([
    ['fn', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['()', 'punctuation.bracket'],
    ['ensures', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['⊤', 'constant'],
    ['{- " } {- nested -} -}', 'comment'],
    ['} {}', 'punctuation.bracket'],
    ['fn', 'keyword.declaration'],
    ['next', 'function.definition'],
    ['() {}', 'punctuation.bracket'],
  ]);
  assertLineFedParity('rattle', blockComment);

  const lineComment = 'fn f() ensures {\n  ⊤ -- " }\n} {}\nfn next() {}';
  expect(tokenKinds('rattle', lineComment)).toEqual([
    ['fn', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['()', 'punctuation.bracket'],
    ['ensures', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['⊤', 'constant'],
    ['-- " }', 'comment'],
    ['} {}', 'punctuation.bracket'],
    ['fn', 'keyword.declaration'],
    ['next', 'function.definition'],
    ['() {}', 'punctuation.bracket'],
  ]);
  assertLineFedParity('rattle', lineComment);

  // Outside embedded AnTT blocks, `{-1}` is a normal block returning -1, not a comment.
  expect(tokenKinds('rattle', 'fn f() -> i32 {-1}')).toEqual([
    ['fn', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['()', 'punctuation.bracket'],
    ['->', 'operator'],
    ['i32', 'type.builtin'],
    ['{', 'punctuation.bracket'],
    ['-', 'operator'],
    ['1', 'number'],
    ['}', 'punctuation.bracket'],
  ]);

  // Primed identifiers and closed byte literals inside AnTT clauses (`expressions.rt:198-210`).
  expect(tokenKinds('rattle', "requires { x' ≡ x }")).toEqual([
    ['requires', 'keyword'],
    ['{', 'punctuation.bracket'],
    ["x'", 'variable'],
    ['≡', 'operator'],
    ['x', 'variable'],
    ['}', 'punctuation.bracket'],
  ]);

  expect(tokenKinds('rattle', "prove! { x' ≡ b'}' } *a = 1")).toEqual([
    ['prove', 'function'],
    ['!', 'operator'],
    ['{', 'punctuation.bracket'],
    ["x'", 'variable'],
    ['≡', 'operator'],
    ["b'}'", 'string'],
    ['}', 'punctuation.bracket'],
    ['*', 'operator'],
    ['a', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
  ]);

  expect(tokenKinds('rattle', "prove! {\n b' -- }\n } *a = 1")).toEqual([
    ['prove', 'function'],
    ['!', 'operator'],
    ['{', 'punctuation.bracket'],
    ["b'", 'variable'],
    ['-- }', 'comment'],
    ['}', 'punctuation.bracket'],
    ['*', 'operator'],
    ['a', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
  ]);
});

test('rattle: signed operators, lambda binders, escaped names, and additional AnTT operators', () => {
  expect(
    tokenKinds(
      'rattle',
      'requires { x <ℤ pos 100 × y ≤ℤ z }\nensures { result ≡ x +ℤ pos 1 -ℤ pos 2 *ℤ pos 3 }'
    )
  ).toEqual([
    ['requires', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['x', 'variable'],
    ['<ℤ', 'operator'],
    ['pos', 'variable'],
    ['100', 'number'],
    ['×', 'operator'],
    ['y', 'variable'],
    ['≤ℤ', 'operator'],
    ['z', 'variable'],
    ['}', 'punctuation.bracket'],
    ['ensures', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['result', 'variable'],
    ['≡', 'operator'],
    ['x', 'variable'],
    ['+ℤ', 'operator'],
    ['pos', 'variable'],
    ['1', 'number'],
    ['-ℤ', 'operator'],
    ['pos', 'variable'],
    ['2', 'number'],
    ['*ℤ', 'operator'],
    ['pos', 'variable'],
    ['3', 'number'],
    ['}', 'punctuation.bracket'],
  ]);

  expect(
    tokenKinds(
      'rattle',
      'ensures { λ it. it ≡ items.now × «use» ∈ first self ⨾ skip }'
    )
  ).toEqual([
    ['ensures', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['λ', 'keyword.operator'],
    ['it', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['it', 'variable'],
    ['≡', 'operator'],
    ['items', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['now', 'property'],
    ['×', 'operator'],
    ['«use»', 'variable'],
    ['∈', 'operator'],
    ['first', 'variable'],
    ['self', 'variable.special'],
    ['⨾', 'operator'],
    ['skip', 'variable'],
    ['}', 'punctuation.bracket'],
  ]);

  expect(
    tokenKinds('rattle', '«data» ≤ ℤ × ¬(a ⊎ b ↔ c ↦ d ∷ e ∙ f ◌ g)')
  ).toEqual([
    ['«data»', 'variable'],
    ['≤', 'operator'],
    ['ℤ', 'type.builtin'],
    ['× ¬', 'operator'],
    ['(', 'punctuation.bracket'],
    ['a', 'variable'],
    ['⊎', 'operator'],
    ['b', 'variable'],
    ['↔', 'operator'],
    ['c', 'variable'],
    ['↦', 'operator'],
    ['d', 'variable'],
    ['∷', 'operator'],
    ['e', 'variable'],
    ['∙', 'operator'],
    ['f', 'variable'],
    ['◌', 'operator'],
    ['g', 'variable'],
    [')', 'punctuation.bracket'],
  ]);

  expect(
    tokenKinds(
      'rattle',
      "/// doc\n/* a /* b */\nc */ fn borrow<'a>(x: &'a str) -> &'a str { r#\"ok\"# }"
    )
  ).toEqual([
    ['/// doc', 'comment.doc'],
    ['/* a /* b */', 'comment'],
    ['c */', 'comment'],
    ['fn', 'keyword.declaration'],
    ['borrow', 'function.definition'],
    ['<', 'operator'],
    ["'a", 'label'],
    ['>', 'operator'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['&', 'operator'],
    ["'a", 'label'],
    ['str', 'type.builtin'],
    [')', 'punctuation.bracket'],
    ['-> &', 'operator'],
    ["'a", 'label'],
    ['str', 'type.builtin'],
    ['{', 'punctuation.bracket'],
    ['r#"ok"#', 'string'],
    ['}', 'punctuation.bracket'],
  ]);
});

test('rattle: numbers handle suffix arithmetic, trailing dots, and compact Unicode operators', () => {
  expect(
    tokenKinds(
      'rattle',
      'let count = 1usize+len; let rem = 5isize-2; let f = 1.; let r = 1..2; let m = 1.max(2);'
    )
  ).toEqual([
    ['let', 'keyword.declaration'],
    ['count', 'variable'],
    ['=', 'operator'],
    ['1usize', 'number'],
    ['+', 'operator'],
    ['len', 'variable'],
    [';', 'punctuation.delimiter'],
    ['let', 'keyword.declaration'],
    ['rem', 'variable'],
    ['=', 'operator'],
    ['5isize', 'number'],
    ['-', 'operator'],
    ['2', 'number'],
    [';', 'punctuation.delimiter'],
    ['let', 'keyword.declaration'],
    ['f', 'variable'],
    ['=', 'operator'],
    ['1.', 'number'],
    [';', 'punctuation.delimiter'],
    ['let', 'keyword.declaration'],
    ['r', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
    ['..', 'operator'],
    ['2', 'number'],
    [';', 'punctuation.delimiter'],
    ['let', 'keyword.declaration'],
    ['m', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
    ['.', 'punctuation.delimiter'],
    ['max', 'function.method'],
    ['(', 'punctuation.bracket'],
    ['2', 'number'],
    [')', 'punctuation.bracket'],
    [';', 'punctuation.delimiter'],
  ]);

  expect(
    tokenKinds('rattle', 'requires { 0≤n × 0≡0→⊤ × 0x2a_u128≡42 × 1.5e-3≤x }')
  ).toEqual([
    ['requires', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['0', 'number'],
    ['≤', 'operator'],
    ['n', 'variable'],
    ['×', 'operator'],
    ['0', 'number'],
    ['≡', 'operator'],
    ['0', 'number'],
    ['→', 'operator'],
    ['⊤', 'constant'],
    ['×', 'operator'],
    ['0x2a_u128', 'number'],
    ['≡', 'operator'],
    ['42', 'number'],
    ['×', 'operator'],
    ['1.5e-3', 'number'],
    ['≤', 'operator'],
    ['x', 'variable'],
    ['}', 'punctuation.bracket'],
  ]);

  expect(tokenKinds('rattle', "'a→b 'λ'")).toEqual([
    ["'a", 'label'],
    ['→', 'operator'],
    ['b', 'variable'],
    ["'λ'", 'string'],
  ]);
});

test('rattle: malformed UTF-8 bytes do not manufacture Unicode symbols', () => {
  initFullModule();
  const dec = new TextDecoder();
  // [0xce, 0x3b] has lead byte of `λ` followed by ASCII `;` (not a continuation byte).
  const badLambda = new Uint8Array([0xce, 0x3b]);
  const badGuillemet = new Uint8Array([0xc2, 0x2b]);
  const htmlLambda = dec.decode(
    codeToHtml(badLambda, { lang: 'rattle', theme: distinctTheme })
  );
  const htmlGuillemet = dec.decode(
    codeToHtml(badGuillemet, { lang: 'rattle', theme: distinctTheme })
  );
  // Semicolon and plus must remain separate delimiter/operator tokens, not folded into `λ` or `«`.
  expect(htmlLambda).toContain('>;</span>');
  expect(htmlGuillemet).toContain('>+</span>');
  // Valid `λ` color must not be assigned to malformed [0xce, 0x3b].
  const validLambdaColor = codeToTokens('λ', {
    lang: 'rattle',
    theme: distinctTheme,
  }).tokens[0][0].color;
  expect(htmlLambda).not.toContain(validLambdaColor!);
});

test('rattle: overlong and out-of-range UTF-8 does not decode to a contract symbol', () => {
  initFullModule();
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  const tail = enc.encode(' fn next() {}');
  const html = (bytes: Uint8Array) =>
    dec.decode(codeToHtml(bytes, { lang: 'rattle', theme: distinctTheme }));
  const valid = html(tail);
  // Each lead has continuation bytes with the right top bits but a second
  // byte outside the range UTF-8 allows for that lead. The first two are
  // overlong forms of U+00AB, which would open an escaped name (`«...»`) and
  // swallow the code after it; the others are a surrogate and a codepoint
  // past U+10FFFF.
  const malformed = [
    [0xe0, 0x82, 0xab],
    [0xf0, 0x80, 0x82, 0xab],
    [0xed, 0xa0, 0x80],
    [0xf4, 0x90, 0x80, 0x80],
  ];
  for (const lead of malformed) {
    const bytes = new Uint8Array(lead.length + tail.length);
    bytes.set(lead);
    bytes.set(tail, lead.length);
    const got = html(bytes);
    for (const word of ['fn', 'next']) {
      expect(exactColor(got, word)).toBe(exactColor(valid, word));
    }
  }
});

test('rattle: rt alias highlights identically and line-fed streaming preserves parity', () => {
  initFullModule();
  expect(
    codeToTokens(samples.rattle.code, { lang: 'rt', theme: distinctTheme })
  ).toEqual(
    codeToTokens(samples.rattle.code, { lang: 'rattle', theme: distinctTheme })
  );
  assertLineFedParity('rattle', samples.rattle.code);
  assertLineFedParity(
    'rattle',
    'fn f() ensures {\n  {- multiline\n     {- nested -}\n     comment with " and } -}\n  x\' ≡ 0\n} {}\n'
  );
});

test('rattle: malformed and random input remains total, balanced, and lossless', () => {
  const lexer = loadLang('rust', '$hlRattle');
  const rand = makeRand(0x52a7);
  const alphabet = Array.from(
    'abcXYZ09_!? /\\"\'`\n\r\t{}[]().,:;+-*=<>&|#@ℕℤ⊤⊥λ≡≢→≤≥×⊎¬∈⨾«»😀'
  );
  for (const code of [
    '',
    '/*',
    '{-',
    'r#',
    'r#"',
    "'",
    '"\\',
    '#',
    '#[',
    '«',
    '≡',
    'requires { {- "',
    'ensures { -- "',
  ]) {
    checkInvariants(lexer.hl, code);
  }
  for (let n = 0; n < 160; n++) {
    const code = Array.from(
      { length: rand() & 63 },
      () => alphabet[rand() % alphabet.length]
    ).join('');
    checkInvariants(lexer.hl, code);
  }
});

test('rattle: nested contract braces leave AnTT mode at the outer closing brace', () => {
  // `Unit {0}` puts the lexer at AnTT depth 2. The function after it must be
  // Rust-mode code again: `{-1}` is a block, not an AnTT `{- ... -}` comment.
  const code =
    'fn foo() ensures { Unit {0} } {}\nfn f() -> i32 {-1}\nfn next() {}\n';
  const expected: [string, string][] = [
    ['fn', 'keyword.declaration'],
    ['foo', 'function.definition'],
    ['()', 'punctuation.bracket'],
    ['ensures', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['Unit', 'type'],
    ['{', 'punctuation.bracket'],
    ['0', 'number'],
    ['} } {}', 'punctuation.bracket'],
    ['fn', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['()', 'punctuation.bracket'],
    ['->', 'operator'],
    ['i32', 'type.builtin'],
    ['{', 'punctuation.bracket'],
    ['-', 'operator'],
    ['1', 'number'],
    ['}', 'punctuation.bracket'],
    ['fn', 'keyword.declaration'],
    ['next', 'function.definition'],
    ['() {}', 'punctuation.bracket'],
  ];
  expect(tokenKinds('rattle', code)).toEqual(expected);
  assertLineFedParity('rattle', code);

  // The same tokens come out of Markdown and MDX fences.
  for (const lang of ['markdown', 'mdx'] as const) {
    const fenced = tokenKinds(lang, '```rattle\n' + code + '```\n');
    expect(fenced.slice(1, 1 + expected.length)).toEqual(expected);
  }
});

test('rattle: primed and `?` identifiers stay whole at even AnTT depths', () => {
  expect(
    tokenKinds(
      'rattle',
      "fn g() requires { Unit { x' ≡ get_elem? xs } } {}\nfn next() {}"
    )
  ).toEqual([
    ['fn', 'keyword.declaration'],
    ['g', 'function.definition'],
    ['()', 'punctuation.bracket'],
    ['requires', 'keyword'],
    ['{', 'punctuation.bracket'],
    ['Unit', 'type'],
    ['{', 'punctuation.bracket'],
    ["x'", 'variable'],
    ['≡', 'operator'],
    ['get_elem? xs', 'variable'],
    ['} } {}', 'punctuation.bracket'],
    ['fn', 'keyword.declaration'],
    ['next', 'function.definition'],
    ['() {}', 'punctuation.bracket'],
  ]);
});

test('rattle: clause words are keywords only where a contract clause can start', () => {
  // `canceled` is a parameter here. Followed by `{` it used to open a contract,
  // and `{-1}` then swallowed the next function as an AnTT comment.
  const code =
    'fn check(canceled: bool) -> i32 {\n    if canceled { {-1} } else {0}\n}\nfn next() {}\n';
  expect(tokenKinds('rattle', code)).toEqual([
    ['fn', 'keyword.declaration'],
    ['check', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['canceled', 'variable.parameter'],
    [':', 'punctuation.delimiter'],
    ['bool', 'type.builtin'],
    [')', 'punctuation.bracket'],
    ['->', 'operator'],
    ['i32', 'type.builtin'],
    ['{', 'punctuation.bracket'],
    ['if', 'keyword.control'],
    ['canceled', 'variable'],
    ['{ {', 'punctuation.bracket'],
    ['-', 'operator'],
    ['1', 'number'],
    ['} }', 'punctuation.bracket'],
    ['else', 'keyword.control'],
    ['{', 'punctuation.bracket'],
    ['0', 'number'],
    ['}', 'punctuation.bracket'],
    ['}', 'punctuation.bracket'],
    ['fn', 'keyword.declaration'],
    ['next', 'function.definition'],
    ['() {}', 'punctuation.bracket'],
  ]);
  assertLineFedParity('rattle', code);

  // Every clause word stays an identifier in a body, also after a ghost
  // block, a bodiless declaration, or a closure head with no clause.
  const ordinary = [
    'mod spec { fn a() {} }\nfn b() { if total_if {} if always { 1 } }\nfn next() {}',
    'fn f() { ghost { x ≡ y }\n if panics_only_if { {-1} } }\nfn next() {}',
    'trait T { fn a(&self) -> u8;\n fn b() { if canceled { {-1} } } }\nfn next() {}',
    'fn f() { spawn(move || if canceled { {-1} }); }\nfn next() {}',
  ];
  for (const source of ordinary) {
    const tokens = tokenKinds('rattle', source);
    expect(tokens.filter(([, kind]) => kind === 'comment')).toEqual([]);
    for (const word of [
      'spec',
      'total_if',
      'always',
      'panics_only_if',
      'canceled',
    ]) {
      expect(tokens).not.toContainEqual([word, 'keyword']);
    }
    expect(tokens).toContainEqual(['next', 'function.definition']);
    assertLineFedParity('rattle', source);
  }
});

test('rattle: clause words still open contracts after signatures, clauses, and closure heads', () => {
  // Each contract holds an AnTT comment with a quote. Lexed as Rust, the quote
  // would open a string that runs over `fn next`.
  const contracts: [string, string][] = [
    ['fn f() spec { -- " c\n } {}\nfn next() {}', 'spec'],
    ['fn f() -> [u8; 4] total_if { -- " c\n } {}\nfn next() {}', 'total_if'],
    [
      'fn f<T>(x: T) -> T\n    where T: Copy\n    canceled { -- " c\n } {}\nfn next() {}',
      'canceled',
    ],
    [
      'fn f() always io { true } panics_only_if { -- " c\n } {}\nfn next() {}',
      'panics_only_if',
    ],
    [
      'fn g() { join(|| requires { A } panics_only_if { -- " c\n } { work() }, || {}); }\nfn next() {}',
      'panics_only_if',
    ],
    [
      'fn g() { spawn(move |p: P<\'static, B>| spec { -- " c\n } { run() }); }\nfn next() {}',
      'spec',
    ],
    [
      'fn g() { join(move || total_if { -- " c\n } { run() }, || {}); }\nfn next() {}',
      'total_if',
    ],
  ];
  for (const [source, word] of contracts) {
    const tokens = tokenKinds('rattle', source);
    expect(tokens).toContainEqual([word, 'keyword']);
    expect(tokens).toContainEqual(['-- " c', 'comment']);
    expect(tokens).toContainEqual(['next', 'function.definition']);
    assertLineFedParity('rattle', source);
  }
});

test('rattle: clause headers with a name or a quoted target open AnTT blocks', () => {
  // `spec defaults { ... }`: a name sits between the clause word and the brace.
  const named =
    'fn f() spec defaults {\n    -- " comment\n} {}\nfn next() {}\n';
  expect(tokenKinds('rattle', named)).toEqual([
    ['fn', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['()', 'punctuation.bracket'],
    ['spec', 'keyword'],
    ['defaults', 'variable'],
    ['{', 'punctuation.bracket'],
    ['-- " comment', 'comment'],
    ['} {}', 'punctuation.bracket'],
    ['fn', 'keyword.declaration'],
    ['next', 'function.definition'],
    ['() {}', 'punctuation.bracket'],
  ]);
  assertLineFedParity('rattle', named);

  // `for "target" { ... }` after a signature is a clause, not a loop.
  const target =
    'fn g() -> u8\n    for "x86-64-v3" {\n    -- " comment\n    specs.scalars }\n{ 1 }\nfn next() { for x in xs {} }\n';
  expect(tokenKinds('rattle', target)).toEqual([
    ['fn', 'keyword.declaration'],
    ['g', 'function.definition'],
    ['()', 'punctuation.bracket'],
    ['->', 'operator'],
    ['u8', 'type.builtin'],
    ['for', 'keyword.control'],
    ['"x86-64-v3"', 'string'],
    ['{', 'punctuation.bracket'],
    ['-- " comment', 'comment'],
    ['specs', 'variable'],
    ['.', 'punctuation.delimiter'],
    ['scalars', 'property'],
    ['}', 'punctuation.bracket'],
    ['{', 'punctuation.bracket'],
    ['1', 'number'],
    ['}', 'punctuation.bracket'],
    ['fn', 'keyword.declaration'],
    ['next', 'function.definition'],
    ['() {', 'punctuation.bracket'],
    ['for', 'keyword.control'],
    ['x', 'variable'],
    ['in', 'keyword.operator'],
    ['xs', 'variable'],
    ['{} }', 'punctuation.bracket'],
  ]);
  assertLineFedParity('rattle', target);

  // Other named and starred headers, chained after each other.
  const chained =
    'fn h() canceled is_same { -- " a\n } spec * rows { -- " b\n } for "avx2" { -- " c\n } {}\nfn next() {}\n';
  const tokens = tokenKinds('rattle', chained);
  for (const comment of ['-- " a', '-- " b', '-- " c']) {
    expect(tokens).toContainEqual([comment, 'comment']);
  }
  expect(tokens).toContainEqual(['next', 'function.definition']);
  assertLineFedParity('rattle', chained);

  // In a body `for` with a string is still a loop head and a named use of a
  // clause word is an identifier, so neither opens a contract.
  const body =
    'fn k(spec: u8) { let defaults = spec; for "a" in xs { {-1} } }\nfn next() {}\n';
  const bodyTokens = tokenKinds('rattle', body);
  expect(bodyTokens.filter(([, kind]) => kind === 'comment')).toEqual([]);
  expect(bodyTokens).toContainEqual(['next', 'function.definition']);
});
