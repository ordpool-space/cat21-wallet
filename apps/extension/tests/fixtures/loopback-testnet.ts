import type { Page } from '@playwright/test';

import { addNetwork } from './add-network';
import { startLoopbackBitcoinApi } from './loopback-bitcoin-api';

/** The id a site names to ask for the network of `startLoopbackTestnet`. */
export const LOOPBACK_TESTNET = 'loopback-testnet';

/**
 * Adds a testnet to the wallet whose bitcoin API runs on this machine. Under
 * the id of a network the wallet has, it takes that one's place. The answer
 * carries `bitcoinUrl`, the address the wallet knows the API by.
 */
export async function startLoopbackTestnet(
  page: Page,
  extensionId: string,
  id: string = LOOPBACK_TESTNET
) {
  const api = await startLoopbackBitcoinApi();
  const bitcoinUrl = `${api.url}/api`;
  await addNetwork(page, extensionId, {
    id,
    name: 'Loopback testnet',
    chainId: 2147483648,
    url: 'http://localhost:3999',
    bitcoinNetwork: 'testnet3',
    mode: 'testnet',
    bitcoinUrl,
  });
  return { ...api, bitcoinUrl };
}
