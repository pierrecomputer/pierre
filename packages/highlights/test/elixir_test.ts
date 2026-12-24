import assert from 'node:assert';
import t from 'node:test';

import type { Lang, Theme, ThemedToken } from '../lib/core';
import { codeToTokens, init, StreamTokenizer } from '../lib/core';
import tokenTypes from '../lib/token-types';
import pierreDark from '../themes/pierre-dark.json' with { type: 'json' };
import {
  assertLineFedParity,
  checkInvariants,
  colorOf,
  distinctColor as distinctColorOf,
  exactColor,
  fullModule,
  loadLang,
  makeRand,
  spansOf,
  type TestLang,
  textOf,
  tokenKinds,
  wordColor,
} from './_util';

// one unique color per token type so equal styles cannot merge neighboring
// spans and hide a classification behind a same-colored token
const distinct = {
  name: 'distinct',
  appearance: 'dark',
  style: {
    background: '#000000',
    foreground: '#ffffff',
    syntax: Object.fromEntries(
      tokenTypes
        .filter((name) => !['background', 'foreground', 'none'].includes(name))
        .map((name, i) => [name, '#' + (0x100000 + i * 0x101).toString(16)])
    ),
  },
} as unknown as Theme;

/** The distinct theme's color for a token type name. */
function distinctColor(name: string): string {
  const i = tokenTypes.indexOf(name);
  assert.ok(i >= 0, `unknown token type: ${name}`);
  return distinct.style.syntax?.[name] as string;
}

let lexer: TestLang;
t.before(() => {
  lexer = loadLang('elixir', '$hlElixir');
  // the streaming tests below need the full module behind codeToTokens
  init(fullModule());
});

/**
 * Tokens for `code` from the whole buffer and from a StreamTokenizer fed one
 * line per push - the chunk shape the LiveTokenizer uses - so a test can
 * assert that a construct crossing line boundaries resumes correctly.
 */
function wholeAndLineFed(
  lang: Lang,
  code: string
): [ThemedToken[][], ThemedToken[][]] {
  const whole = codeToTokens(code, { lang, theme: pierreDark }).tokens;
  const stream = new StreamTokenizer({ lang, theme: pierreDark });
  const streamed: ThemedToken[][] = [];
  for (const line of code.split(/(?<=\n)/)) {
    streamed.push(...stream.pushCode(line));
  }
  streamed.push(...stream.end());
  return [whole, streamed];
}

/** The color of the first span whose trimmed text is exactly `word`. */
function exact(html: string, word: string): string | null | undefined {
  return spansOf(html).find((s) => s.text.trim() === word)?.color;
}

/** The color of the first span containing `text`. */
function within(html: string, text: string): string | null | undefined {
  return spansOf(html).find((s) => s.text.includes(text))?.color;
}

void t.test(
  'elixir: definitions, control flow, atoms, aliases, and attributes',
  () => {
    const html = checkInvariants(
      lexer.hl,
      'defmodule Demo.Box do\n  @moduledoc """\n  doc\n  """\n  @max 10\n  use GenServer\n  alias Demo.Util, as: U\n  def build(name, opts \\\\ []) when is_binary(name) do\n    case Enum.map(opts, &(&1 * 2)) do\n      0 -> {:error, :empty}\n      n when n > @max -> raise ArgumentError, message: "big"\n      _ -> {:ok, %__MODULE__{name: name}}\n    end\n  end\n  defp helper?(x), do: not is_nil(x)\nend',
      { theme: distinct }
    );
    assert.equal(
      exact(html, 'defmodule'),
      distinctColor('keyword.declaration')
    );
    assert.equal(exact(html, 'Demo.Box'), distinctColor('type'));
    assert.equal(within(html, '\n  doc\n'), distinctColor('comment.doc'));
    assert.equal(exact(html, '@max'), distinctColor('attribute'));
    assert.equal(exact(html, 'use'), distinctColor('keyword.import'));
    assert.equal(exact(html, 'as:'), distinctColor('string.special.symbol'));
    assert.equal(exact(html, 'def'), distinctColor('keyword.declaration'));
    assert.equal(exact(html, 'build'), distinctColor('function.definition'));
    assert.equal(exact(html, 'when'), distinctColor('keyword.operator'));
    assert.equal(exact(html, 'is_binary'), distinctColor('function'));
    assert.equal(within(html, 'case '), distinctColor('keyword.control'));
    assert.equal(exact(html, 'map'), distinctColor('function.method'));
    assert.equal(exact(html, '&1'), distinctColor('variable.special'));
    assert.equal(exact(html, ':error'), distinctColor('string.special.symbol'));
    assert.equal(exact(html, '__MODULE__'), distinctColor('variable.special'));
    assert.equal(exact(html, 'helper?'), distinctColor('function.definition'));
    assert.equal(exact(html, 'end'), distinctColor('keyword.control'));
  }
);

