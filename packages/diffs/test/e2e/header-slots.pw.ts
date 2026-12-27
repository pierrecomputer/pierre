import { expect, test } from '@playwright/test';

test('updates header text only when the rendered content changes', async ({
  page,
}) => {
  await page.goto('/test/e2e/fixtures/index.html');
  const result = await page.evaluate(async () => {
    const entry = '/dist/index.js';
    const api: typeof import('../../src') = await import(entry);
    await api.preloadHighlighter({ themes: ['pierre-dark'], langs: [] });

    const label = document.createElement('span');
    label.textContent = 'ready';
    let content: Element | string | number = label;
    const instance = new api.File({
      theme: 'pierre-dark',
      collapsed: true,
      renderHeaderMetadata: () => content,
    });
    const file = { name: 'example.txt', contents: 'value\n' };
    const fileContainer = document.createElement('div');
    const props = { file, fileContainer, forceRender: true };
    instance.render(props);

    const slot = fileContainer.querySelector('[slot="header-metadata"]');
    if (slot == null) throw new Error('Missing header metadata');
    const observer = new MutationObserver(() => {});
    observer.observe(slot, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    const update = (next: string | number) => {
      content = next;
      instance.render(props);
      return {
        html: slot.innerHTML,
        changed: observer.takeRecords().length > 0,
      };
    };

    try {
      return [
        update('ready'),
        update('ready'),
        update(0),
        update('0'),
        update('\r\na\rb\n\n'),
        update('\na\nb\n\n'),
        update('ab'),
        update(''),
        update(''),
      ];
    } finally {
      observer.disconnect();
      instance.cleanUp();
    }
  });

  expect(result).toEqual([
    { html: 'ready', changed: true },
    { html: 'ready', changed: false },
    { html: '0', changed: true },
    { html: '0', changed: false },
    { html: '<br>a<br>b<br><br>', changed: true },
    { html: '<br>a<br>b<br><br>', changed: false },
    { html: 'ab', changed: true },
    { html: '', changed: true },
    { html: '', changed: false },
  ]);
});
