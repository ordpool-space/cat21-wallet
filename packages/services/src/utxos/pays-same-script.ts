import * as btc from '@scure/btc-signer';

import { getBtcSignerLibNetworkConfigByMode } from '@leather.io/bitcoin';

/** One mode per address prefix; signet writes its addresses as testnet does. */
const NETWORK_MODES = ['mainnet', 'testnet', 'regtest'] as const;

/** The script `address` pays on `mode`; null when it is no address there. */
function scriptOf(address: string, mode: (typeof NETWORK_MODES)[number]): Uint8Array | null {
  const network = getBtcSignerLibNetworkConfigByMode(mode);
  try {
    return btc.OutScript.encode(btc.Address(network).decode(address));
  } catch {
    return null;
  }
}

/**
 * Whether two addresses pay the same script on the same network. A signer for
 * one address can spend exactly the coins with its script, so this decides
 * which coins of an account scan are the payment address's. Text that is no
 * address matches nothing, not even itself.
 */
export function paysSameScript(address: string, other: string): boolean {
  return NETWORK_MODES.some(mode => {
    const script = scriptOf(address, mode);
    const otherScript = scriptOf(other, mode);
    return (
      script !== null &&
      otherScript !== null &&
      script.length === otherScript.length &&
      script.every((byte, i) => byte === otherScript[i])
    );
  });
}
