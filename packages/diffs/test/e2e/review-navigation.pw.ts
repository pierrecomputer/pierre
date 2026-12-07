import { expect, type Page, test } from '@playwright/test';

import type { ScrollAnchor } from '../../src';

async function setup(page: Page) {
  await page.goto('/test/e2e/fixtures/index.html');
  return page.evaluateHandle(async () => {
    const entry = '/dist/index.js';
    const api: typeof import('../../src') = await import(entry);
    await api.preloadHighlighter({
      themes: api.getThemes(api.DEFAULT_THEMES),
      langs: [],
    });
    const root = document.createElement('div');
    root.style.cssText = 'height:400px;width:720px;overflow:auto';
    document.body.replaceChildren(root);
    const file = (id: string, count = 800, suffix = '') => ({
      id,
      type: 'file' as const,
      file: {
        name: id + '.txt',
        contents: Array.from(
          { length: count },
          (_, i) => id + i + suffix + '\n'
        ).join(''),
      },
    });
    const frames = async (count = 4) => {
      while (count-- > 0) await new Promise(requestAnimationFrame);
    };
    return { api, root, file, frames };
  });
}

for (const [layout, side, zoom] of [
  ['file', undefined, 1],
  ['file', undefined, 1.25],
  ['split', 'additions', 1],
  ['split', 'deletions', 1],
  ['unified', 'additions', 1],
  ['unified', 'deletions', 1],
] as const) {
  test(`resume wrapped ${layout} ${side ?? ''} at ${zoom} zoom`, async ({
    page,
  }) => {
    const fixture = await setup(page);
    const result = await fixture.evaluate(
      async ({ root, api, file, frames }, { layout, side, zoom }) => {
        root.style.zoom = String(zoom);
        const target = file('target', 800, ' long text'.repeat(15));
        const item =
          layout === 'file'
            ? target
            : {
                id: 'target',
                type: 'diff' as const,
                fileDiff: api.parseDiffFromFile(
                  side === 'deletions' ? target.file : file('old', 20).file,
                  side === 'additions' ? target.file : file('new', 20).file
                ),
              };
        const inserted = file('inserted', 300);
        const mount = (initialScroll?: ScrollAnchor) => {
          const view = new api.CodeView({
            initialScroll,
            overflow: 'wrap',
            stickyHeaders: true,
            diffStyle: layout === 'file' ? 'split' : layout,
          });
          view.setup(root);
          view.setItems([
            initialScroll == null ? file('above', 50) : inserted,
            item,
          ]);
          return view;
        };
        let view = mount();
        await frames();
        view.scrollTo({
          type: 'line',
          id: 'target',
          lineNumber: 640,
          side,
          align: 'start',
          offset: 23,
          behavior: 'instant',
        });
        await frames(10);
        const saved = view.captureScrollAnchor();
        if (saved.type !== 'line') throw Error(JSON.stringify(saved));
        const offset = () => {
          const el = view
            .getRenderedItems()
            .find((i) => i.id === 'target')
            ?.element.shadowRoot?.querySelector(
              '[data-line="' + saved.lineNumber + '"][data-line-type]'
            );
          if (el == null)
            throw Error('Saved row missing: ' + JSON.stringify(saved));
          return (
            (el.getBoundingClientRect().top -
              root.getBoundingClientRect().top) /
            zoom
          );
        };
        const before = offset();
        view.cleanUp();
        view = mount(saved);
        await frames(1);
        const first = offset();
        await frames(8);
        const after = offset();
        view.setItems([file('extra'), inserted, item]);
        await frames();
        return { saved, before, first, after, inserted: offset() };
      },
      { layout, side, zoom }
    );
    expect(result.saved.side).toBe(side);
    expect(Math.abs(result.inserted - result.after)).toBeLessThanOrEqual(1);
    for (const offset of [result.first, result.after]) {
      expect(
        Math.abs(offset - result.before),
        JSON.stringify(result)
      ).toBeLessThanOrEqual(1);
    }
  });
}

