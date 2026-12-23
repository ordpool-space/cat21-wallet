import type { Page } from '@playwright/test';

import { addNetwork } from './add-network';
import { startLoopbackBitcoinApi } from './loopback-bitcoin-api';

/** Puts the wallet on a testnet a person added, whose bitcoin API runs on this machine. */
export async function startLoopbackTestnet(page: Page, extensionId: string) {
  const api = await startLoopbackBitcoinApi();
  await addNetwork(page, extensionId, {
    id: 'loopback-testnet',
    name: 'Loopback testnet',
    chainId: 2147483648,
    url: 'http://localhost:3999',
    bitcoinNetwork: 'testnet3',
    mode: 'testnet',
    bitcoinUrl: `${api.url}/api`,
  });
  return api;
}
