/**
 * Whether the text is a whole http or https address, the only kind a link may
 * open. React Native's URL has no `URL.canParse`, so the parse itself decides.
 */
export function isWebAddress(address: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(address).protocol);
  } catch {
    return false;
  }
}
