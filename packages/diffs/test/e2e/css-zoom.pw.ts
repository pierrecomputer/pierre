import { expect, type Page, test } from '@playwright/test';

// Let the resize observer and queued render complete before reading geometry.
async function twoFrames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

for (const parent of [false, true]) {
  test(`centers a distant line with CSS zoom on the ${parent ? 'parent' : 'root'}`, async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/code-view-search.html?wrap&header');
    await page.evaluate(() => {
      window.__codeView!.setItems([
        {
          id: 'file',
          type: 'file',
          file: {
            name: 'zoom.txt',
            contents: Array.from(
              { length: 1200 },
              (_, i) => `line ${i + 1}`
            ).join('\n'),
          },
        },
      ]);
    });
    for (const zoom of [1, 1.5, 0.8, 1.25, 1]) {
      const root = page.locator('[data-code-view-root]');
      await root.evaluate(
        (root, { zoom, parent }) => {
          (parent ? root.parentElement! : (root as HTMLElement)).style.zoom =
            String(zoom);
          window.__codeView!.scrollTo({
            type: 'line',
            id: 'file',
            lineNumber: 800,
            align: 'center',
            behavior: 'instant',
          });
        },
        { zoom, parent }
      );
      await twoFrames(page);
      const row = root.locator('[data-content] [data-line="800"]');
      await expect
        .poll(async () => {
          const viewport = await root.boundingBox();
          const line = await row.boundingBox();
          return viewport != null && line != null
            ? Math.abs(
                line.y + line.height / 2 - viewport.y - viewport.height / 2
              ) / zoom
            : Infinity;
        })
        .toBeLessThanOrEqual(2);
    }
  });
}

// Disable both the native property and scaled rectangles, as in Chrome 127.
const legacyZoom = test.extend({
  launchOptions: { args: ['--disable-blink-features=StandardizedBrowserZoom'] },
});

legacyZoom(
  'preserves unscaled row heights in legacy zoom mode',
  async ({ page }) => {
    await page.goto('/test/e2e/fixtures/code-view-hidden-root.html');
    const viewport = await page
      .locator('[data-code-view-root]')
      .evaluate((root) => {
        document.body.style.zoom = '1.5';
        window.__hiddenRoot!.scrollToLine(100);
        return {
          zoom: root.currentCSSZoom,
          height: root.getBoundingClientRect().height,
          layoutHeight: (root as HTMLElement).offsetHeight,
        };
      });
    expect(viewport.zoom).toBeUndefined();
    expect(Math.abs(viewport.height - viewport.layoutHeight)).toBeLessThan(1);
    await twoFrames(page);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const row = window
            .__hiddenRoot!.rows()
            .find(([line]) => line === 100);
          return row == null ? Infinity : Math.abs(row[1]);
        })
      )
      .toBeLessThanOrEqual(2);
  }
);

legacyZoom(
  'reads shared ancestor zoom once per legacy anchor scan',
  async ({ page }) => {
    await page.goto('/test/e2e/fixtures/index.html');
    const scans = await page.evaluate(async () => {
      const url = '/dist/index.js';
      const { Virtualizer } = (await import(url)) as typeof import('../../src');
      const root = document.createElement('div');
      document.body.replaceChildren(root);
      const wrapper = root.appendChild(document.createElement('div'));
      const files = ['1.25', '1'].map((zoom) => {
        const file = wrapper.appendChild(document.createElement('div'));
        file.style.cssText = `height:100px;zoom:${zoom}`;
        return file;
      });
      const virtualizer = new Virtualizer();
      virtualizer.setup(root, wrapper);
      await Promise.all(
        files.map(
          (file) =>
            new Promise<void>((resolve) => {
              virtualizer.connect(file, {
                setVisibility: (visible) => {
                  if (visible) resolve();
                },
                onRender: () => false,
                reconcileHeights: () => false,
                flushManagers: () => {},
                __emitPostRender: () => {},
              });
            })
        )
      );
      const original = window.getComputedStyle;
      const reads: Element[] = [];
      window.getComputedStyle = (element, pseudo) => {
        reads.push(element);
        return original(element, pseudo);
      };
      try {
        // Isolate the anchor scan from file measurements during reconciliation.
        return ['1.5', '0.8'].map((zoom) => {
          wrapper.style.zoom = zoom;
          reads.length = 0;
          const anchor = virtualizer['getScrollAnchor'](root.clientHeight);
          return {
            scale: anchor?.rectScale,
            reads: [wrapper, ...files].map(
              (el) => reads.filter((e) => e === el).length
            ),
          };
        });
      } finally {
        window.getComputedStyle = original;
        virtualizer.cleanUp();
      }
    });
    expect(scans).toEqual([
      { scale: 1.875, reads: [1, 1, 1] },
      { scale: 1, reads: [1, 1, 1] },
    ]);
  }
);

