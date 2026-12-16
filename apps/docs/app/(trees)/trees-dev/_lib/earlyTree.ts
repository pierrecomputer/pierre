import type { FileTree } from '@pierre/trees';

export interface PreviewHost extends HTMLElement {
  restartPreview?: () => void;
  extendPreview?: (data: (string | string[])[]) => void;
  publishTree?: (model: FileTree) => void;
  retainPreview?: (model: FileTree) => boolean;
  cancelPreview?: () => void;
  releaseWheel?: () => void;
}

// Handle desktop wheel deltas in order through model publication. Cancel
// their default scroll directly. An overflow box inside the pane would
// trap the sticky window and expose the spacer during fast thumb drags.
export function startWheel(id: string, height: number) {
  const host: PreviewHost | null = document.getElementById(id);
  const root = host?.shadowRoot;
  if (host == null || root == null || navigator.maxTouchPoints > 0) return;
  const events = new AbortController();
  let residual = 0;
  let lastTop = -1;
  root.addEventListener(
    'wheel',
    (event) => {
      if (
        !(event instanceof WheelEvent) ||
        !event.isTrusted ||
        !event.cancelable ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.deltaY === 0
      )
        return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const pane = target.closest<HTMLElement>(
        '[data-file-tree-virtualized-scroll]'
      );
      if (pane == null) return;
      const top = pane.scrollTop;
      const bottom = pane.scrollHeight - pane.clientHeight;
      const step =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? height
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? pane.clientHeight
            : 1;
      const shift = event.deltaY * step;
      if ((top <= 0 && shift < 0) || (top >= bottom && shift > 0)) {
        residual = 0;
        return;
      }
      event.preventDefault();
      const next = Math.max(
        0,
        Math.min(bottom, top + shift + (top === lastTop ? residual : 0))
      );
      pane.scrollTop = next;
      lastTop = pane.scrollTop;
      residual = next - lastTop;
      // A trusted pointerdown can arrive before the next scroll event.
      // Publish the new hit targets in the same turn as their offset.
      if (lastTop !== top)
        pane.dispatchEvent(new Event('file-tree-wheel-position'));
    },
    { capture: true, passive: false, signal: events.signal }
  );
  host.releaseWheel = () => {
    events.abort();
    delete host.releaseWheel;
  };
}