for (const initialScroll of [
  { type: 'position', position: 400 },
  {
    type: 'line',
    id: 'target',
    lineNumber: 640,
    side: undefined,
    viewportOffset: 75,
  },
] as const) {
  test(`a hidden mount preserves the initial ${initialScroll.type} anchor`, async ({
    page,
  }) => {
    const fixture = await setup(page);
    const offset = await fixture.evaluate(
      async ({ api, root, file, frames }, initialScroll) => {
        root.style.display = 'none';
        const view = new api.CodeView({ initialScroll });
        view.setup(root);
        view.setItems([file('target')]);
        await frames();
        if (view.getRenderedItems().length > 0) {
          throw new Error('Rendered items while the pane was hidden');
        }
        root.style.display = 'block';
        await frames();
        if (initialScroll.type === 'position') return root.scrollTop;
        const row = view
          .getRenderedItems()[0]
          ?.element.shadowRoot?.querySelector('[data-line="640"]');
        if (row == null) throw new Error('Missing line 640');
        return (
          row.getBoundingClientRect().top - root.getBoundingClientRect().top
        );
      },
      initialScroll
    );
    expect(offset).toBe(initialScroll.type === 'position' ? 400 : 75);
  });
}

test('a pending restore follows a renamed item even if its old ID is reused', async ({
  page,
}) => {
  const fixture = await setup(page);
  const result = await fixture.evaluate(async ({ api, root, file, frames }) => {
    const initialScroll = {
      type: 'item' as const,
      id: 'target',
      viewportOffset: 0,
    };
    root.style.display = 'none';
    const view = new api.CodeView({ initialScroll });
    view.setup(root);
    view.setItems([file('above'), file('target')]);
    await frames();
    view.updateItemId('target', 'renamed');
    view.addItem(file('target'));
    root.style.display = 'block';
    await frames();
    return { savedId: initialScroll.id, restored: view.captureScrollAnchor() };
  });
  expect(result.savedId).toBe('target');
  expect(result.restored).toEqual({
    type: 'item',
    id: 'renamed',
    viewportOffset: 0,
  });
});

test('hiding a pane preserves the last rendered anchor', async ({ page }) => {
  const fixture = await setup(page);
  const captures = await fixture.evaluate(
    async ({ api, root, file, frames }) => {
      const header = document.createElement('div');
      header.style.height = '1000px';
      const view = new api.CodeView({ renderCodeViewHeader: () => header });
      view.setup(root);
      view.setItems([file('target')]);
      await frames();
      const captures = [];
      for (const position of [400, 950, 3000]) {
        view.scrollTo({ type: 'position', position });
        await frames();
        const visible = view.captureScrollAnchor();
        root.style.display = 'none';
        await frames();
        captures.push({ visible, hidden: view.captureScrollAnchor() });
        root.style.display = 'block';
        await frames();
      }
      return captures;
    }
  );
  expect(captures.map(({ visible }) => visible.type)).toEqual([
    'position',
    'item',
    'line',
  ]);
  for (const { visible, hidden } of captures) {
    expect(hidden).toEqual(visible);
  }
});

test('list updates while hidden keep the same row when the pane reopens', async ({
  page,
}) => {
  const fixture = await setup(page);
  const result = await fixture.evaluate(async ({ api, root, file, frames }) => {
    const above = file('above');
    const target = file('target');
    const view = new api.CodeView({ stickyHeaders: true });
    view.setup(root);
    view.setItems([above, target]);
    await frames();
    view.scrollTo({
      type: 'line',
      id: 'target',
      lineNumber: 640,
      align: 'start',
    });
    await frames();
    const saved = view.captureScrollAnchor();
    const captures = [];
    for (const items of [[file('first'), above, target], [target]]) {
      root.style.display = 'none';
      await frames();
      view.setItems(items);
      await frames();
      captures.push(view.captureScrollAnchor());
      view.setItems([file('extra'), ...items]);
      await frames();
      captures.push(view.captureScrollAnchor());
      root.style.display = 'block';
      await frames();
      captures.push(view.captureScrollAnchor());
      const row = view
        .getRenderedItems()
        .find((item) => item.id === 'target')
        ?.element.shadowRoot?.querySelector('[data-line="640"]');
      if (row == null)
        throw new Error('Missing line 640 after showing the pane');
    }
    return { saved, captures };
  });
  expect(result.saved).toMatchObject({
    type: 'line',
    id: 'target',
    lineNumber: 640,
  });
  for (const anchor of result.captures) expect(anchor).toEqual(result.saved);
});

