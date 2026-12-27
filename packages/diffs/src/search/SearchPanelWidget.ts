import { THEME_CSS_ATTRIBUTE, UNSAFE_CSS_ATTRIBUTE } from '../constants';
import {
  resolveFindAgainShortcut,
  resolveSearchShortcut,
} from '../editor/command';
import {
  getEditorIconSvg,
  type SVGSpriteNames,
  SVGSpriteSheet,
} from '../editor/sprite';
import { h } from '../editor/utils';
import { i18n } from '../i18n/I18n';
import {
  dequeueRender,
  queueRender,
} from '../managers/UniversalRenderingManager';
import type { DiffsMessageKey } from '../types';
import { wrapUnsafeCSS } from '../utils/cssWrappers';
import { ShadowStyle } from '../utils/shadowStyle';
import {
  type MatchRange,
  type SearchOptionDefaults,
  type SearchPanelInputs,
  type SearchPanelMode,
  type SearchPanelState,
  type SearchParams,
} from './index';
import searchPanelCSS from './SearchPanelWidget.css?inline';
import { createSearchSession, type SearchSession } from './SearchSession';

// Marks the panel's own CSS, like data-theme-css and data-unsafe-css do for the
// theme and unsafe CSS.
const SEARCH_PANEL_CSS_ATTRIBUTE = 'data-search-panel-css';

export interface SearchResult<TMatch> {
  matches: TMatch[];
  preferredMatch?: TMatch;
  searching?: boolean;
}

export interface SearchPanelReplaceHandlers<TMatch> {
  replaceMatch: (
    match: TMatch,
    searchParams: SearchParams
  ) => TMatch | undefined;
  replaceAll: (matches: TMatch[], searchParams: SearchParams) => void;
}

/** Actions a search panel uses to drive its host's search. */
export interface SearchPanelContext {
  /**
   * Updates the query, search options, replace text, or mode. Changing the
   * query or a search option re-runs the search.
   */
  setState(patch: Partial<SearchPanelInputs>): void;
  /** Selects the next or previous match, wrapping around the document. */
  navigate(direction: 'next' | 'previous'): void;
  /** Replaces the current match (or the next one) and moves past it. */
  replace(): void;
  /** Replaces every match as a single undo entry. */
  replaceAll(): void;
  /** Closes the panel and clears the match highlights. */
  close(): void;
}

/** Search panel UI returned from `renderSearchPanel`. */
export interface SearchPanelView {
  /**
   * Panel root. The host slots it over the top of the code from the light
   * DOM, so page styles apply. Position it with its own margins.
   */
  element: HTMLElement;
  /** Called with the latest search state after every change. */
  update?(state: SearchPanelState): void;
  /** Focus the find input and select its text on mount, mode switch, or focus restoration. */
  focus(): void;
  /** Called once when the panel closes, after its element is removed. */
  cleanup?(): void;
}

export interface MountedSearchPanelView extends SearchPanelView {
  onPanelElementChange?(element: HTMLElement | null): void;
}

export interface SearchPanelOptions<TMatch = MatchRange> {
  onPanelElementChange?: (
    element: HTMLElement | null,
    previous: HTMLElement | null
  ) => void;
  containerElement: HTMLElement;
  renderSearchPanel?: (search: SearchSession) => SearchPanelView;
  /** Forward the panel slot through the editor's enclosing shadow root. */
  slotHost?: HTMLElement;

  themeCSS?: string;
  unsafeCSS?: string;
  defaultQuery: string;
  defaults?: SearchOptionDefaults;
  mode?: SearchPanelMode;
  search: (searchParams: SearchParams) => SearchResult<TMatch>;
  scrollToMatch: (nextMatch: TMatch, retainFocus: boolean) => void;
  /**
   * Whether the current match was made current without being scrolled to. The
   * next find step then goes to it instead of the match after it.
   */
  currentMatchNeedsReveal?: () => boolean;
  replace?: SearchPanelReplaceHandlers<TMatch>;
  /** Query text or matching options changed; excludes replacement text and refreshes. */
  onQueryChange?: () => void;
  /**
   * Called with every new list of matches. Returns the index of the current
   * match in that list, or undefined when no match is current.
   */
  onUpdate: (
    result: SearchResult<TMatch>,
    options?: { skipNavigation?: boolean }
  ) => number | undefined;
  /** Reports the panel state on open and after every change. */
  onStateChange?: (state: SearchPanelState) => void;
  /**
   * Called before each find step, so the host can bring its matches up to
   * date first.
   */
  onBeforeNavigate?: () => void;
  onClose: () => void;
}

