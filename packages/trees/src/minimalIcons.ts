import type * as BuiltInIcons from './builtInIcons';
import { MINIMAL_SVG_SPRITE_SHEET } from './sprite';

export { getBuiltInFileIconName } from './sprite';

// The minimal build keeps tree controls and custom rules. All requested
// built-in sets fall back to the generic file icon without loading token maps.
export const getBuiltInSpriteSheet: typeof BuiltInIcons.getBuiltInSpriteSheet =
  () => MINIMAL_SVG_SPRITE_SHEET;
export const isColoredBuiltInIconSet: typeof BuiltInIcons.isColoredBuiltInIconSet =
  () => false;
export const resolveBuiltInFileIconToken: typeof BuiltInIcons.resolveBuiltInFileIconToken =
  () => undefined;