for (const kind of ['file', 'split', 'unified']) {
  test(`Find and caret reveal wrapped, annotated ${kind} rows below sticky headers`, async ({
    page,
  }) => {
    await page.goto(
      '/test/e2e/fixtures/code-view-annotations.html?wrap&edit=true&fileAnnotation=true&' +
        (kind === 'file' ? 'type=file' : 'diffStyle=' + kind)
    );
    const root = page.locator('[data-code-view-root]');
    await expect(
      root.locator('[data-content][contenteditable="true"]')
    ).toBeVisible();
    for (const zoom of [1.5, 0.8]) {
      await page.evaluate((zoom) => {
        document.body.style.zoom = String(zoom);
        window.__codeView!.scrollTo({
          type: 'position',
          position: 0,
          behavior: 'instant',
        });
        window.__codeView!.openSearch();
      }, zoom);
      const input = root.getByRole('textbox', { name: 'Search' });
      await input.fill('needle');
      const visible = (caret: boolean) =>
        root.evaluate((root, caret) => {
          const shadow =
            window.__codeView!.getRenderedItems()[0]?.element?.shadowRoot;
          const header = shadow
            ?.querySelector('[data-diffs-header][data-sticky]')
            ?.getBoundingClientRect();
          // Measure the matched text even on engines without CSS.highlights.
          const match = () => {
            if (shadow == null) return;
            const walker = document.createTreeWalker(
              shadow,
              NodeFilter.SHOW_TEXT
            );
            while (walker.nextNode() != null) {
              const node = walker.currentNode;
              const start = node.nodeValue!.indexOf('needle');
              if (start < 0) continue;
              const range = document.createRange();
              range.setStart(node, start);
              range.setEnd(node, start + 'needle'.length);
              return range;
            }
            return undefined;
          };
          const target = caret
            ? shadow?.querySelector('[data-caret]')
            : match();
          const rect = target?.getBoundingClientRect();
          const viewport = root.getBoundingClientRect();
          return (
            header != null &&
            rect != null &&
            rect.height > 0 &&
            rect.top >= Math.max(header.bottom, viewport.top) - 1 &&
            rect.bottom <= viewport.bottom + 1
          );
        }, caret);
      await expect.poll(() => visible(false)).toBe(true);
      await input.press('Escape');
      await page.evaluate(() => {
        const position = { line: 191, character: 1007 };
        window
          .__codeView!.getEditor('annotated')!
          .setSelections([
            { start: position, end: position, direction: 'none' },
          ]);
      });
      await expect.poll(() => visible(true)).toBe(true);
    }
  });
}

