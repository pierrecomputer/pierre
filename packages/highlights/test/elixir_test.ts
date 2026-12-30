import assert from 'node:assert';
import t from 'node:test';

import {
  assertLineFedParity,
  checkInvariants,
  kindOfColor,
  loadLang,
  loadSplitLang,
  makeRand,
  spansOf,
  type TestLang,
  textOf,
  tokenKinds,
} from './_util';

let lexer: TestLang;
t.before(() => {
  lexer = loadLang('elixir', '$hlElixir');
});

void t.test('elixir: module documentation and attributes', () => {
  const code = [
    'defmodule Demo.Box do',
    '  @moduledoc """',
    '  doc',
    '  """',
    '  @max 10',
    'end',
  ].join('\n');
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['defmodule', 'keyword.declaration'],
    ['Demo.Box', 'type'],
    ['do', 'keyword.control'],
    ['@moduledoc """', 'comment.doc'],
    ['doc', 'comment.doc'],
    ['"""', 'comment.doc'],
    ['@max', 'attribute'],
    ['10', 'number'],
    ['end', 'keyword.control'],
  ]);
});

void t.test('elixir: aliases and module directives', () => {
  assert.deepEqual(tokenKinds('elixir', 'alias Demo.Util, as: U'), [
    ['alias', 'keyword.import'],
    ['Demo.Util', 'type'],
    [',', 'punctuation.delimiter'],
    ['as:', 'string.special.symbol'],
    ['U', 'type'],
  ]);
  assert.deepEqual(tokenKinds('elixir', 'alias __MODULE__, as: Reading'), [
    ['alias', 'keyword.import'],
    ['__MODULE__', 'constant.builtin'],
    [',', 'punctuation.delimiter'],
    ['as:', 'string.special.symbol'],
    ['Reading', 'type'],
  ]);
  assert.deepEqual(tokenKinds('elixir', 'alias Shop.{Item, Order}'), [
    ['alias', 'keyword.import'],
    ['Shop', 'type'],
    ['.', 'operator'],
    ['{', 'punctuation.bracket'],
    ['Item', 'type'],
    [',', 'punctuation.delimiter'],
    ['Order', 'type'],
    ['}', 'punctuation.bracket'],
  ]);
  const code = 'use GenServer\nimport Enum, only: [map: 2]\nrequire Logger';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['use', 'keyword.import'],
    ['GenServer', 'type'],
    ['import', 'keyword.import'],
    ['Enum', 'type'],
    [',', 'punctuation.delimiter'],
    ['only:', 'string.special.symbol'],
    ['[', 'punctuation.bracket'],
    ['map:', 'string.special.symbol'],
    ['2', 'number'],
    [']', 'punctuation.bracket'],
    ['require', 'keyword.import'],
    ['Logger', 'type'],
  ]);
});

void t.test('elixir: function definitions with def and defp', () => {
  const code =
    'def build(name, opts \\\\ []) when is_binary(name) do\n  {name, opts}\nend';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['def', 'keyword.declaration'],
    ['build', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['name', 'variable'],
    [',', 'punctuation.delimiter'],
    ['opts', 'variable'],
    ['\\\\', 'operator'],
    ['[])', 'punctuation.bracket'],
    ['when', 'keyword.operator'],
    ['is_binary', 'function'],
    ['(', 'punctuation.bracket'],
    ['name', 'variable'],
    [')', 'punctuation.bracket'],
    ['do', 'keyword.control'],
    ['{', 'punctuation.bracket'],
    ['name', 'variable'],
    [',', 'punctuation.delimiter'],
    ['opts', 'variable'],
    ['}', 'punctuation.bracket'],
    ['end', 'keyword.control'],
  ]);
  assert.deepEqual(tokenKinds('elixir', 'defp helper?(x), do: not is_nil(x)'), [
    ['defp', 'keyword.declaration'],
    ['helper?', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
    [',', 'punctuation.delimiter'],
    ['do:', 'string.special.symbol'],
    ['not', 'keyword.operator'],
    ['is_nil', 'function'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
  ]);
});

void t.test('elixir: a remote call and a capture in a case expression', () => {
  const code = [
    'case Enum.map(opts, &(&1 * 2)) do',
    '  [] -> {:error, :empty}',
    '  values -> values',
    'end',
  ].join('\n');
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['case', 'keyword.control'],
    ['Enum', 'type'],
    ['.', 'operator'],
    ['map', 'function.method'],
    ['(', 'punctuation.bracket'],
    ['opts', 'variable'],
    [',', 'punctuation.delimiter'],
    ['&', 'operator'],
    ['(', 'punctuation.bracket'],
    ['&1', 'variable.special'],
    ['*', 'operator'],
    ['2', 'number'],
    ['))', 'punctuation.bracket'],
    ['do', 'keyword.control'],
    ['[]', 'punctuation.bracket'],
    ['->', 'operator'],
    ['{', 'punctuation.bracket'],
    [':error', 'string.special.symbol'],
    [',', 'punctuation.delimiter'],
    [':empty', 'string.special.symbol'],
    ['}', 'punctuation.bracket'],
    ['values', 'variable'],
    ['->', 'operator'],
    ['values', 'variable'],
    ['end', 'keyword.control'],
  ]);
});

void t.test('elixir: strings, heredocs, and charlists', () => {
  const code = ['"hi #{name}\\n"', '"""', 'multi #{a}', '"""', "'chars'"].join(
    '\n'
  );
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['"hi', 'string'],
    ['#{', 'punctuation.special'],
    ['name', 'variable'],
    ['}', 'punctuation.special'],
    ['\\n', 'string.escape'],
    ['"', 'string'],
    ['"""', 'string'],
    ['multi', 'string'],
    ['#{', 'punctuation.special'],
    ['a', 'variable'],
    ['}', 'punctuation.special'],
    ['"""', 'string'],
    ["'chars'", 'string'],
  ]);
});

void t.test('elixir: malformed constructs stay total and lossless', () => {
  for (const src of [
    '',
    '#',
    '@',
    '?',
    '%',
    '<<',
    ':<<>',
    '0x_',
    '1..10//',
    'x |> Mod.',
    '&Mod.fun/',
    'é = 日本語(',
    '"unterminated',
    '"#{',
    "'\\",
    ':"',
    '"""',
    '~r/',
    '~w(',
    // A partial heredoc closer must not emit bytes past the input.
    'x = """\na\n""',
    'x = """\na\n"',
    "x = '''\na 'b'\n''",
    '@doc """\na "b"\n""',
  ]) {
    checkInvariants(lexer.hl, src);
  }
});

