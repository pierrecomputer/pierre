export interface PreloadStyleOptions {
  /**
   * The current request's CSP nonce for the prerendered `<style>` elements.
   * The policy must also allow style attributes for token colors and layout.
   */
  nonce?: string;
}
