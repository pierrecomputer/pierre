import assert from 'node:assert';
import t from 'node:test';

import type { ThemedToken } from '../lib/core';
import { codeToTokens, init, StreamTokenizer } from '../lib/core';
import { transformWat, wat2wasm } from '../scripts/build';
import pierreDark from '../themes/pierre-dark.json' with { type: 'json' };
import {
  assertLineFedParity,
  checkInvariants,
  colorOf,
  distinctColor,
  distinctTheme,
  exactColor,
  loadLang,
  makeRand,
  spansOf,
  type TestLang,
  themeColor,
  tokenKinds,
  wordColor as wordColorOf,
} from './_util';

let python: TestLang;

t.before(() => {
  python = loadLang('python', '$hlPython');
});

/**
 * Compile the whole module once for the streaming checks: StreamTokenizer and
 * codeToTokens run on the shared highlighter rather than the single-lexer
 * harness. Lazy, so the lexer-only tests still run while another language
 * file is mid-edit.
 */
let fullModuleReady = false;
function initFullModule(): void {
  if (fullModuleReady) return;
  const url = new URL('../src/highlights.wat', import.meta.url);
  const { code } = transformWat(url);
  init(new WebAssembly.Module(wat2wasm(url.pathname, code)));
  fullModuleReady = true;
}

/**
 * Tokens for `code` fed to StreamTokenizer one line per push - the shape the
 * live tokenizer uses - which must equal the whole-buffer tokens.
 */
function assertLineStreamParity(code: string, label: string): ThemedToken[][] {
  initFullModule();
  const stream = new StreamTokenizer({ lang: 'python', theme: pierreDark });
  const streamed: ThemedToken[][] = [];
  for (const line of code.split(/(?<=\n)/))
    streamed.push(...stream.pushCode(line));
  streamed.push(...stream.end());
  const whole = codeToTokens(code, {
    lang: 'python',
    theme: pierreDark,
  }).tokens;
  assert.deepEqual(streamed, whole, label);
  return streamed;
}

/** The color of the first span whose trimmed text is exactly `text`. */
const wordColor = (html: string, text: string) =>
  spansOf(html).find((s) => s.text.trim() === text)?.color;

const COMMENT = themeColor('comment');
const ATTRIBUTE = themeColor('attribute');
const STRING = themeColor('string');
const ESCAPE = themeColor('string.escape');
const NUMBER = themeColor('number');
const CONTROL = themeColor('keyword.control');
const DECLARATION = themeColor('keyword.declaration');
const IMPORT = themeColor('keyword.import');
const TYPE = themeColor('type');
const TYPE_BUILTIN = themeColor('type.builtin');
const VARIABLE = themeColor('variable');
const FUNCTION = themeColor('function');
const OPERATOR = themeColor('operator');
const BRACKET = themeColor('punctuation.bracket');

void t.test('python: comments and decorators', () => {
  const src =
    '@cache.memoize\n@pkg.decorator(arg)\ndef work():\n    # implementation note\n    pass';
  const html = checkInvariants(python.hl, src);
  assert.equal(colorOf(html, '@cache.memoize'), ATTRIBUTE);
  assert.equal(colorOf(html, '@pkg.decorator'), ATTRIBUTE);
  assert.equal(colorOf(html, '# implementation note'), COMMENT);
});

void t.test('python: prefixed, triple, raw, byte, and f-strings', () => {
  const src =
    "a = \"line\\n\"\nb = r'raw\\n'\nc = br\"bytes\\x41\"\nd = f\"hello {name!r}\"\ne = '''multi\nline'''";
  const html = checkInvariants(python.hl, src);
  assert.equal(colorOf(html, String.raw`\n`), ESCAPE);
  assert.equal(colorOf(html, String.raw`r'raw\n'`), STRING);
  assert.equal(colorOf(html, String.raw`br"bytes\x41"`), STRING);
  assert.equal(colorOf(html, 'f"hello '), STRING);
  assert.equal(colorOf(html, '{'), themeColor('punctuation.special'));
  assert.equal(colorOf(html, "'''multi\nline'''"), STRING);
});

