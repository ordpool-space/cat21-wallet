/**
 * Text with a name from the chain in it, as the wallet shows it. A rune's
 * symbol can be any character, also one that is not seen but turns the text
 * around it (a direction mark) or breaks the line. Such a character is shown as
 * U+FFFD, so the words around a name read as they were written.
 */
export function shownAssetText(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '\u{fffd}');
}
