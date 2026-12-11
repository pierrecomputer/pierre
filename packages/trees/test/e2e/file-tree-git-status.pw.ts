import { expect, type Page, test } from '@playwright/test';

declare global {
  interface Window {
    __fileTreeGitStatusFixtureReady?: boolean;
  }
}

async function openFixture(page: Page) {
  await page.goto('/test/e2e/fixtures/file-tree-git-status.html');
  await page.waitForFunction(
    () => window.__fileTreeGitStatusFixtureReady === true
  );
}

async function readGitStatusSnapshot(page: Page) {
  return page.evaluate(() => {
    const host = document.querySelector('file-tree-container');
    const shadowRoot = host?.shadowRoot;
    if (!(host instanceof HTMLElement) || !(shadowRoot instanceof ShadowRoot)) {
      return null;
    }

    const getItemButton = (path: string) =>
      shadowRoot.querySelector(`button[data-item-path="${path}"]`) as
        | HTMLButtonElement
        | undefined;
    const getStatusPayload = (path: string) => {
      const button = getItemButton(path);
      if (button == null) {
        return null;
      }
      const gitLabel =
        button
          .querySelector('[data-item-section="git"] > span')
          ?.textContent?.trim() ?? null;
      return {
        decoration:
          button
            .querySelector('[data-item-section="decoration"] > span')
            ?.textContent?.trim() ?? null,
        gitLabel,
        gitStatus: button.getAttribute('data-item-git-status'),
      };
    };

    const srcFolder = getItemButton('src/');
    return {
      hostCount: document.querySelectorAll('file-tree-container').length,
      state:
        document.querySelector('[data-file-tree-git-status-state]')
          ?.textContent ?? null,
      wrapperCount: shadowRoot.querySelectorAll(
        '[data-file-tree-virtualized-wrapper="true"]'
      ).length,
      readme: getStatusPayload('README.md'),
      packageJson: getStatusPayload('package.json'),
      index: getStatusPayload('src/index.ts'),
      button: getStatusPayload('src/components/Button.tsx'),
      card: getStatusPayload('src/components/Card.tsx'),
      worker: getStatusPayload('src/utils/worker.ts'),
      deleted: getStatusPayload('test/index.test.ts'),
      srcFolder:
        srcFolder == null
          ? null
          : {
              contains: srcFolder.getAttribute('data-item-contains-git-change'),
              dotHeight: srcFolder
                .querySelector(
                  '[data-item-section="git"] [data-icon-name="file-tree-icon-dot"]'
                )
                ?.getAttribute('height'),
              dotWidth: srcFolder
                .querySelector(
                  '[data-item-section="git"] [data-icon-name="file-tree-icon-dot"]'
                )
                ?.getAttribute('width'),
              hasOwnStatus: srcFolder.hasAttribute('data-item-git-status'),
              hasStatusDot:
                srcFolder.querySelector(
                  '[data-item-section="git"] [data-icon-name="file-tree-icon-dot"]'
                ) != null,
            },
      anyStatusCount: shadowRoot.querySelectorAll('[data-item-git-status]')
        .length,
      anyFolderChangeCount: shadowRoot.querySelectorAll(
        '[data-item-contains-git-change="true"]'
      ).length,
    };
  });
}

test.describe('file-tree git-status proof', () => {
  test('renders git-status attrs and updates them in place across set A, set B, and disabled states', async ({
    page,
  }) => {
    await openFixture(page);

    await expect
      .poll(() => readGitStatusSnapshot(page))
      .toMatchObject({
        hostCount: 1,
        wrapperCount: 1,
        state: 'enabled=true set=A',
        readme: { decoration: null, gitLabel: 'U', gitStatus: 'untracked' },
        packageJson: { decoration: null, gitLabel: 'R', gitStatus: 'renamed' },
        index: { decoration: 'TS', gitLabel: 'M', gitStatus: 'modified' },
        button: { decoration: null, gitLabel: 'A', gitStatus: 'added' },
        deleted: { decoration: null, gitLabel: 'D', gitStatus: 'deleted' },
        srcFolder: {
          contains: 'true',
          dotHeight: '6',
          dotWidth: '6',
          hasOwnStatus: false,
          hasStatusDot: true,
        },
      });

    await page.locator('[data-file-tree-git-status-action="set-b"]').click();

    await expect
      .poll(() => readGitStatusSnapshot(page))
      .toMatchObject({
        hostCount: 1,
        wrapperCount: 1,
        state: 'enabled=true set=B',
        readme: { decoration: null, gitLabel: 'M', gitStatus: 'modified' },
        packageJson: { decoration: null, gitLabel: null, gitStatus: null },
        index: { decoration: 'TS', gitLabel: null, gitStatus: null },
        button: { decoration: null, gitLabel: null, gitStatus: null },
        card: { decoration: null, gitLabel: null, gitStatus: 'ignored' },
        worker: { decoration: null, gitLabel: 'U', gitStatus: 'untracked' },
        deleted: { decoration: null, gitLabel: null, gitStatus: null },
        srcFolder: {
          contains: 'true',
          dotHeight: '6',
          dotWidth: '6',
          hasOwnStatus: false,
          hasStatusDot: true,
        },
      });

    await page
      .locator('[data-file-tree-git-status-action="toggle-enabled"]')
      .click();

    await expect
      .poll(() => readGitStatusSnapshot(page))
      .toMatchObject({
        hostCount: 1,
        wrapperCount: 1,
        state: 'enabled=false set=B',
        readme: { decoration: null, gitLabel: null, gitStatus: null },
        packageJson: { decoration: null, gitLabel: null, gitStatus: null },
        index: { decoration: 'TS', gitLabel: null, gitStatus: null },
        button: { decoration: null, gitLabel: null, gitStatus: null },
        card: { decoration: null, gitLabel: null, gitStatus: null },
        worker: { decoration: null, gitLabel: null, gitStatus: null },
        deleted: { decoration: null, gitLabel: null, gitStatus: null },
        anyStatusCount: 0,
        anyFolderChangeCount: 0,
      });
  });
});