// Runs from the parser, inside the declarative shadow root. Keep this
// self-contained so the first interactive frame has no module dependency.
export function startPreview(
  id: string,
  firstChunk: string | string[],
  height: number,
  count: number,
  installWheel: typeof startWheel,
  extension?: (string | string[])[]
) {
  installWheel(id, height);
  const host: PreviewHost | null = document.getElementById(id);
  const root = host?.shadowRoot;
  if (host == null || root == null) return;
  const events = new AbortController();
  const { signal } = events;
  const closed = new Set<string>();
  const selected = new Set<string>();
  let focused = '';
  let anchor = '';
  let pending: FileTree | undefined;
  let pressed: HTMLButtonElement | undefined;
  let viewport: HTMLElement | undefined;
  let restore: (() => void) | undefined;

  // Decode only as far as the last requested row. Appending to the
  // existing projection avoids charging the whole prefix on first paint.
  const parents = [-1];
  let cursor = 0;
  const unpack = (chunk: string | string[]) =>
    typeof chunk === 'string'
      ? chunk !== ''
        ? chunk.split('\x7f')
        : []
      : chunk;
  let base = unpack(firstChunk);
  let windows: (string | string[])[] = [];
  let entries = base;
  let offline = false;
  let skip = Infinity;
  const rows: {
    name: string;
    path: string;
    depth: number;
    folder: boolean;
    parent: number;
  }[] = [];
  function project(end: number) {
    while (rows.length < end && cursor < entries.length) {
      const entry = entries[cursor++];
      const depth = entry.charCodeAt(0) - 64;
      if (depth > skip) continue;
      const parent = parents[depth];
      const suffix = entry.slice(1);
      const path = (rows[parent]?.path ?? '') + suffix;
      const folder = suffix.endsWith('/');
      const name = folder ? suffix.slice(0, -1) : suffix;
      parents[depth + 1] = rows.length;
      skip = closed.has(path) ? depth : Infinity;
      rows.push({ name, path, depth, folder, parent });
    }
  }
  const pane = () =>
    root?.querySelector<HTMLElement>('[data-file-tree-virtualized-scroll]');
  // Handle only events from this preview. React may intercept discrete
  // events on document while its root is still hydrating.
  function target(event: Event) {
    if (event.target !== host || gap?.isConnected === true) return;
    return event
      .composedPath()
      .find(
        (node): node is HTMLButtonElement =>
          node instanceof HTMLButtonElement &&
          node.dataset.itemPath != null &&
          node.getRootNode() === root
      );
  }
  const totalHeight = Math.min(8_000_000, count * height);
  const pool = new Map<number, HTMLButtonElement>();
  // Keep a stable origin for overlapping scrolls. A jump of a whole
  // window can reuse each old slot at the same relative y coordinate.
  let origin = 0;
  let previousEnd = 0;
  let previousStart = 0;
  const spare: HTMLButtonElement[] = [];
  let gap: HTMLElement | undefined;
  function select(button: HTMLButtonElement) {
    const path = button.dataset.itemPath!;
    const active = selected.has(path);
    if (button.getAttribute('aria-selected') !== String(active)) {
      button.setAttribute('aria-selected', String(active));
      if (active) button.dataset.itemSelected = 'true';
      else delete button.dataset.itemSelected;
    }
    const tabIndex =
      path === (focused !== '' ? focused : rows[0]?.path) ? 0 : -1;
    if (button.tabIndex !== tabIndex) button.tabIndex = tabIndex;
  }

  // Use the SSR sprite and the same spacing and label sections as
  // renderFileTreeRowContent. Only static markup belongs in this template.
  const sections = document.createElement('template');
  sections.innerHTML =
    '<div data-item-section="icon"><svg aria-hidden="true" data-align-capitals="false" viewBox="0 0 16 16" width="16" height="16"><use></use></svg></div>' +
    '<div data-item-section="content"></div>';

  // Reuse guide nodes on a fling. Walk visible parents so a flattened
  // directory contributes one guide, regardless of how many names it joins.
  function label(
    button: HTMLButtonElement,
    row: (typeof rows)[number],
    parent: string
  ) {
    const content = button.lastElementChild!;
    const icon = content.previousElementSibling!;
    let spacing = icon.previousElementSibling;
    if (row.depth === 0) spacing?.remove();
    else {
      if (spacing == null) {
        spacing = document.createElement('div');
        spacing.setAttribute('data-item-section', 'spacing');
        button.prepend(spacing);
      }
      while (spacing.childElementCount > row.depth)
        spacing.lastElementChild!.remove();
      while (spacing.childElementCount < row.depth) {
        const guide = document.createElement('div');
        guide.dataset.itemSection = 'spacing-item';
        spacing.append(guide);
      }
      let index = row.parent;
      for (
        let guide = spacing.lastElementChild;
        guide != null;
        guide = guide.previousElementSibling
      ) {
        const ancestor = rows[index];
        if (guide.getAttribute('data-ancestor-path') !== ancestor.path)
          guide.setAttribute('data-ancestor-path', ancestor.path);
        index = ancestor.parent;
      }
    }
    const svg = icon.firstElementChild!;
    const symbol = row.folder
      ? 'file-tree-icon-chevron'
      : 'file-tree-icon-file';
    if (svg.getAttribute('data-icon-name') !== symbol) {
      svg.setAttribute('data-icon-name', symbol);
      svg.firstElementChild!.setAttribute('href', '#' + symbol);
    }
    if (!row.name.includes('/')) {
      let name = content.firstElementChild;
      if (name?.hasAttribute('data-truncate-container') !== true) {
        name = document.createElement('span');
        name.setAttribute('data-truncate-container', 'truncate');
        content.replaceChildren(name);
      }
      name.textContent = row.name;
      return;
    }
    const path = document.createElement('span');
    path.dataset.itemFlattenedPath = 'true';
    const segments = document.createElement('span');
    segments.dataset.itemFlattenedSubitems = 'true';
    for (const name of row.name.split('/')) {
      if (segments.childElementCount > 0) segments.append('/');
      parent += name + '/';
      const segment = document.createElement('span');
      segment.dataset.itemFlattenedSubitem = parent;
      segment.textContent = name;
      segments.append(segment);
    }
    path.append(segments);
    content.replaceChildren(path);
  }

  // Keep the native scroller and spacer. Swap only the inner window, so
  // the browser keeps its wheel transaction through model publication.
  let paintedTop = -1;
  function paint() {
    const scroll = pane();
    if (scroll == null || root == null) return;
    paintedTop = scroll.scrollTop;
    const size =
      scroll.clientHeight > 0
        ? scroll.clientHeight
        : Math.min(innerHeight, 820);
    if (viewport == null) {
      const list = scroll.querySelector<HTMLElement>(
        '[data-file-tree-virtualized-list]'
      )!;
      const sticky = scroll.querySelector<HTMLElement>(
        '[data-file-tree-sticky-overlay]'
      );
      const window = list.querySelector<HTMLElement>(
        '[data-file-tree-virtualized-sticky]'
      )!;
      const original = list.style.height;
      sticky?.remove();
      viewport = document.createElement('div');
      viewport.dataset.fileTreeVirtualizedSticky = 'true';
      viewport.style.contain = 'strict';
      window.replaceWith(viewport);
      list.style.height = totalHeight + 'px';
      restore = () => {
        viewport!.replaceWith(window);
        if (sticky != null) scroll.prepend(sticky);
        list.style.height = original;
      };
    }
    if (offline) {
      project(Infinity);
      const spacer = viewport.parentElement!;
      const available = rows.length * height + 'px';
      if (spacer.style.height !== available) spacer.style.height = available;
      paintedTop = scroll.scrollTop;
    } else project(Math.ceil((paintedTop + size) / height) + 1);
    if (viewport.style.height !== size + 'px')
      viewport.style.height = size + 'px';

    // Keep the thumb at its requested destination for publication. Until
    // those rows arrive, pin the last complete window of real preview rows.
    const availableHeight = rows.length * height;
    const waiting = !offline && paintedTop + size > availableHeight;
    let strip = viewport.firstElementChild as HTMLElement | null;
    if (strip == null) {
      strip = document.createElement('div');
      strip.dataset.fileTreeVirtualizedRows = 'true';
      viewport.append(strip);
    }
    if (waiting && gap?.isConnected !== true) {
      gap ??= document.createElement('div');
      gap.dataset.fileTreeStreamGap = '';
      gap.setAttribute('role', 'status');
      gap.textContent = 'Loading files at this position…';
      gap.style.cssText =
        'position:absolute;inset:4px 4px auto auto;padding:4px 8px;' +
        'background:var(--trees-bg);border:1px solid currentColor;z-index:1';
      viewport.append(gap);
      strip.setAttribute('aria-disabled', 'true');
      strip.style.pointerEvents = 'none';
    } else if (!waiting && gap?.isConnected === true) {
      gap.remove();
      strip.removeAttribute('aria-disabled');
      strip.style.removeProperty('pointer-events');
    }
    // Folding the final available root can leave less than a screenful.
    // Retain the previous non-interactive rows until we can replace them.
    if (waiting && availableHeight < size && pool.size > 0) return;
    const top = Math.min(paintedTop, Math.max(0, availableHeight - size));
    const first = Math.max(0, Math.floor(top / height) - 1);
    const last = Math.min(rows.length, Math.ceil((top + size) / height) + 1);
    // On short shifts just change the sub-window translation. Real button
    // nodes stay with their paths, including focused and pressed rows.
    // Once at least half of the previous window has left, recycling in
    // slot order avoids writing a new position on nearly every row.
    // Pressed and focused nodes must keep their path until release.
    const active = root.activeElement;
    const jump =
      first >= previousEnd ||
      last <= previousStart ||
      (active == null &&
        pressed == null &&
        Math.abs(first - previousStart) * 2 >= last - first);
    const start = jump ? first : origin;
    previousStart = first;
    previousEnd = last;
    for (const [i, button] of pool) {
      if (button === pressed || button === active) {
        if (jump) button.style.top = (i - start) * height + 'px';
        continue;
      }
      if (
        jump ||
        i < first ||
        i >= last ||
        button.dataset.itemPath !== rows[i]?.path
      ) {
        pool.delete(i);
        spare.push(button);
      }
    }
    origin = start;
    // The clip stays fixed at the viewport. Translate its children as a
    // group by the fractional-row remainder, not each label separately.
    strip.style.translate = '0 ' + (start * height - top) + 'px';
    let used = 0;
    for (let i = first; i < last; i++) {
      const row = rows[i];
      const current = pool.get(i);
      if (current?.dataset.itemPath === row.path) continue;
      const button = spare[used++] ?? document.createElement('button');
      if (button.parentNode == null) {
        button.type = 'button';
        button.dataset.type = 'item';
        button.setAttribute('role', 'treeitem');
        button.style.minHeight = height + 'px';
        button.append(sections.content.cloneNode(true));
        strip.append(button);
      }
      const type = row.folder ? 'folder' : 'file';
      const y = (i - start) * height + 'px';
      if (button.dataset.itemType !== type) button.dataset.itemType = type;
      if (button.style.top !== y) button.style.top = y;
      button.dataset.itemPath = row.path;
      const parent = rows[row.parent]?.path ?? '';
      if (button.dataset.itemParentPath !== parent)
        button.dataset.itemParentPath = parent;
      if (button.getAttribute('aria-level') !== String(row.depth + 1))
        button.setAttribute('aria-level', String(row.depth + 1));
      label(button, row, parent);
      if (row.folder)
        button.setAttribute('aria-expanded', String(!closed.has(row.path)));
      else button.removeAttribute('aria-expanded');
      select(button);
      pool.set(i, button);
    }
    for (; used < spare.length; used++) spare[used].remove();
    spare.length = 0;
  }

  // A streaming HTML parser can yield halfway through a button. Replace
  // the parser-owned window before paint. The parser continues writing
  // into the detached subtree, which is restored for Preact at handoff.
  const opening = new MutationObserver(() => {
    const scroll = pane();
    if (scroll?.querySelector('[data-file-tree-virtualized-sticky]') == null)
      return;
    opening.disconnect();
    paint();
    resize.observe(scroll);
  });
  const resize = new ResizeObserver(paint);
  opening.observe(root, { childList: true, subtree: true });

  for (const type of ['scroll', 'file-tree-wheel-position']) {
    root.addEventListener(
      type,
      (event) => {
        const current = pane();
        if (
          current != null &&
          event.target === current &&
          current.scrollTop !== paintedTop
        )
          paint();
      },
      { capture: true, passive: true, signal }
    );
  }
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (!event.isPrimary) return;
      pressed = target(event);
      if (pressed != null) {
        focused = pressed.dataset.itemPath!;
        // The default mousedown action may run after a wheel has moved
        // this button out of view. Avoid scrolling it back into the pane.
        if (
          event.button === 0 &&
          event.pointerType === 'mouse' &&
          event.cancelable
        ) {
          event.preventDefault();
          pressed.focus({ preventScroll: true });
        }
      }
    },
    { capture: true, signal }
  );
  function release() {
    pressed = undefined;
    if (pending != null) host?.publishTree?.(pending);
  }
  window.addEventListener('blur', release, { signal });
  window.addEventListener('pointercancel', release, { capture: true, signal });
  window.addEventListener(
    'pointerup',
    () => {
      if (pressed != null) setTimeout(release);
    },
    { capture: true, signal }
  );
  // The browser can move focus into the tree with Tab before any
  // pointer input. Keep that identity separate from the selection anchor.
  window.addEventListener(
    'focusin',
    (event) => {
      const row = target(event);
      if (row == null || focused === row.dataset.itemPath) return;
      focused = row.dataset.itemPath!;
      for (const item of pool.values()) select(item);
    },
    { capture: true, signal }
  );
  function rebuild() {
    entries = base;
    let current = base;
    for (const chunk of windows) {
      if (current.length === 0 || !closed.has(current[0].slice(1))) break;
      current = unpack(chunk);
      entries = entries.concat(current);
    }
    cursor = 0;
    rows.length = 0;
    skip = Infinity;
    parents.length = 1;
    previousEnd = 0;
  }
  function toggleFolder(path: string) {
    if (!closed.delete(path)) closed.add(path);
    rebuild();
  }
  host.extendPreview = (data) => {
    // Replay mounts a fresh host without executing the server scripts.
    // Retain just the installer and immutable payload, never a prior tree.
    host.restartPreview = startPreview.bind(
      null,
      id,
      firstChunk,
      height,
      count,
      installWheel,
      data
    );
    const [tail, ...remaining] = data;
    base = base.concat(unpack(tail));
    windows = remaining;
    // The opening projection is unchanged. Decoding more rows is
    // necessary only if a prior action already reached its end.
    if (closed.size === 0) entries = base;
    else rebuild();
    if (closed.size !== 0 || gap?.isConnected === true) paint();
    delete host.extendPreview;
  };
  if (extension != null) host.extendPreview(extension);
  window.addEventListener(
    'keydown',
    (event) => {
      const key = event.key;
      if (
        (key !== 'ArrowDown' &&
          key !== 'ArrowUp' &&
          key !== 'ArrowLeft' &&
          key !== 'ArrowRight' &&
          key !== 'Home' &&
          key !== 'End') ||
        event.shiftKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      const row = target(event);
      const scroll = pane();
      if (row == null || scroll == null) return;
      const current = rows.findIndex((r) => r.path === row.dataset.itemPath);
      if (current < 0) return;
      event.stopPropagation();
      event.preventDefault();
      const { path, folder, parent } = rows[current];
      let next = current;
      if (key === 'ArrowUp') next--;
      else if (key === 'ArrowDown') next++;
      else if (key === 'Home') next = 0;
      else if (key === 'End') {
        project(Infinity);
        next = rows.length - 1;
      } else if (folder && closed.has(path) === (key === 'ArrowRight')) {
        toggleFolder(path);
        row.setAttribute('aria-expanded', String(!closed.has(path)));
      } else if (key === 'ArrowRight') next++;
      else next = parent;
      project(next + 1);
      const entry = rows[next];
      if (entry == null) return;
      focused = entry.path;
      const y = next * height;
      if (y < scroll.scrollTop)
        scroll.scrollTop = Math.max(0, y - scroll.clientHeight / 2);
      else if (y + height > scroll.scrollTop + scroll.clientHeight)
        scroll.scrollTop = y + height - scroll.clientHeight;
      paint();
      for (const item of pool.values()) select(item);
      pool.get(next)?.focus({ preventScroll: true });
    },
    { capture: true, signal }
  );
  window.addEventListener(
    'click',
    (event) => {
      const button = target(event);
      if (button == null || !(event instanceof MouseEvent)) return;
      if (pressed != null && pressed !== button) return;
      event.stopPropagation();
      const path = button.dataset.itemPath!;
      focused = path;
      const additive = event.metaKey || event.ctrlKey;
      if (!additive) selected.clear();
      if (event.shiftKey && anchor !== '') {
        const a = rows.findIndex((row) => row.path === anchor);
        const b = rows.findIndex((row) => row.path === path);
        if (a >= 0 && b >= 0)
          for (let i = Math.min(a, b); i <= Math.max(a, b); i++)
            selected.add(rows[i].path);
        else selected.add(path);
      } else {
        anchor = path;
        if (selected.has(path)) selected.delete(path);
        else selected.add(path);
      }
      if (!additive && !event.shiftKey && path.endsWith('/')) {
        toggleFolder(path);
        paint();
      }
      const buttons = pane()?.querySelectorAll<HTMLButtonElement>(
        'button[data-item-path]'
      );
      for (const row of buttons ?? []) {
        select(row);
        if (row.dataset.itemPath === path) {
          if (path.endsWith('/'))
            row.setAttribute('aria-expanded', String(!closed.has(path)));
          row.focus({ preventScroll: true });
        }
      }
      release();
    },
    { capture: true, signal }
  );

  // An unsuccessful load leaves the original seed in the real model.
  // Keep the same-origin preview interactive when the seed cannot express
  // the current state. Never draw records from the rejected download.
  host.retainPreview = (model) => {
    const scroll = pane();
    if (scroll == null) return false;
    // Verified successor windows remain useful even if the user only
    // folds a root after the download failed.
    const needsPreview =
      windows.length > 0 ||
      pressed != null ||
      (focused !== '' && model.getItem(focused) == null) ||
      [...selected, ...closed].some((path) => model.getItem(path) == null) ||
      scroll.scrollTop + scroll.clientHeight > model.getVisibleCount() * height;
    if (!needsPreview) {
      // A sibling beyond the seed can split a chain of flattened folders.
      // Only replace the verified prefix if the seed projects the same rows.
      const count = model.getVisibleCount();
      project(count);
      if (
        model
          .getVisibleRows(0, count - 1)
          .every((row, i) => rows[i]?.path === row.path)
      )
        return false;
    }
    offline = true;
    paint();
    return true;
  };
  host.cancelPreview = () => {
    events.abort();
    opening.disconnect();
    resize.disconnect();
    delete host.extendPreview;
    delete host.retainPreview;
    delete host.publishTree;
    delete host.cancelPreview;
  };
  host.publishTree = (model) => {
    if (pressed != null) {
      pending = model;
      return;
    }
    host.cancelPreview?.();
    const scroll = pane();
    const top = scroll?.scrollTop ?? 0;
    const active = root.activeElement != null;
    restore?.();
    for (const path of closed) {
      const item = model.getItem(path);
      if (item != null && 'collapse' in item) item.collapse();
    }
    model.restoreSelection([...selected], anchor === '' ? null : anchor);
    if (focused !== '') model.focusPath(focused);
    model.render({
      fileTreeContainer: host,
      preserveScrollOnPointerFocus: true,
      initialScrollTop: top,
      parkFocusedRow: active && focused !== '',
    });
    const current = pane();
    if (current != null) {
      current.scrollTop = top;
      if (active && focused !== '') {
        // On a deep scroll the initial render can contain only the SSR
        // range. Wait for the first virtual window after restoring top.
        // Never take focus back from a different control or a new row.
        const restoreFocus = () => {
          if (
            root.activeElement != null ||
            document.activeElement !== document.body ||
            model.getFocusedPath() !== focused ||
            !current.isConnected
          )
            return;
          current
            .querySelector<HTMLButtonElement>(
              'button[data-item-path="' + CSS.escape(focused) + '"]'
            )
            ?.focus({ preventScroll: true });
        };
        restoreFocus();
        requestAnimationFrame(() => {
          restoreFocus();
          requestAnimationFrame(restoreFocus);
        });
      }
    }
  };
}
