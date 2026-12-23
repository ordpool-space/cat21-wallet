import type { BitcoinNetworkModes } from '@leather.io/models';

/**
 * HACK -- Cat21: whether the coins of a network are shown with a value in
 * dollars, decided by its bitcoin mode, so by every name a network has. Coins
 * of the public test networks (testnet3, testnet4, signet) have none. A regtest
 * chain (`regtest`, `devnet`, `sbtcDevenv`) shows it, so that its tests run the
 * code mainnet runs.
 */
export function hasDollarValue(mode: BitcoinNetworkModes): boolean {
  return mode === 'mainnet' || mode === 'regtest';
}
