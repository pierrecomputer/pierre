import { describe, expect, test } from 'bun:test';

import { PieceTable } from '../src/editor/pieceTable';
import { TextDocument } from '../src/editor/textDocument';
import type { ResolvedTextEdit } from '../src/editor/types';
import { i18n } from '../src/i18n/I18n';
import type { SearchSession } from '../src/search';
import type { MatchRange, SearchPanelState, SearchParams } from '../src/search';
import { buildSearchReplacementText } from '../src/search';
import {
  type SearchPanelContext,
  type SearchPanelOptions,
  SearchPanelWidget,
  type SearchResult,
} from '../src/search/SearchPanelWidget';
import { installDom, wait } from './domHarness';

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(
    new window.Event('input', { bubbles: true, cancelable: true })
  );
}

function pressKey(
  input: HTMLInputElement,
  key: string,
  init: KeyboardEventInit = {}
): KeyboardEvent {
  const event = new window.KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  input.dispatchEvent(event);
  return event;
}

function waitForAnimationFrame(): Promise<void> {
  return wait(0);
}

function createContainer(): HTMLElement {
  const container = document.createElement('pre');
  document.body.appendChild(container);
  return container;
}

function getSearchPanelRoot(): ShadowRoot {
  const host = document.querySelector<HTMLElement>('[data-search-panel]');
  if (host?.shadowRoot === undefined || host.shadowRoot === null) {
    throw new Error('Expected search panel shadow root');
  }
  return host.shadowRoot;
}

function defaultSearchParams(overrides: Partial<SearchParams>): SearchParams {
  return {
    text: '',
    replaceText: '',
    caseSensitive: false,
    wholeWord: false,
    regex: false,
    ...overrides,
  };
}

interface WidgetHarness {
  widget: SearchPanelWidget;
  input: HTMLInputElement;
  replaceInput: HTMLInputElement;
  button(container: string, index: number): HTMLButtonElement;
  matchesText(): string | null;
  mode(): string | undefined;
  scrolled: MatchRange[];
  applied: ResolvedTextEdit[][];
  updates: (MatchRange[] | undefined)[];
  isClosed(): boolean;
  cleanup(): void;
}

// Mounts a SearchPanelWidget over an in-memory document and records everything
// the widget hands back to its host (scroll targets, replace edits, match-set
// updates, and close). The default onUpdate selects the first match as current,
// like the editor selecting the first hit on open; pass `selectCurrent: false`
// to model a host with no match under the caret (the "N results" state).
function createWidget(
  contents: string,
  options: {
    defaultQuery?: string;
    mode?: SearchPanelOptions['mode'];
    selectCurrent?: boolean;
    deferInitialSearch?: boolean;
  } = {}
): WidgetHarness {
  const { defaultQuery = '', mode, selectCurrent = true } = options;
  const dom = installDom();
  const textDocument = new TextDocument('inmemory://search-panel', contents);
  const containerElement = document.createElement('div');
  document.body.appendChild(containerElement);

  const scrolled: MatchRange[] = [];
  const applied: ResolvedTextEdit[][] = [];
  const updates: (MatchRange[] | undefined)[] = [];

  const buildReplacementEdit = (
    [start, end]: MatchRange,
    searchParams: SearchParams
  ): ResolvedTextEdit => ({
    start,
    end,
    text: buildSearchReplacementText(textDocument, searchParams, start, end),
  });

  let closed = false;
  const widget = new SearchPanelWidget({
    containerElement,
    defaultQuery,
    mode,
    search: (searchParams) => ({ matches: textDocument.search(searchParams) }),
    scrollToMatch: (nextMatch) => scrolled.push([...nextMatch]),
    replace: {
      replaceMatch: (match, searchParams): MatchRange => {
        const edit = buildReplacementEdit(match, searchParams);
        applied.push([edit]);
        const nextOffset = edit.start + edit.text.length;
        return [nextOffset, nextOffset];
      },
      replaceAll: (matches, searchParams) => {
        applied.push(
          matches.map((match) => buildReplacementEdit(match, searchParams))
        );
      },
    },
    onUpdate: ({ matches }) => {
      updates.push(matches.map((match) => [...match] as MatchRange));
      return selectCurrent && matches.length > 0 ? 0 : undefined;
    },
    onClose: () => {
      closed = true;
    },
  });
  widget.mount({ deferInitialSearch: options.deferInitialSearch });

  const query = (selector: string) =>
    getSearchPanelRoot().querySelector<HTMLElement>(selector);

  return {
    widget,
    input: query('input[data-search]') as HTMLInputElement,
    replaceInput: query('input[data-replace]') as HTMLInputElement,
    button: (container, index) =>
      getSearchPanelRoot().querySelectorAll<HTMLButtonElement>(
        `[data-${container}] button`
      )[index],
    matchesText: () => query('[data-matches]')?.textContent ?? null,
    mode: () => query('[data-search-grid]')?.dataset.mode,
    scrolled,
    applied,
    updates,
    isClosed: () => closed,
    cleanup: () => {
      widget.cleanup();
      containerElement.remove();
      dom.cleanup();
    },
  };
}