test('a brief hide between resize notifications preserves the initial scroll', async ({
  page,
}) => {
  const fixture = await setup(page);
  const position = await fixture.evaluate(
    async ({ api, root, file, frames }) => {
      const view = new api.CodeView({
        initialScroll: { type: 'position', position: 400 },
      });
      view.setup(root);
      await frames();
      root.style.display = 'none';
      view.addItem(file('target'));
      view.render(true);
      root.style.display = 'block';
      await frames();
      return root.scrollTop;
    }
  );
  expect(position).toBe(400);
});

test('captured anchors restore the same viewport with sticky headers', async ({
  page,
}) => {
  const fixture = await setup(page);
  const { results, headerOffset } = await fixture.evaluate(
    async ({ api, root, frames, file }) => {
      const spacer = () => {
        const el = document.createElement('div');
        el.style.height = '1000px';
        return el;
      };
      const view = new api.CodeView({
        stickyHeaders: true,
        renderCodeViewHeader: spacer,
        renderCodeViewFooter: spacer,
      });
      view.setup(root);
      view.setItems([file('target')]);
      await frames();
      const nearBottom = root.scrollHeight - root.clientHeight - 1;
      const results = [];
      for (const position of [400, 950, 3000, nearBottom]) {
        root.scrollTop = position;
        await frames();
        const saved = view.captureScrollAnchor();
        view.scrollTo({ type: 'position', position: 400 });
        await frames();
        const regular = root.scrollTop;
        view.scrollToAnchor(saved);
        await frames();
        results.push({
          position,
          saved,
          regular,
          restored: root.scrollTop,
          atAnchor: view.isAtScrollAnchor(saved),
        });
      }
      return { results, headerOffset: view.getStickyHeaderOffset() };
    }
  );
  expect(results.map(({ saved }) => saved.type)).toEqual([
    'position',
    'item',
    'line',
    'position',
  ]);
  for (const result of results) {
    expect(result.regular).toBe(400 - headerOffset);
    expect(result.restored).toBe(result.position);
    expect(result.atAnchor).toBe(true);
  }
});

test('a pixel position waits for the first items and applies only once', async ({
  page,
}) => {
  const fixture = await setup(page);
  const result = await fixture.evaluate(async ({ api, root, file, frames }) => {
    const initialScroll = { type: 'position' as const, position: 400 };
    const view = new api.CodeView({ initialScroll });
    view.setup(root);
    view.setItems([]);
    await frames();
    view.addItem(file('first'));
    await frames(1);
    const first = root.scrollTop;
    const atPosition = view.isAtScrollAnchor(initialScroll);
    view.scrollToAnchor({ type: 'position', position: 125 }, 'instant');
    await frames();
    view.addItem(file('second'));
    await frames();
    return { first, atPosition, after: root.scrollTop };
  });
  expect(result).toEqual({ first: 400, atPosition: true, after: 125 });
});

for (const change of ['append', 'grow', 'manual scroll'] as const) {
  test(`pending pixel position with ${change}`, async ({ page }) => {
    const fixture = await setup(page);
    const result = await fixture.evaluate(
      async ({ api, root, file, frames }, change) => {
        const view = new api.CodeView({
          initialScroll: { type: 'position', position: 5000 },
        });
        view.setup(root);
        view.setItems([file('first', 100)]);
        await frames();
        const range = root.scrollHeight - root.clientHeight;
        const before = root.scrollTop;
        if (change === 'manual scroll') {
          root.scrollTop = 120;
          await frames();
        }
        if (change === 'grow')
          view.updateItem({ ...file('first'), version: 1 });
        else view.addItem(file('second'));
        await frames();
        return { range, before, after: root.scrollTop };
      },
      change
    );
    expect(result.range).toBeGreaterThan(120);
    expect(result.range).toBeLessThan(5000);
    expect(result.before).toBe(0);
    expect(result.after).toBe(change === 'manual scroll' ? 120 : 5000);
  });
}

