/** @jsxImportSource preact */

import type { ComponentChildren, CSSProperties, JSX } from 'preact';

type PropsWithChildren<T = {}> = T & {
  children?: ComponentChildren;
};

export type CSSPropertiesWithVars = CSSProperties & {
  [key: `--${string}`]: string | number | undefined;
};

export type TruncateMode = 'truncate' | 'fruncate';

export interface OverflowTextProps extends PropsWithChildren {
  mode?: TruncateMode;
  style?: Omit<CSSPropertiesWithVars, 'height' | 'overflow'>;
  className?: string;
}

export type MiddleTruncateProps = Omit<OverflowTextProps, 'mode' | 'children'> &
  AllowableContentGroups & {
    minimumLength?: number;
    priority?: 'start' | 'end' | 'equal';
    split?:
      | 'center'
      | 'extension'
      | 'leaf-path'
      | number
      | SplitOffset
      | CustomSplitFn;
  };

export type MiddleTruncateFilteredProps = Pick<
  MiddleTruncateProps,
  'priority'
> & { splitIndex?: number; splitOffset?: number };

export type CustomSplitFn = (
  contents: string,
  props?: MiddleTruncateFilteredProps
) => [string, string];
export type SplitOffsetType = 'last' | 'first';
export type SplitOffset = [SplitOffsetType, number];

type AllowableContentGroups =
  | {
      children?: never;
      contents: [ComponentChildren, ComponentChildren];
    }
  | {
      contents?: never;
      children: string;
    };

// Keep whitespace inside a segment where possible, so truncation doesn't
// introduce a gap between the ellipsis and the retained text.
const isWhitespace = (char: string | undefined): boolean =>
  char !== undefined && /\s/.test(char);

const avoidWhitespaceBoundary = (
  contents: string,
  centerIndex: number
): number => {
  const isOnBoundary = (index: number): boolean =>
    isWhitespace(contents[index - 1]) || isWhitespace(contents[index]);

  if (!isOnBoundary(centerIndex)) {
    return centerIndex;
  }

  // Search outward from the center for the closest boundary that is not
  // adjacent to whitespace, keeping the two segments as balanced as possible.
  for (let offset = 1; offset < contents.length; offset++) {
    const before = centerIndex - offset;
    if (before > 0 && !isOnBoundary(before)) {
      return before;
    }
    const after = centerIndex + offset;
    if (after < contents.length && !isOnBoundary(after)) {
      return after;
    }
  }

  return centerIndex;
};

let graphemes: Intl.Segmenter | undefined;

// Separate boxes cannot shape a character together. Keep emoji sequences,
// combining marks and surrogate pairs intact, without segmenting ASCII names.
function splitAt(contents: string, index: number): [string, string] {
  if (/[^\p{ASCII}]/u.test(contents)) {
    if (typeof Intl.Segmenter === 'undefined') return [contents, ''];
    graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const cluster = graphemes.segment(contents).containing(index);
    if (cluster != null) index = cluster.index;
  }
  return [contents.slice(0, index), contents.slice(index)];
}

export const splitCenter: CustomSplitFn = (contents) =>
  splitAt(
    contents,
    avoidWhitespaceBoundary(contents, Math.ceil(contents.length / 2))
  );

const rightToLeft = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u;

// Keep a recognizable end even without an extension, but don't let half of
// a very long name crowd out the entire beginning of the label.
export const splitExtension: CustomSplitFn = (contents, { priority } = {}) => {
  if (contents.length < 4) return [contents, ''];
  const dot = contents.lastIndexOf('.');
  const length = contents.length - dot - 1;
  if (dot > 0 && length > 0 && length <= 10 && priority !== 'start') {
    if (rightToLeft.test(contents.slice(dot + 1))) return [contents, ''];
    return splitAt(contents, dot + 1);
  }
  // Splitting a right-to-left run into two left-to-right boxes reverses
  // its halves and can break contextual letter forms.
  if (rightToLeft.test(contents)) {
    return [contents, ''];
  }
  const center = Math.ceil(contents.length / 2);
  const index =
    priority === 'start'
      ? Math.min(center, 5)
      : Math.max(center, contents.length - 5);
  const nearby = avoidWhitespaceBoundary(contents, index);
  // Long runs of spaces shouldn't push the split across the entire name.
  return splitAt(contents, Math.abs(nearby - index) <= 2 ? nearby : index);
};

