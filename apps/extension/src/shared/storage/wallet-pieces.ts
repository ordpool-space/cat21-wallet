/**
 * What can still be recognised of a wallet in a content whose layout is broken: a salt, an encrypted
 * Secret Key and a fingerprint, wherever they stand in it. Whatever has one of these names counts,
 * also when it is no text. Text that is JSON is looked into, and other text counts as a whole when
 * one of the names is in it. Pure.
 */
const pieceNames = ['salt', 'encryptedSecretKey', 'id', 'ids', 'fingerprint'];
const pieceNameInText = /salt|encryptedSecretKey|fingerprint|\bids?\b/u;

/** What the wallet stores is far below both. Whatever is above may hold another wallet. */
const MOST_VALUES = 10_000;
const LONGEST_TEXT = 1_000_000;

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * All of them, in one go: the caller has the lock of the stored wallet, and no time limit can end
 * this. So it looks at each object once, and gives up beyond a number of values.
 */
export function piecesIn(content: unknown): readonly unknown[] {
  const pieces: unknown[] = [];
  const seen = new Set<unknown>();
  const left: { value: unknown; isPiece: boolean }[] = [{ value: content, isPiece: false }];
  for (let count = 0; ; count += 1) {
    const next = left.pop();
    if (next === undefined) return pieces;
    // A symbol of its own is no piece of any wallet.
    if (count + left.length > MOST_VALUES) return [...pieces, Symbol('more than is looked at')];
    const { value, isPiece } = next;
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      if (seen.has(value)) continue;
      seen.add(value);
      // A list of fingerprints: each of them has the name of the list.
      for (const one of value) left.push({ value: one, isPiece });
      continue;
    }
    if (isPiece) pieces.push(value);
    if (typeof value === 'string' && !isPiece) {
      const inText = value.length > LONGEST_TEXT ? undefined : parsed(value);
      if (inText !== undefined) left.push({ value: inText, isPiece: false });
      else if (value.length > LONGEST_TEXT || pieceNameInText.test(value)) pieces.push(value);
    }
    if (typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    for (const [name, one] of Object.entries(value))
      left.push({ value: one, isPiece: pieceNames.includes(name) });
  }
}

/**
 * The parts of a stored state that say which wallet it is. Other parts have an `id` too, for
 * example a network a person added.
 */
export function walletPartsOf(root: unknown): readonly unknown[] {
  if (typeof root !== 'object' || root === null) return [];
  return [
    'softwareKeys' in root ? root.softwareKeys : null,
    'wallets' in root ? root.wallets : null,
  ];
}

/** Those that are none of the `own` ones, so they may be of another wallet. */
export function otherPieces(pieces: readonly unknown[], own: readonly unknown[]) {
  return pieces.filter(piece => !own.includes(piece));
}
