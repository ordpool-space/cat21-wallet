import { type NetworkConfiguration, bitcoinApiUrl } from '@leather.io/models';

const unlistedServerText =
  "This server is not on the wallet's list, so the wallet does not use it. You can enter a server on this computer instead, at http://localhost or http://127.0.0.1.";

/** What the person reads at a network whose bitcoin API the wallet does not ask, or null. */
export function unlistedServerNote(
  bitcoin: Pick<NetworkConfiguration['chain']['bitcoin'], 'bitcoinNetwork' | 'bitcoinUrl'>
): string | null {
  return bitcoinApiUrl(bitcoin) === null ? unlistedServerText : null;
}
