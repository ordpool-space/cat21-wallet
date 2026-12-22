import { NBSP, formatSats } from 'ordpool-sdk/core';

/**
 * Sats at other addresses of the account than its payment address that the send
 * form would send (`sendableSats`). A cat action cannot be paid with them: its
 * signer holds the payment address's key.
 * The wallet's own change goes to the payment address, so such coins come from
 * a seed that is also used in another wallet.
 */
export interface OtherAddressFunds {
  sats: number;
  paymentAddress: string;
  /** The sentence a person reads in the confirm dialog, for an agent word for word. */
  message: string;
}

/**
 * The facts and their sentence, or null when no such sats exist. "Send max" is
 * the send form's own label. "Up to", because it takes its fee from them.
 */
export function otherAddressFunds(sats: number, paymentAddress: string): OtherAddressFunds | null {
  if (sats <= 0) return null;
  const amount = `${formatSats(sats)}${NBSP}`;
  const message =
    sats === 1
      ? `Up to ${amount}sat sits at other addresses of this account and cannot pay here. To use it, first send everything to your own address ${paymentAddress} with "Send max".`
      : `Up to ${amount}sats sit at other addresses of this account and cannot pay here. To use them, first send everything to your own address ${paymentAddress} with "Send max".`;
  return { sats, paymentAddress, message };
}
