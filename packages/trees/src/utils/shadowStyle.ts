// Sheets added by setShadowStyle, by shadow root and attribute.
const adoptedStyles = new WeakMap<ShadowRoot, Map<string, CSSStyleSheet>>();

// Older browsers and jsdom can't adopt stylesheets, so they keep using <style>.
function canAdoptStyleSheets(shadowRoot: ShadowRoot): boolean {
  return (
    typeof CSSStyleSheet !== 'undefined' &&
    typeof (CSSStyleSheet.prototype as { replaceSync?: unknown })
      .replaceSync === 'function' &&
    'adoptedStyleSheets' in shadowRoot
  );
}

function findStyleElement(
  shadowRoot: ShadowRoot,
  attribute: string
): HTMLStyleElement | undefined {
  const element = shadowRoot.querySelector(`style[${attribute}]`);
  return element instanceof HTMLStyleElement ? element : undefined;
}

// Sets CSS the tree adds to its shadow root at runtime (the scrollbar gutter,
// unsafeCSS, the focused folder's guide), keyed by the attribute its <style>
// has.
//
// We use an adopted stylesheet when the browser supports it, the same as the
// core CSS does (`ensureFileTreeStyles`). A CSP's `style-src` blocks <style>
// elements that don't have a nonce, but it doesn't apply to adopted sheets. If
// the server rendered a <style>, we keep using it, since the page already
// allowed it.
export function setShadowStyle(
  shadowRoot: ShadowRoot,
  attribute: string,
  css: string
): void {
  const element = findStyleElement(shadowRoot, attribute);
  if (element != null) {
    if (element.textContent !== css) {
      element.textContent = css;
    }
    return;
  }

  if (canAdoptStyleSheets(shadowRoot)) {
    let styles = adoptedStyles.get(shadowRoot);
    let sheet = styles?.get(attribute);
    try {
      sheet ??= new CSSStyleSheet();
      sheet.replaceSync(css);
      if (!shadowRoot.adoptedStyleSheets.includes(sheet)) {
        // Put it before the core sheet, where the <style> elements used to be.
        shadowRoot.adoptedStyleSheets = [
          sheet,
          ...shadowRoot.adoptedStyleSheets,
        ];
      }
      if (styles == null) {
        styles = new Map();
        adoptedStyles.set(shadowRoot, styles);
      }
      styles.set(attribute, sheet);
      return;
    } catch {
      // Some environments have adoptedStyleSheets but throw when you assign it.
    }
  }

  const style = document.createElement('style');
  style.setAttribute(attribute, '');
  style.textContent = css;
  shadowRoot.appendChild(style);
}

// Stops CSS added by setShadowStyle from applying.
export function removeShadowStyle(
  shadowRoot: ShadowRoot,
  attribute: string
): void {
  findStyleElement(shadowRoot, attribute)?.remove();
  const styles = adoptedStyles.get(shadowRoot);
  const sheet = styles?.get(attribute);
  if (sheet == null) {
    return;
  }
  styles?.delete(attribute);
  shadowRoot.adoptedStyleSheets = shadowRoot.adoptedStyleSheets.filter(
    (other) => other !== sheet
  );
}
