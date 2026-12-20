import { expect, test } from 'bun:test';

import { codeToTokens } from '../lib/core';
import { samples } from './_samples';
import {
  assertLineFedParity,
  checkInvariants,
  distinctTheme,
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
  ).toContainEqual(['ghost', 'keyword']);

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

test('rattle: Unicode operators, escaped names, lifetimes, raw strings, and nested comments', () => {
  expect(
    tokenKinds('rattle', '«data» ≤ ℤ × ¬(a ⊎ b ↔ c ↦ d ∷ e ∙ f ◌ g)')
  ).toEqual([
    ['«', 'punctuation.bracket'],
    ['data', 'variable'],
    ['»', 'punctuation.bracket'],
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

test('rattle: compact contract expressions stop numbers and lifetimes at Unicode symbols', () => {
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

test('rattle: rt alias highlights identically and line-fed streaming preserves parity', () => {
  initFullModule();
  expect(
    codeToTokens(samples.rattle.code, { lang: 'rt', theme: distinctTheme })
  ).toEqual(
    codeToTokens(samples.rattle.code, { lang: 'rattle', theme: distinctTheme })
  );
  assertLineFedParity('rattle', samples.rattle.code);
});

test('rattle: malformed and random input remains total, balanced, and lossless', () => {
  const lexer = loadLang('rust', '$hlRattle');
  const rand = makeRand(0x52a7);
  const alphabet = Array.from(
    'abcXYZ09_!? /\\"\'`\n\r\t{}[]().,:;+-*=<>&|#@ℕℤ⊤⊥λ≡≢→≤≥×⊎¬«»😀'
  );
  for (const code of ['', '/*', 'r#', 'r#"', "'", '"\\', '#', '#[', '«', '≡']) {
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