for (const kind of ['file', 'diff']) {
  for (const scroller of ['document', 'element']) {
    test(`Virtualizer renders and centers a zoomed ${kind} with ${scroller} scrolling`, async ({
      page,
    }) => {
      await page.goto('/test/e2e/fixtures/index.html');
      const view = await page.evaluateHandle(
        async ({ kind, scroller }) => {
          const url = '/dist/index.js';
          const {
            Virtualizer,
            VirtualizedFile,
            VirtualizedFileDiff,
            parseDiffFromFile,
          } = (await import(url)) as typeof import('../../src');
          const pane = document.createElement('div');
          document.body.replaceChildren(pane);
          document.body.style.padding = '0';
          const root = scroller === 'element' ? pane : document;
          if (root === pane)
            pane.style.cssText = 'overflow:auto;height:400px;zoom:1.25';
          const wrapper = pane.appendChild(document.createElement('div'));
          const zoomed = root === pane ? wrapper : document.body;
          zoomed.style.zoom = '1.5';
          wrapper.style.width = '360px';
          wrapper.style.paddingTop = '200px';
          const fileContainer = wrapper.appendChild(
            document.createElement('diffs-container')
          );
          const virtualizer = new Virtualizer();
          virtualizer.setup(root, wrapper);
          const file = {
            name: 'lines.txt',
            contents: Array.from({ length: 1200 }, (_, i) => 'line ' + i).join(
              '\n'
            ),
          };
          const options = {
            disableFileHeader: true,
            overflow: 'wrap',
          } as const;
          const instance =
            kind === 'file'
              ? new VirtualizedFile(options, virtualizer)
              : new VirtualizedFileDiff(options, virtualizer);
          if (instance instanceof VirtualizedFile)
            instance.render({ file, fileContainer });
          else
            instance.render({
              fileDiff: parseDiffFromFile(
                { ...file, contents: 'old ' + file.contents },
                file,
                { context: 1200 }
              ),
              fileContainer,
            });
          return { root, zoomed, instance, fileContainer };
        },
        { kind, scroller }
      );
      await expect(
        page.locator('[data-content] [data-line="1"]').first()
      ).toBeVisible();
      // Change zoom and scroll in the same turn, before resize delivery.
      for (const [jumpZoom, endZoom] of [
        [0.8, 1.5],
        [1.5, 0.8],
        [1.5, 1],
      ]) {
        await view.evaluate(({ instance, zoomed }, scale) => {
          zoomed.style.zoom = String(scale);
          return new Promise((resolve) =>
            instance.scrollToLine(800, 'center', resolve)
          );
        }, jumpZoom);
        await expect
          .poll(() =>
            view.evaluate(({ fileContainer, root, zoomed }) => {
              const row = fileContainer.shadowRoot
                ?.querySelector('[data-content] [data-line="800"]')
                ?.getBoundingClientRect();
              if (row == null) return Infinity;
              const rowCenter = row.top + row.height / 2;
              if (fileContainer.currentCSSZoom != null) {
                const port =
                  root instanceof Document
                    ? { top: 0, height: innerHeight }
                    : root.getBoundingClientRect();
                return Math.abs(rowCenter - port.top - port.height / 2);
              }
              // Legacy engines report unscaled rects. Measure from the file
              // origin, which follows 200px of wrapper padding.
              const offset =
                rowCenter - fileContainer.getBoundingClientRect().top;
              const center =
                root instanceof Document
                  ? scrollY + innerHeight / 2
                  : root.scrollTop + root.clientHeight / 2;
              return Math.abs(
                (200 + offset) * Number(zoomed.style.zoom) - center
              );
            })
          )
          .toBeLessThanOrEqual(2);
        await view.evaluate(({ root, zoomed }, scale) => {
          zoomed.style.zoom = String(scale);
          const el = root instanceof Document ? root.scrollingElement! : root;
          el.scrollTop = el.scrollHeight;
        }, endZoom);
        await expect(
          page.locator('[data-content] [data-line="1200"]').first()
        ).toBeInViewport();
      }
    });
  }
}

