import { BITCOIN_API_BASE_URL_MAINNET } from '@leather.io/models';
import { bitcoinClient } from '@leather.io/query';

/**
 * For questions about mainnet addresses, whichever network the window is on: a site can name
 * a test network, and the server of that one is not told these addresses. Where a person can
 * enter a mainnet server of their own, the search has to ask that one: otherwise their addresses
 * go to us against their wish.
 */
export const mainnetBitcoinClient = bitcoinClient({
  networkName: 'mainnet',
  basePath: BITCOIN_API_BASE_URL_MAINNET,
});
