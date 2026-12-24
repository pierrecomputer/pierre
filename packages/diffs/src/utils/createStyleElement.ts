import type { Element as HASTElement } from 'hast';

import {
  CORE_CSS_ATTRIBUTE,
  THEME_CSS_ATTRIBUTE,
  UNSAFE_CSS_ATTRIBUTE,
} from '../constants';
import { wrapCoreCSS, wrapUnsafeCSS } from './cssWrappers';
import { createHastElement, createTextNodeElement } from './hast_utils';

// Server-rendered markup can't carry adopted stylesheets, so its CSS goes in
// <style> elements. Pages with a nonce-based CSP pass the nonce to put on each.
function styleProperties(
  attribute: string,
  nonce: string | undefined
): Record<string, string> {
  return nonce == null ? { [attribute]: '' } : { [attribute]: '', nonce };
}

/** The base stylesheet server-rendered markup carries until it hydrates. */
export function createCoreStyleElement(nonce?: string): HASTElement {
  return createHastElement({
    tagName: 'style',
    children: [createTextNodeElement(wrapCoreCSS())],
    properties: styleProperties(CORE_CSS_ATTRIBUTE, nonce),
  });
}

export function createStyleElement(
  unsafeCSS: string,
  nonce?: string
): HASTElement {
  return createHastElement({
    tagName: 'style',
    children: [createTextNodeElement(wrapUnsafeCSS(unsafeCSS))],
    properties: styleProperties(UNSAFE_CSS_ATTRIBUTE, nonce),
  });
}

export function createThemeStyleElement(
  content: string,
  nonce?: string
): HASTElement {
  return createHastElement({
    tagName: 'style',
    children: [createTextNodeElement(content)],
    properties: styleProperties(THEME_CSS_ATTRIBUTE, nonce),
  });
}
