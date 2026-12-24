/** The stored state (`persist:root`) of a wallet with one key, on an account and a network. */
export function storedRoot({
  fingerprint = 'aabbccdd',
  accountIndex = 0,
  networkId = 'mainnet',
  highestAccountIndex = 2,
} = {}) {
  return {
    active: { account: { fingerprint, accountIndex } },
    chains: { stx: { [fingerprint]: { highestAccountIndex } } },
    networks: { ids: [], entities: {}, currentNetworkId: networkId },
    wallets: { ids: [fingerprint], entities: { [fingerprint]: { fingerprint, type: 'software' } } },
  };
}
