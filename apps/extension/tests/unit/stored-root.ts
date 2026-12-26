/** The stored state of a wallet on one Ledger, which has no password: its keys stay on the device. */
export function storedLedgerRoot({ fingerprint = 'aabbccdd' } = {}) {
  const descriptor = `[${fingerprint}/84'/0'/0']xpub-of-${fingerprint}`;
  return {
    ...storedRoot({ fingerprint }),
    softwareKeys: { ids: [], entities: {} },
    keychains: { ids: [descriptor], entities: { [descriptor]: { descriptor } } },
    wallets: { ids: [fingerprint], entities: { [fingerprint]: { fingerprint, type: 'ledger' } } },
  };
}

/**
 * The stored state (`persist:root`) of a wallet with one key, on an account and a network.
 * Its key and its salt follow `wallet`, so another word there makes another wallet.
 */
export function storedRoot({
  fingerprint = 'aabbccdd',
  accountIndex = 0,
  networkId = 'mainnet',
  highestAccountIndex = 2,
  wallet = 'one',
} = {}) {
  return {
    active: { account: { fingerprint, accountIndex } },
    chains: { stx: { [fingerprint]: { highestAccountIndex } } },
    networks: { ids: [], entities: {}, currentNetworkId: networkId },
    softwareKeys: {
      ids: [fingerprint],
      entities: {
        [fingerprint]: {
          type: 'software',
          id: fingerprint,
          encryptedSecretKey: `the key of ${wallet}`,
        },
      },
      salt: `the salt of ${wallet}`,
    },
    wallets: { ids: [fingerprint], entities: { [fingerprint]: { fingerprint, type: 'software' } } },
  };
}