void t.test('elixir: strings, heredocs, sigils, charlists, and numbers', () => {
  const html = checkInvariants(
    lexer.hl,
    'x = "hi #{name}\\n"; y = """\nmulti #{a}\n"""; r = ~r/ab+/i; w = ~w(a b)a; c = \'chars\'; ch = ?a; n = 1_000 + 0x1F # note',
    { theme: distinct }
  );
  assert.equal(within(html, 'hi '), distinctColor('string'));
  assert.equal(exact(html, '#{'), distinctColor('punctuation.special'));
  assert.equal(within(html, '\\n'), distinctColor('string.escape'));
  assert.equal(within(html, 'multi '), distinctColor('string'));
  assert.equal(exact(html, '~r/ab+/i'), distinctColor('string.regex'));
  assert.equal(exact(html, '~w(a b)a'), distinctColor('string.special'));
  assert.equal(exact(html, "'chars'"), distinctColor('string'));
  assert.equal(exact(html, '?a'), distinctColor('string.special'));
  assert.equal(exact(html, '1_000'), distinctColor('number'));
  assert.equal(within(html, '# note'), distinctColor('comment'));
});

void t.test('elixir: malformed constructs stay total and lossless', () => {
  for (const src of [
    '',
    '/',
    '/*',
    '// tail',
    '"unterminated',
    "'\\",
    '0x_',
    '\u00e9 \u65e5\u672c\u8a9e',
    '#',
    '@',
    '${',
    '#{',
    '<<',
    '%',
    '"""',
    '~r/',
    '~w(',
    ':"',
    '?',
  ]) {
    checkInvariants(lexer.hl, src);
  }
});

void t.test('elixir: split ranges bound every lookahead', () => {
  const src = 'x = "a #{b} c" # note\ny = ~w(a b)\n%{a: 1}';
  for (let split = 0; split <= new TextEncoder().encode(src).length; split++) {
    checkInvariants(loadLang('elixir', '$hlElixir', split).hl, src);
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
    const [whole, streamed] = wholeAndLineFed('elixir', code);
    assert.deepEqual(streamed, whole, JSON.stringify(code));
  }
});

void t.test('elixir: a lone quote inside a heredoc does not close it', () => {
  // the closer check once and-ed the heredoc flag mask with a boolean, so the
  // first `"` in a heredoc body closed it, and a body cut two quotes into
  // its closer emitted the NUL sentinel past the end of the input
  const html = checkInvariants(lexer.hl, 'x = """\na "b" c\n"""\ny = 1\n', {
    theme: distinct,
  });
  assert.equal(within(html, 'a "b" c'), distinctColor('string'));
  assert.equal(exact(html, 'y'), distinctColor('variable'));
  assert.equal(exact(html, '1'), distinctColor('number'));
  for (const cut of [
    'x = """\na\n""',
    'x = """\na\n"',
    "x = '''\na 'b'\n''",
    '@doc """\na "b"\n""',
  ]) {
    checkInvariants(lexer.hl, cut);
  }
  const [whole, streamed] = wholeAndLineFed(
    'elixir',
    'x = """\na "b"\n"""\ny = 1\n'
  );
  assert.deepEqual(streamed, whole);
});

