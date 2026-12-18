// Replace the slot contents unless the given element is already the
// only child.
export function replaceHeaderSlotContent(
  slot: HTMLElement,
  content: Element | string | number
): void {
  if (slot.firstChild === content && slot.lastChild === content) {
    return;
  }
  slot.replaceChildren();
  if (content instanceof Element) {
    slot.appendChild(content);
  } else {
    slot.innerText = `${content}`;
  }
}
