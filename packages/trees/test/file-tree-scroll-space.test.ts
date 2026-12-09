import { expect, test } from 'bun:test';

import {
  MAX_SPACER_HEIGHT,
  setTreeScrollTop,
  syncScrollSpace,
  treeScrollTop,
} from '../src/render/scrollSpace';

for (const direction of [1, -1]) {
  test(`reversing after local moves keeps scroll direction (${direction})`, () => {
    const pane = { scrollTop: 0 } as HTMLElement;
    const height = 40_000_000;
    const viewport = 600;
    const sync = () => syncScrollSpace(pane, height, viewport);
    sync();
    setTreeScrollTop(pane, height / 2);
    for (let i = 0; i < 20; i++) {
      pane.scrollTop += direction * 1000;
      sync();
    }
    const before = treeScrollTop(pane);
    expect(before).toBeCloseTo(height / 2 + direction * 20_000);
    pane.scrollTop -= direction * 5000;
    sync();
    expect((before - treeScrollTop(pane)) * direction).toBeGreaterThanOrEqual(
      5000
    );
    pane.scrollTop = MAX_SPACER_HEIGHT - viewport;
    sync();
    expect(treeScrollTop(pane)).toBe(height - viewport);
    pane.scrollTop = 0;
    sync();
    expect(treeScrollTop(pane)).toBe(0);
  });
}