void t.test('elixir: split ranges bound every lookahead', () => {
  const src = [
    'x = "a #{b} c" # note',
    'y = ~I18N(a b)u8',
    '%{a: 1, "key #{inspect "x"}": :<<>>}',
    '@doc false',
    'def f(x), do: x |> mod.call',
    '<<v::binary>> <> "\\u{1f600}"',
    '[:..//, <<>>: 1]',
    'café = [?é, ?😀]',
  ].join('\n');
  const split = loadSplitLang('elixir');
  const bytes = new TextEncoder().encode(src);
  for (let at = 0; at <= bytes.length; at++) {
    const html = split(bytes, at);
    assert.equal(textOf(html), src, `split ${at}`);
    spansOf(html);
  }
});

void t.test(
  'elixir: malformed UTF-8 stays balanced and decodes losslessly',
  () => {
    const bytes = Uint8Array.of(
      0x66,
      0x6f,
      0x6f,
      0x20,
      0xf0,
      0x28,
      0x8c,
      0x28,
      0x20,
      0xff
    );
    const html = lexer.hl(bytes);
    assert.equal(textOf(html), new TextDecoder().decode(bytes));
    spansOf(html);
  }
);

void t.test('elixir: deterministic fuzz preserves lexer invariants', () => {
  const rand = makeRand(0x51f15e);
  const alphabet = 'abcXYZ09_ /\\"\'`\n\t{}[]().,:;+-*=!<>&|#@$%~?\u00e9';
  for (let n = 0; n < 160; n++) {
    let src = '';
    for (let i = 0, len = rand() & 63; i < len; i++) {
      src += alphabet[rand() % alphabet.length];
    }
    checkInvariants(lexer.hl, src);
  }
});

void t.test('elixir: multi-line constructs resume line-fed', () => {
  for (const code of [
    'x = """\none #{y}\n"""\nz = 1\n',
    's = "a #{\n  x\n} b"\n',
    '@doc """\nhello\n"""\ndef f, do: 1\n',
  ]) {
    assertLineFedParity('elixir', code);
  }
});

void t.test('elixir: a lone quote inside a heredoc does not close it', () => {
  const code = 'x = """\na "b" c\n"""\ny = 1\n';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['x', 'variable'],
    ['=', 'operator'],
    ['"""', 'string'],
    ['a "b" c', 'string'],
    ['"""', 'string'],
    ['y', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
  ]);
  assertLineFedParity('elixir', 'x = """\na "b"\n"""\ny = 1\n');
});

void t.test('elixir: typespecs and struct fields', () => {
  const code = '@behaviour B\n@type t :: %__MODULE__{items: [Item.t()]}';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['@behaviour', 'attribute'],
    ['B', 'type'],
    ['@type', 'attribute'],
    ['t', 'variable'],
    ['::', 'operator'],
    ['%', 'punctuation'],
    ['__MODULE__', 'constant.builtin'],
    ['{', 'punctuation.bracket'],
    ['items:', 'string.special.symbol'],
    ['[', 'punctuation.bracket'],
    ['Item', 'type'],
    ['.', 'operator'],
    ['t', 'function.method'],
    ['()]}', 'punctuation.bracket'],
  ]);
  assert.deepEqual(tokenKinds('elixir', 'defstruct items: [], total: 0.0'), [
    ['defstruct', 'keyword.declaration'],
    ['items:', 'string.special.symbol'],
    ['[]', 'punctuation.bracket'],
    [',', 'punctuation.delimiter'],
    ['total:', 'string.special.symbol'],
    ['0.0', 'number'],
  ]);
  assert.deepEqual(tokenKinds('elixir', 'defexception message: "x"'), [
    ['defexception', 'keyword.declaration'],
    ['message:', 'string.special.symbol'],
    ['"x"', 'string'],
  ]);
});

void t.test('elixir: macros, guards, and delegates', () => {
  assert.deepEqual(
    tokenKinds('elixir', 'defmacro __using__(_) do quote do end end'),
    [
      ['defmacro', 'keyword.declaration'],
      ['__using__', 'function.definition'],
      ['(', 'punctuation.bracket'],
      ['_', 'comment'],
      [')', 'punctuation.bracket'],
      ['do quote do end end', 'keyword.control'],
    ]
  );
  const code =
    'defguard valid?(x) when is_map(x) and not is_struct(x) or x in [:ok, :error]';
  assert.deepEqual(tokenKinds('elixir', code), [
    ['defguard', 'keyword.declaration'],
    ['valid?', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
    ['when', 'keyword.operator'],
    ['is_map', 'function'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
    ['and not', 'keyword.operator'],
    ['is_struct', 'function'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
    ['or', 'keyword.operator'],
    ['x', 'variable'],
    ['in', 'keyword.operator'],
    ['[', 'punctuation.bracket'],
    [':ok', 'string.special.symbol'],
    [',', 'punctuation.delimiter'],
    [':error', 'string.special.symbol'],
    [']', 'punctuation.bracket'],
  ]);
  assert.deepEqual(tokenKinds('elixir', 'defdelegate f(x), to: M'), [
    ['defdelegate', 'keyword.declaration'],
    ['f', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
    [',', 'punctuation.delimiter'],
    ['to:', 'string.special.symbol'],
    ['M', 'type'],
  ]);
});

void t.test('elixir: protocols and implementations', () => {
  const code = 'defprotocol P do end\ndefimpl P, for: Any do end';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['defprotocol', 'keyword.declaration'],
    ['P', 'type'],
    ['do end', 'keyword.control'],
    ['defimpl', 'keyword.declaration'],
    ['P', 'type'],
    [',', 'punctuation.delimiter'],
    ['for:', 'string.special.symbol'],
    ['Any', 'type'],
    ['do end', 'keyword.control'],
  ]);
});

void t.test('elixir: numbers', () => {
  const code = ['1_000', '0x1F # note', '0b101', '0o17', '1.0e-3', '2.5'].join(
    '\n'
  );
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['1_000', 'number'],
    ['0x1F', 'number'],
    ['# note', 'comment'],
    ['0b101', 'number'],
    ['0o17', 'number'],
    ['1.0e-3', 'number'],
    ['2.5', 'number'],
  ]);
});

void t.test('elixir: booleans and nil', () => {
  const code = 'true\nfalse\nnil';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['true', 'boolean'],
    ['false', 'boolean'],
    ['nil', 'constant.builtin'],
  ]);
});

void t.test('elixir: character codes', () => {
  const code = ['?a', '?é', '?\\n', '?\\\\', '?\\s'].join('\n');
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['?a', 'constant'],
    ['?é', 'constant'],
    ['?\\n', 'constant'],
    ['?\\\\', 'constant'],
    ['?\\s', 'constant'],
  ]);
  assert.deepEqual(tokenKinds('elixir', '?A..?Z'), [
    ['?A', 'constant'],
    ['..', 'operator'],
    ['?Z', 'constant'],
  ]);
  for (const char of ['? ', '?\t']) {
    // tokenKinds trims the space or tab that forms the character.
    const [line] = assertLineFedParity('elixir', char);
    assert.deepEqual(
      line.map(({ content, color }) => [content, kindOfColor(color)]),
      [[char, 'constant']]
    );
  }
});

