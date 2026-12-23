/**
 * The text of a field that takes a number with a point (a BTC amount, a fee
 * rate), or null when it is no such number. Digits with at most one point,
 * surrounding space ignored: "0.5", ".5" and "5." are what they say. A comma,
 * a space between digits, a sign, "1e-3" and "0x10" are refused, not read: a
 * browser and a person read them differently.
 *
 * The answer stays text, so no digit is lost before the caller counts them.
 */
export function parseDecimalInput(raw: string): string | null {
  const text = raw.trim();
  return /^(?:[0-9]+\.?[0-9]*|\.[0-9]+)$/u.test(text) ? text : null;
}
