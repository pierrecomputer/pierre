import type { ResolvedLanguage } from '../../worker';
import {
  RegisteredHighlightsLanguages,
  ResolvedHighlightsLanguages,
  ResolvingHighlightsLanguages,
} from './constants';

/**
 * Load the Highlights lexers registered for these names. Names without one
 * use bundled lexers and are skipped. Return without a promise when every
 * lexer is already loaded.
 */
export function resolveHighlightsLanguages(
  languages: readonly string[]
): ResolvedLanguage[] | Promise<ResolvedLanguage[]> {
  const result: ResolvedLanguage[] = [];
  const pending: Promise<void>[] = [];
  for (const name of languages) {
    const loader = RegisteredHighlightsLanguages.get(name);
    if (loader == null) continue;
    const resolved = ResolvedHighlightsLanguages.get(name);
    if (resolved != null) {
      result.push(resolved);
      continue;
    }
    // Several views can request the same lexer before any has attached it.
    let request = ResolvingHighlightsLanguages.get(name);
    if (request == null) {
      request = loader()
        .then(({ default: highlights }) => {
          const lang = { name, data: [], highlights };
          // Disposal may have cleared this request or started a newer one.
          if (ResolvingHighlightsLanguages.get(name) === request) {
            ResolvedHighlightsLanguages.set(name, lang);
          }
          return lang;
        })
        .finally(() => {
          if (ResolvingHighlightsLanguages.get(name) === request) {
            ResolvingHighlightsLanguages.delete(name);
          }
        });
      ResolvingHighlightsLanguages.set(name, request);
    }
    const index = result.push({ name, data: [] }) - 1;
    pending.push(
      request.then((lang) => {
        result[index] = lang;
      })
    );
  }
  return pending.length === 0
    ? result
    : Promise.all(pending).then(() => result);
}