void t.test(
  'elixir: malformed character codes leave the next token intact',
  () => {
    assert.deepEqual(tokenKinds('elixir', '?ab'), [
      ['?', 'operator'],
      ['ab', 'variable'],
    ]);
    assert.deepEqual(tokenKinds('elixir', '?\\u0301'), [
      ['?\\u', 'constant'],
      ['0301', 'number'],
    ]);
    const code = '?\nnext';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['?', 'operator'],
      ['next', 'variable'],
    ]);
  }
);

void t.test('elixir: plain, quoted, and interpolated atoms', () => {
  const code = [':atom', ':"quoted atom"', ":'quoted atom'", ':"a#{b}c"'].join(
    '\n'
  );
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    [':atom', 'string.special.symbol'],
    [':"quoted atom"', 'string.special.symbol'],
    [":'quoted atom'", 'string.special.symbol'],
    [':"a', 'string.special.symbol'],
    ['#{', 'punctuation.special'],
    ['b', 'variable'],
    ['}', 'punctuation.special'],
    ['c"', 'string.special.symbol'],
  ]);
  assert.deepEqual(tokenKinds('elixir', 'x=:ok'), [
    ['x', 'variable'],
    ['=', 'operator'],
    [':ok', 'string.special.symbol'],
  ]);
});

void t.test('elixir: quoted atoms stay open across lines', () => {
  const code = ':"first\n#{value} last" + :\'a\nb\'\nnext';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    [':"first', 'string.special.symbol'],
    ['#{', 'punctuation.special'],
    ['value', 'variable'],
    ['}', 'punctuation.special'],
    ['last"', 'string.special.symbol'],
    ['+', 'operator'],
    [":'a", 'string.special.symbol'],
    ["b'", 'string.special.symbol'],
    ['next', 'variable'],
  ]);
});

void t.test('elixir: semicolons separate expressions', () => {
  assert.deepEqual(tokenKinds('elixir', 'x; y'), [
    ['x', 'variable'],
    [';', 'punctuation.delimiter'],
    ['y', 'variable'],
  ]);
});

void t.test('elixir: list patterns and pinned map values', () => {
  assert.deepEqual(tokenKinds('elixir', '[%{k: ^pin} | tail] = items'), [
    ['[', 'punctuation.bracket'],
    ['%', 'punctuation'],
    ['{', 'punctuation.bracket'],
    ['k:', 'string.special.symbol'],
    ['^', 'operator'],
    ['pin', 'variable'],
    ['}', 'punctuation.bracket'],
    ['|', 'operator'],
    ['tail', 'variable'],
    [']', 'punctuation.bracket'],
    ['=', 'operator'],
    ['items', 'variable'],
  ]);
});

void t.test('elixir: conditions and keyword arguments', () => {
  const code = ['cond do', '  n > @max -> :big', '  true -> :ok', 'end'].join(
    '\n'
  );
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['cond do', 'keyword.control'],
    ['n', 'variable'],
    ['>', 'operator'],
    ['@max', 'attribute'],
    ['->', 'operator'],
    [':big', 'string.special.symbol'],
    ['true', 'boolean'],
    ['->', 'operator'],
    [':ok', 'string.special.symbol'],
    ['end', 'keyword.control'],
  ]);
  assert.deepEqual(tokenKinds('elixir', 'if !a, do: b, else: c'), [
    ['if', 'keyword.control'],
    ['!', 'operator'],
    ['a', 'variable'],
    [',', 'punctuation.delimiter'],
    ['do:', 'string.special.symbol'],
    ['b', 'variable'],
    [',', 'punctuation.delimiter'],
    ['else:', 'string.special.symbol'],
    ['c', 'variable'],
  ]);
  assert.deepEqual(tokenKinds('elixir', 'unless d, do: e'), [
    ['unless', 'keyword.control'],
    ['d', 'variable'],
    [',', 'punctuation.delimiter'],
    ['do:', 'string.special.symbol'],
    ['e', 'variable'],
  ]);
});

void t.test('elixir: with clauses and comprehensions', () => {
  const code = [
    'with {:ok, x} <- g() do',
    '  x',
    'else',
    '  _ -> :err',
    'end',
  ].join('\n');
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['with', 'keyword.control'],
    ['{', 'punctuation.bracket'],
    [':ok', 'string.special.symbol'],
    [',', 'punctuation.delimiter'],
    ['x', 'variable'],
    ['}', 'punctuation.bracket'],
    ['<-', 'operator'],
    ['g', 'function'],
    ['()', 'punctuation.bracket'],
    ['do', 'keyword.control'],
    ['x', 'variable'],
    ['else', 'keyword.control'],
    ['_', 'comment'],
    ['->', 'operator'],
    [':err', 'string.special.symbol'],
    ['end', 'keyword.control'],
  ]);
  assert.deepEqual(tokenKinds('elixir', 'for i <- 1..3, do: i'), [
    ['for', 'keyword.control'],
    ['i', 'variable'],
    ['<-', 'operator'],
    ['1', 'number'],
    ['..', 'operator'],
    ['3', 'number'],
    [',', 'punctuation.delimiter'],
    ['do:', 'string.special.symbol'],
    ['i', 'variable'],
  ]);
});

void t.test('elixir: exception handling', () => {
  const code = [
    'try do',
    '  raise ArgumentError, message: "bad"',
    'rescue',
    '  e in ArgumentError -> e',
    'catch',
    '  :exit, reason -> reason',
    'after',
    '  cleanup()',
    'end',
  ].join('\n');
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['try do', 'keyword.control'],
    ['raise', 'keyword.control'],
    ['ArgumentError', 'type'],
    [',', 'punctuation.delimiter'],
    ['message:', 'string.special.symbol'],
    ['"bad"', 'string'],
    ['rescue', 'keyword.control'],
    ['e', 'variable'],
    ['in', 'keyword.operator'],
    ['ArgumentError', 'type'],
    ['->', 'operator'],
    ['e', 'variable'],
    ['catch', 'keyword.control'],
    [':exit', 'string.special.symbol'],
    [',', 'punctuation.delimiter'],
    ['reason', 'variable'],
    ['->', 'operator'],
    ['reason', 'variable'],
    ['after', 'keyword.control'],
    ['cleanup', 'function'],
    ['()', 'punctuation.bracket'],
    ['end', 'keyword.control'],
  ]);
});

void t.test('elixir: receive clauses and timeouts', () => {
  const code = [
    'receive do',
    '  {:msg, m} -> send(pid, m)',
    'after',
    '  1000 -> :timeout',
    'end',
  ].join('\n');
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['receive do', 'keyword.control'],
    ['{', 'punctuation.bracket'],
    [':msg', 'string.special.symbol'],
    [',', 'punctuation.delimiter'],
    ['m', 'variable'],
    ['}', 'punctuation.bracket'],
    ['->', 'operator'],
    ['send', 'function'],
    ['(', 'punctuation.bracket'],
    ['pid', 'variable'],
    [',', 'punctuation.delimiter'],
    ['m', 'variable'],
    [')', 'punctuation.bracket'],
    ['after', 'keyword.control'],
    ['1000', 'number'],
    ['->', 'operator'],
    [':timeout', 'string.special.symbol'],
    ['end', 'keyword.control'],
  ]);
});

