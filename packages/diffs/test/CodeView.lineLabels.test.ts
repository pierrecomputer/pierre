import { afterAll, afterEach, describe, expect, test } from 'bun:test';

import { CodeView } from '../src/components/CodeView';
import { disposeHighlighter } from '../src/highlighter/shared_highlighter';
import { i18n } from '../src/i18n/I18n';
import type { CodeViewItem } from '../src/types';
import { parseDiffFromFile } from '../src/utils/parseDiffFromFile';
import { createRoot, installDom, wait } from './domHarness';

afterAll(async () => {
  await disposeHighlighter();
});

afterEach(() => {
  i18n.set();
});

function makeDiffItem(): CodeViewItem<undefined> {
  return {
    id: 'diff:line-labels',
    type: 'diff',
    fileDiff: parseDiffFromFile(
      { name: 'src/example.ts', contents: 'const a = 1;\nconst value = 1;\n' },
      { name: 'src/example.ts', contents: 'const a = 1;\nconst value = 2;\n' }
    ),
  };
}

// Every gutter cell in the rendered diff, looking through shadow roots.
function gutterCells(root: ParentNode): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const element of root.querySelectorAll('*')) {
    if (!(element instanceof HTMLElement)) {
      continue;
    }
    if (element.hasAttribute('data-column-number')) {
      found.push(element);
    }
    if (element.shadowRoot != null) {
      found.push(...gutterCells(element.shadowRoot));
    }
  }
  return found;
}

function labelOf(cell: HTMLElement): string | undefined {
  return cell.querySelector('[data-line-label]')?.textContent ?? undefined;
}

async function waitForLabel(
  root: ParentNode,
  lineType: string,
  expected: string
): Promise<HTMLElement> {
  let last: string | undefined;
  for (let attempt = 0; attempt < 50; attempt++) {
    const cell = gutterCells(root).find(
      (each) => each.getAttribute('data-line-type') === lineType
    );
    last = cell == null ? undefined : labelOf(cell);
    if (cell != null && last === expected) {
      return cell;
    }
    await wait(10);
  }
  throw new Error(`Expected ${lineType} label "${expected}"; last=${last}`);
}

describe('CodeView diff line labels', () => {
  test('names each added and removed line for assistive technology', async () => {
    const { cleanup } = installDom();
    const viewer = new CodeView({
      diffStyle: 'unified',
      disableErrorHandling: true,
      disableFileHeader: true,
    });
    const root = createRoot();

    try {
      viewer.setup(root);
      viewer.setItems([makeDiffItem()]);
      viewer.render(true);

      const added = await waitForLabel(root, 'change-addition', 'Added line 2');
      await waitForLabel(root, 'change-deletion', 'Removed line 2');
      // The visible number is not read twice.
      expect(
        added
          .querySelector('[data-line-number-content]')
          ?.getAttribute('aria-hidden')
      ).toBe('true');
      // Unchanged lines keep only their number.
      const context = gutterCells(root).find(
        (each) => each.getAttribute('data-line-type') === 'context'
      );
      expect(context).toBeDefined();
      expect(context == null ? null : labelOf(context)).toBeUndefined();

      i18n.set({
        locale: 'de',
        messages: {
          addedLine: 'Zeile {line} hinzugefügt',
          removedLine: 'Zeile {line} entfernt',
        },
      });
      viewer.render(true);

      await waitForLabel(root, 'change-addition', 'Zeile 2 hinzugefügt');
      await waitForLabel(root, 'change-deletion', 'Zeile 2 entfernt');
    } finally {
      viewer.cleanUp();
      cleanup();
    }
  });
});
