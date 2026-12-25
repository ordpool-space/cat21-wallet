/**
 * Text fields of the wallet are not spell checked: every page says so on its
 * `html` element, which each field in it inherits, and no element says otherwise.
 */
import { describe, it } from 'vitest';

describe('the pages of the extension', () => {
  it.todo('each say spellcheck="false" on their html element, a new one too');
  it.todo('hold no element that says otherwise');
});

describe('the sources of the extension and of the packages it bundles', () => {
  it.todo('turn the spell check of no element on, a contentEditable one included');
});

describe('the finished build', () => {
  it.todo('is refused when a page does not say spellcheck="false"');
});
