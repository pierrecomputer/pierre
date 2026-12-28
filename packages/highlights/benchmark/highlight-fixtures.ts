import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import type { ThemedToken } from '../lib/core';

/** The languages the benchmark fixtures cover in every contender. */
export type FixtureLang = 'ts' | 'jsonc' | 'css' | 'html';

interface Fixture {
  name: string;
  lang: FixtureLang;
  input: string;
}

export const FIXTURES: Fixture[] = [
  { name: 'tiny.css.txt', lang: 'css', input: loadFixture('tiny.css') },
  { name: 'tiny.html.txt', lang: 'html', input: loadFixture('tiny.html') },
  { name: 'tiny.jsonc.txt', lang: 'jsonc', input: loadFixture('tiny.jsonc') },
  { name: 'tiny.ts.txt', lang: 'ts', input: loadFixture('tiny.ts') },

  { name: 'small.css.txt', lang: 'css', input: loadFixture('small.css') },
  { name: 'small.html.txt', lang: 'html', input: loadFixture('small.html') },
  { name: 'small.jsonc.txt', lang: 'jsonc', input: loadFixture('small.jsonc') },
  { name: 'small.ts.txt', lang: 'ts', input: loadFixture('small.ts') },

  { name: 'large.css.txt', lang: 'css', input: loadFixture('large.css') },
  { name: 'large.html.txt', lang: 'html', input: loadFixture('large.html') },
  { name: 'large.jsonc.txt', lang: 'jsonc', input: loadFixture('large.jsonc') },
  { name: 'large.ts.txt', lang: 'ts', input: loadFixture('large.ts') },
];
export const TOKEN_FIXTURES: Fixture[] = [
  ...FIXTURES.filter((f) => f.lang === 'ts'),
  {
    name: 'unicode-lines.ts',
    lang: 'ts',
    input: 'const greeting = "日本語 🎈"; // naïve résumé\n'.repeat(10_000),
  },
];
export const STREAM_FIXTURES: Fixture[] = [
  ...FIXTURES,
  TOKEN_FIXTURES[TOKEN_FIXTURES.length - 1],
];

export function loadFixture(name: string): string {
  return readFileSync(
    new URL(`./fixtures/${name}.txt`, import.meta.url),
    'utf8'
  );
}

// Diffs streams 4,096 UTF-16 code units at a time, even across line boundaries.
export function streamChunks(input: string): string[] {
  const chunks: string[] = [];
  for (let at = 0; at < input.length; at += 4096) {
    chunks.push(input.slice(at, at + 4096));
  }
  return chunks;
}

/** Check the stream's text and source offsets before collecting timings. */
export function assertStream(
  { name, input }: Fixture,
  tokens: ThemedToken[][]
): void {
  const lines = input.split(/\r?\n/);
  assert.equal(tokens.length, lines.length, `${name}: streamed line count`);
  for (const [i, line] of tokens.entries()) {
    assert.ok(
      line.map((token) => token.content).join('') === lines[i],
      `${name}: streamed content on line ${i}`
    );
    for (const token of line) {
      assert.ok(
        input.slice(token.offset, token.offset + token.content.length) ===
          token.content,
        `${name}: streamed offset on line ${i}`
      );
    }
  }
}
