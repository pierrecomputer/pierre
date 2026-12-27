import { isStyleNode } from './isStyleNode';

// Adopted sheets by shadow root and attribute. A component that takes over a
// pooled container looks here for the sheet the previous owner left, the same
// way it looks for a leftover <style> element.
const adoptedStyles = new WeakMap<ShadowRoot, Map<string, ShadowStyle>>();
const elementStyles = new WeakMap<HTMLStyleElement, ShadowStyle>();

// Older browsers and jsdom can't adopt stylesheets, so they keep using <style>.
function canAdoptStyleSheets(shadowRoot: ShadowRoot): boolean {
  return (
    typeof CSSStyleSheet !== 'undefined' &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function' &&
    'adoptedStyleSheets' in shadowRoot
  );
}

/**
 * CSS a component adds to its shadow root at runtime (theme variables, the
 * scrollbar gutter, `unsafeCSS`). Each one is keyed by the attribute its
 * server-rendered `<style>` has, like `data-theme-css`.
 *
 * We use an adopted stylesheet when the browser supports it, the same as the
 * core CSS does (`components/web-components.ts`). A CSP's `style-src` blocks
 * `<style>` elements that don't have a nonce, but it doesn't apply to adopted
 * sheets.
 *
 * If the server rendered a `<style>`, we keep using it after hydration.
 * Declarative shadow DOM can't carry adopted sheets, and the page already
 * allowed that element when it parsed it. Browsers without adopted sheets get
 * a `<style>` element like before.
 */
export class ShadowStyle {
  readonly #shadowRoot: ShadowRoot;
  readonly #attribute: string;
  readonly #sheet: CSSStyleSheet | undefined;
  readonly #element: HTMLStyleElement | undefined;
  #text = '';
  #attached = false;

  private constructor(
    shadowRoot: ShadowRoot,
    attribute: string,
    target: { sheet: CSSStyleSheet } | { element: HTMLStyleElement }
  ) {
    this.#shadowRoot = shadowRoot;
    this.#attribute = attribute;
    if ('sheet' in target) {
      this.#sheet = target.sheet;
    } else {
      this.#element = target.element;
      this.#text = target.element.textContent ?? '';
      this.#attached = target.element.parentNode === shadowRoot;
    }
  }

  /**
   * Finds the root's style for `attribute`: an adopted sheet, or a `<style>`
   * child with that attribute (like one the server rendered).
   */
  static find(
    shadowRoot: ShadowRoot,
    attribute: string
  ): ShadowStyle | undefined {
    const adopted = adoptedStyles.get(shadowRoot)?.get(attribute);
    if (adopted != null) {
      return adopted;
    }
    for (const child of shadowRoot.children) {
      if (isStyleNode(child) && child.hasAttribute(attribute)) {
        return ShadowStyle.fromElement(child, attribute);
      }
    }
    return undefined;
  }

  /**
   * Wraps a `<style>` that's already in a shadow root, or returns undefined if
   * it isn't in one.
   */
  static fromElement(
    element: HTMLStyleElement,
    attribute: string
  ): ShadowStyle | undefined {
    const existing = elementStyles.get(element);
    if (existing != null) {
      return existing;
    }
    const root = element.getRootNode();
    if (!(root instanceof ShadowRoot)) {
      return undefined;
    }
    const style = new ShadowStyle(root, attribute, { element });
    elementStyles.set(element, style);
    return style;
  }

  /**
   * Sets the CSS for `attribute` in `shadowRoot`. Reuses `current` if it
   * belongs to that root, then any style already there, and otherwise creates
   * one. If `current` belongs to another root, it's removed from there, the
   * same way appending a `<style>` to a new root moves it.
   */
  static upsert(
    current: ShadowStyle | undefined,
    shadowRoot: ShadowRoot,
    attribute: string,
    text: string
  ): ShadowStyle {
    let style = current;
    if (style != null && style.#shadowRoot !== shadowRoot) {
      style.remove();
      style = undefined;
    }
    style ??=
      ShadowStyle.find(shadowRoot, attribute) ??
      ShadowStyle.#create(shadowRoot, attribute);
    style.setText(text);
    return style;
  }

  // Creates an empty style, which gets applied once its text is set. Some
  // environments have adoptedStyleSheets but throw when you assign to it, so we
  // try assigning first.
  static #create(shadowRoot: ShadowRoot, attribute: string): ShadowStyle {
    if (canAdoptStyleSheets(shadowRoot)) {
      try {
        shadowRoot.adoptedStyleSheets = [...shadowRoot.adoptedStyleSheets];
        let styles = adoptedStyles.get(shadowRoot);
        if (styles == null) {
          styles = new Map();
          adoptedStyles.set(shadowRoot, styles);
        }
        const style = new ShadowStyle(shadowRoot, attribute, {
          sheet: new CSSStyleSheet(),
        });
        styles.set(attribute, style);
        return style;
      } catch {
        // Fall back to a <style> element.
      }
    }
    const element = document.createElement('style');
    element.setAttribute(attribute, '');
    const style = new ShadowStyle(shadowRoot, attribute, { element });
    elementStyles.set(element, style);
    return style;
  }

  /** The CSS it holds. */
  get text(): string {
    return this.#text;
  }

  /** Whether its CSS applies to `shadowRoot` right now. */
  isIn(shadowRoot: ShadowRoot): boolean {
    return this.#attached && this.#shadowRoot === shadowRoot;
  }

  /** Replaces its CSS, and applies it again if it was removed. */
  setText(text: string): void {
    if (this.#element != null) {
      if (this.#element.textContent !== text) {
        this.#element.textContent = text;
      }
      if (this.#element.parentNode !== this.#shadowRoot) {
        this.#shadowRoot.appendChild(this.#element);
      }
      this.#text = text;
      this.#attached = true;
      return;
    }
    const sheet = this.#sheet;
    if (sheet == null) {
      return;
    }
    if (text !== this.#text) {
      sheet.replaceSync(text);
      this.#text = text;
    }
    if (!this.#shadowRoot.adoptedStyleSheets.includes(sheet)) {
      // Put it before the core sheet, where the <style> elements used to be,
      // so rules with the same specificity in a shared layer still resolve the
      // same way. Theme and unsafe CSS each have their own layer, so their
      // order between each other doesn't matter.
      this.#shadowRoot.adoptedStyleSheets = [
        sheet,
        ...this.#shadowRoot.adoptedStyleSheets,
      ];
    }
    this.#attached = true;
    adoptedStyles.get(this.#shadowRoot)?.set(this.#attribute, this);
  }

  /** Stops its CSS from applying. */
  remove(): void {
    this.#attached = false;
    if (this.#element != null) {
      this.#element.remove();
      return;
    }
    const sheet = this.#sheet;
    if (sheet == null) {
      return;
    }
    this.#shadowRoot.adoptedStyleSheets =
      this.#shadowRoot.adoptedStyleSheets.filter((other) => other !== sheet);
    const styles = adoptedStyles.get(this.#shadowRoot);
    if (styles?.get(this.#attribute) === this) {
      styles.delete(this.#attribute);
    }
  }
}
