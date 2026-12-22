import { deriveAddressAt } from '@leather.io/bitcoin';
import type { BitcoinNetworkModes } from '@leather.io/models';

/** BIP44 "Address gap limit", as the address scan applies it per chain. */
const ADDRESS_GAP_LIMIT = 20;

interface DeriveOwnAddressesArgs {
  /** The payment and the taproot descriptor of every account the wallet has. */
  descriptors: string[];
  network: BitcoinNetworkModes;
  /** The highest index a scan found used, per chain; -1 for none. */
  highestUsedIndices(descriptor: string): { receive: number; change: number };
}

/**
 * The addresses the wallet's own keys derive, without a network read: per
 * descriptor, receive and change, every index up to `ADDRESS_GAP_LIMIT` past
 * the highest one a scan found used. An inscription's commit address commits
 * to a script, so it is never among them.
 *
 * An address further out is missing. Only a second wallet on the same seed
 * uses one, and until a scan has seen it, a spend from it looks foreign.
 */
export function deriveOwnAddresses({
  descriptors,
  network,
  highestUsedIndices,
}: DeriveOwnAddressesArgs): Set<string> {
  const addresses = new Set<string>();
  for (const accountDescriptor of descriptors) {
    const { receive, change } = highestUsedIndices(accountDescriptor);
    for (const [changeIndex, highestUsed] of [
      [0, receive],
      [1, change],
    ] as const) {
      for (let index = 0; index <= highestUsed + ADDRESS_GAP_LIMIT; index += 1) {
        addresses.add(
          deriveAddressAt({ accountDescriptor, network, changeIndex, addressIndex: index }).address
        );
      }
    }
  }
  return addresses;
}
