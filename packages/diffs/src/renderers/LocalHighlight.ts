import {
  getSharedHighlighter,
  HighlighterDisposedError,
  type HighlighterOptions,
} from '../highlighter/shared_highlighter';
import type { DiffsHighlighter } from '../types';

interface LocalView {
  onLocalFallback(): void;
  onHighlightError(error: unknown): void;
}

// Both notifications request a render of the current range. Never retain
// rendered rows or keep a recycled view subscribed to a slow grammar.
export class LocalHighlight {
  private request?: {
    ready: Promise<DiffsHighlighter>;
    highlighter?: DiffsHighlighter;
    state: 'loading' | 'painted' | 'failed';
    view: LocalView;
    isCurrent: () => boolean;
  };

  // An owner such as React can defer the plain-text paint until after the
  // grammar fails. Consume that paint once, then allow a later render to retry.
  handlesRender(hasTheme: boolean): boolean {
    const request = this.request;
    if (request == null || !request.isCurrent()) {
      return false;
    }
    if (request.highlighter?.isDisposed === true) {
      this.cancel();
      return false;
    }
    if (hasTheme) {
      if (request.state === 'failed') {
        this.cancel();
      } else {
        request.state = 'painted';
      }
    }
    return true;
  }

  cancel(): void {
    this.request = undefined;
  }

  start(
    options: HighlighterOptions,
    view: LocalView,
    isCurrent: () => boolean
  ): void {
    const ready = getSharedHighlighter(options);
    this.request = { ready, view, isCurrent, state: 'loading' };
    void this.notify(ready, options).catch(console.error);
  }

  // Look up the view after each await so cancel releases it even when a
  // loader never settles.
  private async notify(
    ready: Promise<DiffsHighlighter>,
    options: HighlighterOptions
  ): Promise<void> {
    const current = () =>
      this.request?.ready === ready && this.request.isCurrent()
        ? this.request.view
        : undefined;

    // Observe ready immediately. It reports both kinds of load errors and
    // can reject before the theme is available.
    const result = ready.catch((error: unknown) => {
      if (!(error instanceof HighlighterDisposedError)) {
        current()?.onHighlightError(error);
      }
    });
    // Join the same theme load without waiting for the grammar.
    const highlighter = await getSharedHighlighter({
      ...options,
      langs: [],
    }).catch(() => undefined);
    if (this.request?.ready !== ready) {
      return;
    }
    this.request.highlighter = highlighter;
    // The shared grammar may be ready even if this view's request failed.
    const canHighlight =
      highlighter?.hasLoadedLanguages(options.langs) === true;
    if (
      highlighter != null &&
      !highlighter.isDisposed &&
      !canHighlight &&
      this.request.state !== 'painted'
    ) {
      current()?.onLocalFallback();
    }

    const highlighted = canHighlight ? highlighter : await result;
    if (this.request?.ready !== ready) {
      return;
    }
    const target = current();
    if (
      target != null &&
      highlighted == null &&
      highlighter?.isDisposed === false &&
      this.request.state !== 'painted'
    ) {
      this.request.state = 'failed';
      return;
    }
    this.cancel();
    if (highlighted != null && !highlighted.isDisposed)
      target?.onLocalFallback();
  }
}
