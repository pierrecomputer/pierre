import { type CDPSession, expect, type Page, test } from '@playwright/test';

import { scrollUntilStickyWithVisible } from './helpers/stickyScroll';

declare global {
  interface Window {
    __getDragState?: () => {
      dragging: string[];
      parked: string[];
      targets: string[];
    };
    __hasPath?: (path: string) => boolean;
    __getFlattenedSegments?: () => string[];
    __lastDropError?: {
      error: string;
      draggedPaths: string[];
      target: {
        directoryPath: string | null;
        flattenedSegmentPath: string | null;
        hoveredPath: string | null;
        kind: 'directory' | 'root';
      };
    } | null;
    __lastDropResult?: unknown;
    __fileTreeDragAndDropReady?: boolean;
  }
}

async function openFixture(page: Page, itemHeight?: number) {
  const query = itemHeight == null ? '' : `?itemHeight=${itemHeight}`;
  await page.goto(`/test/e2e/fixtures/file-tree-drag-and-drop.html${query}`);
  await page.waitForFunction(() => window.__fileTreeDragAndDropReady === true);
}

async function expectDragStateCleared(page: Page) {
  await page.waitForFunction(() => {
    const state = window.__getDragState?.();
    return (
      state != null && state.dragging.length === 0 && state.targets.length === 0
    );
  });
}

class TouchSession {
  readonly cdp: CDPSession;

  public constructor(cdp: CDPSession) {
    this.cdp = cdp;
  }

  static async create(page: Page): Promise<TouchSession> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 1,
    });
    return new TouchSession(cdp);
  }

  async touchStart(x: number, y: number) {
    await this.cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: Math.round(x), y: Math.round(y) }],
      modifiers: 0,
    });
  }

  async touchMove(x: number, y: number) {
    await this.cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: Math.round(x), y: Math.round(y) }],
      modifiers: 0,
    });
  }

  async touchEnd() {
    await this.cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
      modifiers: 0,
    });
  }

  async touchCancel() {
    await this.cdp.send('Input.dispatchTouchEvent', {
      type: 'touchCancel',
      touchPoints: [],
      modifiers: 0,
    });
  }

  async dispose() {
    await this.cdp.detach();
  }
}

