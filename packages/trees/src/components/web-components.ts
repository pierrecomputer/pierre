import { FILE_TREE_STYLE_ATTRIBUTE, FILE_TREE_TAG_NAME } from '../constants';
import rawStyles from '../style.css?inline';
import { wrapCoreCSS } from '../utils/cssWrappers';
import { ensureMeasuredScrollbarGutter } from '../utils/scrollbarGutter';

// WebKit can crash on row attribute changes when multiple shadow roots
// share a sheet with nested selectors. Reuse the sheet only within its host.
const sheets = new WeakMap<ShadowRoot, CSSStyleSheet>();

export function ensureFileTreeStyles(shadowRoot: ShadowRoot): void {
  const hasReplaceSync =
    typeof CSSStyleSheet !== 'undefined' &&
    typeof (CSSStyleSheet.prototype as { replaceSync?: unknown })
      .replaceSync === 'function';

  const canAdopt = hasReplaceSync && 'adoptedStyleSheets' in shadowRoot;

  if (canAdopt) {
    let sheet = sheets.get(shadowRoot);
    if (sheet == null) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(wrapCoreCSS(rawStyles));
      sheets.set(shadowRoot, sheet);
    }
    let adopted = false;
    try {
      // Keep the other adopted sheets (from `setShadowStyle`), with the core
      // sheet last like it's always been.
      const core = sheet;
      shadowRoot.adoptedStyleSheets = [
        ...shadowRoot.adoptedStyleSheets.filter((other) => other !== core),
        core,
      ];
      adopted = true;
    } catch {
      // Some environments expose adoptedStyleSheets but disallow assignment.
    }

    if (adopted) {
      // If this markup came from SSR declarative shadow DOM, it likely already
      // includes an inline <style>. Remove it so SSR and CSR converge on the
      // adoptedStyleSheets path when supported.
      shadowRoot.querySelector(`style[${FILE_TREE_STYLE_ATTRIBUTE}]`)?.remove();
      return;
    }
  }

  // Fallback path for environments without adoptedStyleSheets.
  // Ensure an inline style exists in the shadow root.
  if (shadowRoot.querySelector(`style[${FILE_TREE_STYLE_ATTRIBUTE}]`) == null) {
    const styleEl = document.createElement('style');
    styleEl.setAttribute(FILE_TREE_STYLE_ATTRIBUTE, '');
    styleEl.textContent = wrapCoreCSS(rawStyles);
    shadowRoot.prepend(styleEl);
  }
}

// Keeps every tree host on the same setup path so runtime mounting, hydration,
// and autonomous custom-element upgrades share one shadow-root preparation step.
export function prepareFileTreeShadowRoot(
  host: HTMLElement,
  shadowRoot: ShadowRoot
): void {
  adoptDeclarativeShadowDom(host, shadowRoot);
  ensureFileTreeStyles(shadowRoot);
  ensureMeasuredScrollbarGutter(host, shadowRoot);
}

export function adoptDeclarativeShadowDom(
  host: HTMLElement,
  shadowRoot: ShadowRoot
): void {
  // Some runtimes (and client-side navigations) may create the template element
  // via DOM APIs rather than the HTML parser, which means the browser won't
  // automatically parse declarative Shadow DOM.
  //
  // If we detect a declarative template in light DOM, manually adopt it.
  const template = host.querySelector(
    'template[shadowrootmode="open"], template[data-file-tree-shadowrootmode="open"]'
  );
  if (!(template instanceof HTMLTemplateElement)) return;
  if (shadowRoot.childNodes.length > 0) return;

  // Stamp the template contents, but do not mutate/remove the template when it
  // may still be needed for React hydration stability (docs usage).
  shadowRoot.appendChild(template.content.cloneNode(true));

  // For the actual declarative-shadow-dom template attribute (typically
  // created via DOM APIs during client navigations), clean up to save memory.
  if (template.hasAttribute('shadowrootmode')) {
    template.remove();
  }
}

if (
  typeof HTMLElement !== 'undefined' &&
  customElements.get(FILE_TREE_TAG_NAME) == null
) {
  class FileTreeContainer extends HTMLElement {
    constructor() {
      super();
    }

    connectedCallback() {
      const shadowRoot = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
      prepareFileTreeShadowRoot(this, shadowRoot);
    }
  }

  customElements.define(FILE_TREE_TAG_NAME, FileTreeContainer);

  // Make adoption synchronous for already-parsed SSR markup so React hydration
  // doesn't observe a leftover <template shadowrootmode="open"> in non-DSD
  // browsers (or DOM-inserted templates during dev refresh workflows).
  //
  // This is a best-effort pass; connectedCallback still handles future nodes.
  if (typeof document !== 'undefined') {
    for (const el of Array.from(
      document.querySelectorAll(FILE_TREE_TAG_NAME)
    )) {
      if (!(el instanceof HTMLElement)) continue;
      const shadowRoot = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
      prepareFileTreeShadowRoot(el, shadowRoot);
    }
  }
}

export const FileTreeContainerLoaded = true;
