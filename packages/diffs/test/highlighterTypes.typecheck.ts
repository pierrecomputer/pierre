import { expectTypeOf } from 'bun:test';

import type {
  CodeToHtmlOptions,
  CodeToTokensOptions,
  DiffsHighlighter,
} from '../src';
import type {
  isHighlighterLoaded,
  isHighlighterLoading,
  isHighlighterNull,
} from '../src/highlighter/shared_highlighter';
import type { CodeToTokenTransformStreamOptions } from '../src/shiki-stream';

// Checked by diffs:typecheck. Bun's runtime expectTypeOf is a no-op.
// Shared-state checks must not narrow a supplied instance.
expectTypeOf<typeof isHighlighterLoaded>().parameters.toEqualTypeOf<[]>();
expectTypeOf<typeof isHighlighterLoading>().parameters.toEqualTypeOf<[]>();
expectTypeOf<typeof isHighlighterNull>().parameters.toEqualTypeOf<[]>();

// Tokenization requires exactly one theme selection.
expectTypeOf<{
  lang: string;
  theme: string;
  themes?: undefined;
}>().toExtend<CodeToTokensOptions>();
expectTypeOf<{
  lang: string;
  theme?: undefined;
  themes: Record<string, string>;
}>().toExtend<CodeToTokensOptions>();
expectTypeOf<{ lang: string }>().not.toExtend<CodeToTokensOptions>();
expectTypeOf<{
  lang: string;
  theme: string;
  themes: Record<string, string>;
}>().not.toExtend<CodeToTokensOptions>();
expectTypeOf<{ lang: string }>().not.toExtend<CodeToHtmlOptions>();
expectTypeOf<{
  lang: string;
  theme: string;
  themes: Record<string, string>;
}>().not.toExtend<CodeToHtmlOptions>();
expectTypeOf<{
  lang: string;
  highlighter: DiffsHighlighter;
}>().not.toExtend<CodeToTokenTransformStreamOptions>();
expectTypeOf<{
  lang: string;
  highlighter: DiffsHighlighter;
  theme: string;
  themes: Record<string, string>;
}>().not.toExtend<CodeToTokenTransformStreamOptions>();
