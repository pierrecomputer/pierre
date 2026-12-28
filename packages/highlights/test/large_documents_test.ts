import {
  codeToHtml,
  codeToTokens,
  LiveTokenizer,
  pierreDark,
  StreamTokenizer,
  type ThemedToken,
} from '@pierre/highlights';
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import {
  assertStream,
  loadFixture,
  STREAM_FIXTURES,
  streamChunks,
} from '../benchmark/highlight-fixtures';
import {
  editScenarios,
  lineEdits,
  liveFixtures,
} from '../benchmark/live-fixtures';

// Run the benchmark workloads once against the shipped engine. Sampling
// timings, forcing GC and comparing third-party engines stay opt-in.
const options = { lang: 'ts', theme: pierreDark } as const;
const decoder = new TextDecoder();

for (const [name, repeat] of [
  ['tiny', 1],
  ['small', 1],
  ['large', 1],
  ['large', 10],
] as const) {
  test(`HTML and token output cover ${name}.ts ×${repeat}`, () => {
    const input = loadFixture(`${name}.ts`).repeat(repeat);
    const html = codeToHtml(input, options);
    assert.ok(html.length > Buffer.byteLength(input));
    assert.equal(decoder.decode(html.subarray(0, 4)), '<pre');
    assert.equal(decoder.decode(html.subarray(-13)), '</code></pre>');

    const { tokens } = codeToTokens(input, options);
    const lines = input.split(/\r?\n/);
    assert.equal(tokens.length, lines.length);
    for (const [index, row] of tokens.entries()) {
      assert.equal(row.map((token) => token.content).join(''), lines[index]);
    }
  });
}

for (const fixture of STREAM_FIXTURES) {
  test(`streamed text and offsets survive 4096-character batches in ${fixture.name}`, () => {
    const stream = new StreamTokenizer({
      lang: fixture.lang,
      theme: pierreDark,
    });
    const tokens: ThemedToken[][] = [];
    for (const chunk of streamChunks(fixture.input)) {
      tokens.push(...stream.pushCode(chunk));
    }
    tokens.push(...stream.end());
    assertStream(fixture, tokens);
  });
}

for (const [name, source, lang] of liveFixtures) {
  test(`editing and undoing ${name} preserves the full document`, () => {
    const live = new LiveTokenizer({ lang, theme: pierreDark, code: source });
    try {
      for (const { label, edit, options, edited, undo } of editScenarios(
        source
      )) {
        live.applyEdits([edit], options);
        live.flush();
        assert.equal(live.getText(), edited, label);
        live.applyEdits([undo]);
        assert.equal(live.getText(), source, `undo ${label}`);
      }
    } finally {
      live.dispose();
    }
  });
}

for (const count of [100_000, 1_000_000]) {
  test(`local and distant edits keep ${count} lines addressable`, () => {
    const code = 'const value = 1;\n'.repeat(count - 1) + 'const value = 1;';
    const live = new LiveTokenizer({ ...options, code });
    try {
      for (const distant of [false, true]) {
        for (const edits of lineEdits(count, distant)) {
          const { range, newText } = edits[0];
          live.applyEdits(edits);
          assert.ok(live.getLineRecords(range.start.line).data.length > 0);
          assert.equal(live.lineCount, count);
          assert.equal(
            live.getLineText(range.start.line),
            `const value = ${newText};`
          );
        }
      }
    } finally {
      live.dispose();
    }
  });
}
