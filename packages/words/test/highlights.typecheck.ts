import type pierreDark from '@pierre/highlights/themes/pierre-dark';
import type pierreLight from '@pierre/highlights/themes/pierre-light';
import { expectTypeOf } from 'bun:test';

import type { createHighlightsPlugin } from '../react/highlights';

// Checked by words:typecheck. Highlighting requires one theme selection
// and excludes tokenization-only settings.
type Options = Parameters<typeof createHighlightsPlugin>[0];
expectTypeOf<{}>().not.toExtend<Options>();
expectTypeOf<{
  theme: typeof pierreLight;
  themes: { light: typeof pierreLight };
}>().not.toExtend<Options>();
expectTypeOf<{
  theme: typeof pierreLight;
  cssVariablePrefix: string;
}>().toExtend<Options>();
expectTypeOf<{
  themes: { light: typeof pierreLight; dark: typeof pierreDark };
  defaultColor: 'light-dark()';
}>().toExtend<Options>();
expectTypeOf<'tokenizeMaxLineLength'>().not.toExtend<keyof Options>();
