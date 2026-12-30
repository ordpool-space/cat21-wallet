import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { toScureNetwork } from 'ordpool-sdk/core';

import { toSdkNetwork } from './resolve-cat-funding-utxo';

/** The output script of an address as hex; null without an address of this network. */
export function outputScriptOf(
  address: string,
  network: Parameters<typeof toSdkNetwork>[0]
): string | null {
  try {
    return hex.encode(
      btc.OutScript.encode(btc.Address(toScureNetwork(toSdkNetwork(network))).decode(address))
    );
  } catch {
    // Nothing is built for such a recipient, so there is nothing to pay twice.
    return null;
  }
}
