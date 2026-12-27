import { describe, expect, it } from 'vitest';

import { shownAssetText } from './shown-asset-text';

/** Characters are written by number here, so the reader of this file sees them. */
function character(code: number): string {
  return String.fromCodePoint(code);
}
const PLACEHOLDER = character(0xfffd);

describe('shownAssetText', () => {
  it.each([
    ['a mark that turns the direction of the text', 0x202e],
    ['an isolate mark', 0x2066],
    ['a joiner without a width', 0x200b],
    ['a line break', 0x0a],
    ['a line separator', 0x2028],
    ['a control character', 0x07],
  ])(
    'shows %s as the replacement character, and the words around it as they are',
    (_label, code) => {
      expect(shownAssetText(`Rune DOG 5${character(code)}bc1 and more`)).toBe(
        `Rune DOG 5${PLACEHOLDER}bc1 and more`
      );
    }
  );

  it('keeps names, symbols and the numbers on one line as the SDK writes them', () => {
    const noBreakSpace = character(0xa0);
    const text = `Rune UNCOMMON•GOODS 1${noBreakSpace}000${noBreakSpace}⧉, “Cat #7” – 🐱`;
    expect(shownAssetText(text)).toBe(text);
  });
});