void t.test(
  'python: integers, floats, exponents, bases, and imaginaries',
  () => {
    const src = 'values = (42, 0xff, 0b1010, 1_000, 3.14, .5, 1e-9, 2j)';
    const html = checkInvariants(python.hl, src);
    for (const n of [
      '42',
      '0xff',
      '0b1010',
      '1_000',
      '3.14',
      '.5',
      '1e-9',
      '2j',
    ]) {
      assert.equal(colorOf(html, n), NUMBER, n);
    }
  }
);

void t.test('python: keywords, imports, literals, and builtins', () => {
  const src =
    'from pathlib import Path\nif value is not None and True:\n    return print(len(list(value)))';
  const html = checkInvariants(python.hl, src);
  assert.equal(colorOf(html, 'from'), IMPORT);
  assert.equal(colorOf(html, 'import'), IMPORT);
  assert.equal(colorOf(html, 'if'), CONTROL);
  assert.equal(colorOf(html, 'return'), CONTROL);
  assert.equal(colorOf(html, 'None'), themeColor('constant.builtin'));
  assert.equal(colorOf(html, 'True'), themeColor('boolean'));
  assert.equal(colorOf(html, 'print'), FUNCTION);
  assert.equal(colorOf(html, 'len'), FUNCTION);
  assert.equal(colorOf(html, 'list'), TYPE_BUILTIN);
});

void t.test(
  'python: definitions, classes, calls, members, and type-ish names',
  () => {
    const src =
      'class Widget(Base):\n    LIMIT = 3\n    async def fetch(self, item: str) -> Response:\n        return client.retrieve(item).value';
    const html = checkInvariants(python.hl, src);
    assert.equal(colorOf(html, 'class'), DECLARATION);
    assert.equal(colorOf(html, 'Widget'), themeColor('type.class'));
    assert.equal(colorOf(html, 'Base'), TYPE);
    assert.equal(colorOf(html, 'fetch'), themeColor('function.definition'));
    assert.equal(colorOf(html, 'str'), TYPE_BUILTIN);
    assert.equal(colorOf(html, 'Response'), TYPE);
    assert.equal(colorOf(html, 'client'), VARIABLE);
    assert.equal(colorOf(html, 'retrieve'), themeColor('function.method'));
    assert.equal(colorOf(html, 'value'), themeColor('property'));
    assert.equal(colorOf(html, 'LIMIT'), themeColor('constant'));
  }
);

void t.test('python: operators and punctuation', () => {
  const src = 'if (n := value // 2) >= 1 and n ** 2 != 3:\n    result: int = n';
  const html = checkInvariants(python.hl, src);
  for (const op of [':=', '//', '>=', '**', '!=']) {
    assert.equal(colorOf(html, op), OPERATOR, op);
  }
  assert.equal(colorOf(html, 'and'), themeColor('keyword.operator'));
  assert.equal(colorOf(html, '('), BRACKET);
});

void t.test('python: malformed and UTF-8 input remains lossless', () => {
  for (const src of [
    "'unterminated λ",
    '"trailing escape \\',
    "r'raw trailing \\",
    "f'{未关闭'",
    "'''triple 雪",
    '0x + 1e+',
    '@',
    'café = naïve(🚀)',
  ])
    checkInvariants(python.hl, src);
});

void t.test('python: lookahead is bounded by split ranges', () => {
  for (const [prefix, tail] of [
    ['r', "'raw\\n'"],
    ['fr', '"value {x}"'],
    ["'", "''doc\ntext'''"],
    ['#', ' comment\nx = 1'],
    ['-', '> Result'],
    [':', '= value'],
  ]) {
    const ranged = loadLang('python', '$hlPython', prefix.length);
    checkInvariants(ranged.hl, prefix + tail);
  }
});

void t.test('python: deterministic fuzz preserves lexer invariants', () => {
  const alphabet = 'abcXYZ09_ rfb\'\\"{}()[]@#.:,+-*/|&=<>\nλ雪';
  const rand = makeRand(0xc0ffee42);
  for (let sample = 0; sample < 180; sample++) {
    let src = '';
    const n = rand() & 31;
    for (let i = 0; i < n; i++) {
      src += alphabet[rand() % alphabet.length];
    }
    checkInvariants(python.hl, src);
  }
});