/** Highlight under the distinct theme after checking the lexer invariants. */
const distinctHl = (src: string) =>
  checkInvariants(lexer.hl, src, { theme: distinct });

void t.test('elixir: module directives, attributes, and every def form', () => {
  const html = distinctHl(
    'defmodule Shop.Cart do\n  @moduledoc """\n  Doc.\n  """\n  use GenServer\n  import Enum, only: [map: 2]\n  alias Shop.{Item, Order}\n  require Logger\n  @behaviour B\n  @max 100\n  @type t :: %__MODULE__{items: [Item.t()]}\n  defstruct items: [], total: 0.0\n  defmacro __using__(_) do quote do end end\n  defguard is_pos(x) when x > 0\n  defp helper(x), do: x\n  defdelegate f(x), to: M\n  defprotocol P do end\n  defimpl P, for: Any do end\n  defexception message: "x"\nend'
  );
  for (const word of [
    'defmodule',
    'defstruct',
    'defmacro',
    'defguard',
    'defp',
    'defdelegate',
    'defprotocol',
    'defimpl',
    'defexception',
  ]) {
    assert.equal(
      wordColor(html, word),
      distinctColorOf('keyword.declaration'),
      word
    );
  }
  for (const word of ['use', 'import', 'alias', 'require']) {
    assert.equal(
      wordColor(html, word),
      distinctColorOf('keyword.import'),
      word
    );
  }
  for (const type of [
    'Shop.Cart',
    'GenServer',
    'Enum',
    'Item',
    'Order',
    'Logger',
    'B',
    'M',
    'P',
    'Any',
  ]) {
    assert.equal(exactColor(html, type), distinctColorOf('type'), type);
  }
  for (const attr of ['@behaviour', '@max', '@type']) {
    assert.equal(exactColor(html, attr), distinctColorOf('attribute'), attr);
  }
  assert.equal(colorOf(html, '@moduledoc'), distinctColorOf('comment.doc'));
  assert.equal(colorOf(html, 'Doc.'), distinctColorOf('comment.doc'));
  for (const sym of [
    'only:',
    'map:',
    'items:',
    'total:',
    'to:',
    'for:',
    'message:',
  ]) {
    assert.equal(
      exactColor(html, sym),
      distinctColorOf('string.special.symbol'),
      sym
    );
  }
  assert.equal(
    exactColor(html, '__MODULE__'),
    distinctColorOf('variable.special')
  );
  assert.equal(
    exactColor(html, '__using__'),
    distinctColorOf('function.definition')
  );
  for (const fn of ['is_pos', 'helper', 'f']) {
    assert.equal(
      exactColor(html, fn),
      distinctColorOf('function.definition'),
      fn
    );
  }
  assert.equal(wordColor(html, 'when'), distinctColorOf('keyword.operator'));
  for (const word of ['do', 'end', 'quote']) {
    assert.equal(
      wordColor(html, word),
      distinctColorOf('keyword.control'),
      word
    );
  }
  assert.equal(exactColor(html, '::'), distinctColorOf('operator'));
  assert.equal(exactColor(html, '%'), distinctColorOf('punctuation'));
});

void t.test(
  'elixir: numeric literals, char literals, escapes, and sigils',
  () => {
    const html = distinctHl(
      'x = 0x1F + 0b101 + 0o17 + 1_000 + 1e3 + 2.5 + ?a; s = "str\\t#{x}" <> ~s(sigil #{x}) <> ~r/re/i <> ~w[a b]a; :atom; :"quoted atom"; true; false; nil'
    );
    for (const n of ['0x1F', '0b101', '0o17', '1_000', '1e3', '2.5']) {
      assert.equal(exactColor(html, n), distinctColorOf('number'), n);
    }
    assert.equal(exactColor(html, '?a'), distinctColorOf('string.special'));
    assert.equal(exactColor(html, '"str'), distinctColorOf('string'));
    assert.equal(exactColor(html, '\\t'), distinctColorOf('string.escape'));
    assert.equal(
      exactColor(html, '#{'),
      distinctColorOf('punctuation.special')
    );
    assert.equal(colorOf(html, '~s(sigil'), distinctColorOf('string'));
    assert.equal(
      exactColor(html, '~w[a b]a'),
      distinctColorOf('string.special')
    );
    assert.equal(exactColor(html, '~r/re/i'), distinctColorOf('string.regex'));
    for (const sym of [':atom', ':"quoted atom"']) {
      assert.equal(
        exactColor(html, sym),
        distinctColorOf('string.special.symbol'),
        sym
      );
    }
    assert.equal(exactColor(html, 'true'), distinctColorOf('boolean'));
    assert.equal(exactColor(html, 'nil'), distinctColorOf('constant.builtin'));
    assert.equal(exactColor(html, '<>'), distinctColorOf('operator'));
  }
);

