import { esploraNotFoundResponse } from '@tests/unit/esplora-tx-fetch';

import { MEMPOOL_BASE_URL, ORDPOOL_BASE_URL } from '@leather.io/constants';
import { WalletDefaultNetworkConfigurationIds, defaultNetworksKeyedById } from '@leather.io/models';

import { readCoinsOnNetwork } from './coin-on-network';

const txid = 'ab'.repeat(32);

/** The URLs the wallet asks for a coin on one of its built-in networks. */
async function askedOn(id: keyof typeof WalletDefaultNetworkConfigurationIds) {
  const { name, chain } = defaultNetworksKeyedById[WalletDefaultNetworkConfigurationIds[id]];
  const { bitcoinUrl, mode } = chain.bitcoin;
  const asked: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    return Promise.resolve(esploraNotFoundResponse());
  });
  await readCoinsOnNetwork(
    [
      {
        outpoint: `${txid}:0`,
        txid,
        vout: 0,
        script: new Uint8Array(),
        amount: 1n,
        isProven: false,
      },
    ],
    { name, mode, bitcoinUrl }
  );
  vi.unstubAllGlobals();
  return asked;
}

describe('the bitcoin API a coin is read from', () => {
  it.each([
    ['testnet', 'testnet'],
    ['testnet4', 'testnet4'],
    ['signet', 'signet'],
  ] as const)("is the public test path of mempool's API on %s", async (id, path) => {
    expect(await askedOn(id)).toEqual([`${MEMPOOL_BASE_URL}/${path}/api/tx/${txid}`]);
  });

  it('is our own on mainnet', async () => {
    const api = new URL(ORDPOOL_BASE_URL);
    expect(await askedOn('mainnet')).toEqual([`${api.protocol}//api.${api.host}/api/tx/${txid}`]);
  });
});