void t.test('elixir: anonymous functions and capture arguments', () => {
  assert.deepEqual(tokenKinds('elixir', 'fn x, y -> x + y end'), [
    ['fn', 'keyword.control'],
    ['x', 'variable'],
    [',', 'punctuation.delimiter'],
    ['y', 'variable'],
    ['->', 'operator'],
    ['x', 'variable'],
    ['+', 'operator'],
    ['y', 'variable'],
    ['end', 'keyword.control'],
  ]);
  assert.deepEqual(tokenKinds('elixir', '&(&1 + &2)'), [
    ['&', 'operator'],
    ['(', 'punctuation.bracket'],
    ['&1', 'variable.special'],
    ['+', 'operator'],
    ['&2', 'variable.special'],
    [')', 'punctuation.bracket'],
  ]);
});

void t.test('elixir: pipes between calls with parentheses', () => {
  assert.deepEqual(tokenKinds('elixir', 'x |> f() |> g()'), [
    ['x', 'variable'],
    ['|>', 'operator'],
    ['f', 'function'],
    ['()', 'punctuation.bracket'],
    ['|>', 'operator'],
    ['g', 'function'],
    ['()', 'punctuation.bracket'],
  ]);
});

void t.test('elixir: multi-character operators between variables', () => {
  for (const op of [
    '++',
    '--',
    '=~',
    '===',
    '!==',
    '&&',
    '||',
    '<<<',
    '>>>',
    '<<~',
    '~>>',
    '<~>',
    '<|>',
    '<>',
  ]) {
    assert.deepEqual(tokenKinds('elixir', 'x ' + op + ' y'), [
      ['x', 'variable'],
      [op, 'operator'],
      ['y', 'variable'],
    ]);
  }
});

void t.test('elixir: heredocs, sigils, and blocks stream line-fed', () => {
  assertLineFedParity(
    'elixir',
    'x = """\na #{b}\n"""\n@doc """\nc\n"""\ny = ~S"""\nd\n"""\ndef f do\n  :ok\nend\n'
  );
});

void t.test('elixir: escapes before and after a heredoc interpolation', () => {
  const code = 'x = """\na \\n b #{c} \\t d\n"""\ny';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['x', 'variable'],
    ['=', 'operator'],
    ['"""', 'string'],
    ['a', 'string'],
    ['\\n', 'string.escape'],
    ['b', 'string'],
    ['#{', 'punctuation.special'],
    ['c', 'variable'],
    ['}', 'punctuation.special'],
    ['\\t', 'string.escape'],
    ['d', 'string'],
    ['"""', 'string'],
    ['y', 'variable'],
  ]);
});

void t.test(
  'elixir: strings span lines inside and outside interpolation',
  () => {
    const code = ['"first #{a <> "x', 'y"}', 'second"', 'next'].join('\n');
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['"first', 'string'],
      ['#{', 'punctuation.special'],
      ['a', 'variable'],
      ['<>', 'operator'],
      ['"x', 'string'],
      ['y"', 'string'],
      ['}', 'punctuation.special'],
      ['second"', 'string'],
      ['next', 'variable'],
    ]);
  }
);

void t.test('elixir: a charlist continues after an escaped newline', () => {
  const code = ["'a \\", "b'", 'next'].join('\n');
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ["'a", 'string'],
    ['\\', 'string.escape'],
    ["b'", 'string'],
    ['next', 'variable'],
  ]);
});

void t.test(
  'elixir: `@doc false` and sigil docs end before the next expression',
  () => {
    const code = '@doc false\ndef a, do: "s"\n@doc ~S"""\nd\n"""\nb = "t"\n';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['@doc false', 'comment.doc'],
      ['def', 'keyword.declaration'],
      ['a', 'function.definition'],
      [',', 'punctuation.delimiter'],
      ['do:', 'string.special.symbol'],
      ['"s"', 'string'],
      ['@doc ~S"""', 'comment.doc'],
      ['d', 'comment.doc'],
      ['"""', 'comment.doc'],
      ['b', 'variable'],
      ['=', 'operator'],
      ['"t"', 'string'],
    ]);
  }
);

void t.test('elixir: guards, special forms and ordinary Kernel calls', () => {
  const code = [
    'defguardp valid?(x) when is_number(x)',
    'reraise error, __STACKTRACE__',
    'unquote_splicing(args)',
    'super(value)',
    'then(value, fun)',
    'defguarded(x)',
    'receive do end',
    'require Logger',
    'defmacrop local(), do: :ok',
  ].join('\n');
  assertLineFedParity('elixir', code);
  const tokens = tokenKinds('elixir', code);
  assert.deepEqual(
    tokens.filter(
      ([, kind]) =>
        kind !== null &&
        (kind.startsWith('keyword') || kind.startsWith('function'))
    ),
    [
      ['defguardp', 'keyword.declaration'],
      ['valid?', 'function.definition'],
      ['when', 'keyword.operator'],
      ['is_number', 'function'],
      ['reraise', 'keyword.control'],
      ['unquote_splicing', 'keyword.control'],
      ['super', 'keyword.control'],
      ['then', 'function'],
      ['defguarded', 'function'],
      ['receive do end', 'keyword.control'],
      ['require', 'keyword.import'],
      ['defmacrop', 'keyword.declaration'],
      ['local', 'function.definition'],
    ]
  );
  assert.deepEqual(tokenKinds('elixir', 'self = self()'), [
    ['self', 'variable'],
    ['=', 'operator'],
    ['self', 'function'],
    ['()', 'punctuation.bracket'],
  ]);
});

void t.test(
  'elixir: double underscores do not make a callback a built-in',
  () => {
    const code =
      'def __before_compile__(env), do: __helper__(env)\n' +
      '{__MODULE__, __DIR__, __ENV__, __CALLER__, __STACKTRACE__}';
    assertLineFedParity('elixir', code);
    assert.deepEqual(
      tokenKinds('elixir', code).filter(([name]) => name.startsWith('__')),
      [
        ['__before_compile__', 'function.definition'],
        ['__helper__', 'function'],
        ['__MODULE__', 'constant.builtin'],
        ['__DIR__', 'constant.builtin'],
        ['__ENV__', 'constant.builtin'],
        ['__CALLER__', 'constant.builtin'],
        ['__STACKTRACE__', 'constant.builtin'],
      ]
    );
  }
);

