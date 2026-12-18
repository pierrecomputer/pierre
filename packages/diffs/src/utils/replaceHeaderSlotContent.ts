import { normalizeLineBreaks } from './lineEndings';

// Replace the slot contents only when its children differ from the given
// element or text.
export function replaceHeaderSlotContent(
  slot: HTMLElement,
  content: Element | string | number
): void {
  if (content instanceof Element) {
    if (slot.firstChild === content && slot.lastChild === content) {
      return;
    }
    slot.replaceChildren();
    slot.appendChild(content);
    return;
  }

  const text = normalizeLineBreaks(String(content));
  if (!matchesHeaderText(slot, text)) {
    slot.replaceChildren();
    slot.innerText = text;
  }
}

// Match the text nodes and line breaks created by the innerText setter
// without reading innerText, which can force layout.
function matchesHeaderText(slot: HTMLElement, text: string): boolean {
  let child = slot.firstChild;
  if (child == null) {
    return text === '';
  }
  if (!text.includes('\n')) {
    return (
      child === slot.lastChild &&
      child.nodeType === Node.TEXT_NODE &&
      child.nodeValue === text
    );
  }

  for (const [index, line] of text.split('\n').entries()) {
    if (index > 0) {
      if (
        !(child instanceof HTMLElement) ||
        child.tagName !== 'BR' ||
        child.hasAttributes() ||
        child.hasChildNodes()
      ) {
        return false;
      }
      child = child.nextSibling;
    }
    if (line !== '') {
      if (child?.nodeType !== Node.TEXT_NODE || child.nodeValue !== line) {
        return false;
      }
      child = child.nextSibling;
    }
  }
  return child == null;
}
