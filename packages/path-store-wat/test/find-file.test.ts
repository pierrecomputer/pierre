import { beforeAll, expect, spyOn, test } from 'bun:test';

import { init, PathStore } from '../lib/store';
import { compileEngine } from './_engine';

beforeAll(() => init(compileEngine()));

test('slash searches after a yield retain canonical order through moves and Unicode', async () => {
  const paths = Array.from({ length: 1300 }, (_, i) => `a/${i}/file`);
  const store = new PathStore({
    paths: [
      ...paths,
      'x/Src/Ångström/Tests/Deep.ts',
      'z/Src/ångström/Test.ts',
      'y/Src/Ångström/Test.js',
      'z/Src/Knot/more.ts',
      'z/Src/K/file.ts',
      'z/Src/aKnot/file.ts',
      'z/Src/Abc/file.ts',
    ],
    initialExpansion: 'closed',
  });
  store.move('x/', 'w/');
  store.remove('y/', { recursive: true });
  let time = 0;
  const now = spyOn(performance, 'now').mockImplementation(() => (time += 2));
  let yields = 0;
  try {
    const find = (query: string) =>
      store.findFirstFile(query, () => {
        yields++;
        return Promise.resolve();
      });
    expect(await find('src/ångström/test')).toBe(
      'w/Src/Ångström/Tests/Deep.ts'
    );
    expect(yields).toBeGreaterThan(0);
    expect(await find('rc/ångström/te')).toBe('w/Src/Ångström/Tests/Deep.ts');
    expect(await find('/ångström/test.ts')).toBe('z/Src/ångström/Test.ts');
    expect(await find('src/knot/more')).toBe('z/Src/Knot/more.ts');
    expect(await find('src/ångström/no')).toBeNull();
    expect(await find('src/aknot/file')).toBe('z/Src/aKnot/file.ts');
    expect(await find('src/k/file')).toBe('z/Src/K/file.ts');
    expect(await find('src/abc/file')).toBe('z/Src/Abc/file.ts');
  } finally {
    now.mockRestore();
  }
});
