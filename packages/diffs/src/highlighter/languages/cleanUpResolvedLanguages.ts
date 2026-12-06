import {
  AttachedLanguages,
  ResolvedHighlightsLanguages,
  ResolvedLanguages,
  ResolvingHighlightsLanguages,
} from './constants';

export function cleanUpResolvedLanguages(): void {
  ResolvedLanguages.clear();
  ResolvedHighlightsLanguages.clear();
  ResolvingHighlightsLanguages.clear();
  AttachedLanguages.clear();
}
