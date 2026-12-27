/**
 * What can still be recognised of a wallet in a content whose layout is broken: a salt, an encrypted
 * Secret Key and a fingerprint, wherever they stand in it. Whatever has one of these names counts,
 * also when it is no text. Pure.
 */
const pieceNames = ['salt', 'encryptedSecretKey', 'id'];

export function piecesIn(content: unknown): readonly unknown[] {
  if (typeof content !== 'object' || content === null) return [];
  return Object.entries(content).flatMap(([name, value]: [string, unknown]) => {
    const isPiece = pieceNames.includes(name) && value !== undefined && value !== null;
    return [...(isPiece && value !== '' ? [value] : []), ...piecesIn(value)];
  });
}

/** The pieces of the wallet in a stored state. */
export function ownPiecesIn(root: unknown) {
  const isState = typeof root === 'object' && root !== null && 'softwareKeys' in root;
  return isState ? piecesIn(root.softwareKeys) : [];
}

/** Whether a piece is there that is none of the `own` ones, so it may be of another wallet. */
export function hasOtherPiece(pieces: readonly unknown[], own: readonly unknown[]) {
  return pieces.some(piece => !own.includes(piece));
}
