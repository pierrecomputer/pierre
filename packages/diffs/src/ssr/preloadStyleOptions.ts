export interface PreloadStyleOptions {
  /**
   * A CSP nonce to put on every `<style>` in the prerendered HTML, for pages
   * that allow styles by nonce instead of `'unsafe-inline'`. Pass the current
   * request's nonce. After hydration, components use adopted stylesheets,
   * which don't need it.
   */
  nonce?: string;
}