test.describe('file-tree drag-and-drop proof', () => {
  test('pointer drag moves a row into a folder and clears drag state', async ({
    page,
  }) => {
    await openFixture(page);

    const source = page.locator(
      'file-tree-container button[data-item-path="README.md"]'
    );
    const target = page.locator(
      'file-tree-container button[data-item-path="src/lib/"]'
    );

    await source.dragTo(target);
    await page.waitForFunction(
      () => window.__hasPath?.('src/lib/README.md') === true
    );
    await expect(
      page.locator(
        'file-tree-container button[data-item-path="src/lib/README.md"]'
      )
    ).toBeVisible();
    await expectDragStateCleared(page);
  });

  test('pointer drag moves a visible row into a sticky folder row', async ({
    page,
  }) => {
    // Give the sticky row a drop point outside the top 40px auto-scroll
    // zone. Otherwise a single frame between dragover and drop can scroll
    // the sticky row away and cancel the native drag.
    const itemHeight = 48;
    await openFixture(page, itemHeight);

    const sourcePath = 'src/lib/theme.ts';
    const targetPath = 'src/';
    await scrollUntilStickyWithVisible(page, targetPath, sourcePath, {
      maxScrollTop: 480,
      startScrollTop: itemHeight / 2,
      step: itemHeight,
    });

    const source = page.locator(
      `file-tree-container button[data-item-path="${sourcePath}"]:not([data-file-tree-sticky-row="true"])`
    );
    const stickyTarget = page.locator(
      `file-tree-container button[data-file-tree-sticky-row="true"][data-file-tree-sticky-path="${targetPath}"]`
    );
    await expect(source).toBeVisible();
    await expect(stickyTarget).toBeVisible();
    // Start the drag once the sticky row can receive pointer events again.
    await expect(stickyTarget).toHaveCSS('pointer-events', 'auto');

    // `locator.dragTo()` dispatches Chromium's native HTML5 drag handshake
    // with the same sequencing Playwright uses in its battle-tested drag
    // helper — manual `mouse.move` calls intermittently lose the dragover
    // handoff in headless CI. The explicit target position lands the
    // pointer inside the sticky row so `resolveDropTargetFromElement`
    // identifies `src/` rather than the overlay content behind it.
    const targetBox = await stickyTarget.boundingBox();
    expect(targetBox).not.toBeNull();
    await source.dragTo(stickyTarget, {
      targetPosition: {
        x: targetBox!.width / 2,
        y: targetBox!.height - 4,
      },
    });

    // The controller completes the move synchronously during drop.
    const result = await page.evaluate(
      (path) => ({
        drop: window.__lastDropResult,
        original: window.__hasPath?.(path),
        moved: window.__hasPath?.('src/theme.ts'),
      }),
      sourcePath
    );
    expect(result).toMatchObject({
      drop: { target: { directoryPath: targetPath } },
      original: false,
      moved: true,
    });
    await expect(
      page.locator('file-tree-container button[data-item-path="src/theme.ts"]')
    ).toBeVisible();
    await expectDragStateCleared(page);
  });

  test('touch long-press drag moves a row with the file-tree touch flow', async ({
    page,
  }) => {
    await openFixture(page);

    const source = page.locator(
      'file-tree-container button[data-item-path="package.json"]'
    );
    const target = page.locator(
      'file-tree-container [data-item-flattened-subitem="docs/guides/"]'
    );
    const sourceBox = await source.boundingBox();
    const targetBox = await target.boundingBox();
    expect(sourceBox).not.toBeNull();
    expect(targetBox).not.toBeNull();

    const touch = await TouchSession.create(page);
    try {
      await touch.touchStart(
        sourceBox!.x + sourceBox!.width / 2,
        sourceBox!.y + sourceBox!.height / 2
      );
      await page.waitForFunction(() =>
        window.__getDragState?.().dragging.includes('package.json')
      );
      const x = Math.round(targetBox!.x + targetBox!.width / 2);
      const y = Math.round(targetBox!.y + targetBox!.height / 2);
      await touch.touchMove(x, y);
      // Touch movement temporarily shields scrolling rows. Release once
      // the flattened segment can receive the drop at the finger position.
      await page.waitForFunction(
        ({ x, y }) =>
          document
            .querySelector('file-tree-container')
            ?.shadowRoot?.elementFromPoint(x, y)
            ?.closest('[data-item-flattened-subitem="docs/guides/"]') != null,
        { x, y }
      );
      await touch.touchEnd();
    } finally {
      await touch.dispose();
    }

    expect(
      await page.evaluate(() => window.__hasPath?.('docs/guides/package.json'))
    ).toBe(true);
    await expectDragStateCleared(page);
  });

  test('touch cancel clears drag and target state without mutating the tree', async ({
    page,
  }) => {
    await openFixture(page);

    const source = page.locator(
      'file-tree-container button[data-item-path="README.md"]'
    );
    const target = page.locator(
      'file-tree-container button[data-item-path="src/lib/"]'
    );
    const sourceBox = await source.boundingBox();
    const targetBox = await target.boundingBox();
    expect(sourceBox).not.toBeNull();
    expect(targetBox).not.toBeNull();

    const touch = await TouchSession.create(page);
    try {
      await touch.touchStart(
        sourceBox!.x + sourceBox!.width / 2,
        sourceBox!.y + sourceBox!.height / 2
      );
      await page.waitForFunction(() =>
        window.__getDragState?.().dragging.includes('README.md')
      );
      await touch.touchMove(
        targetBox!.x + targetBox!.width / 2,
        targetBox!.y + targetBox!.height / 2
      );
      expect(
        await page.evaluate(() => window.__getDragState?.().dragging)
      ).toContain('README.md');
      await touch.touchCancel();
    } finally {
      await touch.dispose();
    }

    await expectDragStateCleared(page);
    expect(
      await page.evaluate(() => ({
        original: window.__hasPath?.('README.md'),
        moved: window.__hasPath?.('src/lib/README.md'),
        dropped: window.__lastDropResult != null,
        failed: window.__lastDropError != null,
      }))
    ).toEqual({ original: true, moved: false, dropped: false, failed: false });
  });
});
