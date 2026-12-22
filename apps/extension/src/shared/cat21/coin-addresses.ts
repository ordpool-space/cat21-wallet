/** Where each scanned coin sits: outpoint (`<txid>:<vout>`) to address. */
export type CoinAddresses = Readonly<Record<string, string>>;

/** The signer's refusal of a coin that is not known to sit at the payment address. */
export const COIN_NOT_AT_PAYMENT_ADDRESS = 'coin-not-at-payment-address';

/** That refusal as a person and an agent read it. */
export const COIN_NOT_AT_PAYMENT_ADDRESS_SENTENCE =
  'This coin does not belong to your payment address, so nothing was signed.';