test('Virtualizer preserves the visible line when a row above grows and shrinks under zoom', async ({
  page,
  browserName,
}) => {
  await page.goto('/test/e2e/fixtures/virtualizer-edit.html?wrap');
  const root = page.locator('[data-virtualizer-root]');
  await root.evaluate((el) => {
    // Isolate Pierre's correction from native scroll anchoring.
    (el as HTMLElement).style.overflowAnchor = 'none';
    el.scrollTop = 800;
  });
  await twoFrames(page);
  const geometry = () =>
    page.evaluate(() => {
      const view = window.__virtualizerEdit!;
      const viewport = view.root.getBoundingClientRect();
      const zoom = viewport.height / view.root.offsetHeight;
      const shadow = view.getHost('first')!.shadowRoot;
      const row = (line: number) =>
        shadow
          ?.querySelector(`[data-content] [data-line="${line}"]`)
          ?.getBoundingClientRect();
      return {
        offset: ((row(42)?.top ?? Infinity) - viewport.top) / zoom,
        height: (row(38)?.height ?? 0) / zoom,
      };
    });

  await expect.poll(async () => (await geometry()).height).toBe(20);
  const initial = (await geometry()).offset;
  expect(initial).toBeGreaterThanOrEqual(0);
  expect(initial).toBeLessThan(60);
  for (const zoom of [1.5, 0.8, 1.25, 1, 1.5, 0.8, 1.25, 1]) {
    await page.evaluate((zoom) => {
      document.body.style.zoom = String(zoom);
    }, zoom);
    // Gecko silently rescales scrollTop when CSS zoom changes. Scroll back
    // to our test row before checking the subsequent height corrections.
    if (browserName === 'firefox') {
      await root.evaluate((el) => {
        el.scrollTop = 800;
      });
      await twoFrames(page);
    }
    for (const grow of [true, false]) {
      await page.evaluate(
        (grow) =>
          window.__setEditorUnsafeCSS!(
            grow ? '[data-line="38"] { min-height: 100px; }' : undefined
          ),
        grow
      );
      await expect
        .poll(async () => (await geometry()).height)
        .toBeCloseTo(grow ? 100 : 20, 1);
      await expect
        .poll(async () => Math.abs((await geometry()).offset - initial))
        .toBeLessThanOrEqual(2);
    }
  }
});

for (const kind of ['file', 'split']) {
  test(`fractional zoom keeps the ${kind} height cache sparse`, async ({
    page,
  }) => {
    await page.goto(
      '/test/e2e/fixtures/code-view-annotations.html?wrap&' +
        (kind === 'file' ? 'type=file' : 'diffStyle=split')
    );
    const root = page.locator('[data-code-view-root]');
    await root.evaluate((el) => {
      document.body.style.zoom = '1.1';
      (el as HTMLElement).style.setProperty('--diffs-line-height', '22px');
      const view = window.__codeView!;
      view.setOptions({ ...view.options, itemMetrics: { lineHeight: 22 } });
    });
    await twoFrames(page);
    for (let i = 1; i <= 10; i++) {
      await root.evaluate((el, i) => {
        el.scrollTop = (i * el.scrollHeight) / 10;
      }, i);
      await twoFrames(page);
    }
    // Only line 190 has an annotation and only line 192 wraps.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const item = window.__codeView!.getRenderedItems()[0];
          return item.type === 'file'
            ? item.instance['cache'].heights.size
            : item.instance['cache'].heightDeltas.size;
        })
      )
      .toBe(2);
  });
}

for (const [viewer, fixture, selector, last] of [
  [
    'CodeView',
    'code-view-annotations.html?type=file&wrap',
    '[data-code-view-root]',
    '[data-line="200"]',
  ],
  [
    'Virtualizer',
    'virtualizer-edit.html?wrap',
    '[data-virtualizer-root]',
    '[data-host="fourth"] [data-line="120"]',
  ],
] as const) {
  test(`${viewer} renders the last line when scrolling after a zoom change`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1050 });
    await page.goto('/test/e2e/fixtures/' + fixture);
    const root = page.locator(selector);
    await expect(root.locator('[data-line="1"]').first()).toBeVisible();
    await root.evaluate((el) => {
      el.scrollTop = 800;
    });
    await twoFrames(page);
    await root.evaluate((el) => {
      document.body.style.zoom = '1.5';
      el.scrollTop = el.scrollHeight;
    });
    // Wrapped lines and annotations can increase scrollHeight when the last rows mount.
    const lastLine = root.locator(last).first();
    await expect(lastLine).toBeAttached();
    await root.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(lastLine).toBeInViewport();
  });
}