export const splitLeafPath: CustomSplitFn = (contents) => {
  if (contents.length < 4) {
    return [contents, ''];
  }
  const lastSlashIndex = contents.lastIndexOf('/');
  const leafPathIndex = lastSlashIndex + 1;
  const impliedLeafPathLength = contents.length - leafPathIndex;
  const maxLeafPathLength = 25;
  const isTooLong = impliedLeafPathLength > maxLeafPathLength;
  const splitIndex =
    leafPathIndex >= 1 && !isTooLong
      ? leafPathIndex
      : Math.ceil(contents.length / 2);
  return splitAt(contents, splitIndex);
};

export const splitByIndex: CustomSplitFn = (contents, { splitIndex } = {}) => {
  if (typeof splitIndex !== 'number') {
    return splitCenter(contents);
  }
  return splitAt(contents, splitIndex);
};

export const splitLast: CustomSplitFn = (
  contents: string,
  { splitOffset } = {}
) => {
  // fall back to center split if the offset is not valid
  if (
    typeof splitOffset !== 'number' ||
    splitOffset <= 0 ||
    splitOffset >= contents.length
  ) {
    return splitCenter(contents);
  }

  const splitIndex = contents.length - splitOffset;
  return splitAt(contents, splitIndex);
};

export const splitFirst: CustomSplitFn = (
  contents: string,
  { splitOffset } = {}
) => {
  // fall back to center split if the offset is not valid
  if (
    typeof splitOffset !== 'number' ||
    splitOffset <= 0 ||
    splitOffset >= contents.length
  ) {
    return splitCenter(contents);
  }

  const splitIndex = splitOffset;
  return splitAt(contents, splitIndex);
};

export function OverflowText({
  children,
  mode = 'truncate',
  ...props
}: OverflowTextProps): JSX.Element {
  'use no memo';
  return (
    <span data-truncate-container={mode} {...props}>
      {mode === 'fruncate' ? (
        <span data-truncate-content>{children}</span>
      ) : (
        children
      )}
    </span>
  );
}

// Resolve the split once per name. CSS handles all resizing after render.
function splitName(
  text: string,
  split: MiddleTruncateProps['split'],
  priority: MiddleTruncateProps['priority']
): [string, string] {
  if (typeof split === 'function') return split(text, { priority });
  if (typeof split === 'number')
    return splitByIndex(text, { splitIndex: split });
  if (Array.isArray(split)) {
    const [side, splitOffset] = split;
    return (side === 'first' ? splitFirst : splitLast)(text, { splitOffset });
  }
  if (split === 'extension') return splitExtension(text, { priority });
  if (split === 'leaf-path') return splitLeafPath(text);
  return splitCenter(text);
}

export function MiddleTruncate({
  children,
  contents,
  priority = 'end',
  split = 'center',
  minimumLength = 12,
  className,
  style,
}: MiddleTruncateProps): JSX.Element {
  'use no memo';
  const mode = priority === 'end' ? 'fruncate' : 'truncate';
  const [first, last] =
    contents ??
    (children.length < minimumLength
      ? [children, '']
      : splitName(children, split, priority));

  if (first === '' || last === '') {
    return (
      <OverflowText mode={mode} className={className} style={style}>
        {first === '' ? last : first}
      </OverflowText>
    );
  }

  const preferred = priority === 'end' ? last : first;
  const length = typeof preferred === 'string' ? preferred.length : 0;
  return (
    <span data-truncate-container={mode} className={className} style={style}>
      <span
        data-truncate-priority={priority}
        data-truncate-size={
          length <= 3 ? 'short' : length <= 5 ? 'medium' : 'long'
        }
      >
        <OverflowText>{first}</OverflowText>
        <OverflowText mode="fruncate">{last}</OverflowText>
      </span>
    </span>
  );
}
