import type { Page } from '@playwright/test';

import { addNetwork } from './add-network';
import { startLoopbackBitcoinApi } from './loopback-bitcoin-api';

/** The id a site names to ask for the network of `startLoopbackTestnet`. */
export const LOOPBACK_TESTNET = 'loopback-testnet';

/** Adds a testnet to the wallet whose bitcoin API runs on this machine. */
export async function startLoopbackTestnet(page: Page, extensionId: string) {
  const api = await startLoopbackBitcoinApi();
  await addNetwork(page, extensionId, {
    id: LOOPBACK_TESTNET,
    name: 'Loopback testnet',
    chainId: 2147483648,
    url: 'http://localhost:3999',
    bitcoinNetwork: 'testnet3',
    mode: 'testnet',
    bitcoinUrl: `${api.url}/api`,
  });
  return api;
}
