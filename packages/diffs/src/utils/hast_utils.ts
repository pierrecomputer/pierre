import type {
  ElementContent,
  Element as HASTElement,
  Properties,
  Root,
  RootContent,
  Text,
} from 'hast';

import { i18n } from '../i18n/I18n';
import type { SVGSpriteNames } from '../sprite';
import type { HighlightedToken, LineTypes } from '../types';
import { tokenStyle } from './tokenStyle';

export function createTextNodeElement(value: string): Text {
  return { type: 'text', value };
}

interface CreateHastElementProps {
  tagName:
    | 'span'
    | 'div'
    | 'button'
    | 'code'
    | 'pre'
    | 'slot'
    | 'svg'
    | 'use'
    | 'style'
    | 'template'
    | 'bdi'
    | 'br';
  children?: ElementContent[];
  properties?: Properties;
}

export function createHastElement({
  tagName,
  children = [],
  properties = {},
}: CreateHastElementProps): HASTElement {
  return {
    type: 'element',
    tagName,
    properties,
    children,
  };
}

interface CreateIconProps {
  name: SVGSpriteNames;
  width?: number;
  height?: number;
  properties?: Properties;
}

export function createIconElement({
  name,
  width = 16,
  height = 16,
  properties,
}: CreateIconProps): HASTElement {
  return createHastElement({
    tagName: 'svg',
    properties: { width, height, viewBox: '0 0 16 16', ...properties },
    children: [
      createHastElement({
        tagName: 'use',
        properties: { href: `#${name.replace(/^#/, '')}` },
      }),
    ],
  });
}

export function findCodeElement(
  nodes: Root | HASTElement
): HASTElement | undefined {
  let firstChild: RootContent | HASTElement | Root | null = nodes.children[0];
  while (firstChild != null) {
    if (firstChild.type === 'element' && firstChild.tagName === 'code') {
      return firstChild;
    }
    if ('children' in firstChild) {
      firstChild = firstChild.children[0];
    } else {
      firstChild = null;
    }
  }
  return undefined;
}

export function createGutterWrapper(children?: ElementContent[]): HASTElement {
  return createHastElement({
    tagName: 'div',
    properties: { 'data-gutter': '' },
    children,
  });
}

export function createGutterItem(
  lineType: LineTypes | 'buffer' | 'separator' | 'annotation',
  lineNumber: number,
  lineIndex: string,
  properties: Properties = {}
): HASTElement {
  return createHastElement({
    tagName: 'div',
    properties: {
      'data-line-type': lineType,
      'data-column-number': lineNumber,
      'data-line-index': lineIndex,
      ...properties,
    },
    children:
      lineNumber != null ? gutterChildren(lineType, lineNumber) : undefined,
  });
}

// The number a gutter cell shows. An added or removed line also carries a
// visually hidden name ("Added line 4"), so a screen reader says what changed
// instead of only the number, which is colour or a CSS glyph to a sighted
// reader.
function gutterChildren(
  lineType: LineTypes | 'buffer' | 'separator' | 'annotation',
  lineNumber: number
): HASTElement[] {
  const key =
    lineType === 'change-addition'
      ? 'addedLine'
      : lineType === 'change-deletion'
        ? 'removedLine'
        : undefined;
  const number = createHastElement({
    tagName: 'span',
    properties: {
      'data-line-number-content': '',
      ...(key != null ? { 'aria-hidden': 'true' } : {}),
    },
    children: [createTextNodeElement(`${lineNumber}`)],
  });
  if (key == null) {
    return [number];
  }
  return [
    number,
    createHastElement({
      tagName: 'span',
      properties: { 'data-line-label': '' },
      children: [createTextNodeElement(i18n.t(key, { line: lineNumber }))],
    }),
  ];
}

export function createGutterGap(
  type: LineTypes | undefined,
  bufferType: 'annotation' | 'buffer' | 'metadata',
  size: number
): HASTElement {
  return createHastElement({
    tagName: 'div',
    properties: {
      'data-gutter-buffer': bufferType,
      'data-buffer-size': size,
      'data-line-type': bufferType === 'annotation' ? undefined : type,
      style:
        bufferType === 'annotation'
          ? `grid-row: span ${size};`
          : `grid-row: span ${size};min-height:calc(${size} * 1lh);`,
    },
  });
}

// A row from the editor's tokens, shaped the way the token transformer shapes
// highlighted rows: one span per token with the column it starts at, which
// the editor reads to map carets, and a <br> for an empty line.
export function createTokenRow(
  tokens: readonly HighlightedToken[]
): HASTElement {
  return createHastElement({
    tagName: 'div',
    children: tokens.map(([char, color, text, fontStyle = 0]) => {
      if (char === 0 && color === '' && fontStyle === 0) {
        return text === ''
          ? createHastElement({ tagName: 'br' })
          : createTextNodeElement(text);
      }
      return createHastElement({
        tagName: 'span',
        properties: {
          'data-char': char,
          style:
            fontStyle === 0
              ? `color:${color};`
              : tokenStyle({
                  color: color === '' ? undefined : color,
                  fontStyle,
                }),
        },
        children: [createTextNodeElement(text)],
      });
    }),
  });
}

// A row for a line the editor has not tokenized yet, in the same shape: its
// text in one span the editor can place a caret in, or a <br> when empty.
export function createPlainRow(lineText: string): HASTElement {
  return createHastElement({
    tagName: 'div',
    children:
      lineText === ''
        ? [createHastElement({ tagName: 'br' })]
        : [
            createHastElement({
              tagName: 'span',
              properties: { 'data-char': 0 },
              children: [createTextNodeElement(lineText)],
            }),
          ],
  });
}
