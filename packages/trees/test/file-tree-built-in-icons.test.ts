import { describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';

import { getBuiltInSpriteSheet } from '../src/builtInIcons';
import { createFileTreeIconResolver } from '../src/render/iconResolver';

describe('generated file icons', () => {
  test('complete artwork and mappings stay in the complete tier', () => {
    const complete = createFileTreeIconResolver('complete');
    const standard = createFileTreeIconResolver('standard');
    const sprite = JSDOM.fragment(getBuiltInSpriteSheet('complete'));
    const smaller = JSDOM.fragment(getBuiltInSpriteSheet('standard'));
    for (const [path, token] of Object.entries({
      'docs/AGENTS.md': 'agents',
      'drizzle.config.ts': 'drizzle',
      'mise.toml': 'mise',
      'nuxt.config.ts': 'nuxt',
      'db/schema.prisma': 'prisma',
      'vercel.json': 'vercel',
    })) {
      const icon = complete.resolveIcon('file-tree-icon-file', path);
      expect(icon.token).toBe(token);
      expect(
        sprite.getElementById(icon.name)?.childElementCount
      ).toBeGreaterThan(0);
      expect(smaller.getElementById(icon.name)).toBeNull();
      expect(standard.resolveIcon('file-tree-icon-file', path).token).not.toBe(
        token
      );
    }
  });

  test('compiled and legacy artwork both inherit the tree color', () => {
    const sprite = JSDOM.fragment(getBuiltInSpriteSheet('complete'));
    for (const token of ['docker', 'bun', 'bash']) {
      const symbol = sprite.getElementById(`file-tree-builtin-${token}`);
      expect(symbol?.innerHTML).toContain('currentColor');
      expect(symbol?.innerHTML).not.toContain('#adadb1');
    }
  });
});