void t.test(
  'elixir: patterns, guards, control forms, captures, and pipes',
  () => {
    const html = distinctHl(
      'def f(%{k: v} = m, [h | t], opts \\\\ []) when is_map(m) and not is_nil(v) or v in [1] do\n  case v do\n    1 -> :one\n    _ -> :none\n  end\n  cond do\n    true -> :ok\n  end\n  if a, do: b, else: c\n  unless d, do: e\n  with {:ok, x} <- g() do x else _ -> :err end\n  for i <- 1..3, into: %{}, do: i\n  try do raise E, message: "m" rescue e in E -> e catch :exit, _ -> :c after :a end\n  receive do {:msg, m} -> m after 1000 -> :t end\n  fn x, y -> x + y end; &(&1 + &2); &f/1; m.field; m.f(); M.f(); @attr; __ENV__; self(); send(pid, :x); x |> f() |> g(); a ++ b; a -- b; a =~ b; a === b; a !== b; a && b; a || b; !a; ^pin; a <<< b\nend'
    );
    for (const word of [
      'case',
      'cond',
      'if',
      'unless',
      'with',
      'for',
      'try',
      'raise',
      'rescue',
      'catch',
      'after',
      'receive',
      'fn',
      'do',
      'else',
      'end',
    ]) {
      assert.equal(
        wordColor(html, word),
        distinctColorOf('keyword.control'),
        word
      );
    }
    for (const word of ['when', 'and', 'not', 'or', 'in']) {
      assert.equal(
        wordColor(html, word),
        distinctColorOf('keyword.operator'),
        word
      );
    }
    for (const fn of ['is_map', 'is_nil', 'g', 'send']) {
      assert.equal(exactColor(html, fn), distinctColorOf('function'), fn);
    }
    for (const sym of [':one', ':none', ':ok', ':err', ':exit', ':msg']) {
      assert.equal(
        wordColor(html, sym),
        distinctColorOf('string.special.symbol'),
        sym
      );
    }
    for (const op of [
      '->',
      '<-',
      '..',
      '|',
      '\\\\',
      '|>',
      '++',
      '--',
      '=~',
      '===',
      '!==',
      '&&',
      '||',
      '!',
      '^',
      '<<<',
    ]) {
      assert.equal(wordColor(html, op), distinctColorOf('operator'), op);
    }
    for (const v of ['&1', '&2', '__ENV__']) {
      assert.equal(exactColor(html, v), distinctColorOf('variable.special'), v);
    }
    assert.equal(exactColor(html, 'field'), distinctColorOf('property'));
    assert.equal(exactColor(html, '@attr'), distinctColorOf('attribute'));
    assert.equal(exactColor(html, 'E'), distinctColorOf('type'));
  }
);

void t.test('elixir: heredocs, sigils, and blocks stream line-fed', () => {
  assertLineFedParity(
    'elixir',
    'x = """\na #{b}\n"""\n@doc """\nc\n"""\ny = ~S"""\nd\n"""\ndef f do\n  :ok\nend\n'
  );
});

