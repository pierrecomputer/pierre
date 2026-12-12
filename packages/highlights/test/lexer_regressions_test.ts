import assert from 'node:assert/strict';
import t from 'node:test';

import { AnsiState, ansiTokens } from '../lib/ansi';
import { codeToHtml, type Lang, LiveTokenizer } from '../lib/core';
import { resolveOptionThemes } from '../lib/tokens';
import {
  assertLineFedParity,
  flatTokens,
  initFullModule,
  textOf,
  distinctTheme as theme,
  tokenKinds,
} from './_util';

void t.test('repeated markers on a single line stay linear', () => {
  initFullModule();
  const cases: [Lang, string, string, string][] = [
    ['markdown', 'a ', '*x `y` ', ''],
    ['mdx', 'a ', '*x `y` ', ''],
    ['mdx', '', '<!--x-->', ''],
    ['regexp', '', '\\p{', ''],
    ['regexp', '', '(?#)', ''],
    ['javascript', '/** ', '@t {', '*/'],
    ['abap', 'WRITE ', 'a-', 'a.'],
    ['wolfram', '', 'a_', 'a'],
    ['typst', '', '\\u{', ''],
    ['ahk', 'Send, ', '{', ''],
    ['qml', 'Row {', 'A{x:1}', '}'],
  ];
  for (const [lang, start, marker, end] of cases) {
    const code = start + marker.repeat(Math.ceil(320000 / marker.length)) + end;
    const before = performance.now();
    const html = codeToHtml(code, { lang, theme });
    assert.ok(performance.now() - before < 250, `${lang} ${marker}`);
    assert.ok(html.length >= code.length);
  }
});

void t.test(
  'malformed escapes and tags leave the following tokens intact',
  () => {
    initFullModule();
    for (const char of ['é', '😀']) {
      const code = `\\c${char}\\cA`;
      const html = codeToHtml(code, { lang: 'regexp', theme });
      assert.equal(textOf(new TextDecoder().decode(html)), code);
    }
    assert.deepEqual(tokenKinds('regexp', '\\p{\\p{L}').at(-1), [
      '\\p{L}',
      'string.escape',
    ]);
    assert.deepEqual(tokenKinds('ahk', 'Send, {{\nSend, {Enter}').at(-1), [
      '{Enter}',
      'string.special',
    ]);
    assert.deepEqual(tokenKinds('typst', 'http:\n// hello').at(-1), [
      '// hello',
      'comment',
    ]);
    assert.deepEqual(tokenKinds('javascript', '/** @type {"a @b"} */').at(-3), [
      '"a @b"',
      'type.jsdoc',
    ]);
    const doc = '/** @t { @t {string} @t {import("@scope/pkg").Foo} */';
    assert.deepEqual(
      tokenKinds('javascript', doc).filter(([, k]) => k === 'type.jsdoc'),
      [
        ['string', 'type.jsdoc'],
        ['import("@scope/pkg").Foo', 'type.jsdoc'],
      ]
    );
  }
);

void t.test('ECMAScript comments, numeric members and division', () => {
  for (const lang of ['javascript', 'typescript', 'tsx'] as const) {
    for (const sep of ['\u2028', '\u2029']) {
      assert.deepEqual(tokenKinds(lang, `// →${sep}return 42`).at(-2), [
        'return',
        'keyword.control',
      ]);
    }
    for (const literal of ['42n', '1e3', '0xff', '0b10', '1.']) {
      const tokens = tokenKinds(lang, `${literal}.toString()`);
      assert.deepEqual(tokens[0], [literal, 'number']);
      assert.deepEqual(tokens[2], ['toString', 'function.method']);
    }
    for (const prefix of ['if (ok) {} ', 'await ', 'const n = 42\n']) {
      assert.ok(
        tokenKinds(lang, prefix + '!/re/.test(x)').some(
          ([, k]) => k === 'string.regex'
        )
      );
    }
    const value = lang === 'javascript' ? 'of' : 'value!';
    const tokens = tokenKinds(
      lang,
      `const x = ${value} / 2 / 3; for (y of /re/) {}`
    );
    assert.deepEqual(
      tokens.filter(([, k]) => k === 'string.regex'),
      [['/re/', 'string.regex']]
    );
  }
});