void t.test('elixir: a bitstring can follow = without a space', () => {
  assert.deepEqual(tokenKinds('elixir', 'x=<<?#,tail::binary>>'), [
    ['x', 'variable'],
    ['=', 'operator'],
    ['<<', 'punctuation.bracket'],
    ['?#', 'constant'],
    [',', 'punctuation.delimiter'],
    ['tail', 'variable'],
    ['::', 'operator'],
    ['binary', 'variable'],
    ['>>', 'punctuation.bracket'],
  ]);
});

void t.test('elixir: a bitstring generator in a comprehension', () => {
  const code = 'for <<c <- x>>, into: %{}, do: %{c => <<c>>}';
  assert.deepEqual(tokenKinds('elixir', code), [
    ['for', 'keyword.control'],
    ['<<', 'punctuation.bracket'],
    ['c', 'variable'],
    ['<-', 'operator'],
    ['x', 'variable'],
    ['>>', 'punctuation.bracket'],
    [',', 'punctuation.delimiter'],
    ['into:', 'string.special.symbol'],
    ['%', 'punctuation'],
    ['{}', 'punctuation.bracket'],
    [',', 'punctuation.delimiter'],
    ['do:', 'string.special.symbol'],
    ['%', 'punctuation'],
    ['{', 'punctuation.bracket'],
    ['c', 'variable'],
    ['=>', 'operator'],
    ['<<', 'punctuation.bracket'],
    ['c', 'variable'],
    ['>>}', 'punctuation.bracket'],
  ]);
});

void t.test(
  'elixir: nested interpolation restores the outer literal and braces',
  () => {
    const code = '"outer #{{:key, ~s{inner #{\nvalue\n}}}} end"\nnext';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['"outer', 'string'],
      ['#{', 'punctuation.special'],
      ['{', 'punctuation.bracket'],
      [':key', 'string.special.symbol'],
      [',', 'punctuation.delimiter'],
      ['~s{inner', 'string'],
      ['#{', 'punctuation.special'],
      ['value', 'variable'],
      ['}', 'punctuation.special'],
      ['}', 'string'],
      ['}', 'punctuation.bracket'],
      ['}', 'punctuation.special'],
      ['end"', 'string'],
      ['next', 'variable'],
    ]);
  }
);

void t.test('elixir: Unicode and hex escapes include their digits', () => {
  const code = '{"a\\u0301b\\xFFc", ~s(\\u{1F600}), :"\\x41", ~r/\\x{ff}/u}';
  assertLineFedParity('elixir', code);
  assert.deepEqual(
    tokenKinds('elixir', code).filter(([, kind]) => kind === 'string.escape'),
    [
      ['\\u0301', 'string.escape'],
      ['\\xFF', 'string.escape'],
      ['\\u{1F600}', 'string.escape'],
      ['\\x41', 'string.escape'],
      ['\\x{ff}', 'string.escape'],
    ]
  );
});

void t.test('elixir: incomplete escapes leave the closing quote intact', () => {
  assert.deepEqual(tokenKinds('elixir', '"\\u12" <> "\\x"'), [
    ['"', 'string'],
    ['\\u', 'string.escape'],
    ['12"', 'string'],
    ['<>', 'operator'],
    ['"', 'string'],
    ['\\x', 'string.escape'],
    ['"', 'string'],
  ]);
});

void t.test('elixir: string, regex, and word list sigils', () => {
  const code = ['"str\\t#{x}" <> ~s(sigil #{x})', '~r/ab+/i', '~w[a b]a'].join(
    '\n'
  );
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['"str', 'string'],
    ['\\t', 'string.escape'],
    ['#{', 'punctuation.special'],
    ['x', 'variable'],
    ['}', 'punctuation.special'],
    ['"', 'string'],
    ['<>', 'operator'],
    ['~s(sigil', 'string'],
    ['#{', 'punctuation.special'],
    ['x', 'variable'],
    ['}', 'punctuation.special'],
    [')', 'string'],
    ['~r/ab+/i', 'string.regex'],
    ['~w[a b]a', 'string.special'],
  ]);
});

void t.test(
  'elixir: sigil names select the body color and interpolation rules',
  () => {
    for (const sigil of [
      '~I18N"hello #{name}"',
      '~RX/abc/u8',
      '~D[2026-01-02]',
      '~W(a b)a',
    ]) {
      assert.deepEqual(tokenKinds('elixir', sigil), [
        [sigil, 'string.special'],
      ]);
    }
    const code = '~w|one #{two}|a\n~MAT"""\n#{literal}\n"""';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['~w|one', 'string.special'],
      ['#{', 'punctuation.special'],
      ['two', 'variable'],
      ['}', 'punctuation.special'],
      ['|a', 'string.special'],
      ['~MAT"""', 'string.special'],
      ['#{literal}', 'string.special'],
      ['"""', 'string.special'],
    ]);
  }
);

void t.test(
  'elixir: sigils stop at the first unescaped closing delimiter',
  () => {
    for (const sigil of ['~s(a(b)', '~S[a[b]', '~s{a{b}', '~S<a<b>']) {
      const code = sigil + ' <> next';
      assert.deepEqual(tokenKinds('elixir', code), [
        [sigil, 'string'],
        ['<>', 'operator'],
        ['next', 'variable'],
      ]);
      assertLineFedParity('elixir', code.replace('b', '\nb'));
    }
    for (const invalid of ['~s!', '~R#', '~s`', '~r:']) {
      assert.deepEqual(
        tokenKinds('elixir', invalid)[0],
        ['~', 'operator'],
        invalid
      );
    }
  }
);

void t.test('elixir: uppercase sigils only escape closing delimiters', () => {
  const code = ['~S"a\\"b" <> y', '~R/a\\/b/i', '~S{a\\{\\n#{b\\}c}'].join(
    '\n'
  );
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['~S"a', 'string'],
    ['\\"', 'string.escape'],
    ['b"', 'string'],
    ['<>', 'operator'],
    ['y', 'variable'],
    ['~R/a', 'string.regex'],
    ['\\/', 'string.escape'],
    ['b/i', 'string.regex'],
    ['~S{a\\{\\n#{b', 'string'],
    ['\\}', 'string.escape'],
    ['c}', 'string'],
  ]);
});

void t.test('elixir: a regex sigil across a line break resumes', () => {
  // The lexer once stopped advancing at the line break in a regex sigil.
  const code = 'r = ~r/a\nb/ + 1\n';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['r', 'variable'],
    ['=', 'operator'],
    ['~r/a', 'string.regex'],
    ['b/', 'string.regex'],
    ['+', 'operator'],
    ['1', 'number'],
  ]);
});

void t.test('elixir: only indentation can precede a heredoc closer', () => {
  for (const prefix of ['', '~s', '~S']) {
    const code = prefix + '"""\na """ b\\\nstill text\n  """\nnext';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      [prefix + '"""', 'string'],
      ['a """ b\\', 'string'],
      ['still text', 'string'],
      ['"""', 'string'],
      ['next', 'variable'],
    ]);
  }
});

