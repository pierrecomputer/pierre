import { THEME_CSS_ATTRIBUTE } from '../constants';
import { ShadowStyle } from './shadowStyle';

interface UpsertHostThemeStyleProps {
  shadowRoot: ShadowRoot;
  current: ShadowStyle | undefined;
  themeCSS: string;
}

// Keep the host theme style stable so renderers can update the host-scoped theme
// CSS without rebuilding the rest of the shadow DOM.
export function upsertHostThemeStyle({
  shadowRoot,
  current,
  themeCSS,
}: UpsertHostThemeStyleProps): ShadowStyle | undefined {
  if (themeCSS.trim() === '') {
    current?.remove();
    return undefined;
  }
  return ShadowStyle.upsert(current, shadowRoot, THEME_CSS_ATTRIBUTE, themeCSS);
}
