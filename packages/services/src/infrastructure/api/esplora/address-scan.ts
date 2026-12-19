/* Spec sketch: the account's addresses, derived locally and asked one per
   request on the network's own Esplora API. */
import type { BitcoinNetworkModes } from '@leather.io/models';

import type { MempoolTransaction, MempoolUtxo } from '../mempool/mempool-api.schema';

/** BIP44, "Address gap limit": "Address gap limit is currently set to 20." Per chain, receive and change. */
export const ADDRESS_GAP_LIMIT = 20;

export type AddressChain = 0 | 1;

export interface ScannedAddress {
  address: string;
  path: string;
  chain: AddressChain;
  index: number;
  txs: MempoolTransaction[];
  utxos: MempoolUtxo[];
}

/** Highest used index per chain; -1 when the chain has no used address. */
export interface ScanFrontier {
  receive: number;
  change: number;
}

export interface DescriptorScan {
  /** Every address of the descriptor this scan asked, used or not, keyed by address, to its path. */
  derivedPaths: ReadonlyMap<string, string>;
  used: ScannedAddress[];
  frontier: ScanFrontier;
}

export interface ScanDescriptorArgs {
  descriptor: string;
  network: BitcoinNetworkModes;
  bitcoinUrl: string;
  /** Absent: a full gap scan. Present: the used addresses plus the first unused one per chain. */
  previous?: ScanFrontier;
  signal?: AbortSignal;
}

export function scanDescriptor(_args: ScanDescriptorArgs): Promise<DescriptorScan> {
  throw new Error('not implemented: spec commit');
}