void t.test('python: def parameters match Zed variable.parameter', () => {
  const PARAM = themeColor('variable.parameter');
  const VSPEC = themeColor('variable.special');
  // exact-word colors; substring search would match inside longer names
  const word = (html: string, text: string) =>
    spansOf(html).find((s) => s.text.trim() === text)?.color;
  const html = checkInvariants(
    python.hl,
    'def greet(name, greeting="hi", *args, **kwargs):\n    return name\n' +
      'class C:\n' +
      '    def m(self, count: int, data: dict[str, int] = {}) -> None:\n' +
      '        pass\n' +
      'def gen[T](item: T) -> T:\n    return item\n' +
      'f = lambda alpha, beta: alpha\nprint(xs, ys); foo(k=1)'
  );
  for (const name of [
    'name',
    'greeting',
    'args',
    'kwargs',
    'count',
    'data',
    'item',
  ]) {
    assert.equal(word(html, name), PARAM, name);
  }
  // self stays special, and lambdas plus call arguments stay plain, like Zed
  assert.equal(word(html, 'self'), VSPEC);
  for (const name of ['alpha', 'beta', 'xs', 'ys', 'k']) {
    assert.equal(word(html, name), VARIABLE, name);
  }
});

void t.test('python: multi-line docstrings survive line-fed streaming', () => {
  // the resume check once and-ed the 4-valued triple flag with a boolean, so
  // a triple-quoted string open at a chunk end lapsed into code on line 3
  const doc =
    'def f():\n    """Doc line 1\n    line 2\n    line 3\n    """\n    return 1\n';
  const streamed = assertLineStreamParity(doc, 'three-line docstring');
  assert.equal(
    streamed[3].find((tk) => tk.content.trim() === 'line 3')?.color,
    STRING
  );
  assert.equal(
    streamed[5].find((tk) => tk.content.trim() === 'return')?.color,
    CONTROL
  );
  assertLineStreamParity(
    'x = """a\nb\nc\nd\n"""\ny = f"""{\nx\n}"""\nz = 1\n',
    'four-line and f-string bodies'
  );
});

void t.test(
  'python: a backslash before CRLF continues a string like LF',
  () => {
    const html = checkInvariants(
      python.hl,
      's = "abc\\\r\ndef"\nt = r"x\\\r\ny"\n'
    );
    assert.equal(colorOf(html, '\\\r\n'), ESCAPE);
    assert.equal(colorOf(html, 'def"'), STRING);
    assert.equal(colorOf(html, 'y"'), STRING);
    for (const nl of ['\n', '\r\n']) {
      assertLineStreamParity(
        `s = "abc\\${nl}def"${nl}t = r"x\\${nl}y"${nl}z = 1${nl}`,
        JSON.stringify(nl)
      );
    }
  }
);

void t.test(
  'python: colons arm annotations only in annotation position',
  () => {
    const html = checkInvariants(
      python.hl,
      "d = {'a': dval}\nv = a[i:jbound]\nf = lambda larg: lbody + 1\n" +
        'w = [[1], {2: [3]}]\nn: ntype = 1\n' +
        'x: mytype = 1\nself.y: attrtype = 2\nif cond:\n    after = 1\n' +
        'm = {\n    key: mval,\n}\n' +
        'def g(pa: ptype, cb=lambda la: lb, pb: qtype = 1) -> rtype:\n' +
        '    pass\nif a and \\\n   contd:\n    contcall()\n'
    );
    // dict values, slice bounds, lambda bodies, and statement bodies stay plain
    for (const name of [
      'dval',
      'jbound',
      'lbody',
      'after',
      'key',
      'mval',
      'lb',
    ])
      assert.equal(wordColor(html, name), VARIABLE, name);
    // variable, attribute, parameter, and return annotations read as types
    for (const name of [
      'ntype',
      'mytype',
      'attrtype',
      'ptype',
      'qtype',
      'rtype',
    ])
      assert.equal(wordColor(html, name), TYPE, name);
    assert.equal(wordColor(html, 'contcall'), FUNCTION);
    assertLineStreamParity(
      'if a and \\\n   contd:\n    contcall()\nx = f(lambda x,\n  y: x)\n' +
        'def g() -> \\\n    Foo:\n    pass\n',
      'continuation lines'
    );
  }
);

