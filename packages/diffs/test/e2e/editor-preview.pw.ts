import { expect, type Page, test } from '@playwright/test';

async function setup(page: Page) {
  await page.goto('/test/e2e/fixtures/index.html');
  return page.evaluateHandle(async () => {
    const entry = '/dist/index.js';
    const editEntry = '/dist/edit/index.js';
    const api: typeof import('../../src') = await import(entry);
    const { Editor }: typeof import('../../src/edit') = await import(editEntry);
    const root = document.createElement('div');
    root.style.cssText = 'height:400px;width:720px;overflow:auto';
    const input = document.createElement('input');
    document.body.replaceChildren(input, root);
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
    return { api, Editor, root, input, file, frames };
  });
}

for (const mode of ['standalone', 'standalone-diff', 'file', 'diff'] as const) {
  test(`center previews preserve focus and the latest selection in ${mode}`, async ({
    page,
  }) => {
    const fixture = await setup(page);
    const host = await fixture.evaluateHandle(
      ({ api, Editor, root, input, file }, mode) => {
        const target = file('target');
        const view = new api.CodeView({
          createEditor: (type, options, key) => new Editor(type, options, key),
        });
        const standalone = new Editor('file');
        const standaloneDiff = new Editor('file-diff');
        if (mode === 'standalone') {
          const instance = new api.File();
          instance.render({ file: target.file, containerWrapper: root });
          standalone.edit(instance);
        } else if (mode === 'standalone-diff') {
          const instance = new api.FileDiff();
          instance.render({
            oldFile: file('old').file,
            newFile: target.file,
            containerWrapper: root,
          });
          standaloneDiff.edit(instance);
        } else {
          view.setup(root);
          view.setItems([
            mode === 'file'
              ? { ...target, edit: true }
              : {
                  id: 'target',
                  type: 'diff',
                  edit: true,
                  fileDiff: api.parseDiffFromFile(
                    file('old').file,
                    target.file
                  ),
                },
            file('away'),
          ]);
        }
        const editor = () => {
          if (mode === 'standalone') return standalone;
          if (mode === 'standalone-diff') return standaloneDiff;
          const targetEditor = view.getEditor('target');
          if (targetEditor == null) throw new Error('Missing target editor');
          return targetEditor;
        };
        const jump = (number: number, preview = true) => {
          const pos = { line: number - 1, character: 0 };
          editor().setSelections(
            [{ start: pos, end: pos, direction: 'none' }],
            preview ? { preserveFocus: true, align: 'center' } : undefined
          );
        };
        input.oninput = () => jump(Number(input.value));
        const away = () =>
          view.scrollTo({
            type: 'line',
            id: 'away',
            lineNumber: 400,
            behavior: 'instant',
          });
        return { editor, view, jump, away, input };
      },
      mode
    );
    await expect(page.locator('[contenteditable=true]').first()).toBeVisible();
    if (mode === 'file' || mode === 'diff') {
      await host.evaluate((h) => h.away());
      await expect(page.locator('[contenteditable=true]')).toHaveCount(0);
    }
    const input = page.locator('input').first();
    await input.focus();
    await page.keyboard.type('250');
    await expect(input).toHaveValue('250');
    const row = page.locator('[contenteditable=true] [data-line="250"]');
    await expect(row).toBeInViewport();
    await fixture.evaluate((f) => f.frames());
    await expect(input).toBeFocused();
    expect(
      await host.evaluate(
        (h) => h.editor().getViewState().selections?.[0].end.line
      )
    ).toBe(249);
    const delta = await row.evaluate((el, { root }) => {
      const pane = root.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      return (rect.top + rect.bottom - pane.top - pane.bottom) / 2;
    }, fixture);
    expect(Math.abs(delta)).toBeLessThanOrEqual(1);
    if (mode === 'file' || mode === 'diff') {
      await host.evaluate((h) => h.away());
      await expect(page.locator('[contenteditable=true]')).toHaveCount(0);
      await host.evaluate((h) => {
        const position = h.view.getScrollTop();
        const state = h.editor().getViewState();
        h.jump(450);
        h.editor().setViewState(state);
        h.view.scrollTo({ type: 'position', position, behavior: 'instant' });
      });
      await fixture.evaluate((f) => f.frames());
      await expect(page.locator('[contenteditable=true]')).toHaveCount(0);
      await expect(input).toBeFocused();
      expect(
        await host.evaluate(
          (h) => h.editor().getViewState().selections?.[0].end.line
        )
      ).toBe(249);
    }
    await host.evaluate((h) => {
      h.jump(300);
      h.editor().focus({ preventScroll: true });
    });
    await expect(page.locator('[contenteditable=true]').first()).toBeFocused();
    await input.focus();
    await host.evaluate((h) => h.jump(310, false));
    await expect(page.locator('[contenteditable=true]').first()).toBeFocused();
    await host.evaluate((h) => h.jump(500));
    await expect(
      page.locator('[contenteditable=true] [data-line="500"]')
    ).toBeInViewport();
    await expect(page.locator('[contenteditable=true]').first()).toBeFocused();
  });
}
