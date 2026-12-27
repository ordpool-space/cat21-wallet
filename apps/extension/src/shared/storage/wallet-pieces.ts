/**
 * What can still be recognised of a wallet in a content whose layout is broken: a salt, an encrypted
 * Secret Key and a fingerprint, wherever they stand in it. Whatever has one of these names counts,
 * also when it is no text. Text that is JSON is looked into, and other text counts as a whole when
 * one of the names is in it. Pure.
 */
interface PieceNames {
  names: readonly string[];
  inText: RegExp;
}
const allNames: PieceNames = {
  names: ['salt', 'encryptedSecretKey', 'id', 'ids', 'fingerprint'],
  inText: /salt|encryptedSecretKey|fingerprint|\bids?\b/u,
};
/** Nothing else in a stored state has these names, so they are of a wallet wherever they stand. */
const keyNames: PieceNames = {
  names: ['salt', 'encryptedSecretKey'],
  inText: /salt|encryptedSecretKey/u,
};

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
function named({ names, inText }: PieceNames, content: unknown): readonly unknown[] {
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
      const isTooLong = value.length > LONGEST_TEXT;
      const inside = isTooLong ? undefined : parsed(value);
      if (inside !== undefined) left.push({ value: inside, isPiece: false });
      else if (isTooLong || inText.test(value)) pieces.push(value);
    }
    if (typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    for (const [name, one] of Object.entries(value))
      left.push({ value: one, isPiece: names.includes(name) });
  }
}

export function piecesIn(content: unknown) {
  return named(allNames, content);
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

/**
 * All of them in a stored state: a salt and an encrypted key in any part of it, as an older layout
 * has them elsewhere, and a fingerprint in the parts that say which wallet it is.
 */
export function piecesInState(root: unknown) {
  return [...named(keyNames, root), ...piecesIn(walletPartsOf(root))];
}

/** Those that are none of the `own` ones, so they may be of another wallet. */
export function otherPieces(pieces: readonly unknown[], own: readonly unknown[]) {
  return pieces.filter(piece => !own.includes(piece));
}