void t.test('python: match and case are soft keywords', () => {
  // one snippet per shape: equal colors merge across lines in one document
  const word = (src: string, text: string) =>
    wordColor(checkInvariants(python.hl, src), text);
  assert.equal(
    word('m = re.match(p, s)', 'match'),
    themeColor('function.method')
  );
  assert.equal(word('match = 3', 'match'), VARIABLE);
  assert.equal(word('print(match)', 'match'), VARIABLE);
  assert.equal(word('obj.match', 'match'), themeColor('property'));
  // bodies are plain statements: a keyword body such as `pass` would merge
  // with the next `case` span
  const html = checkInvariants(
    python.hl,
    'match point:\n    case Point(x=0):\n        n = 1\n' +
      '    case [first, *rest]:\n        n = 2\n    case _:\n        n = 3'
  );
  assert.equal(wordColor(html, 'match'), CONTROL);
  assert.deepEqual(
    spansOf(html)
      .filter((s) => s.text.trim() === 'case')
      .map((s) => s.color),
    [CONTROL, CONTROL, CONTROL]
  );
  // a member name is never a builtin or keyword
  assert.equal(word('obj.print', 'print'), themeColor('property'));
  assert.equal(word('obj.type', 'type'), themeColor('property'));
  assert.equal(word('obj.if()', 'if'), themeColor('function.method'));
});

void t.test('python: f-string replacement fields track brace depth', () => {
  const SPECIAL = themeColor('punctuation.special');
  const html = checkInvariants(python.hl, 'f"{x!r:>{w}} {{lit}} {y}"');
  assert.deepEqual(
    spansOf(html).map((s) => [s.text, s.color]),
    [
      ['f"', STRING],
      ['{', SPECIAL],
      ['x!r:>', STRING],
      ['{', SPECIAL],
      ['w', STRING],
      ['}}', SPECIAL],
      [' {{lit}} ', STRING],
      ['{', SPECIAL],
      ['y', STRING],
      ['}', SPECIAL],
      ['"', STRING],
    ]
  );
  const streamed = assertLineStreamParity(
    's = f"""{a:{\nw}} {{x}}\n"""\ny = 1\n',
    'field open across lines'
  );
  assert.equal(
    streamed[3].find((tk) => tk.content.trim() === 'y')?.color,
    VARIABLE
  );
});

/** Highlight under the distinct theme after checking the lexer invariants. */
const distinctHl = (src: string) =>
  checkInvariants(python.hl, src, { theme: distinctTheme });

void t.test('python: import forms', () => {
  const html = distinctHl('import os\nfrom pathlib import Path\nimport numpy');
  for (const word of ['import', 'from']) {
    assert.equal(
      wordColorOf(html, word),
      distinctColor('keyword.import'),
      word
    );
  }
  assert.equal(exactColor(html, 'os'), distinctColor('variable'));
  assert.equal(exactColor(html, 'pathlib'), distinctColor('variable'));
  assert.equal(exactColor(html, 'Path'), distinctColor('type'));
});

void t.test('python: every literal form token by token', () => {
  const html = distinctHl(
    "x = 0x1F + 0b101 + 0o17 + 1_000 + 1e3 + 2.5j; s = 'a\\n' + \"b\\t\" + r'raw\\n' + b'bytes' + rb'x' + u'u' + '''tri\nple''' + \"\"\"doc\"\"\""
  );
  for (const n of ['0x1F', '0b101', '0o17', '1_000', '1e3', '2.5j']) {
    assert.equal(exactColor(html, n), distinctColor('number'), n);
  }
  for (const s of [
    "'a",
    '"b',
    "r'raw\\n'",
    "b'bytes'",
    "rb'x'",
    "u'u'",
    "'''tri\nple'''",
    '"""doc"""',
  ]) {
    assert.equal(exactColor(html, s), distinctColor('string'), s);
  }
  assert.equal(exactColor(html, '\\n'), distinctColor('string.escape'));
  assert.equal(exactColor(html, '\\t'), distinctColor('string.escape'));
});