for (const scenario of ['ready', 'grow', 'manual scroll'] as const) {
  test(`pixel restore with only a header and footer: ${scenario}`, async ({
    page,
  }) => {
    const fixture = await setup(page);
    const result = await fixture.evaluate(
      async ({ api, root, frames }, scenario) => {
        const header = document.createElement('div');
        const footer = document.createElement('div');
        header.style.height = '550px';
        footer.style.height = scenario === 'ready' ? '350px' : '50px';
        const view = new api.CodeView({
          initialScroll: { type: 'position', position: 400 },
          renderCodeViewHeader: () => header,
          renderCodeViewFooter: () => footer,
        });
        view.setup(root);
        await frames();
        const before = root.scrollTop;
        if (scenario === 'manual scroll') {
          root.scrollTop = 120;
          await frames();
        }
        footer.style.height = '350px';
        await frames();
        return {
          before,
          after: root.scrollTop,
          anchor: view.captureScrollAnchor(),
        };
      },
      scenario
    );
    expect(result.before).toBe(scenario === 'ready' ? 400 : 0);
    expect(result.after).toBe(scenario === 'manual scroll' ? 120 : 400);
    expect(result.anchor).toEqual({ type: 'position', position: result.after });
  });
}

test('an overestimated height clamps the initial position without retrying', async ({
  page,
}) => {
  const fixture = await setup(page);
  const result = await fixture.evaluate(async ({ api, root, file, frames }) => {
    const view = new api.CodeView({
      initialScroll: { type: 'position', position: 200 },
      overflow: 'wrap',
      itemMetrics: { lineHeight: 32 },
    });
    view.setup(root);
    view.setItems([file('short', 20)]);
    await frames();
    const before = root.scrollTop;
    const range = root.scrollHeight - root.clientHeight;
    view.addItem(file('next', 30));
    await frames();
    return {
      before,
      range,
      after: root.scrollTop,
      grownRange: root.scrollHeight - root.clientHeight,
    };
  });
  expect(result.range).toBeGreaterThan(0);
  expect(result.range).toBeLessThan(200);
  expect(result.before).toBe(result.range);
  expect(result.grownRange).toBeGreaterThanOrEqual(200);
  expect(result.after).toBe(result.before);
});

test('late targets wait until arrival unless the user or host takes over', async ({
  page,
}) => {
  const fixture = await setup(page);
  for (const cancel of [
    'none',
    'append',
    'missing item',
    'wheel',
    'native',
    'jump',
    'host',
  ] as const) {
    const result = await fixture.evaluate(
      async ({ api, file, root, frames }, cancel) => {
        const view = new api.CodeView({
          initialScroll: { type: 'item', id: 'late', viewportOffset: 50 },
        });
        const first = file('first');
        view.setup(root);
        view.setItems([first]);
        await frames();
        const top = view.captureScrollAnchor();
        if (cancel === 'wheel') {
          root.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 }));
          root.scrollTop = 120;
        } else if (cancel === 'native') root.scrollTop = 120;
        else if (cancel === 'jump')
          view.scrollTo({
            type: 'position',
            position: 200,
            behavior: 'instant',
          });
        else if (cancel === 'missing item')
          view.scrollToAnchor({
            type: 'item',
            id: 'missing',
            viewportOffset: 0,
          });
        else if (cancel === 'host') view.cancelScroll();
        await frames();
        if (cancel === 'append') view.addItem(file('late'));
        else view.setItems([first, file('late')]);
        await frames();
        const itemTop = view.getTopForItem('late');
        if (itemTop == null) throw new Error('Missing late item');
        const offset = itemTop - root.scrollTop;
        const position = root.scrollTop;
        view.cleanUp();
        return { top, offset, position };
      },
      cancel
    );
    expect(result.top).toEqual({ type: 'position', position: 0 });
    if (cancel === 'none' || cancel === 'append' || cancel === 'missing item')
      expect(result.offset).toBeCloseTo(50, 0);
    else
      expect(result.position).toBe(
        cancel === 'wheel' || cancel === 'native'
          ? 120
          : cancel === 'jump'
            ? 200
            : 0
      );
  }
});