void t.test('elixir: atom names and attributes include their suffixes', () => {
  const code = '[@enabled?, @update!, :nonode@nohost, foo@bar: :ok]';
  assert.deepEqual(tokenKinds('elixir', code), [
    ['[', 'punctuation.bracket'],
    ['@enabled?', 'attribute'],
    [',', 'punctuation.delimiter'],
    ['@update!', 'attribute'],
    [',', 'punctuation.delimiter'],
    [':nonode@nohost', 'string.special.symbol'],
    [',', 'punctuation.delimiter'],
    ['foo@bar: :ok', 'string.special.symbol'],
    [']', 'punctuation.bracket'],
  ]);
});

void t.test(
  'elixir: documentation colors depend on the attribute and value',
  () => {
    const code = [
      '@typedoc "type"',
      '@moduledoc true',
      '@doc ~s(text)',
      '@doc ~r/doc/',
      '@mydoc "value"',
      '@doc since: "1.0"',
      '@doc false?()',
      '@doc',
      '"next"',
    ].join('\n');
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['@typedoc "type"', 'comment.doc'],
      ['@moduledoc true', 'comment.doc'],
      ['@doc ~s(text)', 'comment.doc'],
      ['@doc', 'attribute'],
      ['~r/doc/', 'string.regex'],
      ['@mydoc', 'attribute'],
      ['"value"', 'string'],
      ['@doc', 'attribute'],
      ['since:', 'string.special.symbol'],
      ['"1.0"', 'string'],
      ['@doc', 'attribute'],
      ['false?', 'function'],
      ['()', 'punctuation.bracket'],
      ['@doc', 'attribute'],
      ['"next"', 'string'],
    ]);
  }
);

void t.test('elixir: symbolic atoms stop before the next operator', () => {
  for (const atom of [
    ':...',
    ':..',
    ':..//',
    ':<<>>',
    ':%{}',
    ':%',
    ':{}',
    ':::',
    ':.',
    ':@',
    ':~~~',
    ':<~>',
  ]) {
    assert.deepEqual(tokenKinds('elixir', atom), [
      [atom, 'string.special.symbol'],
    ]);
  }
  assert.deepEqual(tokenKinds('elixir', ':++==:--'), [
    [':++', 'string.special.symbol'],
    ['==', 'operator'],
    [':--', 'string.special.symbol'],
  ]);
});

void t.test('elixir: symbolic keyword keys include the trailing colon', () => {
  for (const key of [
    '+:',
    '/:',
    '~~~:',
    '...:',
    '<<>>:',
    '%{}:',
    '%:',
    '{}:',
    '..//:',
    '@:',
  ]) {
    assert.deepEqual(tokenKinds('elixir', '[' + key + ' 2]'), [
      ['[', 'punctuation.bracket'],
      [key, 'string.special.symbol'],
      ['2', 'number'],
      [']', 'punctuation.bracket'],
    ]);
  }
  assert.deepEqual(tokenKinds('elixir', 'x==:ok'), [
    ['x', 'variable'],
    ['==', 'operator'],
    [':ok', 'string.special.symbol'],
  ]);
});

void t.test(
  'elixir: quoted keyword keys can contain escapes and interpolation',
  () => {
    const code =
      '["key \\"one\\"": 1, \'key #{two}\': "value"]\n<<"tag"::binary>>';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['[', 'punctuation.bracket'],
      ['"key', 'string.special.symbol'],
      ['\\"', 'string.escape'],
      ['one', 'string.special.symbol'],
      ['\\"', 'string.escape'],
      ['":', 'string.special.symbol'],
      ['1', 'number'],
      [',', 'punctuation.delimiter'],
      ["'key", 'string.special.symbol'],
      ['#{', 'punctuation.special'],
      ['two', 'variable'],
      ['}', 'punctuation.special'],
      ["':", 'string.special.symbol'],
      ['"value"', 'string'],
      [']', 'punctuation.bracket'],
      ['<<', 'punctuation.bracket'],
      ['"tag"', 'string'],
      ['::', 'operator'],
      ['binary', 'variable'],
      ['>>', 'punctuation.bracket'],
    ]);

    assert.deepEqual(tokenKinds('elixir', '["key\\\\": 1]'), [
      ['[', 'punctuation.bracket'],
      ['"key', 'string.special.symbol'],
      ['\\\\', 'string.escape'],
      ['":', 'string.special.symbol'],
      ['1', 'number'],
      [']', 'punctuation.bracket'],
    ]);

    // The lexer reads the first line before it sees the colon.
    assertLineFedParity('elixir', '["line\\\nnext": 1]');
  }
);

void t.test(
  'elixir: quotes inside an interpolated key belong to the expression',
  () => {
    const code = '["key #{inspect "value"}": 1]';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['[', 'punctuation.bracket'],
      ['"key', 'string.special.symbol'],
      ['#{', 'punctuation.special'],
      ['inspect', 'function'],
      ['"value"', 'string'],
      ['}', 'punctuation.special'],
      ['":', 'string.special.symbol'],
      ['1', 'number'],
      [']', 'punctuation.bracket'],
    ]);
  }
);

void t.test(
  'elixir: quoted key lookahead stops at a nested opening brace',
  () => {
    const code = '"value: #{Map.get(%{}, :key, ": missing")} tail"';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['"value:', 'string'],
      ['#{', 'punctuation.special'],
      ['Map', 'type'],
      ['.', 'operator'],
      ['get', 'function.method'],
      ['(', 'punctuation.bracket'],
      ['%', 'punctuation'],
      ['{}', 'punctuation.bracket'],
      [',', 'punctuation.delimiter'],
      [':key', 'string.special.symbol'],
      [',', 'punctuation.delimiter'],
      ['": missing"', 'string'],
      [')', 'punctuation.bracket'],
      ['}', 'punctuation.special'],
      ['tail"', 'string'],
    ]);

    // This is a real keyword key. We deliberately keep the string color
    // because matching braces would require the lookahead to distinguish
    // code from literals such as "}" and ?}.
    const key = '["key #{inspect %{}}": 1]';
    assertLineFedParity('elixir', key);
    assert.deepEqual(tokenKinds('elixir', key), [
      ['[', 'punctuation.bracket'],
      ['"key', 'string'],
      ['#{', 'punctuation.special'],
      ['inspect', 'function'],
      ['%', 'punctuation'],
      ['{}', 'punctuation.bracket'],
      ['}', 'punctuation.special'],
      ['"', 'string'],
      [':', 'operator'],
      ['1', 'number'],
      [']', 'punctuation.bracket'],
    ]);
  }
);

void t.test(
  'elixir: an ellipsis is an identifier and two dots form a range',
  () => {
    assert.deepEqual(tokenKinds('elixir', '... == 1..n'), [
      ['...', 'variable'],
      ['==', 'operator'],
      ['1', 'number'],
      ['..', 'operator'],
      ['n', 'variable'],
    ]);
  }
);