void t.test(
  'python: classes, dunder methods, decorators, and async forms',
  () => {
    const html = distinctHl(
      'class A(B, metaclass=M):\n    def __init__(self, x: int = 1, *args, **kwargs) -> None:\n        super().__init__()\n        self.x = x\n    @property\n    def value(self): return self._v\nasync def f(): await g()'
    );
    assert.equal(
      exactColor(html, 'class'),
      distinctColor('keyword.declaration')
    );
    assert.equal(exactColor(html, 'A'), distinctColor('type.class'));
    for (const type of ['B', 'M']) {
      assert.equal(exactColor(html, type), distinctColor('type'), type);
    }
    for (const fn of ['__init__', 'value', 'f']) {
      assert.equal(
        exactColor(html, fn),
        distinctColor('function.definition'),
        fn
      );
    }
    assert.equal(exactColor(html, 'self'), distinctColor('variable.special'));
    for (const p of ['x', 'args', 'kwargs']) {
      assert.equal(exactColor(html, p), distinctColor('variable.parameter'), p);
    }
    assert.equal(exactColor(html, 'int'), distinctColor('type.builtin'));
    assert.equal(exactColor(html, 'None'), distinctColor('constant.builtin'));
    assert.equal(exactColor(html, 'super'), distinctColor('function'));
    assert.equal(exactColor(html, '_v'), distinctColor('property'));
    assert.equal(exactColor(html, '@property'), distinctColor('attribute'));
    for (const word of ['async', 'await', 'return']) {
      assert.equal(
        wordColorOf(html, word),
        distinctColor('keyword.control'),
        word
      );
    }
    for (const op of ['*', '**', '->']) {
      assert.equal(exactColor(html, op), distinctColor('operator'), op);
    }
  }
);

void t.test('python: every statement keyword in its bucket', () => {
  const html = distinctHl(
    "if a and not b or c is None: pass\nelif x in y: pass\nelse: pass\nwhile True: break\nfor i in range(3): continue\ntry: raise E from None\nexcept E: pass\nfinally: pass\nwith open(p): pass\nlambda a, b=1: a\ndel x; global g; nonlocal n; assert x, 'm'; return; yield 1\nmatch v:\n    case [a, *rest] | {'k': v} if a: pass\n    case _: pass"
  );
  for (const word of [
    'if',
    'pass',
    'elif',
    'else',
    'while',
    'break',
    'for',
    'continue',
    'try',
    'raise',
    'except',
    'finally',
    'with',
    'lambda',
    'del',
    'global',
    'nonlocal',
    'assert',
    'return',
    'yield',
    'match',
    'case',
  ]) {
    assert.equal(
      wordColorOf(html, word),
      distinctColor('keyword.control'),
      word
    );
  }
  for (const word of ['and', 'not', 'or', 'is', 'in']) {
    assert.equal(
      wordColorOf(html, word),
      distinctColor('keyword.operator'),
      word
    );
  }
  assert.equal(wordColorOf(html, 'from'), distinctColor('keyword.import'));
  assert.equal(exactColor(html, 'True'), distinctColor('boolean'));
  assert.equal(exactColor(html, 'E'), distinctColor('type'));
  assert.equal(exactColor(html, 'range'), distinctColor('type.builtin'));
  assert.equal(exactColor(html, 'open'), distinctColor('function'));
  assert.equal(exactColor(html, '|'), distinctColor('operator'));
});

void t.test('python: builtin functions and builtin types', () => {
  const html = distinctHl(
    "print(len(x)); isinstance(a, int); str(1); list(); dict(); set(); tuple(); type(x); sorted(x); getattr(o, 'a'); object; Exception; ValueError"
  );
  for (const fn of ['print', 'len', 'isinstance', 'sorted', 'getattr']) {
    assert.equal(exactColor(html, fn), distinctColor('function'), fn);
  }
  for (const type of [
    'int',
    'str',
    'list',
    'dict',
    'set',
    'tuple',
    'type',
    'object',
  ]) {
    assert.equal(exactColor(html, type), distinctColor('type.builtin'), type);
  }
  for (const type of ['Exception', 'ValueError']) {
    assert.equal(exactColor(html, type), distinctColor('type'), type);
  }
});

