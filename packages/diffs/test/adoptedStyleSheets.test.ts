import { afterAll, describe, expect, test } from 'bun:test';

import {
  DEFAULT_THEMES,
  disposeHighlighter,
  File,
  FileDiff,
  parseDiffFromFile,
} from '../src';
import { preloadFile, preloadMultiFileDiff } from '../src/ssr';
import { ShadowStyle } from '../src/utils/shadowStyle';
import { installDom, wait } from './domHarness';
import { mockFiles } from './mocks';

afterAll(async () => {
  await disposeHighlighter();
});

// jsdom doesn't have constructed stylesheets, so this fakes one and keeps the
// last text it was given.
class FakeStyleSheet {
  text = '';

  replaceSync(text: string): void {
    this.text = text;
  }
}

// Adds CSSStyleSheet and adoptedStyleSheets to the jsdom from installDom.
// Returns a function that removes them again.
function installAdoptedStyleSheets(): () => void {
  const originalSheet = window.CSSStyleSheet;
  const sheets = new WeakMap<ShadowRoot, FakeStyleSheet[]>();
  Reflect.set(window, 'CSSStyleSheet', FakeStyleSheet);
  Object.defineProperty(ShadowRoot.prototype, 'adoptedStyleSheets', {
    configurable: true,
    get(this: ShadowRoot) {
      return sheets.get(this) ?? [];
    },
    set(this: ShadowRoot, value: FakeStyleSheet[]) {
      sheets.set(this, value);
    },
  });
  return () => {
    Reflect.deleteProperty(ShadowRoot.prototype, 'adoptedStyleSheets');
    Reflect.set(window, 'CSSStyleSheet', originalSheet);
  };
}

function adoptedText(shadowRoot: ShadowRoot): string[] {
  return (shadowRoot.adoptedStyleSheets as unknown as FakeStyleSheet[]).map(
    (sheet) => sheet.text
  );
}

async function waitForAdoptedText(
  shadowRoot: ShadowRoot,
  expected: string
): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (adoptedText(shadowRoot).some((text) => text.includes(expected))) {
      return;
    }
    await wait(10);
  }
  throw new Error(`Timed out waiting for an adopted sheet with ${expected}`);
}

const UNSAFE_CSS = '[data-line] { outline: 1px solid red; }';