void t.test(
  'elixir: a map prefix is separate from the interpolation opener',
  () => {
    assert.deepEqual(tokenKinds('elixir', '"#{%{}}"'), [
      ['"', 'string'],
      ['#{', 'punctuation.special'],
      ['%', 'punctuation'],
      ['{}', 'punctuation.bracket'],
      ['}', 'punctuation.special'],
      ['"', 'string'],
    ]);
  }
);

void t.test(
  'elixir: dots separate calls and fields but belong to module aliases',
  () => {
    for (const name of ['One.Two.Three', 'One . Two', 'One.\tTwo']) {
      assert.deepEqual(tokenKinds('elixir', name), [[name, 'type']]);
    }
    const code = 'Demo.Box.new()\nmap.key\nf.(1)\ndefmodule name do\nend';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['Demo.Box', 'type'],
      ['.', 'operator'],
      ['new', 'function.method'],
      ['()', 'punctuation.bracket'],
      ['map', 'variable'],
      ['.', 'operator'],
      ['key', 'property'],
      ['f', 'variable'],
      ['.', 'operator'],
      ['(', 'punctuation.bracket'],
      ['1', 'number'],
      [')', 'punctuation.bracket'],
      ['defmodule', 'keyword.declaration'],
      ['name', 'variable'],
      ['do', 'keyword.control'],
      ['end', 'keyword.control'],
    ]);
  }
);

void t.test(
  'elixir: only the first member of a module is an implicit call',
  () => {
    const code =
      'DateTime.utc_now.day\n:erlang.abs(-1)\n:ok..:error\nmap.field\nIO.ANSI.\n# comment\nblack';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['DateTime', 'type'],
      ['.', 'operator'],
      ['utc_now', 'function.method'],
      ['.', 'operator'],
      ['day', 'property'],
      [':erlang', 'type'],
      ['.', 'operator'],
      ['abs', 'function.method'],
      ['(', 'punctuation.bracket'],
      ['-', 'operator'],
      ['1', 'number'],
      [')', 'punctuation.bracket'],
      [':ok', 'string.special.symbol'],
      ['..', 'operator'],
      [':error', 'string.special.symbol'],
      ['map', 'variable'],
      ['.', 'operator'],
      ['field', 'property'],
      ['IO.ANSI', 'type'],
      ['.', 'operator'],
      ['# comment', 'comment'],
      ['black', 'function.method'],
    ]);
  }
);

void t.test(
  'elixir: calls without parentheses accept literal and expression arguments',
  () => {
    for (const arg of [
      '1',
      '-1',
      '+x',
      'true',
      'nil',
      '[k]',
      '{}',
      '%Box{}',
      '<<1>>',
      ':ok',
      ':"ok"',
      '?a',
      '~w(a)',
      '&f/1',
      'fn y -> y end',
      'not ready',
      'do: 1',
      '__ENV__',
    ]) {
      assert.deepEqual(
        tokenKinds('elixir', 'run ' + arg)[0],
        ['run', 'function'],
        arg
      );
      assert.deepEqual(
        tokenKinds('elixir', 'mod.run ' + arg).slice(0, 3),
        [
          ['mod', 'variable'],
          ['.', 'operator'],
          ['run', 'function.method'],
        ],
        arg
      );
    }

    for (const suffix of [
      '[k]',
      ' + 1',
      ' - 2',
      ' != y',
      ' && other',
      ' ++ rest',
      ' <<< 1',
      ' <<~ a',
      ' not in xs',
      ' when test',
    ]) {
      const code = 'x' + suffix;
      assert.deepEqual(tokenKinds('elixir', code)[0], ['x', 'variable'], code);
    }

    const parensOnNextLine = 'x\n(1)';
    assertLineFedParity('elixir', parensOnNextLine);
    assert.deepEqual(tokenKinds('elixir', parensOnNextLine), [
      ['x', 'variable'],
      ['(', 'punctuation.bracket'],
      ['1', 'number'],
      [')', 'punctuation.bracket'],
    ]);

    const listOnNextLine = 'run\n[1]\nmod.run fn x -> x end\n';
    assertLineFedParity('elixir', listOnNextLine);
    assert.deepEqual(tokenKinds('elixir', listOnNextLine), [
      ['run', 'variable'],
      ['[', 'punctuation.bracket'],
      ['1', 'number'],
      [']', 'punctuation.bracket'],
      ['mod', 'variable'],
      ['.', 'operator'],
      ['run', 'function.method'],
      ['fn', 'keyword.control'],
      ['x', 'variable'],
      ['->', 'operator'],
      ['x', 'variable'],
      ['end', 'keyword.control'],
    ]);
  }
);

void t.test('elixir: calls, variables, and properties before do', () => {
  const code = [
    'transaction do :ok end',
    'x = mod.run do :ok end',
    'fn -> lock do :ok end end',
    'case v do :ok -> mod.save do :ok end end',
    'if size > limit do :ok end',
    'case map.field do _ -> :ok end',
    'if path = map.file do :ok end',
    'for key <- keys, into: result do key end',
    'if flag do :ok end',
    'if left == right do :ok end',
    'for x <- items do x end',
    'work value do :ok end',
  ].join('\n');
  assertLineFedParity('elixir', code);
  const tokens = tokenKinds('elixir', code);
  assert.deepEqual(
    tokens.filter(
      ([, kind]) =>
        kind === 'function' || kind === 'function.method' || kind === 'property'
    ),
    [
      ['transaction', 'function'],
      ['run', 'function.method'],
      ['lock', 'function'],
      ['save', 'function.method'],
      ['field', 'property'],
      ['file', 'property'],
      ['work', 'function'],
    ]
  );
  for (const name of ['flag', 'right', 'limit', 'items', 'value', 'result']) {
    assert.deepEqual(
      tokens.find(([text]) => text === name),
      [name, 'variable']
    );
  }
});

void t.test('elixir: infix definitions keep both operands as variables', () => {
  for (const op of ['+', '|>', 'and', 'or', 'in', '<<<', '..', '\\\\']) {
    const code = 'defmacro left ' + op + ' right, do: nil';
    assert.deepEqual(
      tokenKinds('elixir', code).filter(([, kind]) => kind === 'variable'),
      [
        ['left', 'variable'],
        ['right', 'variable'],
      ],
      code
    );
  }
  for (const head of ['foo when true', 'foo -1', 'foo item', 'foo', 'foo()']) {
    const code = 'def ' + head + ' do :ok end';
    assert.deepEqual(
      tokenKinds('elixir', code)[1],
      ['foo', 'function.definition'],
      code
    );
  }
});