for (const direction of ['ltr', 'rtl']) {
  test(`custom review rows keep their counts, styling and focus in a narrow ${direction} pane`, async ({
    page,
  }) => {
    await page.route('**/review.html', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><div id="mount" dir="${direction}" style="width:220px;height:200px"></div>`,
      })
    );
    await page.goto('/review.html');
    const path = 'a-long-name-مثال-with-several-parts.test.ts';
    const fixture = await page.evaluateHandle(async (path) => {
      const url = '/dist/index.js';
      const { FileTree } = (await import(url)) as typeof import('../../src');
      let comments = 2;
      const tree = new FileTree({
        paths: [path],
        gitStatus: [{ path, status: 'modified' }],
        icons: {
          set: 'minimal',
          spriteSheet:
            '<svg data-icon-sprite width="0" height="0"><symbol id="comments" viewBox="0 0 16 16"><path d="M1 1h14v10H5l-4 4z"/></symbol></svg>',
        },
        getRowAttributes: () => ({ 'data-test-file': '' }),
        renderRowDecoration: () => ({
          leadingIcon: 'comments',
          text: '',
          title: `${comments} comments, 12 additions, 3 deletions`,
          parts: [
            { text: String(comments) },
            { text: '+12', color: 'var(--added)' },
            { text: '-3', color: 'var(--deleted)' },
          ],
        }),
        unsafeCSS: `
          :host {
            --trees-bg-muted-override: #eee;
            --trees-selected-bg-override: #ddd;
            --added: green;
            --deleted: red;
          }
          [data-item-type="file"][data-test-file]:not(:hover, [data-item-context-hover], [data-item-selected]) {
            background-color: #ffc;
          }
          [data-item-section="decoration"] { flex: 1 0 auto; }
          [data-item-section="decoration"] > span {
            direction: ltr;
            gap: 4px;
            font: 12px/16px system-ui;
          }
          [data-item-section="decoration"] > span > span { unicode-bidi: isolate; }
        `,
      });
      tree.render({ containerWrapper: document.getElementById('mount')! });
      return {
        update() {
          comments = 10;
          tree.render({});
        },
      };
    }, path);

    const row = page.getByRole('treeitem');
    const badge = row.locator('[data-item-section="decoration"] > span');
    const parts = badge.locator('span');
    await expect(row).toHaveCSS('background-color', 'rgb(255, 255, 204)');
    // WebKit can retarget a shadow SVG to the host in Playwright's hit
    // check. Use real pointer input and verify hover and selection below.
    const bounds = (await row.boundingBox())!;
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await expect(row).toHaveCSS('background-color', 'rgb(238, 238, 238)');
    await page.mouse.click(x, y);
    await page.mouse.move(400, 400);
    await expect(row).toHaveCSS('background-color', 'rgb(221, 221, 221)');
    await expect(row).toBeFocused();
    await expect(parts).toHaveText(['2', '+12', '-3']);

    await fixture.evaluate((fixture) => fixture.update());
    await expect(row).toBeFocused();
    await expect(parts).toHaveText(['10', '+12', '-3']);
    await expect(parts.nth(1)).toHaveCSS('color', 'rgb(0, 128, 0)');
    await expect(parts.nth(2)).toHaveCSS('color', 'rgb(255, 0, 0)');
    await expect(row).toHaveAccessibleName(
      `${path}, 10 comments, 12 additions, 3 deletions, Git status: modified`
    );
    await expect(badge).toHaveAttribute('aria-hidden', 'true');
    await expect(badge.locator('use')).toHaveAttribute('href', '#comments');
    await expect(row.locator('[data-item-section="git"]')).toHaveText('M');

    // The consumer gives counts priority over the name. Check clipping at
    // ancestor boundaries and the visual order even in a right-to-left tree.
    let right = 0;
    for (const piece of await badge.locator('svg, span').all()) {
      await expect(piece).toBeInViewport({ ratio: 0.99 });
      const box = (await piece.boundingBox())!;
      expect(box.width).toBeGreaterThan(0);
      expect(box.x).toBeGreaterThanOrEqual(right);
      right = box.x + box.width;
    }
  });
}