void t.test('elixir: uppercase sigils let a backslash hide a delimiter', () => {
  const code = 'x = ~S"a\\"b" <> y\nz = ~R/a\\/b/i';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['x', 'variable'],
    ['=', 'operator'],
    ['~S"a', 'string'],
    ['\\"', 'string.escape'],
    ['b"', 'string'],
    ['<>', 'operator'],
    ['y', 'variable'],
    ['z', 'variable'],
    ['=', 'operator'],
    ['~R/a', 'string.regex'],
    ['\\/', 'string.escape'],
    ['b/i', 'string.regex'],
  ]);
});

void t.test('elixir: a regex sigil across a line break resumes', () => {
  // the one-line flag was read from the regex bit, so the scan stopped at
  // the line break without advancing and never returned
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

void t.test('elixir: character codes and quoted atoms', () => {
  const code = 'c = ?é + ?\\n + ?\\\\ + ?ab\ne = :\'quoted atom\' + :"a#{b}c"';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['c', 'variable'],
    ['=', 'operator'],
    ['?é', 'string.special'],
    ['+', 'operator'],
    ['?\\n', 'string.special'],
    ['+', 'operator'],
    ['?\\\\', 'string.special'],
    ['+ ?', 'operator'],
    ['ab', 'variable'],
    ['e', 'variable'],
    ['=', 'operator'],
    [":'quoted atom'", 'string.special.symbol'],
    ['+', 'operator'],
    [':"a', 'string.special.symbol'],
    ['#{', 'punctuation.special'],
    ['b', 'variable'],
    ['}', 'punctuation.special'],
    ['c"', 'string.special.symbol'],
  ]);
});