describe('adopted stylesheets', () => {
  test('reuses an existing style in an iframe shadow root', () => {
    const { cleanup } = installDom();
    try {
      const frame = document.body.appendChild(document.createElement('iframe'));
      const doc = frame.contentDocument!;
      const root = doc.createElement('div').attachShadow({ mode: 'open' });
      const element = root.appendChild(doc.createElement('style'));
      element.setAttribute('data-unsafe-css', '');
      ShadowStyle.upsert(undefined, root, 'data-unsafe-css', UNSAFE_CSS);
      expect(element.textContent).toBe(UNSAFE_CSS);
      expect(root.childElementCount).toBe(1);
    } finally {
      cleanup();
    }
  });

  test('falls back when the root rejects a new sheet but accepts an empty list', () => {
    const { cleanup } = installDom();
    const uninstall = installAdoptedStyleSheets();
    try {
      const root = document.createElement('div').attachShadow({ mode: 'open' });
      const attempts: number[] = [];
      Object.defineProperty(root, 'adoptedStyleSheets', {
        get: () => [],
        set(sheets: CSSStyleSheet[]) {
          attempts.push(sheets.length);
          if (sheets.length > 0) throw new Error('Cannot adopt this sheet');
        },
      });
      const style = ShadowStyle.upsert(
        undefined,
        root,
        'data-unsafe-css',
        UNSAFE_CSS
      );
      expect(attempts).toEqual([1]);
      expect(root.querySelector('style[data-unsafe-css]')?.textContent).toBe(
        UNSAFE_CSS
      );
      expect(ShadowStyle.find(root, 'data-unsafe-css')).toBe(style);
    } finally {
      uninstall();
      cleanup();
    }
  });

  test('File adds theme and unsafe CSS as adopted sheets, not <style> elements', async () => {
    const { cleanup } = installDom();
    const uninstall = installAdoptedStyleSheets();
    let instance: File | undefined;
    try {
      const fileContainer = document.createElement('div');
      instance = new File({
        disableErrorHandling: true,
        disableFileHeader: true,
        theme: DEFAULT_THEMES,
        themeType: 'light',
        unsafeCSS: UNSAFE_CSS,
      });
      instance.render({
        file: { name: 'example.ts', contents: 'const value = 1;\n' },
        fileContainer,
        deferManagers: true,
        preventEmit: true,
      });

      const shadowRoot = fileContainer.shadowRoot;
      if (shadowRoot == null) {
        throw new Error('File did not attach a shadow root');
      }
      await waitForAdoptedText(shadowRoot, 'color-scheme: light;');

      expect(shadowRoot.querySelector('style[data-theme-css]')).toBeNull();
      expect(shadowRoot.querySelector('style[data-unsafe-css]')).toBeNull();
      expect(
        adoptedText(shadowRoot).filter((text) => text.includes(UNSAFE_CSS))
      ).toHaveLength(1);

      const sheetCount = shadowRoot.adoptedStyleSheets.length;
      instance.setThemeType('dark');
      expect(shadowRoot.adoptedStyleSheets).toHaveLength(sheetCount);
      expect(adoptedText(shadowRoot).join('\n')).toContain(
        'color-scheme: dark;'
      );
      expect(adoptedText(shadowRoot).join('\n')).not.toContain(
        'color-scheme: light;'
      );
    } finally {
      instance?.cleanUp();
      uninstall();
      cleanup();
    }
  });

  test('FileDiff adds theme and unsafe CSS as adopted sheets, not <style> elements', async () => {
    const { cleanup } = installDom();
    const uninstall = installAdoptedStyleSheets();
    let instance: FileDiff | undefined;
    try {
      const fileContainer = document.createElement('div');
      instance = new FileDiff({
        disableErrorHandling: true,
        disableFileHeader: true,
        theme: DEFAULT_THEMES,
        themeType: 'light',
        unsafeCSS: UNSAFE_CSS,
      });
      instance.render({
        fileContainer,
        fileDiff: parseDiffFromFile(
          { name: 'example.ts', contents: 'const value = 1;\n' },
          { name: 'example.ts', contents: 'const value = 2;\n' }
        ),
        deferManagers: true,
        preventEmit: true,
      });

      const shadowRoot = fileContainer.shadowRoot;
      if (shadowRoot == null) {
        throw new Error('FileDiff did not attach a shadow root');
      }
      await waitForAdoptedText(shadowRoot, 'color-scheme: light;');

      expect(shadowRoot.querySelector('style[data-theme-css]')).toBeNull();
      expect(shadowRoot.querySelector('style[data-unsafe-css]')).toBeNull();
      expect(adoptedText(shadowRoot).join('\n')).toContain(UNSAFE_CSS);
    } finally {
      instance?.cleanUp();
      uninstall();
      cleanup();
    }
  });
});

describe('preload nonce', () => {
  const STYLE_TAG = /<style\b[^>]*>/g;

  test('preloadFile writes the nonce on every <style> element', async () => {
    const { prerenderedHTML } = await preloadFile({
      file: mockFiles.file1,
      options: { theme: 'pierre-dark', unsafeCSS: UNSAFE_CSS },
      nonce: 'abc123',
    });

    const tags = prerenderedHTML.match(STYLE_TAG) ?? [];
    expect(tags.length).toBeGreaterThanOrEqual(3);
    for (const tag of tags) {
      expect(tag).toContain('nonce="abc123"');
    }
  });

  test('preloadMultiFileDiff writes the nonce on every <style> element', async () => {
    const { prerenderedHTML } = await preloadMultiFileDiff({
      oldFile: { name: 'example.ts', contents: 'const value = 1;\n' },
      newFile: { name: 'example.ts', contents: 'const value = 2;\n' },
      options: { theme: 'pierre-dark', unsafeCSS: UNSAFE_CSS },
      nonce: 'abc123',
    });

    const tags = prerenderedHTML.match(STYLE_TAG) ?? [];
    expect(tags.length).toBeGreaterThanOrEqual(3);
    for (const tag of tags) {
      expect(tag).toContain('nonce="abc123"');
    }
  });

  test('preloadFile writes no nonce when none is given', async () => {
    const { prerenderedHTML } = await preloadFile({
      file: mockFiles.file1,
      options: { theme: 'pierre-dark' },
    });

    expect(prerenderedHTML).not.toContain('nonce=');
  });
});