describe('SearchPanelWidget', () => {
  test('puts the result count inside the find box and options beside it', () => {
    const harness = createWidget('foo');
    try {
      const panel = harness.widget.getHostElement().shadowRoot!;
      const findBox = panel.querySelector<HTMLElement>(
        '[data-input-box][data-find]'
      )!;
      const count = panel.querySelector('[data-matches]')!;
      const toggles = panel.querySelector('[data-search-toggles]')!;
      const grid = panel.querySelector<HTMLElement>('[data-search-grid]')!;

      expect(count.parentElement).toBe(findBox);
      expect(toggles.parentElement).toBe(grid);
    } finally {
      harness.cleanup();
    }
  });

  test('reports query changes separately from replacement text and background refreshes', () => {
    const dom = installDom();
    let widget: SearchPanelWidget<MatchRange> | undefined;
    try {
      let queryChanges = 0;
      const updates: ({ skipNavigation?: boolean } | undefined)[] = [];
      widget = new SearchPanelWidget<MatchRange>({
        containerElement: createContainer(),
        defaultQuery: '',
        mode: 'replace',
        search: () => ({ matches: [[0, 6]] }),
        scrollToMatch: () => {},
        onQueryChange: () => {
          queryChanges++;
        },
        onUpdate: (_result, options) => {
          updates.push(options);
          return undefined;
        },
        onClose: () => {},
        replace: { replaceMatch: () => undefined, replaceAll: () => {} },
      });
      widget.mount();
      const panel = widget.getHostElement().shadowRoot!;
      const query =
        panel.querySelector<HTMLInputElement>('input[data-search]')!;
      const replacement = panel.querySelector<HTMLInputElement>(
        'input[data-replace]'
      )!;
      setInputValue(query, 'target');
      expect(queryChanges).toBe(1);
      const beforeReplacement = updates.length;
      setInputValue(replacement, 'new');
      expect(updates).toHaveLength(beforeReplacement);
      widget.updateMatches({ skipNavigation: true });
      expect(updates.at(-1)).toEqual({ skipNavigation: true });
      setInputValue(query, 'target');
      expect(queryChanges).toBe(1);
      for (const title of ['Match Case', 'Whole Word', 'Regexp']) {
        panel
          .querySelector<HTMLButtonElement>(`button[title="${title}"]`)!
          .click();
      }
      expect(queryChanges).toBe(4);
      setInputValue(query, '');
      expect(queryChanges).toBe(5);
    } finally {
      widget?.cleanup();
      dom.cleanup();
    }
  });

  test('hasQuery follows query text independently of results and replacement text', () => {
    const harness = createWidget('foo');
    try {
      expect(harness.widget.hasQuery()).toBe(false);
      setInputValue(harness.replaceInput, 'replacement');
      expect(harness.widget.hasQuery()).toBe(false);
      setInputValue(harness.input, 'missing');
      expect(harness.matchesText()).toBe('0/0');
      expect(harness.widget.hasQuery()).toBe(true);
      setInputValue(harness.input, '');
      expect(harness.widget.hasQuery()).toBe(false);
    } finally {
      harness.cleanup();
    }
  });

  test.each(['', 'foo'])(
    'initializes query "%s" once during mount and uses the host preferred match',
    async (defaultQuery) => {
      const dom = installDom();
      const searches: string[] = [];
      const updates: MatchRange[][] = [];
      let widget: SearchPanelWidget | undefined;
      try {
        const matches: MatchRange[] = [
          [0, 3],
          [4, 7],
        ];
        widget = new SearchPanelWidget({
          containerElement: createContainer(),
          defaultQuery,
          search: ({ text }) => {
            searches.push(text);
            return { matches, preferredMatch: matches[1] };
          },
          scrollToMatch: () => {},
          onUpdate: (result) => {
            updates.push(result.matches);
            return result.preferredMatch != null
              ? result.matches.indexOf(result.preferredMatch)
              : undefined;
          },
          onClose: () => {},
        });
        widget.mount();
        expect(widget.hasQuery()).toBe(defaultQuery !== '');
        expect(searches).toEqual(defaultQuery === '' ? [] : ['foo']);
        expect(updates).toEqual([defaultQuery === '' ? [] : matches]);
        expect(
          getSearchPanelRoot().querySelector('[data-matches]')?.textContent
        ).toBe(defaultQuery === '' ? '0/0' : '2/2');
        await waitForAnimationFrame();
        expect(updates).toHaveLength(1);
      } finally {
        widget?.cleanup();
        dom.cleanup();
      }
    }
  );

  for (const defaultQuery of ['', 'foo']) {
    test.each(['search', 'replace', 'outside'] as const)(
      `initial frame preserves an early search and navigation with ${defaultQuery === '' ? 'empty' : 'prefilled'} query and focus on %s`,
      async (focusTarget) => {
        const harness = createWidget('foo foo', {
          defaultQuery,
          mode: 'replace',
          deferInitialSearch: true,
        });
        try {
          // Enter the query and navigate before the deferred search runs.
          harness.widget.focus();
          setInputValue(harness.input, 'foo');
          pressKey(harness.input, 'Enter');
          const outside = document.createElement('button');
          document.body.append(outside);
          const target =
            focusTarget === 'search'
              ? harness.input
              : focusTarget === 'replace'
                ? harness.replaceInput
                : outside;
          target.focus();
          harness.input.setSelectionRange(3, 3);
          await waitForAnimationFrame();
          expect(harness.updates).toEqual([
            [
              [0, 3],
              [4, 7],
            ],
          ]);
          expect(harness.matchesText()).toBe('2/2');
          expect(harness.input.value).toBe('foo');
          expect(harness.input.selectionStart).toBe(3);
          expect(harness.input.selectionEnd).toBe(3);
          if (focusTarget === 'outside') {
            expect(document.activeElement).toBe(target);
          } else {
            expect(
              harness.widget.getHostElement().shadowRoot!.activeElement
            ).toBe(target);
          }
        } finally {
          harness.cleanup();
        }
      }
    );
  }

  test('closing before the initial frame prevents a late result update', async () => {
    const harness = createWidget('foo foo', {
      defaultQuery: 'foo',
      deferInitialSearch: true,
    });
    try {
      harness.widget.close();
      await waitForAnimationFrame();
      expect(harness.isClosed()).toBe(true);
      expect(harness.updates).toEqual([]);
    } finally {
      harness.cleanup();
    }
  });

  test('Shift+Enter in the find input navigates to the previous match', async () => {
    const harness = createWidget('foo foo foo');
    try {
      await wait(0);
      setInputValue(harness.input, 'foo');

      const forward = pressKey(harness.input, 'Enter');
      expect(forward.defaultPrevented).toBe(true);
      expect(harness.scrolled.at(-1)).toEqual([4, 7]);

      const backward = pressKey(harness.input, 'Enter', { shiftKey: true });
      expect(backward.defaultPrevented).toBe(true);
      expect(harness.scrolled.at(-1)).toEqual([0, 3]);
    } finally {
      harness.cleanup();
    }
  });

  test('shows the running match position and total', async () => {
    const harness = createWidget('foo foo foo');
    try {
      await wait(0);
      setInputValue(harness.input, 'foo');
      // onUpdate selects the first match, so the panel reads "1/3".
      expect(harness.matchesText()).toBe('1/3');
      pressKey(harness.input, 'Enter');
      expect(harness.matchesText()).toBe('2/3');
    } finally {
      harness.cleanup();
    }
  });

  test('shows a bare result count when no match is current', async () => {
    const harness = createWidget('foo foo', { selectCurrent: false });
    try {
      await wait(0);
      setInputValue(harness.input, 'foo');
      expect(harness.matchesText()).toBe('2 results');
    } finally {
      harness.cleanup();
    }
  });

  test('clears the matches and disables navigation for an empty query', async () => {
    const harness = createWidget('foo foo foo');
    try {
      await wait(0);
      setInputValue(harness.input, 'foo');
      setInputValue(harness.input, '');

      expect(harness.matchesText()).toBe('0/0');
      // An empty query pushes an empty match set so the editor drops its
      // highlights, and the prev/next arrows go disabled.
      expect(harness.updates.at(-1)).toEqual([]);
      expect(harness.button('search-nav', 0).disabled).toBe(true);
      expect(harness.button('search-nav', 1).disabled).toBe(true);
    } finally {
      harness.cleanup();
    }
  });

  test('wraps past the last match to the first and before the first to the last', async () => {
    const harness = createWidget('foo foo foo');
    try {
      await wait(0);
      setInputValue(harness.input, 'foo'); // current = [0, 3]
      pressKey(harness.input, 'Enter'); // -> [4, 7]
      pressKey(harness.input, 'Enter'); // -> [8, 11]
      pressKey(harness.input, 'Enter'); // wraps -> [0, 3]
      expect(harness.scrolled.at(-1)).toEqual([0, 3]);

      pressKey(harness.input, 'Enter', { shiftKey: true }); // wraps -> [8, 11]
      expect(harness.scrolled.at(-1)).toEqual([8, 11]);
    } finally {
      harness.cleanup();
    }
  });

  test('replace edits the current match and collapses past it', async () => {
    const harness = createWidget('foo foo foo');
    try {
      await wait(0);
      setInputValue(harness.input, 'foo'); // current = [0, 3]
      setInputValue(harness.replaceInput, 'bar');
      pressKey(harness.replaceInput, 'Enter');

      expect(harness.applied).toEqual([[{ start: 0, end: 3, text: 'bar' }]]);
      // The panel scrolls to a collapsed caret at the end of the replacement.
      expect(harness.scrolled.at(-1)).toEqual([3, 3]);
    } finally {
      harness.cleanup();
    }
  });

  test('replace all edits every match at once', async () => {
    const harness = createWidget('foo foo foo');
    try {
      await wait(0);
      setInputValue(harness.input, 'foo');
      setInputValue(harness.replaceInput, 'bar');
      harness.button('replace-actions', 1).click();

      expect(harness.applied.at(-1)).toEqual([
        { start: 0, end: 3, text: 'bar' },
        { start: 4, end: 7, text: 'bar' },
        { start: 8, end: 11, text: 'bar' },
      ]);
    } finally {
      harness.cleanup();
    }
  });

  test('replace does nothing when there are no matches', async () => {
    const harness = createWidget('foo foo foo');
    try {
      await wait(0);
      setInputValue(harness.input, 'zzz'); // no matches
      setInputValue(harness.replaceInput, 'bar');
      harness.button('replace-actions', 0).click();
      expect(harness.applied).toEqual([]);
    } finally {
      harness.cleanup();
    }
  });

  test('cmd+f and cmd+opt+f toggle the panel between find and replace modes', async () => {
    const harness = createWidget('foo foo foo');
    try {
      await wait(0);
      expect(harness.mode()).toBe('find');

      pressKey(harness.input, 'f', { metaKey: true, altKey: true });
      expect(harness.mode()).toBe('replace');

      pressKey(harness.input, 'f', { metaKey: true });
      expect(harness.mode()).toBe('find');

      // setMode drives the same transition programmatically.
      harness.widget.setMode('replace');
      expect(harness.mode()).toBe('replace');
    } finally {
      harness.cleanup();
    }
  });

  test('the replace toggle expands and collapses the replace row', async () => {
    const harness = createWidget('foo foo foo');
    try {
      await wait(0);
      const panel = harness.widget.getHostElement().shadowRoot!;
      const toggle = panel.querySelector<HTMLButtonElement>(
        '[data-replace-toggle]'
      )!;
      expect(toggle.ariaLabel).toBe('Toggle Replace');
      expect(toggle.ariaExpanded).toBe('false');

      // Expanding moves focus to the replace input, ready to type into.
      toggle.click();
      expect(harness.mode()).toBe('replace');
      expect(toggle.ariaExpanded).toBe('true');
      expect(panel.activeElement).toBe(harness.replaceInput);

      // Collapsing returns focus to the find input.
      toggle.click();
      expect(harness.mode()).toBe('find');
      expect(toggle.ariaExpanded).toBe('false');
      expect(panel.activeElement).toBe(harness.input);
    } finally {
      harness.cleanup();
    }
  });

  test('the replace toggle follows the mode set by shortcuts and setMode', async () => {
    const harness = createWidget('foo foo foo', { mode: 'replace' });
    try {
      await wait(0);
      const toggle = harness.widget
        .getHostElement()
        .shadowRoot!.querySelector<HTMLButtonElement>('[data-replace-toggle]')!;
      expect(toggle.ariaExpanded).toBe('true');

      pressKey(harness.input, 'f', { metaKey: true });
      expect(toggle.ariaExpanded).toBe('false');

      pressKey(harness.input, 'f', { metaKey: true, altKey: true });
      expect(toggle.ariaExpanded).toBe('true');

      harness.widget.setMode('find');
      expect(toggle.ariaExpanded).toBe('false');
    } finally {
      harness.cleanup();
    }
  });

  test('toggling case sensitivity re-runs the search', async () => {
    const harness = createWidget('Foo foo');
    try {
      await wait(0);
      setInputValue(harness.input, 'foo'); // case-insensitive: two matches
      expect(harness.matchesText()).toBe('1/2');

      const caseToggle = harness.button('search-toggles', 0);
      expect(caseToggle.ariaPressed).toBe('false');
      caseToggle.click();

      // Case sensitivity now excludes "Foo", leaving a single match.
      expect(caseToggle.ariaPressed).toBe('true');
      expect(harness.matchesText()).toBe('1/1');
    } finally {
      harness.cleanup();
    }
  });

  test('Escape closes the panel and notifies the host', async () => {
    const harness = createWidget('foo foo foo');
    try {
      await wait(0);
      const escape = pressKey(harness.input, 'Escape');
      expect(escape.defaultPrevented).toBe(true);
      expect(harness.isClosed()).toBe(true);
      expect(document.querySelector('[data-search-panel]')).toBeNull();
    } finally {
      harness.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// Search/replace semantics exercised against PieceTable.search,
// buildSearchReplacementText, and SearchPanelWidget. pierre's search returns
// flat [start, end) document offsets (rather than row/column point ranges), so
// expectations are stated in offsets and round-tripped through positionAt
// where line geometry matters.
// ---------------------------------------------------------------------------

function searchParams(
  text: string,
  overrides: Partial<SearchParams> = {}
): SearchParams {
  return {
    text,
    replaceText: '',
    caseSensitive: true,
    wholeWord: false,
    regex: true,
    ...overrides,
  };
}

function findAll(
  docText: string,
  pattern: string,
  overrides: Partial<SearchParams> = {}
): [number, number][] {
  return new PieceTable(docText).search(searchParams(pattern, overrides));
}

// Builds the per-match replacement text the panel would insert for every match
// of `params` in `docText`, through the same document plumbing the editor
// hands SearchPanelWidget.
function replacementsFor(docText: string, params: SearchParams): string[] {
  const table = new PieceTable(docText);
  return table
    .search(params)
    .map(([start, end]) =>
      buildSearchReplacementText(table, params, start, end)
    );
}

// Reference model for replace-all: one forward pass over the raw string,
// resuming AFTER each replacement so inserted text is never re-examined —
// the contract a scan-driven replace-all provides.
function forwardScanReplaceAll(
  text: string,
  query: string,
  replacement: string
): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text.startsWith(query, i)) {
      out += replacement;
      i += query.length;
    } else {
      out += text[i];
      i++;
    }
  }
  return out;
}

interface ReplaceHostHarness {
  textDocument: TextDocument;
  queryInput: HTMLInputElement;
  replaceInput: HTMLInputElement;
  regexToggle: HTMLButtonElement;
  replaceButton: HTMLButtonElement;
  replaceAllButton: HTMLButtonElement;
  scrolled: MatchRange[];
  appliedBatches: ResolvedTextEdit[][];
  matchesLabel(): string | null;
  dispose(): void;
}

// Mounts a SearchPanelWidget over a live document with a host wired the way
// editor.ts wires it: scrollToMatch moves a host-side selection (an offset
// pair), applyReplace actually writes the edits into the document, and
// onUpdate picks the first match at or after the selection start and scrolls
// to it. This is deliberately richer than the recording-only createWidget
// harness above — replace-progression semantics only show up when the
// document really changes underneath the panel.
function mountReplaceHost(contents: string): ReplaceHostHarness {
  const dom = installDom();
  const textDocument = new TextDocument('inmemory://replace-host', contents);
  const containerElement = document.createElement('div');
  document.body.appendChild(containerElement);

  let selection: MatchRange = [0, 0];
  const scrolled: MatchRange[] = [];
  const appliedBatches: ResolvedTextEdit[][] = [];

  const scrollToMatch = (nextMatch: MatchRange) => {
    selection = [nextMatch[0], nextMatch[1]];
    scrolled.push([nextMatch[0], nextMatch[1]]);
  };

  const buildReplacementEdit = (
    [start, end]: MatchRange,
    searchParams: SearchParams
  ): ResolvedTextEdit => ({
    start,
    end,
    text: buildSearchReplacementText(textDocument, searchParams, start, end),
  });

  const applyReplace = (edits: ResolvedTextEdit[]) => {
    appliedBatches.push(edits);
    textDocument.applyEdits(
      edits.map((edit) => ({
        range: {
          start: textDocument.positionAt(edit.start),
          end: textDocument.positionAt(edit.end),
        },
        newText: edit.text,
      }))
    );
  };

  const widget = new SearchPanelWidget({
    containerElement,
    defaultQuery: '',
    mode: 'replace',
    search: (searchParams) => ({ matches: textDocument.search(searchParams) }),
    scrollToMatch,
    replace: {
      replaceMatch: (match, searchParams): MatchRange => {
        const edit = buildReplacementEdit(match, searchParams);
        applyReplace([edit]);
        const nextOffset = edit.start + edit.text.length;
        return [nextOffset, nextOffset];
      },
      replaceAll: (matches, searchParams) => {
        applyReplace(
          matches.map((match) => buildReplacementEdit(match, searchParams))
        );
      },
    },
    onUpdate: ({ matches }) => {
      for (const [index, match] of matches.entries()) {
        if (match[0] >= selection[0]) {
          scrollToMatch(match);
          return index;
        }
      }
      if (selection[0] === selection[1] && matches.length > 0) {
        scrollToMatch(matches[0]);
        return 0;
      }
      return undefined;
    },
    onClose: () => {},
  });
  widget.mount();

  const panel = (selector: string) =>
    getSearchPanelRoot().querySelector<HTMLElement>(selector);
  const buttons = (container: string) =>
    getSearchPanelRoot().querySelectorAll<HTMLButtonElement>(
      `[data-${container}] button`
    );

  return {
    textDocument,
    queryInput: panel('input[data-search]') as HTMLInputElement,
    replaceInput: panel('input[data-replace]') as HTMLInputElement,
    regexToggle: buttons('search-toggles')[2],
    replaceButton: buttons('replace-actions')[0],
    replaceAllButton: buttons('replace-actions')[1],
    scrolled,
    appliedBatches,
    matchesLabel: () => panel('[data-matches]')?.textContent ?? null,
    dispose: () => {
      widget.cleanup();
      containerElement.remove();
      dom.cleanup();
    },
  };
}

describe('regex replace capture references', () => {
  test('numbered group references pull the captured text into the replacement', () => {
    expect(
      replacementsFor(
        'lily, fern',
        searchParams('(\\w+), (\\w+)', { replaceText: '$2 & $1' })
      )
    ).toEqual(['fern & lily']);
  });

  test('$& injects the whole match and $$ escapes to one literal dollar', () => {
    expect(
      replacementsFor(
        'total 88 units',
        searchParams('\\d+', { replaceText: '($&)$$' })
      )
    ).toEqual(['(88)$']);
    // $$1 consumes the doubled dollar first, leaving a literal "$1" behind.
    expect(
      replacementsFor('apex', searchParams('(ap)(ex)', { replaceText: '$$1' }))
    ).toEqual(['$1']);
  });

  test('group references the pattern never captured collapse to empty text', () => {
    // DIVERGENCE: an implementation routing replacements through JS
    // String.replace would leave "$0" and out-of-range references like "$9"
    // as literal text. pierre's expandReplaceString resolves every $<digits>
    // token through match[n] ?? '', so $0 aliases the whole match and $9
    // becomes empty.
    expect(
      replacementsFor(
        'apex',
        searchParams('(ap)(ex)', { replaceText: '$0|$9|$2' })
      )
    ).toEqual(['apex||ex']);
  });

  test('anchors and word boundaries inside the match expand normally', () => {
    // ^, $, and \b context that coincides with the match edges survives the
    // slice re-execution, so expansion works for these patterns.
    expect(
      replacementsFor(
        'stem',
        searchParams('^(st)(em)$', { replaceText: '$2$1' })
      )
    ).toEqual(['emst']);
    expect(
      replacementsFor(
        'go north',
        searchParams('\\b(n\\w+)', { replaceText: '[$1]' })
      )
    ).toEqual(['[north]']);
  });

  test('case-insensitive expansion reflects the document casing, not the pattern', () => {
    expect(
      replacementsFor(
        'Reef',
        searchParams('(r)(eef)', { replaceText: '$1+$2', caseSensitive: false })
      )
    ).toEqual(['R+eef']);
  });

  test('literal (non-regex) mode passes dollar tokens through untouched', () => {
    expect(
      replacementsFor(
        'k1 k2',
        searchParams('k1', { replaceText: '$&-$1', regex: false })
      )
    ).toEqual(['$&-$1']);
  });

  test('lookbehind context before the match still expands its captures', () => {
    expect(
      replacementsFor(
        'k77',
        searchParams('(?<=k)(\\d+)', { replaceText: 'n$1' })
      )
    ).toEqual(['n77']);
  });

  test('lookahead context after the match still expands its captures', () => {
    expect(
      replacementsFor(
        'run!',
        searchParams('(\\w+)(?=!)', { replaceText: '<$1>' })
      )
    ).toEqual(['<run>']);
  });

  test('a lookahead that re-matches shorter on the slice still expands', () => {
    expect(
      replacementsFor('ooo', searchParams('o+(?=o)', { replaceText: '[$&]' }))
    ).toEqual(['[oo]']);
  });

  test('a pattern that matches nowhere leaves the document untouched', async () => {
    const host = mountReplaceHost('gray goose');
    try {
      await wait(0);
      host.regexToggle.click();
      setInputValue(host.queryInput, 'swan(\\w)');
      setInputValue(host.replaceInput, '$1');

      host.replaceButton.click();
      host.replaceAllButton.click();

      expect(host.appliedBatches).toEqual([]);
      expect(host.textDocument.getText()).toBe('gray goose');
      expect(host.matchesLabel()).toBe('0/0');
    } finally {
      host.dispose();
    }
  });
});

describe('zero-width-capable patterns terminate and skip empty matches', () => {
  test('a starred pattern reports only its non-empty matches', () => {
    // DIVERGENCE: a search that reported zero-length ranges would surface
    // hits on lines without a match; pierre suppresses every empty match and
    // only advances the scan past them, so bare-empty lines contribute
    // nothing.
    expect(findAll('brook\n\nmoon', 'o*')).toEqual([
      [2, 4],
      [8, 10],
    ]);
  });

  test('bare ^ and $ anchors report no matches at all', () => {
    // DIVERGENCE: every match of a bare anchor is zero-length, and pierre
    // never reports zero-length matches; the alternative convention is one
    // empty range per row.
    expect(findAll('ivy\nelm', '^')).toEqual([]);
    expect(findAll('ivy\nelm', '$')).toEqual([]);
  });

  test('an empty alternation arm only ever surfaces the non-empty arm', () => {
    expect(findAll('ame', 'm|')).toEqual([[1, 2]]);
  });

  test('an optional pattern skips empty positions across empty lines and doc edges', () => {
    // Non-empty hits at the very first and very last offset are still found;
    // the empty middle line and every empty match in between stay silent.
    expect(findAll('d\n\nd', 'd?')).toEqual([
      [0, 1],
      [3, 4],
    ]);
  });

  test('^.*$ returns whole-line ranges and stays silent on empty lines', () => {
    // Trailing newline: the empty final line yields no match either.
    expect(findAll('fig\n\nrye\n', '^.*$')).toEqual([
      [0, 3],
      [5, 8],
    ]);
  });

  test('a starred group terminates on lines where it can only match empty', () => {
    expect(findAll('axax\nbb\nax', '(?:ax)*')).toEqual([
      [0, 4],
      [8, 10],
    ]);
  });

  test('the empty-match advance steps over whole surrogate pairs', () => {
    // advancePastEmptyMatch moves the scan by one code POINT. A pattern whose
    // only non-empty alternative is a lone low surrogate can therefore never
    // fire mid-pair: the scan lands on 0, 2, 4, ... never on offset 1 or 3.
    expect(findAll('\u{1F600}\u{1F600}', '\uDE00|w*')).toEqual([]);
    // The same alternation still finds a real character after an astral one.
    expect(findAll('\u{1F600}w', '\uDE00|w*')).toEqual([[2, 3]]);
  });

  test('matches after astral characters land at UTF-16 offsets', () => {
    expect(findAll('\u{1F600}w\u{1F600}ww', 'w+')).toEqual([
      [2, 3],
      [5, 7],
    ]);
  });

  test('an invalid pattern reports zero matches instead of throwing', () => {
    // DIVERGENCE: a stricter contract would reject/throw on an unparseable
    // pattern; pierre compiles inside try/catch and treats it as "no matches".
    expect(findAll('text', '([')).toEqual([]);
  });
});

describe('anchored patterns around line breaks', () => {
  test('$-anchored matches end before each line break', () => {
    const text = 'oak\nelm\nfir';
    const table = new PieceTable(text);
    const hits = table.search(searchParams('\\w$'));

    expect(hits).toEqual([
      [2, 3],
      [6, 7],
      [10, 11],
    ]);
    for (const [start, end] of hits) {
      // The matched range never covers the break...
      expect(text.slice(start, end)).not.toMatch(/\n/);
      // ...and the end offset round-trips to the line's content end.
      const endPosition = table.positionAt(end);
      expect(endPosition.character).toBe(table.getLineLength(endPosition.line));
      expect(table.offsetAt(endPosition)).toBe(end);
    }
  });

  test('^ matches at column 0 after every break', () => {
    const table = new PieceTable('ash\nbay\ncedar\ndate');

    expect(table.search(searchParams('^\\w+'))).toEqual([
      [0, 3],
      [4, 7],
      [8, 13],
      [14, 18],
    ]);
    for (const [start] of table.search(searchParams('^\\w+'))) {
      expect(table.positionAt(start).character).toBe(0);
    }
    expect(table.search(searchParams('\\w$'))).toEqual([
      [2, 3],
      [6, 7],
      [12, 13],
      [17, 18],
    ]);
  });

  test('a trailing break adds no phantom match on the empty final line', () => {
    expect(findAll('app\n', 'p+$')).toEqual([[1, 3]]);
    expect(findAll('app\n', '.$')).toEqual([[2, 3]]);
    expect(findAll('app\n', '^')).toEqual([]);
  });
});

describe('replace progression through the search panel', () => {
  test('replacing with text containing the query steps past the insertion', async () => {
    const host = mountReplaceHost('ash elm ash');
    try {
      await wait(0);
      setInputValue(host.queryInput, 'ash');
      expect(host.scrolled).toEqual([[0, 3]]);
      expect(host.matchesLabel()).toBe('1/2');

      setInputValue(host.replaceInput, 'ashash');
      pressKey(host.replaceInput, 'Enter');

      expect(host.appliedBatches).toEqual([
        [{ start: 0, end: 3, text: 'ashash' }],
      ]);
      expect(host.textDocument.getText()).toBe('ashash elm ash');
      // The caret collapses at the END of the 6-char replacement ([6, 6], not
      // [3, 3] where the old match ended), and the next current match is the
      // one past the insertion — [11, 14], never [3, 6] which sits entirely
      // inside the text this replace just produced.
      expect(host.scrolled).toEqual([
        [0, 3],
        [6, 6],
        [11, 14],
      ]);
      expect(host.matchesLabel()).toBe('3/3');

      pressKey(host.replaceInput, 'Enter');
      expect(host.textDocument.getText()).toBe('ashash elm ashash');
      expect(host.scrolled.slice(-2)).toEqual([
        [17, 17],
        [0, 3],
      ]);
      expect(host.matchesLabel()).toBe('1/4');
    } finally {
      host.dispose();
    }
  });

  test('replace wraps to the document top once no match remains past the caret', async () => {
    // DIVERGENCE: a scan-driven replace would be one forward pass that stops
    // at the buffer end. pierre's panel wraps around (interactive-search
    // policy), so once forward matches are exhausted the next replace lands
    // on the first match again — including matches produced by earlier
    // replacements. Each step still edits a genuine current match.
    const host = mountReplaceHost('ash elm ash');
    try {
      await wait(0);
      setInputValue(host.queryInput, 'ash');
      setInputValue(host.replaceInput, 'ashash');
      pressKey(host.replaceInput, 'Enter'); // 'ashash elm ash', caret past [3, 6]
      pressKey(host.replaceInput, 'Enter'); // 'ashash elm ashash', caret at doc end

      pressKey(host.replaceInput, 'Enter'); // replaces [0, 3] again

      expect(host.textDocument.getText()).toBe('ashashash elm ashash');
      expect(host.scrolled).toEqual([
        [0, 3],
        [6, 6],
        [11, 14],
        [17, 17],
        [0, 3], // the second replace wraps here
        [6, 6],
        [6, 9],
      ]);
      expect(host.matchesLabel()).toBe('3/5');
    } finally {
      host.dispose();
    }
  });

  test('replacing with the empty string collapses the caret at the match start', async () => {
    const host = mountReplaceHost('oak elm fir');
    try {
      await wait(0);
      setInputValue(host.queryInput, 'elm');
      setInputValue(host.replaceInput, '');
      pressKey(host.replaceInput, 'Enter');

      expect(host.appliedBatches).toEqual([[{ start: 4, end: 7, text: '' }]]);
      expect(host.textDocument.getText()).toBe('oak  fir');
      expect(host.scrolled.at(-1)).toEqual([4, 4]);
      expect(host.matchesLabel()).toBe('0/0');
    } finally {
      host.dispose();
    }
  });

  test('replace all over adjacency-prone runs equals one forward scan', async () => {
    const contents = 'kkkkk\nkkk k';
    const host = mountReplaceHost(contents);
    try {
      await wait(0);
      setInputValue(host.queryInput, 'kk');
      setInputValue(host.replaceInput, 'z');
      host.replaceAllButton.click();

      expect(host.appliedBatches).toEqual([
        [
          { start: 0, end: 2, text: 'z' },
          { start: 2, end: 4, text: 'z' },
          { start: 6, end: 8, text: 'z' },
        ],
      ]);
      const expected = forwardScanReplaceAll(contents, 'kk', 'z');
      expect(expected).toBe('zzk\nzk k');
      expect(host.textDocument.getText()).toBe(expected);
    } finally {
      host.dispose();
    }
  });

  test('replace all with a query-containing replacement finishes in one pass', async () => {
    const contents = 'ash ashash';
    const host = mountReplaceHost(contents);
    try {
      await wait(0);
      setInputValue(host.queryInput, 'ash');
      setInputValue(host.replaceInput, 'ashash');
      host.replaceAllButton.click();

      // One batch, built from the pre-replacement match set: the matches the
      // replacements introduce are never themselves replaced.
      expect(host.appliedBatches).toHaveLength(1);
      const expected = forwardScanReplaceAll(contents, 'ash', 'ashash');
      expect(expected).toBe('ashash ashashashash');
      expect(host.textDocument.getText()).toBe(expected);
    } finally {
      host.dispose();
    }
  });

  test('replace all expands capture references per match', async () => {
    const host = mountReplaceHost('id 7 and 305');
    try {
      await wait(0);
      host.regexToggle.click();
      setInputValue(host.queryInput, '(\\d+)');
      setInputValue(host.replaceInput, '#$1#');
      host.replaceAllButton.click();

      expect(host.appliedBatches).toEqual([
        [
          { start: 3, end: 4, text: '#7#' },
          { start: 9, end: 12, text: '#305#' },
        ],
      ]);
      expect(host.textDocument.getText()).toBe('id #7# and #305#');
    } finally {
      host.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// search-vs-reference fuzz
// ---------------------------------------------------------------------------

// Deterministic LCG, same shape as the fuzz driver in editorPieceTable.test.ts.
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

// Independent line-splitting oracle: \n, lone \r, and \r\n (one break) — the
// same policy as computeLineOffsets.
function oracleLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      starts.push(i + 1);
    } else if (code === 13) {
      if (i + 1 < text.length && text.charCodeAt(i + 1) === 10) {
        i++;
      }
      starts.push(i + 1);
    }
  }
  return starts;
}

// String-based reference for PieceTable.search's documented contract: match
// line by line over break-stripped line text, drop zero-length matches, and
// map to document offsets. The whole-word check treats document edges and any
// charCode <= 32 as separators — equivalent to the production policy for the
// letters/digits/space/EOL alphabet the fuzz below sticks to.
function oracleSearchMatches(
  text: string,
  source: string,
  wholeWord: boolean
): [number, number][] {
  const out: [number, number][] = [];
  const starts = oracleLineStarts(text);
  const isSeparator = (ch: string | undefined) =>
    ch === undefined || ch.charCodeAt(0) <= 32;

  for (let line = 0; line < starts.length; line++) {
    const spanEnd = line + 1 < starts.length ? starts[line + 1] : text.length;
    let contentEnd = spanEnd;
    while (
      contentEnd > starts[line] &&
      (text[contentEnd - 1] === '\n' || text[contentEnd - 1] === '\r')
    ) {
      contentEnd--;
    }
    const lineText = text.slice(starts[line], contentEnd);
    const pattern = new RegExp(source, 'gm');
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(lineText)) !== null) {
      if (match[0].length === 0) {
        pattern.lastIndex = match.index + 1;
        continue;
      }
      const start = starts[line] + match.index;
      const end = start + match[0].length;
      if (
        !wholeWord ||
        (isSeparator(text[start - 1]) && isSeparator(text[end]))
      ) {
        out.push([start, end]);
      }
      if (match.index === pattern.lastIndex) {
        pattern.lastIndex++;
      }
    }
  }
  return out;
}

// Anchored, character-class, zero-width-capable, lookahead, and whole-word
// probes — one of each family the search machinery special-cases.
const FUZZ_PRESETS: { source: string; wholeWord?: boolean }[] = [
  { source: '^[a-h]+' },
  { source: '[0-9]+$' },
  { source: '[aeiou][a-z]' },
  { source: 'e*' },
  { source: '[a-z]+(?=[0-9])' },
  { source: 'gap', wholeWord: true },
];

function runSearchFuzz(
  seed: number,
  baseText: string,
  inserts: readonly string[],
  iterations: number
): void {
  const random = createRandom(seed);
  let text = baseText;
  const table = new PieceTable(text);

  for (let i = 0; i < iterations; i++) {
    if (random() < 0.6) {
      const insert = inserts[Math.floor(random() * inserts.length)];
      const offset = Math.floor(random() * (text.length + 1));
      table.insert(insert, offset);
      text = text.slice(0, offset) + insert + text.slice(offset);
    } else {
      const offset = Math.floor(random() * (text.length + 1));
      const length = Math.floor(random() * 5);
      table.delete(offset, length);
      text = text.slice(0, offset) + text.slice(offset + length);
    }
    expect(table.getText()).toBe(text);

    for (const preset of FUZZ_PRESETS) {
      const got = table.search(
        searchParams(preset.source, { wholeWord: preset.wholeWord ?? false })
      );
      const want = oracleSearchMatches(
        text,
        preset.source,
        preset.wholeWord ?? false
      );
      expect(got).toEqual(want);
    }
  }
}

describe('search agrees with a string-model oracle under random splices', () => {
  test('100 seeded LF-only splices keep every preset pattern on the oracle', () => {
    runSearchFuzz(
      0xa70e,
      'delta gap echo 12\nfox 345 gap\n\nhollow gap 6\nquiet end 78',
      ['gap', 'e', '90', '\n', ' ', 'axe', ''],
      100
    );
  });

  test('CR/LF-biased splices keep every preset pattern on the oracle', () => {
    runSearchFuzz(
      7,
      'delta gap echo 12\r\nfox 345 gap\n\nhollow gap 6\r\nquiet end 78',
      ['gap', 'e', '90', '\n', '\r', '\r\n', ' ', ''],
      40
    );
  });
});
describe('SearchPanelWidget', () => {
  test('delivers each search result with its preferred match and clears it with the query', () => {
    const dom = installDom();
    let widget: SearchPanelWidget<MatchRange> | undefined;
    try {
      const first: MatchRange = [0, 3];
      const second: MatchRange = [4, 7];
      const results: Record<string, SearchResult<MatchRange>> = {
        foo: { matches: [first, second], preferredMatch: second },
        bar: { matches: [first], preferredMatch: first },
        missing: { matches: [] },
      };
      const updates: SearchResult<MatchRange>[] = [];
      widget = new SearchPanelWidget<MatchRange>({
        containerElement: createContainer(),
        defaultQuery: '',
        search: ({ text }) => results[text],
        scrollToMatch: () => {},
        onUpdate: (result) => {
          updates.push(result);
          return result.preferredMatch != null
            ? result.matches.indexOf(result.preferredMatch)
            : undefined;
        },
        onClose: () => {},
      });
      widget.mount();
      const panel = widget.getHostElement().shadowRoot!;
      const input =
        panel.querySelector<HTMLInputElement>('input[data-search]')!;
      const count = panel.querySelector('[data-matches]')!;

      setInputValue(input, 'foo');
      expect(updates.at(-1)).toBe(results.foo);
      expect(count.textContent).toBe('2/2');
      setInputValue(input, 'bar');
      expect(updates.at(-1)).toBe(results.bar);
      expect(count.textContent).toBe('1/1');
      setInputValue(input, 'missing');
      expect(updates.at(-1)).toBe(results.missing);
      expect(count.textContent).toBe('0/0');
      setInputValue(input, 'foo');
      setInputValue(input, '');
      expect(updates.at(-1)).toEqual({ matches: [] });
      expect(count.textContent).toBe('0/0');
    } finally {
      widget?.cleanup();
      dom.cleanup();
    }
  });

  test('changes replacement capability without rebuilding controls or moving focus', async () => {
    const dom = installDom();
    try {
      const calls: string[] = [];
      const widget = new SearchPanelWidget<MatchRange>({
        containerElement: createContainer(),
        defaultQuery: 'foo',
        mode: 'replace',
        search: () => ({ matches: [[0, 3]] }),
        scrollToMatch: () => {},
        onUpdate: ({ matches }) => (matches.length > 0 ? 0 : undefined),
        onClose: () => {},
      });
      widget.mount();
      await wait(0);
      const panel = widget.getHostElement().shadowRoot!;
      const grid = panel.querySelector<HTMLElement>('[data-search-grid]')!;
      const toggle = panel.querySelector<HTMLButtonElement>(
        '[data-replace-toggle]'
      )!;
      expect(toggle.hidden).toBe(true);
      expect(toggle.ariaExpanded).toBe('false');
      const replacement = panel.querySelector<HTMLInputElement>(
        'input[data-replace]'
      )!;
      const query =
        panel.querySelector<HTMLInputElement>('input[data-search]')!;
      const outside = document.createElement('input');
      document.body.append(outside);
      outside.focus();
      const handlers = (name: string) => ({
        replaceMatch: (_match: MatchRange, params: SearchParams) => {
          calls.push(`${name}:${params.text}:${params.replaceText}`);
          return undefined;
        },
        replaceAll: () => {},
      });
      widget.setReplaceHandlers(handlers('first'));
      expect(grid.dataset.mode).toBe('replace');
      expect(toggle.hidden).toBe(false);
      expect(toggle.ariaExpanded).toBe('true');
      expect(document.activeElement).toBe(outside);
      expect(panel.querySelector('input[data-replace]')).toBe(replacement);
      setInputValue(replacement, 'bar');
      const button = panel.querySelector<HTMLButtonElement>(
        'button[title="Replace"]'
      )!;
      button.click();
      widget.setReplaceHandlers(undefined);
      expect(grid.dataset.mode).toBe('find');
      expect(toggle.hidden).toBe(true);
      expect(toggle.ariaExpanded).toBe('false');
      button.click();
      expect(calls).toEqual(['first:foo:bar']);
      widget.setReplaceHandlers(handlers('second'));
      expect(grid.dataset.mode).toBe('replace');
      expect(toggle.hidden).toBe(false);
      expect(toggle.ariaExpanded).toBe('true');
      expect(panel.querySelector('input[data-replace]')).toBe(replacement);
      expect(replacement.value).toBe('bar');
      expect(query.value).toBe('foo');
      expect(document.activeElement).toBe(outside);
      button.click();
      expect(calls).toEqual(['first:foo:bar', 'second:foo:bar']);
      widget.cleanup();
    } finally {
      dom.cleanup();
    }
  });

  test('runs in find-only mode without replace handlers', async () => {
    const dom = installDom();
    try {
      const searchCalls: SearchParams[] = [];
      const updates: MatchRange[][] = [];

      const widget = new SearchPanelWidget<MatchRange>({
        containerElement: createContainer(),
        defaultQuery: 'foo',
        mode: 'replace',
        search: (params) => {
          searchCalls.push(params);
          return { matches: [[0, 3]] };
        },
        scrollToMatch: () => {},
        onUpdate: ({ matches }) => {
          updates.push(matches);
          return matches.length > 0 ? 0 : undefined;
        },
        onClose: () => {},
      });
      widget.mount();

      await waitForAnimationFrame();

      const panel = getSearchPanelRoot();
      const grid = panel?.querySelector<HTMLElement>('[data-search-grid]');

      expect(searchCalls).toEqual([defaultSearchParams({ text: 'foo' })]);
      expect(updates).toEqual([[[0, 3]]]);
      expect(grid?.dataset.mode).toBe('find');
      const replacement = panel.querySelector<HTMLInputElement>(
        'input[data-replace]'
      )!;
      expect(replacement).not.toBeNull();
      expect(
        panel.querySelector<HTMLButtonElement>('[data-replace-toggle]')!.hidden
      ).toBe(true);
      pressKey(replacement, 'Enter');
      panel
        .querySelector<HTMLButtonElement>('button[title="Replace"]')!
        .click();
      panel
        .querySelector<HTMLButtonElement>('button[title="Replace All"]')!
        .click();
      expect(searchCalls).toHaveLength(1);
      expect(updates).toHaveLength(1);
      expect(
        panel.querySelector('#diffs-editor-icon-arrow-down')
      ).not.toBeNull();

      widget.setMode('replace');
      expect(grid?.dataset.mode).toBe('find');

      widget.cleanup();
    } finally {
      dom.cleanup();
    }
  });

  test('delegates replace actions to optional replace handlers', async () => {
    const dom = installDom();
    try {
      const matches: MatchRange[] = [
        [0, 3],
        [4, 7],
      ];
      const replacedMatches: [MatchRange, SearchParams][] = [];
      const scrolledMatches: [MatchRange, boolean][] = [];
      const replaceAllCalls: [MatchRange[], SearchParams][] = [];

      const widget = new SearchPanelWidget<MatchRange>({
        containerElement: createContainer(),
        defaultQuery: 'foo',
        mode: 'replace',
        search: () => ({ matches }),
        scrollToMatch: (match, retainFocus) => {
          scrolledMatches.push([match, retainFocus]);
        },
        replace: {
          replaceMatch: (match, params) => {
            replacedMatches.push([match, params]);
            return [11, 11];
          },
          replaceAll: (allMatches, params) => {
            replaceAllCalls.push([allMatches, params]);
          },
        },
        onUpdate: ({ matches: allMatches }) =>
          allMatches.length > 0 ? 0 : undefined,
        onClose: () => {},
      });
      widget.mount();

      await waitForAnimationFrame();

      const panel = getSearchPanelRoot();
      const replaceInput = panel.querySelector<HTMLInputElement>(
        'input[data-replace]'
      )!;
      replaceInput.value = 'bar';
      replaceInput.dispatchEvent(new Event('input', { bubbles: true }));

      panel
        .querySelector<HTMLButtonElement>('button[title="Replace"]')!
        .click();
      panel
        .querySelector<HTMLButtonElement>('button[title="Replace All"]')!
        .click();

      expect(replacedMatches).toEqual([
        [matches[0], defaultSearchParams({ text: 'foo', replaceText: 'bar' })],
      ]);
      expect(scrolledMatches).toContainEqual([[11, 11], true]);
      expect(replaceAllCalls).toEqual([
        [matches, defaultSearchParams({ text: 'foo', replaceText: 'bar' })],
      ]);

      widget.cleanup();
    } finally {
      dom.cleanup();
    }
  });
});

describe('SearchPanelWidget messages', () => {
  test('uses one result for a single match', async () => {
    const harness = createWidget('alpha beta', { selectCurrent: false });
    try {
      await wait(0);
      setInputValue(harness.input, 'alpha');
      expect(harness.matchesText()).toBe('1 result');
    } finally {
      harness.cleanup();
    }
  });

  test('reads every string from the i18n store when built', async () => {
    i18n.set({
      locale: 'fr',
      messages: {
        searchPlaceholder: 'Rechercher',
        replacePlaceholder: 'Remplacer',
        noSearchResults: 'Aucun résultat',
        searchResultCount:
          '{count, plural, one {# résultat} other {# résultats}}',
        searchResultPosition: '{index} sur {count}',
        toggleReplace: 'Afficher le remplacement',
        closeSearch: 'Fermer',
      },
    });
    try {
      const harness = createWidget('alpha beta alpha', {
        selectCurrent: false,
      });
      try {
        await wait(0);
        const panel = harness.widget.getHostElement().shadowRoot!;
        expect(harness.input.placeholder).toBe('Rechercher');
        expect(harness.replaceInput.placeholder).toBe('Remplacer');
        expect(harness.matchesText()).toBe('Aucun résultat');
        expect(
          panel.querySelector<HTMLButtonElement>('[data-replace-toggle]')
            ?.ariaLabel
        ).toBe('Afficher le remplacement');
        expect(
          panel.querySelector<HTMLButtonElement>('[data-search-close]')
            ?.ariaLabel
        ).toBe('Fermer');

        setInputValue(harness.input, 'alpha');
        expect(harness.matchesText()).toBe('2 résultats');
        pressKey(harness.input, 'Enter');
        expect(harness.matchesText()).toBe('1 sur 2');

        i18n.set();
        expect(harness.matchesText()).toBe('1/2');
        expect(harness.input.placeholder).toBe('Search');
        expect(harness.replaceInput.placeholder).toBe('Replace');
        expect(panel.querySelector('[data-search-close]')?.ariaLabel).toBe(
          'Close'
        );
      } finally {
        harness.cleanup();
      }
    } finally {
      i18n.set();
    }
  });
});

interface CustomPanelHarness {
  host: HTMLElement;
  element: HTMLElement;
  search: SearchPanelContext;
  states: SearchPanelState[];
  cleanupCount(): number;
  isClosed(): boolean;
  cleanup(): void;
}

// Mounts a SearchPanel with a custom UI the way the editor does for
// `renderSearchPanel`: the panel is inserted before a <pre> inside the host's
// shadow root, and the custom element is slotted from the host's light DOM.
// Records every state pushed to the custom UI.
function mountCustomPanel(contents: string): CustomPanelHarness {
  const dom = installDom();
  const textDocument = new TextDocument('inmemory://custom-panel', contents);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const preElement = document.createElement('pre');
  host.attachShadow({ mode: 'open' }).appendChild(preElement);

  const element = document.createElement('div');
  const states: SearchPanelState[] = [];
  let search: SearchPanelContext | undefined;
  let cleanupCount = 0;
  let closed = false;
  const panel = new SearchPanelWidget({
    search: (params) => ({ matches: textDocument.search(params) }),
    containerElement: preElement,
    slotHost: host,
    renderSearchPanel: (context) => {
      search = context;
      return {
        element,
        update: (state) => states.push(state),
        focus: () => {},
        cleanup: () => {
          cleanupCount++;
        },
      };
    },
    defaultQuery: '',
    scrollToMatch: () => {},
    onUpdate: ({ matches }) => (matches.length > 0 ? 0 : undefined),
    onClose: () => {
      closed = true;
    },
  });
  panel.mount();
  if (search === undefined) {
    throw new Error('custom panel was not rendered');
  }

  return {
    host,
    element,
    search,
    states,
    cleanupCount: () => cleanupCount,
    isClosed: () => closed,
    cleanup: () => {
      panel.cleanup();
      host.remove();
      dom.cleanup();
    },
  };
}

describe('custom search panel', () => {
  test('slots the panel from the light DOM and pushes search state', () => {
    const harness = mountCustomPanel('foo foo foo');
    try {
      // Page styles reach the panel because it stays in the light DOM and is
      // projected into the panel position through a slot.
      expect(harness.element.parentElement).toBe(harness.host);
      expect(harness.element.slot).toBe('search-panel');
      expect(
        harness.host.shadowRoot?.querySelector(
          '[data-search-panel] slot[name="search-panel"]'
        )
      ).not.toBeNull();

      harness.search.setState({ text: 'foo', regex: true });
      expect(harness.states.at(-1)).toEqual({
        text: 'foo',
        replaceText: '',
        caseSensitive: false,
        wholeWord: false,
        regex: true,
        mode: 'find',
        canReplace: false,
        searching: false,
        matchCount: 3,
        currentMatchIndex: 0,
      });

      harness.search.navigate('previous');
      expect(harness.states.at(-1)?.currentMatchIndex).toBe(2);
    } finally {
      harness.cleanup();
    }
  });

  test('close tears the panel down once and ignores later calls', () => {
    const harness = mountCustomPanel('foo foo foo');
    try {
      harness.search.setState({ text: 'foo' });
      harness.search.close();

      expect(harness.isClosed()).toBe(true);
      expect(harness.cleanupCount()).toBe(1);
      expect(harness.element.isConnected).toBe(false);
      expect(
        harness.host.shadowRoot?.querySelector('[data-search-panel]')
      ).toBeNull();

      const stateCount = harness.states.length;
      harness.search.setState({ text: 'bar' });
      harness.search.navigate('next');
      harness.search.close();
      expect(harness.states).toHaveLength(stateCount);
      expect(harness.cleanupCount()).toBe(1);
    } finally {
      harness.cleanup();
    }
  });
});

test('a session publishes immutable progress and only notifies changed selections', () => {
  const dom = installDom();
  let search!: SearchSession;
  let count = 0;
  let searching = true;
  const counts: number[] = [];
  const enabled: boolean[] = [];
  const queries: string[] = [];
  const pending: boolean[] = [];
  const objects: { count: number }[] = [];
  const states: SearchPanelState[] = [];
  const panel = new SearchPanelWidget({
    containerElement: document.createElement('pre'),
    defaultQuery: 'seed',
    renderSearchPanel(session) {
      search = session;
      expect(search.getSnapshot()).toMatchObject({
        text: 'seed',
        searching: true,
      });
      search.subscribe(
        (s) => s.matchCount,
        (value) => counts.push(value)
      );
      search.subscribe(
        (s) => s.matchCount > 0,
        (value) => enabled.push(value)
      );
      search.subscribe(
        (s) => s.text,
        (value) => queries.push(value)
      );
      search.subscribe(
        (s) => s.searching,
        (value) => pending.push(value)
      );
      search.subscribe(
        (s) => ({ count: s.matchCount }),
        (value) => objects.push(value),
        (a, b) => a.count === b.count
      );
      return { element: document.createElement('div'), focus() {} };
    },
    search: () => ({
      matches: Array.from({ length: count }, (_, index) => index),
      searching,
    }),
    onStateChange: (state) => {
      expect(state).toBe(search.getSnapshot());
      states.push(state);
    },
    onUpdate: () => undefined,
    scrollToMatch() {},
    onClose() {},
  });
  try {
    panel.mount();
    const first = search.getSnapshot();
    expect(Object.isFrozen(first)).toBe(true);
    panel.updateMatches();
    expect(search.getSnapshot()).toBe(first);
    count = 12;
    panel.updateMatches();
    count = 47;
    panel.updateMatches();
    searching = false;
    panel.updateMatches();
    expect(first.matchCount).toBe(0);
    expect(counts).toEqual([12, 47]);
    expect(enabled).toEqual([true]);
    expect(queries).toEqual([]);
    expect(pending).toEqual([false]);
    expect(objects).toEqual([{ count: 12 }, { count: 47 }]);
    expect(states).toHaveLength(4);
  } finally {
    panel.cleanup();
    dom.cleanup();
  }
});
