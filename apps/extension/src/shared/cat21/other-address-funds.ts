import { NBSP, formatSats } from 'ordpool-sdk/core';

/**
 * Free sats at other addresses of the account than its payment address. A cat
 * action cannot be paid with them: its signer holds the payment address's key.
 * The wallet's own change goes to the payment address, so such coins come from
 * a seed that is also used in another wallet.
 */
export interface OtherAddressFunds {
  sats: number;
  paymentAddress: string;
  /** The sentence a person reads in the confirm dialog, for an agent word for word. */
  message: string;
}

/** The facts and their sentence, or null when no such sats exist. */
export function otherAddressFunds(sats: number, paymentAddress: string): OtherAddressFunds | null {
  if (sats <= 0) return null;
  const amount = `${formatSats(sats)}${NBSP}`;
  const message =
    sats === 1
      ? `${amount}sat sits at other addresses of this account and cannot pay here. To use it, send it to ${paymentAddress} first.`
      : `${amount}sats sit at other addresses of this account and cannot pay here. To use them, send them to ${paymentAddress} first.`;
  return { sats, paymentAddress, message };
}
