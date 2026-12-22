import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { type EsploraAnswer, esploraTxFetch } from '@tests/unit/esplora-tx-fetch';
import { segwitKey, segwitPayment, taprootPayment } from '@tests/unit/psbt-signing-wallet';

import {
  assertCoinsApproved,
  assertCoinsFound,
  coinOnNetworkCopy,
  readCoinsOnNetwork,
} from './coin-on-network';
import type { CoinOnNetwork, SigningNetwork, SpentCoin } from './psbt-signing.types';

const txid = 'cd'.repeat(32);
const mainnet: SigningNetwork = {
  name: 'Mainnet',
  mode: 'mainnet',
  bitcoinUrl: 'https://main.example/api',
};
const testnet: SigningNetwork = {
  name: 'Testnet3',
  mode: 'testnet',
  bitcoinUrl: 'https://test.example/api',
};
/** Regtest shares its host with mainnet here, as in a production build. */
const regtest: SigningNetwork = {
  name: 'Regtest',
  mode: 'regtest',
  bitcoinUrl: mainnet.bitcoinUrl,
};

function coinOf(script = segwitPayment().script, vout = 0): SpentCoin {
  return { txid, vout, outpoint: `${txid}:${vout}`, script, amount: 5_000n };
}
const coin = coinOf();

function outputOn(network: SigningNetwork) {
  return {
    scriptpubkey: bytesToHex(coin.script),
    scriptpubkey_address: segwitPayment(network.mode).address,
    value: 5_000,
  };
}

function serve(network: SigningNetwork, answer: EsploraAnswer | undefined) {
  const api = esploraTxFetch(
    answer === undefined ? {} : { [network.bitcoinUrl]: { [txid]: answer } }
  );
  vi.stubGlobal('fetch', api.fetch);
  return api;
}
async function stateOf(spent: SpentCoin, network: SigningNetwork) {
  return (await readCoinsOnNetwork([spent], network)).get(spent.outpoint)?.state;
}

afterEach(() => vi.unstubAllGlobals());

describe('a coin on the named network', () => {
  it.each([mainnet, testnet, regtest])(
    'is found on $name with its script, amount and address',
    async network => {
      const api = serve(network, [outputOn(network)]);
      expect(await stateOf(coin, network)).toBe('found');
      expect(api.calls).toEqual([`${network.bitcoinUrl}/tx/${txid}`]);
    }
  );

  it.each([
    ['the amount', { value: 5_001 }],
    ['the script', { scriptpubkey: bytesToHex(taprootPayment().script) }],
    ['the address', { scriptpubkey_address: taprootPayment().address }],
    ['the address (none given)', { scriptpubkey_address: undefined }],
  ])('is a mismatch when the answer differs in %s', async (_, difference) => {
    serve(mainnet, [{ ...outputOn(mainnet), ...difference }]);
    expect(await stateOf(coin, mainnet)).toBe('mismatch');
  });

  it('is a mismatch when the transaction has no such output', async () => {
    serve(mainnet, [outputOn(mainnet)]);
    expect(await stateOf(coinOf(coin.script, 3), mainnet)).toBe('mismatch');
  });

  it('is a mismatch on regtest when the API reports it at a mainnet address', async () => {
    serve(regtest, [outputOn(mainnet)]);
    expect(await stateOf(coin, regtest)).toBe('mismatch');
  });

  it('counts a script without an address form on mainnet only', async () => {
    const bare = coinOf(btc.OutScript.encode({ type: 'pk', pubkey: segwitKey.publicKey }));
    const output = { scriptpubkey: bytesToHex(bare.script), value: 5_000 };
    serve(mainnet, [output]);
    expect(await stateOf(bare, mainnet)).toBe('found');
    expect(await stateOf(bare, regtest)).toBe('mismatch');
  });

  it.each<[string, EsploraAnswer | undefined, CoinOnNetwork['state']]>([
    ['a 404', undefined, 'not-found'],
    ['a server error', 500, 'read-failed'],
    ['a rate limit', 429, 'read-failed'],
    ['no connection', 'offline', 'read-failed'],
  ])('after %s', async (_, answer, state) => {
    serve(mainnet, answer);
    expect(await stateOf(coin, mainnet)).toBe(state);
  });

  it('is a failed read when the answer is another transaction or none', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ txid: 'ef'.repeat(32), vout: [outputOn(mainnet)] }))
    );
    expect(await stateOf(coin, mainnet)).toBe('read-failed');
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ hello: 'world' })));
    expect(await stateOf(coin, mainnet)).toBe('read-failed');
  });

  it('asks once per transaction', async () => {
    const api = serve(mainnet, [outputOn(mainnet), outputOn(mainnet)]);
    const read = await readCoinsOnNetwork([coin, coinOf(coin.script, 1)], mainnet);
    expect([...read.values()]).toEqual([{ state: 'found' }, { state: 'found' }]);
    expect(api.calls).toHaveLength(1);
  });
});