void t.test('elixir: a pipe supplies the argument to the final name', () => {
  const code = [
    'x |> trim |> mod.run',
    'x |> # next',
    '  settings.adapter.go',
    'x |> f.()',
    'x |> list[key]',
    'x |> item + 1',
    'x |> case do :ok -> true end',
    'x <|> other',
    'def left |> right, do: nil',
  ].join('\n');
  assertLineFedParity('elixir', code);
  const tokens = tokenKinds('elixir', code);
  assert.deepEqual(
    tokens.filter(
      ([, kind]) =>
        kind === 'function' ||
        kind === 'function.method' ||
        kind === 'property' ||
        kind === 'keyword.control'
    ),
    [
      ['trim', 'function'],
      ['run', 'function.method'],
      ['adapter', 'property'],
      ['go', 'function.method'],
      ['case do', 'keyword.control'],
      ['end', 'keyword.control'],
    ]
  );
  for (const name of [
    'mod',
    'settings',
    'f',
    'list',
    'item',
    'other',
    'right',
  ]) {
    assert.deepEqual(
      tokens.find(([text]) => text === name),
      [name, 'variable']
    );
  }
});

void t.test('elixir: pipe targets respect operator precedence', () => {
  // These operators have higher precedence than |>, as in x |> (value <> str).
  for (const suffix of ['<> str', 'in list', 'not in list', '++ list', '..5']) {
    const code = 'x |> value ' + suffix + '\nx |> map.key ' + suffix;
    assertLineFedParity('elixir', code);
    assert.deepEqual(
      tokenKinds('elixir', code).filter(
        ([text]) => text === 'value' || text === 'key'
      ),
      [
        ['value', 'variable'],
        ['key', 'property'],
      ],
      suffix
    );
  }

  // Comparisons have lower precedence than |>, as in (x |> call) < 1.
  // The other suffixes are arguments that start with i or n.
  for (const suffix of ['< 1', '<= 1', '== 1', 'input', 'next', 'not ready']) {
    const code = 'x |> call ' + suffix;
    assert.deepEqual(
      tokenKinds('elixir', code)[2],
      ['call', 'function'],
      suffix
    );
  }
});

void t.test('elixir: unused variables share the comment color', () => {
  const code = [
    'def _helper(_, _arg), do: __OTHER__',
    '_call(__MODULE__)',
    'data._key',
    '[_key: 1]',
    'x |> _trim',
  ].join('\n');
  assertLineFedParity('elixir', code);
  assert.deepEqual(
    tokenKinds('elixir', code).filter(([name]) => name.startsWith('_')),
    [
      ['_helper', 'function.definition'],
      ['_', 'comment'],
      ['_arg', 'comment'],
      ['__OTHER__', 'comment'],
      ['_call', 'function'],
      ['__MODULE__', 'constant.builtin'],
      ['_key', 'property'],
      ['_key:', 'string.special.symbol'],
      ['_trim', 'function'],
    ]
  );
});

void t.test('elixir: kernel names and directives can also be variables', () => {
  for (const name of [
    'alias',
    'import',
    'for',
    'receive',
    'quote',
    'raise',
    'def',
  ]) {
    assert.deepEqual(tokenKinds('elixir', name + ' = 1'), [
      [name, 'variable'],
      ['=', 'operator'],
      ['1', 'number'],
    ]);
  }
});

void t.test(
  'elixir: Nx definitions use the same colors as def and defp',
  () => {
    const code = 'defn add(x, y), do: x + y\ndefnp square(x), do: x * x';
    assertLineFedParity('elixir', code);
    assert.deepEqual(
      tokenKinds('elixir', code).filter(
        ([, kind]) =>
          kind === 'keyword.declaration' || kind === 'function.definition'
      ),
      [
        ['defn', 'keyword.declaration'],
        ['add', 'function.definition'],
        ['defnp', 'keyword.declaration'],
        ['square', 'function.definition'],
      ]
    );
  }
);

void t.test('elixir: parentheses can surround the arguments to def', () => {
  const code = 'def(source_line, do: __ENV__.line)\ndefp(\n  f(x), do: x\n)';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['def', 'keyword.declaration'],
    ['(', 'punctuation.bracket'],
    ['source_line', 'function.definition'],
    [',', 'punctuation.delimiter'],
    ['do:', 'string.special.symbol'],
    ['__ENV__', 'constant.builtin'],
    ['.', 'operator'],
    ['line', 'property'],
    [')', 'punctuation.bracket'],
    ['defp', 'keyword.declaration'],
    ['(', 'punctuation.bracket'],
    ['f', 'function.definition'],
    ['(', 'punctuation.bracket'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
    [',', 'punctuation.delimiter'],
    ['do:', 'string.special.symbol'],
    ['x', 'variable'],
    [')', 'punctuation.bracket'],
  ]);
});

void t.test('elixir: parameters of a macro named def are variables', () => {
  const code = 'defmacro def(call, expr), do: nil';
  assert.deepEqual(
    tokenKinds('elixir', code).filter(([, kind]) => kind === 'variable'),
    [
      ['call', 'variable'],
      ['expr', 'variable'],
    ]
  );
});

void t.test('elixir: a built-in can have a macro definition', () => {
  assert.deepEqual(tokenKinds('elixir', 'defmacro __ENV__, do: __ENV__'), [
    ['defmacro', 'keyword.declaration'],
    ['__ENV__', 'function.definition'],
    [',', 'punctuation.delimiter'],
    ['do:', 'string.special.symbol'],
    ['__ENV__', 'constant.builtin'],
  ]);
});

void t.test(
  'elixir: an attribute name may follow whitespace but cannot be an alias',
  () => {
    const code = '@ enabled?\n@\nvalue\n@Upper\n@ doc "text"';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', code), [
      ['@ enabled?', 'attribute'],
      ['@', 'attribute'],
      ['value', 'attribute'],
      ['@', 'operator'],
      ['Upper', 'type'],
      ['@ doc "text"', 'comment.doc'],
    ]);
  }
);

void t.test(
  'elixir: function captures need both an ampersand and an arity',
  () => {
    const code =
      '&run/1\n&mod.call/2\n& spaced / 1\n&\napply!/3\n&(x / 2)\nv/1\nx && y/1';
    assertLineFedParity('elixir', code);
    assert.deepEqual(
      tokenKinds('elixir', code).filter(([text]) => /^[a-z]/.test(text)),
      [
        ['run', 'function'],
        ['mod', 'variable'],
        ['call', 'function.method'],
        ['spaced', 'function'],
        ['apply!', 'function'],
        ['x', 'variable'],
        ['v', 'variable'],
        ['x', 'variable'],
        ['y', 'variable'],
      ]
    );
  }
);

void t.test(
  'elixir: adjacent escapes stop before interpolation and closing quotes',
  () => {
    const code = '"\\n\\x41\\u{42}#{v}\\r\\t"';
    assert.deepEqual(tokenKinds('elixir', code), [
      ['"', 'string'],
      ['\\n\\x41\\u{42}', 'string.escape'],
      ['#{', 'punctuation.special'],
      ['v', 'variable'],
      ['}', 'punctuation.special'],
      ['\\r\\t', 'string.escape'],
      ['"', 'string'],
    ]);
  }
);
