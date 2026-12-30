import type { OwnedUtxo } from '@leather.io/models';

/* HACK -- Cat21: the coin buckets of an account, in a module of their own:
 * UtxosService builds them and utxos.utils.ts sorts coins into them, so both
 * import the types from here and neither imports the other's types. The
 * upstream `UtxoTotals` is kept as a comment in utxos.service.ts. */

/* HACK -- Cat21: a coin the cat probe could not check, with the probe's cause.
 * It sits in `protected` (held back), and is listed here because it would
 * count as available had the probe answered. */
export interface UncheckedUtxo {
  utxo: OwnedUtxo;
  cause: string;
}

export interface UtxoTotals {
  confirmed: OwnedUtxo[];
  inbound: OwnedUtxo[];
  outbound: OwnedUtxo[];
  /* HACK -- Cat21: `protected` bucket re-added per ADR-12. Holds cat-bearing
   * UTXOs and UTXOs the cat probe could not check, none of which the BTC send
   * flow may spend. On mainnet `getDescriptorUtxos` probes every UTXO on
   * cat21-ord and `getUtxoTotals` routes both kinds here, into `unspendable`,
   * and out of `available`; on other networks the bucket is empty. */
  protected: OwnedUtxo[];
  dust: OwnedUtxo[];
  unspendable: OwnedUtxo[];
  available: OwnedUtxo[];
  /* HACK -- Cat21: the protected UTXOs the cat probe could not check and that
   * would otherwise be available, with the probe's cause. The available
   * balance is not known while this list is not empty. */
  unchecked: UncheckedUtxo[];
}
