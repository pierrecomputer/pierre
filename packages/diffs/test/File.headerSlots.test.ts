import { describe, expect, mock, test } from 'bun:test';

import { File, type FileContents } from '../src';
import { installDom, wait } from './domHarness';

const file: FileContents = {
  name: 'example.txt',
  contents: 'value 1\n',
};

function createSlotContent(text: string): HTMLElement {
  const element = document.createElement('span');
  element.textContent = text;
  return element;
}

async function waitForSlotText(
  container: HTMLElement,
  slot: string,
  expected: string | null
): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const element = container.querySelector(`[slot="${slot}"]`);
    if ((element?.textContent ?? null) === expected) {
      return;
    }
    await wait(10);
  }
  expect(container.querySelector(`[slot="${slot}"]`)?.textContent ?? null).toBe(
    expected
  );
}

describe('File header slots', () => {
  test('keeps the same custom header mounted across renders', async () => {
    const { cleanup } = installDom();
    const fileContainer = document.createElement('div');
    const header = createSlotContent('custom header');
    const renderCustomHeader = mock(() => header);
    const instance = new File({
      collapsed: true,
      disableErrorHandling: true,
      renderCustomHeader,
    });
    const observer = new MutationObserver(() => {});

    try {
      const props = { file, fileContainer, preventEmit: true };
      instance.render(props);
      await waitForSlotText(fileContainer, 'header-custom', 'custom header');

      const slot = fileContainer.querySelector('[slot="header-custom"]')!;
      observer.observe(slot, { childList: true });
      renderCustomHeader.mockClear();
      instance.render({ ...props, forceRender: true });

      expect(renderCustomHeader).toHaveBeenCalled();
      expect(fileContainer.querySelector('[slot="header-custom"]')).toBe(slot);
      expect(slot.firstChild).toBe(header);
      expect(observer.takeRecords()).toHaveLength(0);
    } finally {
      observer.disconnect();
      instance.cleanUp();
      cleanup();
    }
  });

  test('renders, updates, and removes the filename suffix slot', async () => {
    const { cleanup } = installDom();
    const fileContainer = document.createElement('div');
    const instance = new File({
      collapsed: true,
      disableErrorHandling: true,
      renderHeaderFilenameSuffix: () => createSlotContent('initial suffix'),
    });

    try {
      instance.render({ file, fileContainer, preventEmit: true });

      await waitForSlotText(
        fileContainer,
        'header-filename-suffix',
        'initial suffix'
      );

      instance.setOptions({
        ...instance.options,
        renderHeaderFilenameSuffix: () => createSlotContent('updated suffix'),
      });
      instance.render({
        file,
        fileContainer,
        forceRender: true,
        preventEmit: true,
      });

      await waitForSlotText(
        fileContainer,
        'header-filename-suffix',
        'updated suffix'
      );

      instance.setOptions({
        ...instance.options,
        renderHeaderFilenameSuffix: () => null,
      });
      instance.render({
        file,
        fileContainer,
        forceRender: true,
        preventEmit: true,
      });

      await waitForSlotText(fileContainer, 'header-filename-suffix', null);
    } finally {
      instance.cleanUp();
      cleanup();
    }
  });

  test('removes the filename suffix slot when a custom header is active', async () => {
    const { cleanup } = installDom();
    const fileContainer = document.createElement('div');
    const instance = new File({
      collapsed: true,
      disableErrorHandling: true,
      renderHeaderFilenameSuffix: () => createSlotContent('suffix'),
    });

    try {
      instance.render({ file, fileContainer, preventEmit: true });
      await waitForSlotText(fileContainer, 'header-filename-suffix', 'suffix');

      instance.setOptions({
        ...instance.options,
        renderCustomHeader: () => createSlotContent('custom header'),
      });
      instance.render({
        file,
        fileContainer,
        forceRender: true,
        preventEmit: true,
      });

      await waitForSlotText(fileContainer, 'header-filename-suffix', null);
      await waitForSlotText(fileContainer, 'header-custom', 'custom header');
    } finally {
      instance.cleanUp();
      cleanup();
    }
  });
});