test('reopens a scrolled view and remeasures wrapped lines at the new layout width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 950, height: 800 });

  await page.goto('/test/e2e/fixtures/code-view-hidden-root.html');
  const root = page.locator('[data-code-view-root]');
  await root.evaluate((el) => {
    (el as HTMLElement).style.width = '100%';
    window.__hiddenRoot!.scrollToLine(100);
  });
  // Look up the current row and read its box in the same browser task:
  // highlighting can replace the DOM node between layout passes.
  const row = () =>
    page.evaluate(() =>
      window.__hiddenRoot!.rows().find(([line]) => line === 100)
    );
  await expect.poll(async () => (await row())?.[2] ?? 0).toBeGreaterThan(0);
  const initial = (await row())![2];
  await page.evaluate(() => {
    window.__hiddenRoot!.hide();
    document.body.style.zoom = '1.5';
  });
  await twoFrames(page);
  expect(await page.evaluate(() => window.__hiddenRoot!.zeroHeights())).toBe(0);
  await page.evaluate(() => {
    window.__hiddenRoot!.show();
    window.__hiddenRoot!.scrollToLine(100);
  });
  await twoFrames(page);
  await expect
    .poll(async () => ((await row())?.[2] ?? 0) / 1.5)
    .toBeGreaterThan(initial);
  await expect
    .poll(async () => Math.abs((await row())?.[1] ?? Infinity) / 1.5)
    .toBeLessThanOrEqual(2);
  expect(await page.evaluate(() => window.__hiddenRoot!.zeroHeights())).toBe(0);
});

test('Virtualizer reveals a caret in a distant file with inherited zoom', async ({
  page,
}) => {
  await page.goto('/test/e2e/fixtures/virtualizer-edit.html?wrap');
  await page.evaluate(() => {
    document.body.style.zoom = '1.5';
    window.__virtualizerEdit!.getHost('third')!.scrollIntoView();
  });
  await expect(
    page.locator('[data-host=third] [data-content][contenteditable="true"]')
  ).toBeVisible();
  await page.evaluate(() => {
    const position = { line: 79, character: 0 };
    window
      .__virtualizerEdit!.getEditor('third')!
      .setSelections([{ start: position, end: position, direction: 'none' }]);
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const view = window.__virtualizerEdit!;
        const row = view
          .getHost('third')!
          .shadowRoot?.querySelector('[data-content] [data-line="80"]')
          ?.getBoundingClientRect();
        const viewport = view.root.getBoundingClientRect();
        return (
          row != null &&
          row.top >= viewport.top &&
          row.bottom <= viewport.bottom
        );
      })
    )
    .toBe(true);
});

for (const [viewer, fixture, selector] of [
  ['CodeView', 'code-view-hidden-root.html', '[data-code-view-root]'],
  ['Virtualizer', 'virtualizer-edit.html?wrap', '[data-virtualizer-root]'],
] as const) {
  test(`${viewer} skips row measurements when a resize leaves wrapping unchanged`, async ({
    page,
  }) => {
    await page.goto('/test/e2e/fixtures/' + fixture);
    const root = page.locator(selector);
    await expect(
      root.locator('[data-content] [data-line="8"]').first()
    ).toBeVisible();
    await twoFrames(page);
    const reads = await root.evaluate(async (el) => {
      const root = el as HTMLElement;
      const width = root.clientWidth;
      // Stay away from a render-window boundary at a multiple of the line height.
      const height = root.clientHeight + 7;
      const original = Element.prototype.getBoundingClientRect;
      let reads = 0;
      // The first row may be read for scroll anchoring. A row farther down
      // should only be measured if the content or rendered range changes.
      Element.prototype.getBoundingClientRect = function () {
        if (this.getAttribute('data-line') === '8') reads++;
        return original.call(this);
      };
      try {
        for (const dimension of ['height', 'width'] as const) {
          const start = dimension === 'height' ? height : width;
          for (let i = 1; i <= 12; i++) {
            root.style[dimension] = start + (i % 2) + 'px';
            await new Promise(requestAnimationFrame);
          }
        }
        return reads;
      } finally {
        Element.prototype.getBoundingClientRect = original;
      }
    });
    // Allow an asynchronous highlight or an initial range adjustment.
    expect(reads).toBeLessThanOrEqual(2);
  });
}
