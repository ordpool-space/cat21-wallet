import { deriveAddressAt } from '@leather.io/bitcoin';
import type { BitcoinNetworkModes } from '@leather.io/models';
import { ADDRESS_GAP_LIMIT } from '@leather.io/services';

interface HighestUsedIndices {
  receive: number;
  change: number;
}

interface DeriveOwnAddressesArgs {
  /** The payment and the taproot descriptor of every account the wallet has. */
  descriptors: string[];
  network: BitcoinNetworkModes;
  /** The highest index a scan found used, per chain; -1 for none. */
  highestUsedIndices(descriptor: string): HighestUsedIndices;
}

/** The addresses derived so far, by network, descriptor and chain, in index order. */
const derived = new Map<string, string[]>();

function chainAddresses(
  accountDescriptor: string,
  network: BitcoinNetworkModes,
  changeIndex: 0 | 1,
  count: number
): string[] {
  const key = `${network} ${accountDescriptor} ${changeIndex}`;
  const addresses = derived.get(key) ?? [];
  derived.set(key, addresses);
  while (addresses.length < count) {
    const addressIndex = addresses.length;
    addresses.push(
      deriveAddressAt({ accountDescriptor, network, changeIndex, addressIndex }).address
    );
  }
  return addresses;
}

/** Lets the popup paint and answer clicks between two accounts. */
function yieldToPopup(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * The addresses the wallet's own keys derive, without a network read: per
 * descriptor, receive and change, every index up to `ADDRESS_GAP_LIMIT` past
 * the highest one a scan found used. An inscription's commit address commits
 * to a script, so it is never among them.
 *
 * An address further out is missing. Only a second wallet on the same seed
 * uses one, and until a scan since the popup opened has seen it, a spend from
 * it looks foreign. So does a spend from an account of the seed that the wallet
 * does not list, such as one a restore has not found.
 */
export async function deriveOwnAddresses({
  descriptors,
  network,
  highestUsedIndices,
}: DeriveOwnAddressesArgs): Promise<Set<string>> {
  const own = new Set<string>();
  for (const descriptor of descriptors) {
    const { receive, change } = highestUsedIndices(descriptor);
    const addresses = [
      ...chainAddresses(descriptor, network, 0, receive + 1 + ADDRESS_GAP_LIMIT),
      ...chainAddresses(descriptor, network, 1, change + 1 + ADDRESS_GAP_LIMIT),
    ];
    for (const address of addresses) own.add(address);
    await yieldToPopup();
  }
  return own;
}
