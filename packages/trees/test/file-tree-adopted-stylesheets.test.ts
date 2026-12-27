import { describe, expect, test } from 'bun:test';

import { serializeFileTreeSsrPayload } from '../src/ssr';
import { flushDom, installDom } from './helpers/dom';
import { loadFileTree, loadPreloadFileTree } from './helpers/loadFileTree';
import { getItemButton } from './helpers/renderHarness';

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
  const originalSheet = Reflect.get(globalThis, 'CSSStyleSheet');
  const sheets = new WeakMap<ShadowRoot, FakeStyleSheet[]>();
  Reflect.set(globalThis, 'CSSStyleSheet', FakeStyleSheet);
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
    Reflect.set(globalThis, 'CSSStyleSheet', originalSheet);
  };
}

function adoptedText(shadowRoot: ShadowRoot | null | undefined): string[] {
  return (
    (shadowRoot?.adoptedStyleSheets ?? []) as unknown as FakeStyleSheet[]
  ).map((sheet) => sheet.text);
}

const UNSAFE_CSS = '[data-item-path="README.md"] { color: rgb(255 0 0); }';

describe('file-tree adopted stylesheets', () => {
  test('render adds unsafeCSS and the focus guide as adopted sheets, not <style> elements', async () => {
    const { cleanup, dom } = installDom();
    const uninstall = installAdoptedStyleSheets();
    try {
      const FileTree = await loadFileTree();
      const containerWrapper = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(containerWrapper);
      const fileTree = new FileTree({
        flattenEmptyDirectories: false,
        initialExpandedPaths: ['src/lib/'],
        paths: ['README.md', 'src/index.ts', 'src/lib/util.ts'],
        unsafeCSS: UNSAFE_CSS,
        initialVisibleRowCount: 120 / 30,
      });

      fileTree.render({ containerWrapper });
      const shadowRoot = fileTree.getFileTreeContainer()?.shadowRoot;
      getItemButton(shadowRoot, dom, 'src/lib/util.ts').focus();
      await flushDom();

      expect(shadowRoot?.querySelector('style')).toBeNull();
      const sheets = adoptedText(shadowRoot);
      expect(sheets.filter((text) => text.includes(UNSAFE_CSS))).toHaveLength(
        1
      );
      expect(sheets.join('\n')).toContain(
        '[data-item-section="spacing-item"][data-ancestor-path="src/lib/"]'
      );
      // The core sheet stays last, like before the tree added others.
      expect(sheets.at(-1)).toContain('@layer base {');

      fileTree.cleanUp();
      expect(adoptedText(shadowRoot).join('\n')).not.toContain(
        'data-ancestor-path'
      );
    } finally {
      uninstall();
      cleanup();
    }
  });

  test('hydration keeps the server-rendered <style> elements', async () => {
    const { cleanup, dom } = installDom();
    const uninstall = installAdoptedStyleSheets();
    try {
      const FileTree = await loadFileTree();
      const preloadFileTree = await loadPreloadFileTree();
      const options = {
        flattenEmptyDirectories: true,
        id: 'pst-adopted-hydration',
        paths: ['README.md'],
        unsafeCSS: UNSAFE_CSS,
        initialVisibleRowCount: 120 / 30,
      } satisfies ConstructorParameters<typeof FileTree>[0];
      const mount = dom.window.document.createElement('div');
      mount.innerHTML = serializeFileTreeSsrPayload(
        preloadFileTree(options, { nonce: 'abc123' }),
        'dom'
      );
      dom.window.document.body.appendChild(mount);
      const host = mount.querySelector('file-tree-container');
      if (!(host instanceof dom.window.HTMLElement)) {
        throw new Error('expected SSR host');
      }

      const fileTree = new FileTree(options);
      fileTree.hydrate({ fileTreeContainer: host });
      await flushDom();

      const unsafeStyles = host.shadowRoot?.querySelectorAll(
        'style[data-file-tree-unsafe-css]'
      );
      expect(unsafeStyles?.length).toBe(1);
      expect(unsafeStyles?.[0]?.getAttribute('nonce')).toBe('abc123');
      expect(adoptedText(host.shadowRoot).join('\n')).not.toContain(UNSAFE_CSS);

      fileTree.cleanUp();
    } finally {
      uninstall();
      cleanup();
    }
  });
});

describe('preloadFileTree nonce', () => {
  test('writes the nonce on every <style> element, including the focus guide', async () => {
    const preloadFileTree = await loadPreloadFileTree();
    const { shadowHtml } = preloadFileTree(
      {
        initialExpansion: 'open',
        initialSelectedPaths: ['src/lib/util.ts'],
        paths: ['src/lib/util.ts'],
        unsafeCSS: UNSAFE_CSS,
      },
      { nonce: 'abc"123' }
    );

    const tags = shadowHtml.match(/<style\b[^>]*>/g) ?? [];
    expect(tags.some((tag) => tag.includes('data-file-tree-style'))).toBe(true);
    expect(tags.some((tag) => tag.includes('data-file-tree-unsafe-css'))).toBe(
      true
    );
    expect(tags.some((tag) => tag.includes('data-file-tree-guide-style'))).toBe(
      true
    );
    for (const tag of tags) {
      expect(tag).toContain('nonce="abc&quot;123"');
    }
  });

  test('writes no nonce when none is given', async () => {
    const preloadFileTree = await loadPreloadFileTree();
    const { shadowHtml } = preloadFileTree({ paths: ['README.md'] });

    expect(shadowHtml).not.toContain('nonce=');
  });
});
