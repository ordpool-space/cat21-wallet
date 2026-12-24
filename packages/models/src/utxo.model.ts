export interface UtxoId {
  readonly txid: string;
  readonly vout: number;
}

export interface Utxo extends UtxoId {
  readonly height?: number; // no height indicates unconfirmed tx
  readonly value: number; // sats
}

export interface OwnedUtxo extends Utxo {
  readonly address: string;
  readonly path: string;
  readonly keyOrigin: string;
  /* HACK -- Cat21: an earlier transaction of this wallet spent it and the network
   * does not know that transaction any more: it pays only when no other coin does. */
  readonly isFreedAgain?: boolean;
}