describe('the approval of a coin', () => {
  function approve(shown: CoinOnNetwork['state'], network: SigningNetwork) {
    return assertCoinsApproved([coin], [{ outpoint: coin.outpoint, shown }], network);
  }

  it('is refused for a coin that was not shown, before anything is read', async () => {
    const api = serve(mainnet, [outputOn(mainnet)]);
    await expect(assertCoinsApproved([coin], [], mainnet)).rejects.toThrow(
      coinOnNetworkCopy.notApproved
    );
    expect(api.calls).toEqual([]);
  });

  it.each<[string, EsploraAnswer | undefined]>([
    ['a coin that is not found', undefined],
    ['a failed read', 503],
    ['a mismatch', [{ ...outputOn(testnet), value: 1 }]],
  ])('is refused on a test network after %s', async (_, answer) => {
    serve(testnet, answer);
    await expect(approve('found', testnet)).rejects.toThrow(
      'This request is for Testnet3, but a coin in it could not be found there, so nothing was signed.'
    );
  });

  it('is refused on mainnet after a mismatch', async () => {
    serve(mainnet, [{ ...outputOn(mainnet), value: 1 }]);
    await expect(approve('found', mainnet)).rejects.toThrow(coinOnNetworkCopy.mismatch);
  });

  it.each<[CoinOnNetwork['state'], EsploraAnswer | undefined]>([
    ['not-found', undefined],
    ['read-failed', 503],
  ])('holds on mainnet for a coin shown as %s and read as such', async (shown, answer) => {
    serve(mainnet, answer);
    await expect(approve(shown, mainnet)).resolves.toBeUndefined();
  });

  it.each<[CoinOnNetwork['state'], EsploraAnswer | undefined]>([
    ['found', undefined],
    ['found', 503],
    ['not-found', 503],
    ['read-failed', undefined],
  ])('is refused on mainnet when a coin shown as %s reads differently', async (shown, answer) => {
    serve(mainnet, answer);
    await expect(approve(shown, mainnet)).rejects.toThrow(coinOnNetworkCopy.changedSinceShown);
  });

  it('holds when a coin shown as missing is found by now', async () => {
    serve(mainnet, [outputOn(mainnet)]);
    await expect(approve('not-found', mainnet)).resolves.toBeUndefined();
  });
});

describe('a coin the wallet picked itself', () => {
  it('has to be found, on mainnet too', async () => {
    serve(mainnet, [outputOn(mainnet)]);
    await expect(assertCoinsFound([coin], mainnet)).resolves.toBeUndefined();
    serve(mainnet, undefined);
    await expect(assertCoinsFound([coin], mainnet)).rejects.toThrow(
      coinOnNetworkCopy.changedSinceShown
    );
    serve(regtest, [outputOn(mainnet)]);
    await expect(assertCoinsFound([coin], regtest)).rejects.toThrow(
      coinOnNetworkCopy.notOnTestNetwork('Regtest')
    );
  });
});

describe('the refusal of a coin', () => {
  it.todo('has one sentence for each of not found, not read and different');
});
