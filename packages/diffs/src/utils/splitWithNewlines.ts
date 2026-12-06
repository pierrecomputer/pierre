const LINES = /[^\n]*\n|[^\n]+/g;

/** Split after LF, preserving line endings and an empty string input. */
export function splitWithNewlines(contents: string): string[] {
  // Avoid retaining a single-line file in RegExp.input when there's no split.
  const firstLF = contents.indexOf('\n');
  if (firstLF === -1 || firstLF === contents.length - 1) {
    return [contents];
  }
  return contents.match(LINES) ?? [''];
}