void t.test('elixir: quoted strings span lines and resume per line', () => {
  // a plain quote opened a one-line body, so the closing quote of a
  // multi-line string opened a new one; `\` before a line break continues
  const code = 'raise "first #{a <> "x\ny"}\nsecond"\nx = \'a \\\nb\'\ny = 1\n';
  assertLineFedParity('elixir', code);
  assert.deepEqual(tokenKinds('elixir', code), [
    ['raise', 'keyword.control'],
    ['"first', 'string'],
    ['#{', 'punctuation.special'],
    ['a', 'variable'],
    ['<>', 'operator'],
    ['"x', 'string'],
    ['y"', 'string'],
    ['}', 'punctuation.special'],
    ['second"', 'string'],
    ['x', 'variable'],
    ['=', 'operator'],
    ["'a", 'string'],
    ['\\', 'string.escape'],
    ["b'", 'string'],
    ['y', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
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
  const html = distinctHl(code);
  for (const word of ['defguardp', 'defmacrop']) {
    assert.equal(exact(html, word), distinctColor('keyword.declaration'));
  }
  for (const word of ['valid?', 'local']) {
    assert.equal(exact(html, word), distinctColor('function.definition'));
  }
  for (const word of ['receive', 'reraise', 'super', 'unquote_splicing']) {
    assert.equal(wordColor(html, word), distinctColor('keyword.control'));
  }
  assert.equal(exact(html, 'require'), distinctColor('keyword.import'));
  for (const word of ['then', 'defguarded']) {
    assert.equal(exact(html, word), distinctColor('function'));
  }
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
    const html = distinctHl(code);
    assert.equal(
      exact(html, '__before_compile__'),
      distinctColor('function.definition')
    );
    assert.equal(exact(html, '__helper__'), distinctColor('function'));
    for (const word of [
      '__MODULE__',
      '__DIR__',
      '__ENV__',
      '__CALLER__',
      '__STACKTRACE__',
    ]) {
      assert.equal(exact(html, word), distinctColor('variable.special'), word);
    }
    assertLineFedParity('elixir', code);
  }
);

void t.test(
  'elixir: bitstrings keep adjacent operators and characters separate',
  () => {
    const code = 'x=<<?#, ?A..?Z, tail::binary>>\nfor <<c <- x>>, do: <<c>>';
    assertLineFedParity('elixir', code);
    assert.deepEqual(tokenKinds('elixir', 'x=<<?#,tail::binary>>'), [
      ['x', 'variable'],
      ['=', 'operator'],
      ['<<', 'punctuation.bracket'],
      ['?#', 'string.special'],
      [',', 'punctuation.delimiter'],
      ['tail', 'variable'],
      ['::', 'operator'],
      ['binary', 'variable'],
      ['>>', 'punctuation.bracket'],
    ]);
    assert.deepEqual(tokenKinds('elixir', '?A..?Z'), [
      ['?A', 'string.special'],
      ['..', 'operator'],
      ['?Z', 'string.special'],
    ]);
    assert.deepEqual(tokenKinds('elixir', 'x=:ok'), [
      ['x', 'variable'],
      ['=', 'operator'],
      [':ok', 'string.special.symbol'],
    ]);
    for (const op of [
      '<<<',
      '>>>',
      '<<~',
      '~>>',
      '<~>',
      '<|>',
      '<>',
      '<-',
      '=>',
    ]) {
      assert.deepEqual(tokenKinds('elixir', op), [[op, 'operator']]);
    }
  }
);

void t.test('elixir: a space or tab can be a character literal', () => {
  for (const char of ['? ', '?\t']) {
    assert.deepEqual(tokenKinds('elixir', char), [['?', 'string.special']]);
  }
  assert.deepEqual(tokenKinds('elixir', '?\nnext'), [
    ['?', 'operator'],
    ['next', 'variable'],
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
      assert.equal(tokenKinds('elixir', invalid)[0][1], 'operator', invalid);
    }
  }
);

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
  const code = '"a\\u0301b\\xFFc" <> ~s(\\u{1F600}) <> :"\\x{ff}"';
  assertLineFedParity('elixir', code);
  const html = distinctHl(code);
  for (const escape of ['\\u0301', '\\xFF', '\\u{1F600}', '\\x{ff}']) {
    assert.equal(exact(html, escape), distinctColor('string.escape'), escape);
  }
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

void t.test('elixir: raw sigils only escape closing delimiters', () => {
  const code = '~S{a\\{\\n#{b\\}c}';
  assert.deepEqual(tokenKinds('elixir', code), [
    ['~S{a\\{\\n#{b', 'string'],
    ['\\}', 'string.escape'],
    ['c}', 'string'],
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
  'elixir: only literal values of documentation attributes are docs',
  () => {
    const code = [
      '@typedoc "type"',
      '@moduledoc true',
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
      ['@doc ~r/doc/', 'comment.doc'],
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

void t.test(
  'elixir: symbolic atoms consume one operator or syntax node',
  () => {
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
  }
);

void t.test(
  'elixir: symbolic keyword keys take precedence over brackets and operators',
  () => {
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
      assert.deepEqual(tokenKinds('elixir', key + ' 2'), [
        [key, 'string.special.symbol'],
        ['2', 'number'],
      ]);
    }
    assert.deepEqual(tokenKinds('elixir', 'x==:ok'), [
      ['x', 'variable'],
      ['==', 'operator'],
      [':ok', 'string.special.symbol'],
    ]);
  }
);

void t.test(
  'elixir: quoted keyword keys can contain escapes and interpolation',
  () => {
    const code =
      '["key \\"one\\"": 1, \'key #{two}\': "value"]\n<<"tag"::binary>>';
    assertLineFedParity('elixir', code);
    assertLineFedParity('elixir', '"line\\\nnext": 1');
    assert.deepEqual(tokenKinds('elixir', '"key\\\\": 1'), [
      ['"key', 'string.special.symbol'],
      ['\\\\', 'string.escape'],
      ['":', 'string.special.symbol'],
      ['1', 'number'],
    ]);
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
    const code = 'Demo.Box.new()\nmap.key\nf.(1)\ndefmodule name do';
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
    ]);
  }
);

void t.test(
  'elixir: only the first member of a module is an implicit call',
  () => {
    const code =
      'DateTime.utc_now.day\n:erlang.abs(-1)\n:ok..:error\nmap.field\nIO.ANSI.\n# comment\nblack';
    assertLineFedParity('elixir', code);
    const html = distinctHl(code);
    for (const name of ['DateTime', ':erlang', 'IO.ANSI']) {
      assert.equal(exactColor(html, name), distinctColorOf('type'), name);
    }
    for (const name of ['utc_now', 'abs', 'black']) {
      assert.equal(
        exactColor(html, name),
        distinctColorOf('function.method'),
        name
      );
    }
    for (const name of ['day', 'field']) {
      assert.equal(exactColor(html, name), distinctColorOf('property'), name);
    }
    assert.equal(
      exactColor(html, ':ok'),
      distinctColorOf('string.special.symbol')
    );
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
      for (const name of ['run', 'mod.run']) {
        const code = name + ' ' + arg;
        assert.equal(
          exactColor(distinctHl(code), 'run'),
          distinctColorOf(name === 'run' ? 'function' : 'function.method'),
          code
        );
      }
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
      '\n(1)',
    ]) {
      const code = 'x' + suffix;
      assert.equal(
        exactColor(distinctHl(code), 'x'),
        distinctColorOf('variable'),
        code
      );
    }
    assertLineFedParity('elixir', 'run\n[1]\nmod.run fn x -> x end\n');
  }
);

void t.test('elixir: do belongs to the call before its arguments', () => {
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
  const html = distinctHl(code);
  for (const name of ['transaction', 'lock', 'work']) {
    assert.equal(exactColor(html, name), distinctColorOf('function'), name);
  }
  for (const name of ['run', 'save']) {
    assert.equal(
      exactColor(html, name),
      distinctColorOf('function.method'),
      name
    );
  }
  assert.equal(exactColor(html, 'field'), distinctColorOf('property'));
  assert.equal(exactColor(html, 'file'), distinctColorOf('property'));
  for (const name of ['flag', 'right', 'limit', 'items', 'value', 'result']) {
    assert.equal(wordColor(html, name), distinctColorOf('variable'), name);
  }
});

void t.test('elixir: infix definitions keep both operands as variables', () => {
  for (const op of ['+', '|>', 'and', 'or', 'in', '<<<', '..', '\\\\']) {
    const code = 'defmacro left ' + op + ' right, do: nil';
    const html = distinctHl(code);
    for (const name of ['left', 'right']) {
      assert.equal(exactColor(html, name), distinctColorOf('variable'), code);
    }
  }
  for (const suffix of [' when true', ' -1', ' item', ' do', '()']) {
    assert.equal(
      exactColor(distinctHl('def foo' + suffix), 'foo'),
      distinctColorOf('function.definition'),
      suffix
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
  const html = distinctHl(code);
  assert.equal(exactColor(html, 'trim'), distinctColorOf('function'));
  for (const name of ['run', 'go']) {
    assert.equal(
      exactColor(html, name),
      distinctColorOf('function.method'),
      name
    );
  }
  assert.equal(exactColor(html, 'adapter'), distinctColorOf('property'));
  assert.equal(wordColor(html, 'case'), distinctColorOf('keyword.control'));
  for (const name of [
    'mod',
    'settings',
    'f',
    'list',
    'item',
    'other',
    'right',
  ]) {
    assert.equal(wordColor(html, name), distinctColorOf('variable'), name);
  }
});

void t.test('elixir: pipe targets respect operator precedence', () => {
  for (const suffix of ['<> str', 'in list', 'not in list', '++ list', '..5']) {
    const html = distinctHl(
      'x |> value ' + suffix + '\nx |> map.key ' + suffix
    );
    assert.equal(
      exactColor(html, 'value'),
      distinctColorOf('variable'),
      suffix
    );
    assert.equal(exactColor(html, 'key'), distinctColorOf('property'), suffix);
  }
  for (const suffix of ['< 1', '<= 1', '== 1', 'input', 'next', 'not ready']) {
    const html = distinctHl('x |> call ' + suffix);
    assert.equal(exactColor(html, 'call'), distinctColorOf('function'), suffix);
  }
});

void t.test('elixir: unused variables share the comment color', () => {
  const code = [
    'def _helper(_, _arg), do: __OTHER__',
    '_helper(__MODULE__)',
    'data._key',
    '[_key: 1]',
    'x |> _trim',
  ].join('\n');
  const html = distinctHl(code);
  for (const name of ['_', '_arg', '__OTHER__']) {
    assert.equal(exactColor(html, name), distinctColorOf('comment'), name);
  }
  assert.equal(
    exactColor(html, '_helper'),
    distinctColorOf('function.definition')
  );
  assert.equal(
    exactColor(html, '__MODULE__'),
    distinctColorOf('variable.special')
  );
  assert.equal(exactColor(html, '_key'), distinctColorOf('property'));
  assert.equal(
    exactColor(html, '_key:'),
    distinctColorOf('string.special.symbol')
  );
  assert.equal(exactColor(html, '_trim'), distinctColorOf('function'));
  assert.equal(tokenKinds('elixir', '_helper()')[0]?.[1], 'function');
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
  assert.deepEqual(tokenKinds('elixir', 'alias Demo\nfor x <- xs, do: x'), [
    ['alias', 'keyword.import'],
    ['Demo', 'type'],
    ['for', 'keyword.control'],
    ['x', 'variable'],
    ['<-', 'operator'],
    ['xs', 'variable'],
    [',', 'punctuation.delimiter'],
    ['do:', 'string.special.symbol'],
    ['x', 'variable'],
  ]);
});

void t.test(
  'elixir: Nx definitions use the same colors as def and defp',
  () => {
    const html = distinctHl(
      'defn add(x, y), do: x + y\ndefnp square(x), do: x * x'
    );
    for (const name of ['defn', 'defnp']) {
      assert.equal(
        exactColor(html, name),
        distinctColorOf('keyword.declaration'),
        name
      );
    }
    for (const name of ['add', 'square']) {
      assert.equal(
        exactColor(html, name),
        distinctColorOf('function.definition'),
        name
      );
    }
  }
);

void t.test(
  'elixir: quotes inside an interpolated key belong to the expression',
  () => {
    const code = '["key #{inspect "value"}": 1]';
    assertLineFedParity('elixir', code);
    const html = distinctHl(code);
    assert.equal(
      exactColor(html, '"key'),
      distinctColorOf('string.special.symbol')
    );
    assert.equal(exactColor(html, '"value"'), distinctColorOf('string'));
    assert.equal(
      exactColor(html, '":'),
      distinctColorOf('string.special.symbol')
    );
  }
);

void t.test('elixir: parentheses can surround the arguments to def', () => {
  const code = 'def(line, do: __ENV__.line)\ndefp(\n  f(x), do: x\n)';
  assertLineFedParity('elixir', code);
  const html = distinctHl(code);
  for (const name of ['line', 'f']) {
    assert.equal(
      exactColor(html, name),
      distinctColorOf('function.definition'),
      name
    );
  }
  assert.equal(exactColor(html, 'x'), distinctColorOf('variable'));
});

void t.test(
  'elixir: defining a definition macro does not redefine its arguments',
  () => {
    const html = distinctHl('defmacro def(call, expr)');
    assert.equal(exactColor(html, 'call'), distinctColor('variable'));
    assert.equal(exactColor(html, 'expr'), distinctColor('variable'));
  }
);

void t.test('elixir: a built-in can have a macro definition', () => {
  assert.deepEqual(tokenKinds('elixir', 'defmacro __ENV__, do: __ENV__'), [
    ['defmacro', 'keyword.declaration'],
    ['__ENV__', 'function.definition'],
    [',', 'punctuation.delimiter'],
    ['do:', 'string.special.symbol'],
    ['__ENV__', 'variable.special'],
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
    const html = distinctHl(code);
    for (const name of ['run', 'spaced', 'apply!']) {
      assert.equal(exactColor(html, name), distinctColorOf('function'), name);
    }
    assert.equal(exactColor(html, 'call'), distinctColorOf('function.method'));
    for (const name of ['mod', 'x', 'v', 'y']) {
      assert.equal(wordColor(html, name), distinctColorOf('variable'), name);
    }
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
