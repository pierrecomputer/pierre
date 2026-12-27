import { readFileSync } from 'node:fs';

import type { LiveTextEdit, LiveUpdateOptions } from '../lib/core';

const largeTs = readFileSync(
  // ~ 10k lines
  new URL('./fixtures/large.ts.txt', import.meta.url),
  'utf8'
);
export const hundredK: string = largeTs.repeat(10);
const unicode = 'const greeting = "日本語 🎈"; // naïve résumé\n'.repeat(
  10_000
);

export const liveFixtures: readonly [string, string, 'ts'][] = [
  ['large.ts (10k lines)', largeTs, 'ts'],
  ['synthetic 100k lines', hundredK, 'ts'],
  ['unicode 10k lines', unicode, 'ts'],
];

interface EditScenario {
  label: string;
  edit: LiveTextEdit;
  options?: LiveUpdateOptions;
}

/**
 * Share edits and their expected results with the benchmark. Generate one
 * at a time so the benchmark doesn't retain multiple large copies.
 */
export function* editScenarios(
  source: string
): Generator<EditScenario & { edited: string; undo: LiveTextEdit }> {
  const lines = source.split('\n');
  const middle = lines.length >> 1;
  const offsets = [0];
  for (const line of lines)
    offsets.push(offsets[offsets.length - 1] + line.length + 1);
  const scenarios: EditScenario[] = [];
  for (const [label, line] of [
    ['edit top', 0],
    ['edit middle', middle],
    ['edit end', lines.length - 2],
  ] as const) {
    const len = lines[line].length;
    scenarios.push({
      label,
      edit: {
        range: {
          start: { line, character: Math.max(0, len - 1) },
          end: { line, character: len },
        },
        newText: lines[line].endsWith('1') ? '2' : '1',
      },
    });
  }
  scenarios.push(
    {
      label: 'insert line',
      edit: {
        range: {
          start: { line: middle, character: 0 },
          end: { line: middle, character: 0 },
        },
        newText: 'const inserted = 1;\n',
      },
    },
    {
      label: 'delete line',
      edit: {
        range: {
          start: { line: middle, character: 0 },
          end: { line: middle + 1, character: 0 },
        },
        newText: '',
      },
    }
  );
  for (const renderRange of [
    undefined,
    [0, 120],
    [Math.max(0, lines.length - 120), lines.length],
  ] as const) {
    scenarios.push({
      label:
        renderRange === undefined
          ? 'template propagation'
          : renderRange[0] === 0
            ? 'template + viewport'
            : 'template + distant viewport',
      edit: {
        range: {
          start: { line: 2, character: 0 },
          end: { line: 2, character: 0 },
        },
        newText: '`',
      },
      options: renderRange === undefined ? undefined : { renderRange },
    });
  }

  for (const scenario of scenarios) {
    const { edit } = scenario;
    const { start, end } = edit.range;
    const from = offsets[start.line] + start.character;
    const to = offsets[end.line] + end.character;
    const edited = source.slice(0, from) + edit.newText + source.slice(to);
    const inserted = edit.newText.split('\n');
    const undo: LiveTextEdit = {
      range: {
        start,
        end: {
          line: start.line + inserted.length - 1,
          character:
            inserted.length === 1
              ? start.character + edit.newText.length
              : inserted[inserted.length - 1].length,
        },
      },
      newText: source.slice(from, to),
    };
    yield { ...scenario, edited, undo };
  }
}

/** A cycle of edits and undos on the first line or alternating between ends. */
export function lineEdits(count: number, distant: boolean): LiveTextEdit[][] {
  return (distant ? [0, count - 1, 0, count - 1] : [0, 0, 0, 0]).map(
    (line, i) => [
      {
        range: {
          start: { line, character: 14 },
          end: { line, character: 15 },
        },
        newText: (distant ? i < 2 : i % 2 === 0) ? '2' : '1',
      },
    ]
  );
}