void t.test('python: operators, members, and special names', () => {
  const html = distinctHl(
    'a = b if c else d; x @= y; x //= 2; x **= 2; (x := 1); a <= b != c == d; a & b | c ^ d << 1 >> 2; ~a; a % b; obj.attr.sub; obj.method(); Class.static_method(); Ellipsis; NotImplemented; __name__; cls'
  );
  for (const op of [
    '@=',
    '//=',
    '**=',
    ':=',
    '<=',
    '!=',
    '==',
    '&',
    '|',
    '^',
    '<<',
    '>>',
    '~',
    '%',
  ]) {
    assert.equal(wordColorOf(html, op), distinctColor('operator'), op);
  }
  for (const p of ['attr', 'sub']) {
    assert.equal(exactColor(html, p), distinctColor('property'), p);
  }
  for (const m of ['method', 'static_method']) {
    assert.equal(exactColor(html, m), distinctColor('function.method'), m);
  }
  assert.equal(exactColor(html, 'Class'), distinctColor('type'));
  for (const c of ['Ellipsis', 'NotImplemented']) {
    assert.equal(exactColor(html, c), distinctColor('constant.builtin'), c);
  }
  assert.equal(exactColor(html, '__name__'), distinctColor('variable'));
  assert.equal(exactColor(html, 'cls'), distinctColor('variable.special'));
});

void t.test('python: comment and docstring forms', () => {
  assert.deepEqual(
    tokenKinds(
      'python',
      '# comment\n\'\'\'docstring\nmulti\'\'\'\n"""another"""\ndef f():\n    """Doc."""\n    pass  # tail'
    ),
    [
      ['# comment', 'comment'],
      ["'''docstring", 'string'],
      ["multi'''", 'string'],
      ['"""another"""', 'string'],
      ['def', 'keyword.declaration'],
      ['f', 'function.definition'],
      ['()', 'punctuation.bracket'],
      [':', 'punctuation.delimiter'],
      ['"""Doc."""', 'string'],
      ['pass', 'keyword.control'],
      ['# tail', 'comment'],
    ]
  );
});

void t.test(
  'python: triple-quoted strings and bracketed continuations stream line-fed',
  () => {
    assertLineFedParity(
      'python',
      'x = \'\'\'a\nb\'\'\'\ny = f(\n    1,\n    2,\n)\nz = """c\n"""\n'
    );
  }
);

void t.test('python: 3.14 t-strings have template fields', () => {
  const code =
    'a = t"hi {name}"\nb = tr"\\d {x}"\nc = T"""\n{z}\n"""\nd = br"{x}"\n';
  assert.deepEqual(tokenKinds('python', code), [
    ['a', 'variable'],
    ['=', 'operator'],
    ['t"hi', 'string'],
    ['{', 'punctuation.special'],
    ['name', 'string'],
    ['}', 'punctuation.special'],
    ['"', 'string'],
    ['b', 'variable'],
    ['=', 'operator'],
    ['tr"\\d', 'string'],
    ['{', 'punctuation.special'],
    ['x', 'string'],
    ['}', 'punctuation.special'],
    ['"', 'string'],
    ['c', 'variable'],
    ['=', 'operator'],
    ['T"""', 'string'],
    ['{', 'punctuation.special'],
    ['z', 'string'],
    ['}', 'punctuation.special'],
    ['"""', 'string'],
    ['d', 'variable'],
    ['=', 'operator'],
    ['br"{x}"', 'string'],
  ]);
  assertLineFedParity('python', code);
});

void t.test('python: braceless f-strings scan in linear time', () => {
  // Each f-string once searched the rest of the input for a brace.
  const src = 'x = f"abc"\n'.repeat(50_000);
  const started = performance.now();
  python.hl(src);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 500, `50000 f-strings took ${elapsed.toFixed(0)}ms`);
});