test('a resumed row stays put when a comment above it grows', async ({
  page,
}) => {
  const fixture = await setup(page);
  const offsets = await fixture.evaluate(
    async ({ api, root, file, frames }) => {
      const annotation = document.createElement('div');
      annotation.style.height = '40px';
      const initialScroll = {
        type: 'line' as const,
        id: 'target',
        lineNumber: 640,
        side: undefined,
        viewportOffset: 75,
      };
      const view = new api.CodeView({
        initialScroll,
        renderAnnotation: () => annotation,
      });
      initialScroll.lineNumber = 50;
      view.setup(root);
      view.setItems([
        { ...file('target'), annotations: [{ lineNumber: 637 }] },
      ]);
      await frames(10);
      const offset = () => {
        const el = view
          .getRenderedItems()[0]
          ?.element.shadowRoot?.querySelector('[data-line="640"]');
        if (el == null) throw new Error('Missing line 640');
        return (
          el.getBoundingClientRect().top - root.getBoundingClientRect().top
        );
      };
      const before = offset();
      if (!annotation.isConnected) throw Error('Missing annotation');
      annotation.style.height = '150px';
      await frames(8);
      return [before, offset()];
    }
  );
  for (const offset of offsets)
    expect(Math.abs(offset - 75)).toBeLessThanOrEqual(1);
});

for (const kind of ['collapsed file', 'short diff', 'short file'] as const) {
  test(`startup and live restore use the same fallback for a ${kind}`, async ({
    page,
  }) => {
    const fixture = await setup(page);
    const offsets = await fixture.evaluate(
      async ({ api, root, file, frames }, kind) => {
        const anchor: ScrollAnchor = {
          type: 'line',
          id: 'target',
          lineNumber: 640,
          side: undefined,
          viewportOffset: 75,
        };
        const short = file('target', 10);
        short.file.contents = short.file.contents.trimEnd();
        const target =
          kind === 'short diff'
            ? {
                type: 'diff' as const,
                id: 'target',
                fileDiff: api.parseDiffFromFile(
                  file('old', 10).file,
                  file('new', 10).file
                ),
              }
            : { ...short, collapsed: kind === 'collapsed file' };
        const view = new api.CodeView({
          initialScroll: anchor,
          stickyHeaders: true,
        });
        view.setup(root);
        view.setItems([file('above'), target, file('below')]);
        await frames();
        const offset = () => {
          if (kind === 'short file') {
            const row = view
              .getRenderedItems()
              .find((item) => item.id === 'target')
              ?.element.shadowRoot?.querySelector('[data-line="10"]');
            if (row == null) throw new Error('Missing last line');
            return (
              row.getBoundingClientRect().top - root.getBoundingClientRect().top
            );
          }
          const top = view.getTopForItem('target');
          if (top == null) throw new Error('Missing target');
          return top - root.scrollTop;
        };
        const startup = offset();
        view.scrollTo({ type: 'position', position: 0 });
        await frames();
        view.scrollToAnchor(anchor);
        await frames();
        return {
          startup,
          live: offset(),
          atAnchor: view.isAtScrollAnchor(anchor),
        };
      },
      kind
    );
    expect(offsets).toEqual({ startup: 75, live: 75, atAnchor: true });
  });
}

test('a collapsed item restores its header and a short review clamps at the top', async ({
  page,
}) => {
  const fixture = await setup(page);
  const result = await fixture.evaluate(async ({ api, root, file, frames }) => {
    const initialScroll = {
      type: 'line' as const,
      id: 'target',
      lineNumber: 640,
      side: undefined,
      viewportOffset: 75,
    };
    const view = new api.CodeView({ initialScroll });
    view.setup(root);
    const target = { ...file('target'), collapsed: true };
    view.setItems([file('above'), target, file('below')]);
    await frames(10);
    const itemTop = view.getTopForItem('target');
    if (itemTop == null) throw new Error('Missing target item');
    const offset = itemTop - root.scrollTop;
    view.cleanUp();
    const short = new api.CodeView({ initialScroll });
    short.setup(root);
    short.setItems([target]);
    await frames();
    return { offset, top: short.captureScrollAnchor() };
  });
  expect(result.offset).toBeCloseTo(75, 0);
  expect(result.top).toEqual({ type: 'position', position: 0 });
});
