import type { Cat21OrdCat } from './cat21-ord-cats';

/** Where each scanned coin sits: outpoint (`<txid>:<vout>`) to address. */
export type CoinAddresses = Readonly<Record<string, string>>;

/**
 * Where the coin of `cat` sits, as cat21-ord has it. An accept reads no funding
 * coins, and the seller's cat can sit at the payment address.
 */
export function catCoinAddress(cat: Cat21OrdCat | null | undefined): CoinAddresses {
  if (!cat?.address) return {};
  const [txid, vout] = cat.satpoint.split(':');
  return { [`${txid}:${vout}`]: cat.address };
}

/** The signer's refusal of a coin that is not known to sit at the payment address. */
export const COIN_NOT_AT_PAYMENT_ADDRESS = 'coin-not-at-payment-address';

/** That refusal as a person and an agent read it. */
export const COIN_NOT_AT_PAYMENT_ADDRESS_SENTENCE =
  'This coin does not belong to your payment address, so nothing was signed.';