void t.test(
  'HTML text elements end only at the matching tag and keep entities',
  () => {
    for (const name of ['textarea', 'title']) {
      const code = `<${name} lang="ts">\n<script></${name}x>&amp;\n</${name.toUpperCase()}>\n<p>ok</p>`;
      assertLineFedParity('html', code);
      const tokens = tokenKinds('html', code);
      assert.deepEqual(
        tokens.filter(([, k]) => k === 'tag').map(([s]) => s),
        [name, name.toUpperCase(), 'p', 'p']
      );
      assert.ok(
        tokens.some(([s, k]) => s === '&amp;' && k === 'string.special')
      );
    }
  }
);

void t.test('each JSON Lines record starts with fresh lexer state', () => {
  for (const line of ['{"bad": /*', '{"bad": "x\\']) {
    for (const sep of ['\n', '\r\n']) {
      const code = line + sep + '{"ok":true}';
      assertLineFedParity('jsonl', code);
      assert.deepEqual(
        tokenKinds('jsonl', code).slice(-5),
        tokenKinds('jsonl', '{"ok":true}')
      );
    }
  }
});

void t.test(
  'Go field names in declarations, literals and range headers',
  () => {
    for (const code of [
      'type T struct { Name /* unit */ string }',
      'v := T{Name /* key */: "Joe"}',
      'for _, v := range []T{{Name: "A"}} { f(v) }',
      'for _, v := range map[int]T{1: {Name: "A"}} { f(v) }',
    ]) {
      assert.deepEqual(
        tokenKinds('go', code).find(([s]) => s === 'Name'),
        ['Name', 'property']
      );
    }
  }
);

void t.test('an exponent can follow a decimal point directly', () => {
  for (const lang of ['go', 'java', 'lua', 'luau', 'php'] as const) {
    for (const n of ['1.e-3', '12.E+5', '2.e8']) {
      assert.deepEqual(
        tokenKinds(lang, (lang === 'php' ? '<?php ' : '') + n).at(-1),
        [n, 'number']
      );
    }
  }
});

void t.test('stream and live tokenizers preserve multiline lexer state', () => {
  const label = 'D'.repeat(80);
  const body = `${label.slice(0, -1)}E\necho hi\n${label}`;
  const eq = '='.repeat(200);
  const dart = 'List<int\n> foo() => [];';
  const cases: [Lang, string][] = [
    ['markdown', '~~~mdx\n{foo(\n true,\n)}\n~~~\n'],
    ['markdown', '~~~mdx\n<!-- a\nb -->\n~~~\n'],
    ['markdown', '~~~markdown\n---\ntitle: ok\n---\n~~~\n'],
    ['d', 'obj./* a\nb */foo()'],
    ['imba', 'obj./* a\nb */foo()'],
    ['dart', dart],
    ['bash', `cat <<${label}\n${body}\necho ok\n`],
    ['php', `<?php\n$v=<<<${label}\n${body};\necho 1;\n`],
    ['lua', `local s = [${eq}[\nprint(1)\n]${eq}]\nprint(2)\n`],
    ['luau', `--[${eq}[\nprint(1)\n]${eq}]\nprint(2)\n`],
  ];
  for (const [lang, code] of cases) {
    const whole = assertLineFedParity(lang, code);
    const live = new LiveTokenizer({ lang, theme, code });
    try {
      const lines = Array.from(
        { length: live.lineCount },
        (_, i) => live.getLineTokens(i).tokens
      );
      assert.equal(flatTokens(lines), flatTokens(whole), lang);
    } finally {
      live.dispose();
    }
  }
  assert.deepEqual(
    tokenKinds('dart', dart).find(([s]) => s === 'foo'),
    ['foo', 'function.definition']
  );
});

void t.test('ANSI streams bound retained styles across RGB changes', () => {
  const state = new AnsiState();
  const themes = resolveOptionThemes({ lang: 'ansi', theme });
  for (let i = 0; i < 2000; i++) {
    ansiTokens(
      `\x1b[38;2;0;${i >> 8};${i & 255}mx\n`,
      themes,
      '--hls-',
      undefined,
      state
    );
  }
  assert.ok(state.styles.size <= 512);
  assert.equal(
    ansiTokens('y', themes, '--hls-', undefined, state)[0][0].color,
    '#0007cf'
  );
});