export class SearchPanelWidget<TMatch = MatchRange> {
  #host: HTMLDivElement;
  #view?: MountedSearchPanelView;
  #controls: HTMLElement | null = null;
  #restoreFocus?: () => void;
  #params: SearchParams;
  #shadowRoot: ShadowRoot;
  #themeStyle: ShadowStyle;
  #unsafeStyle?: ShadowStyle;
  #initializeMatches: () => void;
  #mount?: () => void;
  #closed = false;
  #disposeSession: () => void;
  #updateMatches?: (options?: { skipNavigation?: boolean }) => void;
  #applyMode?: (mode: SearchPanelMode) => void;
  #setReplaceHandlers?: (
    handlers: SearchPanelReplaceHandlers<TMatch> | undefined,
    pending?: boolean
  ) => void;
  #navigate?: (findPrevious: boolean) => void;
  #setQuery?: (text: string) => void;
  #hasReplaceHandlers?: () => boolean;
  #close?: () => void;

  constructor(options: SearchPanelOptions<TMatch>) {
    const {
      containerElement,
      renderSearchPanel,
      slotHost,
      themeCSS,
      unsafeCSS,
      defaultQuery,
      defaults,
      mode = 'find',
      search,
      scrollToMatch,
      currentMatchNeedsReveal,
      replace,
      onQueryChange,
      onUpdate,
      onStateChange,
      onBeforeNavigate,
      onClose,
    } = options;

    let replaceHandlers = replace;
    let requestedMode = mode;
    const normalizeMode = (nextMode: SearchPanelMode): SearchPanelMode =>
      replaceHandlers != null ? nextMode : 'find';

    const searchParams: SearchParams = {
      text: defaultQuery,
      replaceText: '',
      caseSensitive: defaults?.caseSensitive === true,
      wholeWord: defaults?.wholeWord === true,
      regex: defaults?.regex === true,
    };

    this.#params = searchParams;

    const matches: { all: TMatch[]; currentIndex: number | undefined } = {
      all: [],
      currentIndex: undefined,
    };

    const getSearchParamsSnapshot = (): SearchParams => ({ ...searchParams });

    const readState = (): SearchPanelState => ({
      ...searchParams,
      mode: normalizeMode(requestedMode),
      canReplace: replaceHandlers != null,
      matchCount: matches.all.length,
      searching,
      currentMatchIndex: matches.currentIndex,
    });

    const emitState = () => store.publish(readState());

    // A query the panel opens with is searching until its first results
    // arrive.
    let searching = defaultQuery !== '';

    let matchesUpdated = false;
    const updateMatches = (options?: { skipNavigation?: boolean }) => {
      if (this.#closed || (renderSearchPanel != null && this.#view == null)) {
        return;
      }
      matchesUpdated = true;
      const result =
        searchParams.text !== ''
          ? search(getSearchParamsSnapshot())
          : { matches: [] };
      matches.all = result.matches;
      searching = result.searching === true;
      matches.currentIndex = onUpdate(result, options);
      if (matches.all.length === 0) matches.currentIndex = undefined;
      emitState();
    };
    this.#updateMatches = updateMatches;

    const setState: SearchPanelContext['setState'] = ({ mode, ...params }) => {
      if (this.#closed) return;
      const previous = getSearchParamsSnapshot();
      Object.assign(searchParams, params);
      requestedMode = mode ?? requestedMode;
      // A renderer may seed preferences before returning its view.
      if (renderSearchPanel != null && this.#view == null) {
        searching = searchParams.text !== '';
        emitState();
        return;
      }
      if (
        previous.text !== searchParams.text ||
        previous.caseSensitive !== searchParams.caseSensitive ||
        previous.wholeWord !== searchParams.wholeWord ||
        previous.regex !== searchParams.regex
      ) {
        onQueryChange?.();
        updateMatches();
      } else if (params.text !== undefined && !matchesUpdated) {
        updateMatches();
      } else {
        emitState();
      }
    };
    this.#setQuery = (text) => {
      if (text !== searchParams.text) setState({ text });
    };

    const findNextMatch = (
      findPrevious: boolean = false,
      retainFocus: boolean = false
    ) => {
      onBeforeNavigate?.();
      // The host reports to its own callbacks while it catches up, and one of
      // them may close the panel.
      if (this.#closed) {
        return;
      }
      const { all, currentIndex } = matches;
      if (all.length > 0) {
        let nextIndex: number;
        if (currentIndex == null) {
          nextIndex = findPrevious ? all.length - 1 : 0;
        } else if (currentMatchNeedsReveal?.() === true) {
          nextIndex = currentIndex;
        } else {
          nextIndex =
            (currentIndex + (findPrevious ? -1 : 1) + all.length) % all.length;
        }
        matches.currentIndex = nextIndex;
        scrollToMatch(all[nextIndex], retainFocus);
      } else {
        matches.currentIndex = undefined;
      }
      emitState();
    };
    // Keep focus in the panel when stepping through matches from the inputs.
    this.#navigate = (findPrevious: boolean) =>
      findNextMatch(findPrevious, true);

    const replaceCurrentMatch = () => {
      const replace = replaceHandlers;
      if (
        this.#closed ||
        searching ||
        replace === undefined ||
        searchParams.text === '' ||
        matches.all.length === 0
      ) {
        return;
      }

      const currentMatch = matches.all[matches.currentIndex ?? 0];
      if (matches.currentIndex == null) {
        findNextMatch(false, true);
        // A navigation subscriber can close Find or change the search target.
        if (
          this.#closed ||
          searching ||
          replace !== replaceHandlers ||
          matches.currentIndex == null ||
          matches.all[matches.currentIndex] !== currentMatch
        )
          return;
      }

      const nextMatch = replace.replaceMatch(
        currentMatch,
        getSearchParamsSnapshot()
      );

      if (this.#closed) {
        return;
      }
      // Collapse after the replacement so the next search pass advances.
      if (nextMatch !== undefined) {
        scrollToMatch(nextMatch, true);
      }
      matches.currentIndex = undefined;
      updateMatches();
    };

    const replaceAllMatches = () => {
      const replace = replaceHandlers;
      if (
        this.#closed ||
        searching ||
        replace === undefined ||
        searchParams.text === '' ||
        matches.all.length === 0
      ) {
        return;
      }

      replace.replaceAll(matches.all.slice(), getSearchParamsSnapshot());
      matches.currentIndex = undefined;
      updateMatches();
    };

    // The host hears about the close while the panel is still in the page, so
    // it can tell whether the panel held focus.
    const close = () => {
      if (this.#closed) return;
      onClose();
      this.cleanup();
    };
    this.#close = close;

    this.#hasReplaceHandlers = () => replaceHandlers != null;
    this.#setReplaceHandlers = (handlers, pending) => {
      replaceHandlers = handlers;
      if (pending === true) {
        matches.all = [];
        matches.currentIndex = undefined;
        searching = true;
      }
      emitState();
    };

    this.#applyMode = (mode) => {
      requestedMode = mode;
      emitState();
      this.#view?.focus();
    };

    this.#host = h('div', {
      dataset: 'searchPanel',
    });
    const shadowRoot = this.#host.attachShadow({ mode: 'open' });
    const spriteContainer = document.createElement('div');
    spriteContainer.innerHTML = SVGSpriteSheet;
    const spriteElement = spriteContainer.firstElementChild;
    if (spriteElement instanceof SVGElement) {
      shadowRoot.appendChild(spriteElement);
    }
    this.#shadowRoot = shadowRoot;
    ShadowStyle.upsert(
      undefined,
      shadowRoot,
      SEARCH_PANEL_CSS_ATTRIBUTE,
      searchPanelCSS
    );
    this.#themeStyle = ShadowStyle.upsert(
      undefined,
      shadowRoot,
      THEME_CSS_ATTRIBUTE,
      themeCSS ?? ''
    );
    this.setUnsafeCSS(unsafeCSS);

    // An input or a mount callback may already have run the initial search.
    this.#initializeMatches = () => {
      if (matchesUpdated || this.#closed) {
        return;
      }
      updateMatches();
    };

    const store = createSearchSession(readState(), {
      panelRef: (element) => {
        const previous = this.#controls;
        if (previous === element) {
          return;
        }
        this.#controls = element;
        options.onPanelElementChange?.(element, previous);
        this.#view?.onPanelElementChange?.(element);
      },
      setState,
      navigate: (direction) => this.navigate(direction === 'previous'),
      replace: replaceCurrentMatch,
      replaceAll: replaceAllMatches,
      close,
    });
    const { session } = store;
    this.#disposeSession = () => {
      session.panelRef(null);
      store.dispose();
    };

    this.#mount = () => {
      if (this.#closed) return;
      this.#mount = undefined;
      const panel = h('div', { dataset: 'searchPanel' }, shadowRoot);
      if (renderSearchPanel != null) {
        const view = renderSearchPanel(session);
        if (this.#closed) {
          view.element.remove();
          view.cleanup?.();
          return;
        }
        this.#view = view;
        if (this.#controls != null) {
          this.#view.onPanelElementChange?.(this.#controls);
        }
        panel.append(h('slot', { name: 'search-panel' }));
        if (slotHost != null) {
          this.#host.append(
            h('slot', { name: 'search-panel', slot: 'search-panel' })
          );
        }
        view.element.slot = 'search-panel';
        (slotHost ?? this.#host).append(view.element);
      } else {
        const view = createDefaultSearchPanel(session, findNextMatch);
        this.#view = view;
        this.#restoreFocus = view.restoreFocus;
        panel.append(view.element);
      }
      if (this.#closed) return;
      containerElement.before(this.#host);
      const report = (state: SearchPanelState) => {
        this.#view?.update?.(state);
        if (!this.#closed && session.getSnapshot() === state)
          onStateChange?.(state);
      };
      session.subscribe(report);
      report(session.getSnapshot());
      this.#view?.focus();
    };
  }

  // Inserts the panel and reports its initial state. Separate from the
  // constructor so the host holds the panel before any callback can close it.
  mount(options?: { deferInitialSearch?: boolean }): void {
    if (this.#mount == null) return;
    this.#mount();
    if (this.#closed) return;
    if (options?.deferInitialSearch === true) {
      queueRender(this.#initializeMatches);
    } else {
      this.#initializeMatches();
    }
  }

  getHostElement(): HTMLDivElement {
    return this.#host;
  }

  getBounds(): DOMRect {
    return (
      this.#controls ??
      this.#view?.element ??
      this.#host
    ).getBoundingClientRect();
  }

  ownsEvent(event: Event): boolean {
    const path = event.composedPath();
    return (
      path.includes(this.#host) ||
      (this.#controls != null && path.includes(this.#controls))
    );
  }

  setThemeCSS(themeCSS: string | undefined): void {
    this.#themeStyle.setText(themeCSS ?? '');
  }

  setUnsafeCSS(css: string | undefined): void {
    if (!css) {
      this.#unsafeStyle?.remove();
      this.#unsafeStyle = undefined;
      return;
    }
    this.#unsafeStyle = ShadowStyle.upsert(
      this.#unsafeStyle,
      this.#shadowRoot,
      UNSAFE_CSS_ATTRIBUTE,
      wrapUnsafeCSS(css)
    );
  }

  hasQuery(): boolean {
    return this.#params.text !== '';
  }

  hasReplaceHandlers(): boolean {
    return this.#hasReplaceHandlers?.() === true;
  }

  focus(): void {
    if (this.#restoreFocus != null) {
      this.#restoreFocus();
      return;
    }
    if (!this.hasFocus()) this.#view?.focus();
  }

  hasFocus(): boolean {
    const element = this.#controls ?? this.#view?.element;
    if (element == null) return false;
    const root = element.getRootNode() as Document | ShadowRoot;
    return element.contains(root.activeElement);
  }

  navigate(findPrevious: boolean): void {
    this.#initializeMatches();
    if (this.#closed) {
      return;
    }
    this.#navigate?.(findPrevious);
  }

  setQuery(text: string): void {
    this.#setQuery?.(text);
  }

  updateMatches(options?: { skipNavigation?: boolean }): void {
    this.#updateMatches?.(options);
  }

  setMode(mode: SearchPanelMode): void {
    this.#applyMode?.(mode);
  }

  setReplaceHandlers(
    handlers: SearchPanelReplaceHandlers<TMatch> | undefined,
    pending?: boolean
  ): void {
    this.#setReplaceHandlers?.(handlers, pending);
  }

  // Tears the panel down the way the close button and Escape-in-input do: runs
  // onClose so the editor clears its match highlights, then removes the DOM.
  // Prefer this over cleanup() for any user-initiated dismissal.
  close(): void {
    this.#close?.();
  }

  // DOM-only teardown. Does NOT run onClose, so it leaves the editor's match
  // highlights in place; only use it when the caller clears that state itself
  // (e.g. a full editor reset). User-initiated dismissals should call close().
  cleanup(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#disposeSession();
    const view = this.#view;
    this.#view = undefined;
    this.#restoreFocus = undefined;
    dequeueRender(this.#initializeMatches);
    this.#host.remove();
    view?.element.remove();
    view?.cleanup?.();
  }
}

interface DefaultSearchPanelView extends SearchPanelView {
  restoreFocus(): void;
}

// The built-in controls render the same state and invoke the same actions as
// a custom view. Mouse navigation can also return focus to the host.
function createDefaultSearchPanel(
  search: SearchPanelContext,
  findNextMatch: (previous?: boolean, retainFocus?: boolean) => void
): DefaultSearchPanelView {
  const {
    close,
    replace: replaceCurrentMatch,
    replaceAll: replaceAllMatches,
  } = search;
  const applyMode = (mode: SearchPanelMode) => {
    search.setState({ mode });
    focus();
  };
  const matchResultElement = h('div', { dataset: { matches: '' } });
  let spinnerMessageVersion: number | undefined;
  const clearSearchingIndicator = () => {
    spinnerMessageVersion = undefined;
    delete matchResultElement.dataset.searching;
    matchResultElement.removeAttribute('aria-label');
  };
  const showNoMatches = (searching: boolean) => {
    // Keep a spinner that is already showing. A new one starts turning
    // from the beginning, so replacing it on every update freezes it.
    if (searching) {
      if (spinnerMessageVersion === i18n.version) return;
      if (spinnerMessageVersion == null) {
        matchResultElement.dataset.searching = '';
        matchResultElement.innerHTML = getEditorIconSvg('loader', 16);
      }
      const label = i18n.t('searching');
      if (matchResultElement.ariaLabel !== label) {
        matchResultElement.ariaLabel = label;
      }
      spinnerMessageVersion = i18n.version;
    } else {
      clearSearchingIndicator();
      matchResultElement.textContent = i18n.t('noSearchResults');
    }
    matchResultElement.toggleAttribute('data-no-matches', !searching);
  };
  const updateCurrentMatch = (
    currentIndex: number | undefined,
    count: number
  ) => {
    clearSearchingIndicator();
    matchResultElement.textContent =
      currentIndex != null
        ? i18n.t('searchResultPosition', {
            index: currentIndex + 1,
            count,
          })
        : i18n.t('searchResultCount', { count });
  };

  const buttonLabels = new Map<HTMLButtonElement, DiffsMessageKey>();

  // Shared builder for the panel's icon controls. Every clickable control is a
  // real <button> so it gets focus, keyboard activation, and native disabled
  // handling for free; `getEditorIconSvg` marks the glyph aria-hidden, so the
  // accessible name comes from `label` (also used as the hover title).
  const iconButton = (opts: {
    icon: SVGSpriteNames;
    label: DiffsMessageKey;
    size?: number;
    dataset?: Record<string, string>;
    onClick: () => void;
  }) => {
    const button = h('button', {
      type: 'button',
      dataset: { searchIcon: '', ...opts.dataset },
      innerHTML: getEditorIconSvg(opts.icon, opts.size ?? 16),
      onclick: opts.onClick,
    });
    buttonLabels.set(button, opts.label);
    return button;
  };

  // Builds an always-visible icon button that toggles one boolean search
  // option (case/whole-word/regex). The button reflects its on/off state via
  // `aria-pressed` so the stylesheet can highlight it and assistive tech can
  // announce it.
  const makeToggle = (
    icon: SVGSpriteNames,
    label: DiffsMessageKey,
    key: 'caseSensitive' | 'wholeWord' | 'regex'
  ) => {
    const button = iconButton({
      icon,
      label,
      size: 14,
      onClick: () => {
        search.setState({ [key]: button.ariaPressed !== 'true' });
      },
    });
    return button;
  };

  const caseSensitiveToggle = makeToggle('case', 'matchCase', 'caseSensitive');
  const wholeWordToggle = makeToggle('whole-word', 'wholeWord', 'wholeWord');
  const regexToggle = makeToggle('regex', 'regularExpression', 'regex');

  const inputElement = h('input', {
    type: 'text',
    dataset: 'search',
    oninput: (e: Event) => {
      search.setState({ text: (e.target as HTMLInputElement).value });
    },
    onkeydown: (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) {
        return;
      }
      const shortcut = resolveSearchShortcut(e);
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        findNextMatch(e.shiftKey, true);
      } else if (shortcut === 'next' || shortcut === 'previous') {
        // Override the native browser find-again shortcut so cmd+g steps to
        // the next match and cmd+shift+g to the previous one.
        e.preventDefault();
        findNextMatch(shortcut === 'previous', true);
      } else if (shortcut != null) {
        // Prevent the default browser search panel and switch the panel mode
        // in place (cmd+f -> find, cmd+opt+f -> find/replace).
        e.preventDefault();
        applyMode(shortcut);
      }
    },
  });

  // Search options occupy the grid cell that previously held the count.
  const searchTogglesElement = h('div', {
    dataset: 'searchToggles',
    children: [caseSensitiveToggle, wholeWordToggle, regexToggle],
  });

  // The result count shares the fixed-width find box with the input. Its
  // intrinsic width reduces the input's available space without moving any
  // controls as counts gain digits.
  const findInputBox = h('div', {
    dataset: { inputBox: '', find: '' },
    children: [inputElement, matchResultElement],
  });

  // Held so the no-results state can toggle their native disabled flag.
  const prevButton = iconButton({
    icon: 'arrow-up',
    label: 'previousMatch',
    onClick: () => {
      findNextMatch(true);
    },
  });
  const nextButton = iconButton({
    icon: 'arrow-down',
    label: 'nextMatch',
    onClick: () => {
      findNextMatch();
    },
  });
  prevButton.disabled = true;
  nextButton.disabled = true;

  const navElement = h('div', {
    dataset: 'searchNav',
    children: [prevButton, nextButton],
  });

  const closeElement = iconButton({
    icon: 'close',
    label: 'closeSearch',
    onClick: close,
    dataset: { searchClose: '' },
  });

  const replaceInputElement = h('input', {
    type: 'text',
    dataset: 'replace',
    value: '',
    oninput: (e: Event) => {
      search.setState({ replaceText: (e.target as HTMLInputElement).value });
    },
    onkeydown: (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) {
        return;
      }
      const findAgain = resolveFindAgainShortcut(e);
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        replaceCurrentMatch();
      } else if (findAgain !== undefined) {
        e.preventDefault();
        findNextMatch(findAgain === 'previous', true);
      }
    },
  });

  // The replace input and its action buttons are tagged as replace cells so
  // they can be hidden together when the panel is in find-only mode.
  const replaceInputBox = h('div', {
    dataset: { inputBox: '', replace: '', replaceCell: '' },
    children: [replaceInputElement],
  });

  const replaceButton = iconButton({
    icon: 'replace',
    label: 'replaceMatch',
    onClick: replaceCurrentMatch,
  });
  const replaceAllButton = iconButton({
    icon: 'replace-all',
    label: 'replaceAllMatches',
    onClick: replaceAllMatches,
  });
  const replaceActionsElement = h('div', {
    dataset: { replaceActions: '', replaceCell: '' },
    children: [replaceButton, replaceAllButton],
  });

  // Keep the replace row reachable without its keyboard shortcut.
  const replaceToggleElement = iconButton({
    icon: 'chevron',
    label: 'toggleReplace',
    dataset: { replaceToggle: '' },
    onClick: () => {
      if (gridElement.dataset.mode === 'replace') {
        applyMode('find');
      } else {
        applyMode('replace');
        replaceInputElement.focus();
      }
    },
  });

  // Cells are positioned by CSS grid-template-areas (see SearchPanelWidget.css), so DOM
  // order here only drives tab/reading order, not layout. Keep the replace
  // input directly after the find input so Tab walks
  // chevron -> find -> replace before reaching the nav arrows and close
  // button.
  const gridElement = h('div', {
    dataset: { searchGrid: '' },
    children: [
      replaceToggleElement,
      findInputBox,
      replaceInputBox,
      replaceActionsElement,
      searchTogglesElement,
      navElement,
      closeElement,
    ],
  });

  const refreshMessages = () => {
    inputElement.placeholder = i18n.t('searchPlaceholder');
    replaceInputElement.placeholder = i18n.t('replacePlaceholder');
    for (const [button, key] of buttonLabels) {
      button.title = i18n.t(key);
      button.ariaLabel = button.title;
    }

    if (latestState != null) renderCount(latestState);
  };
  let latestState: SearchPanelState | undefined;
  const renderCount = ({
    matchCount,
    currentMatchIndex,
    searching,
  }: SearchPanelState) => {
    if (matchCount === 0) {
      showNoMatches(searching);
    } else {
      delete matchResultElement.dataset.noMatches;
      updateCurrentMatch(currentMatchIndex, matchCount);
    }
  };
  const focus = () => {
    inputElement.focus();
    inputElement.select();
  };
  // Move focus within the panel before hiding or disabling the control that
  // owns it so the user can keep typing in the panel.
  const updateControls = (state: SearchPanelState) => {
    const { mode, canReplace, searching } = state;
    const showReplaceRow = mode === 'replace';
    const disableNavigation = state.matchCount === 0;
    if (
      (disableNavigation && navElement.matches(':focus-within')) ||
      (!canReplace && replaceToggleElement.matches(':focus')) ||
      (!showReplaceRow &&
        (replaceInputBox.matches(':focus-within') ||
          replaceActionsElement.matches(':focus-within')))
    ) {
      inputElement.focus({ preventScroll: true });
    } else if (searching && replaceActionsElement.matches(':focus-within')) {
      replaceInputElement.focus({ preventScroll: true });
    }
    // A focus listener can synchronously publish a newer state.
    if (latestState !== state) return;
    replaceButton.disabled = searching;
    replaceAllButton.disabled = searching;
    prevButton.disabled = disableNavigation;
    nextButton.disabled = disableNavigation;
    gridElement.dataset.mode = mode;
    gridElement.toggleAttribute('data-can-replace', canReplace);
    replaceToggleElement.hidden = !canReplace;
    replaceToggleElement.ariaExpanded = String(showReplaceRow);
  };
  refreshMessages();
  return {
    element: h('div', { dataset: 'editorWidget', children: [gridElement] }),
    focus,
    restoreFocus: () => inputElement.focus(),
    cleanup: i18n.subscribe({ onMessagesChange: refreshMessages }),
    update(state) {
      latestState = state;
      renderCount(state);
      if (inputElement.value !== state.text) {
        inputElement.value = state.text;
      }
      if (replaceInputElement.value !== state.replaceText) {
        replaceInputElement.value = state.replaceText;
      }
      caseSensitiveToggle.ariaPressed = String(state.caseSensitive);
      wholeWordToggle.ariaPressed = String(state.wholeWord);
      regexToggle.ariaPressed = String(state.regex);
      updateControls(state);
    },
  };
}