void t.test('python: PEP 701 quotes inside replacement fields', () => {
  const code = 'x = f"{d["k"]} done"\ny = f\'{a[\'}\']}\'\nz = 1\n';
  assert.deepEqual(tokenKinds('python', code), [
    ['x', 'variable'],
    ['=', 'operator'],
    ['f"', 'string'],
    ['{', 'punctuation.special'],
    ['d["k"]', 'string'],
    ['}', 'punctuation.special'],
    ['done"', 'string'],
    ['y', 'variable'],
    ['=', 'operator'],
    ["f'", 'string'],
    ['{', 'punctuation.special'],
    ["a['}']", 'string'],
    ['}', 'punctuation.special'],
    ["'", 'string'],
    ['z', 'variable'],
    ['=', 'operator'],
    ['1', 'number'],
  ]);
});

void t.test('python: escapes take their digits and names', () => {
  const code = 'b = "\\x41BC \\u00e9 \\U0001F600 \\N{BULLET} \\101 \\n"\n';
  assert.deepEqual(
    tokenKinds('python', code).filter(([, kind]) => kind === 'string.escape'),
    [
      ['\\x41', 'string.escape'],
      ['\\u00e9', 'string.escape'],
      ['\\U0001F600', 'string.escape'],
      ['\\N{BULLET}', 'string.escape'],
      ['\\101', 'string.escape'],
      ['\\n', 'string.escape'],
    ]
  );
});

void t.test('python: as is a keyword', () => {
  const code = 'import numpy as np\nwith open(p) as fh: pass\n';
  assert.deepEqual(
    tokenKinds('python', code).filter(([text]) => text === 'as'),
    [
      ['as', 'keyword.control'],
      ['as', 'keyword.control'],
    ]
  );
});

void t.test('python: trailing-dot floats are one number', () => {
  const code = 'x = 1.\nfoo(1)\ny = 1.e5 + 1.j + 1_0.E-3 + 0x10.real\n';
  assert.deepEqual(tokenKinds('python', code), [
    ['x', 'variable'],
    ['=', 'operator'],
    ['1.', 'number'],
    ['foo', 'function'],
    ['(', 'punctuation.bracket'],
    ['1', 'number'],
    [')', 'punctuation.bracket'],
    ['y', 'variable'],
    ['=', 'operator'],
    ['1.e5', 'number'],
    ['+', 'operator'],
    ['1.j', 'number'],
    ['+', 'operator'],
    ['1_0.E-3', 'number'],
    ['+', 'operator'],
    ['0x10', 'number'],
    ['.', 'punctuation.delimiter'],
    ['real', 'property'],
  ]);
});

void t.test('python: relative imports name a module', () => {
  const code = 'from .models import User\nfrom . import a\n';
  assert.deepEqual(tokenKinds('python', code), [
    ['from', 'keyword.import'],
    ['.', 'punctuation.delimiter'],
    ['models', 'variable'],
    ['import', 'keyword.import'],
    ['User', 'type'],
    ['from', 'keyword.import'],
    ['.', 'punctuation.delimiter'],
    ['import', 'keyword.import'],
    ['a', 'variable'],
  ]);
  assertLineFedParity('python', 'from \\\n.models import X\n');
});

void t.test(
  'python: @ after a continuation or a closed string is an operator',
  () => {
    for (const code of [
      'x = 1 \\\n@decorator\n',
      "x = '''a\n'''@y\n",
      'x = a \\\ncase[0]\n',
      '\\\n\ncase n:\n',
    ])
      assertLineFedParity('python', code);
    assert.deepEqual(tokenKinds('python', "x = '''a\n'''@y\n").slice(-2), [
      ['@', 'operator'],
      ['y', 'variable'],
    ]);
    // a blank line after a backslash ends the statement
    assert.deepEqual(tokenKinds('python', '\\\n\ncase n:\n').slice(1, 2), [
      ['case', 'keyword.control'],
    ]);
  }
);

void t.test('python: an Ellipsis body starts no member access', () => {
  const code = 'class P:\n    def f(self): ...\n\ndef g(x):\n    pass\n';
  assert.deepEqual(tokenKinds('python', code).slice(8, 12), [
    [': ...', 'punctuation.delimiter'],
    ['def', 'keyword.declaration'],
    ['g', 'function.definition'],
    ['(', 'punctuation.bracket'],
  ]);
  assert.deepEqual(tokenKinds('python', 'x[..., 0].real').slice(-2), [
    ['.', 'punctuation.delimiter'],
    ['real', 'property'],
  ]);
  assertLineFedParity('python', code);
});
