import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createTheme } from '../src/createTheme';
import { THEME_VARIANTS } from './themeVariants';

describe('generated theme files', () => {
  for (const variant of THEME_VARIANTS) {
    test(`${variant.name} ships the expected theme as JSON and ESM`, async () => {
      const expected = createTheme(variant);
      const json = readFileSync(`themes/${variant.name}.json`, 'utf8');
      const esm = await import(`../dist/${variant.name}.mjs`);
      assert.deepEqual(JSON.parse(json), expected);
      assert.deepEqual(esm.default, expected);
    });
  }

  test('the index lists all shipped themes once', async () => {
    const index = new URL('../dist/index.mjs', import.meta.url);
    const { themeNames } = await import(index.href);
    assert.equal(themeNames.length, THEME_VARIANTS.length);
    assert.deepEqual(
      new Set(themeNames),
      new Set(THEME_VARIANTS.map(({ name }) => name))
    );
  });

  test('the Zed family includes the non-P3 variants with their appearances', () => {
    const family = JSON.parse(
      readFileSync('zed/themes/pierre.json', 'utf8')
    ) as {
      name: string;
      themes: { name: string; appearance: string }[];
    };
    assert.equal(family.name, 'Pierre');
    const expected = THEME_VARIANTS.filter(
      ({ name }) => !name.endsWith('-vibrant')
    );
    assert.equal(family.themes.length, expected.length);
    assert.deepEqual(
      new Map(family.themes.map(({ name, appearance }) => [name, appearance])),
      new Map(expected.map(({ displayName, type }) => [displayName, type]))
    );
  });
});
