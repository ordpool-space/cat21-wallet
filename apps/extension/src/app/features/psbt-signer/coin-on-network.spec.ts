import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import {
  type EsploraAnswer,
  esploraTransaction,
  esploraTxFetch,
} from '@tests/unit/esplora-tx-fetch';
import { segwitKey, segwitPayment, taprootPayment } from '@tests/unit/psbt-signing-wallet';

import {
  assertCoinsApproved,
  assertCoinsFound,
  coinOnNetworkCopy,
  inputsOnNetwork,
  readCoinsOnNetwork,
} from './coin-on-network';
import type {
  CoinOnNetwork,
  PsbtSigningPlan,
  SigningNetwork,
  SigningTarget,
  SpentCoin,
} from './psbt-signing.types';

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
  return { txid, vout, outpoint: `${txid}:${vout}`, script, amount: 5_000n, isProven: false };
}
const coin = coinOf();
/** A request that spends `coin`: signed by the wallet, its own and left out, or somebody else's. */
interface Whose {
  isSigned: boolean;
  isOwn?: boolean;
}
function planOf({ isSigned, isOwn = false }: Whose): PsbtSigningPlan {
  const targets: SigningTarget[] = isSigned
    ? [
        {
          ...coin,
          position: 0,
          key: 'segwit',
          sighashType: undefined,
          scope: { inputs: 'every', outputs: 'every' },
          spentBy: 'our-key',
        },
      ]
    : [];
  return {
    ownInputs: isOwn ? [0] : [],
    ownRules: [],
    signedBefore: [],
    coins: [coin],
    targets,
    refusal: null,
  };
}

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

  it.each([1, 3])('is a mismatch when the transaction has no output %i', async vout => {
    serve(mainnet, [outputOn(mainnet)]);
    expect(await stateOf(coinOf(coin.script, vout), mainnet)).toBe('mismatch');
  });

  it('is a mismatch on regtest when the API reports it at a mainnet address', async () => {
    serve(regtest, [outputOn(mainnet)]);
    expect(await stateOf(coin, regtest)).toBe('mismatch');
  });

  it('finds a pay-to-anchor output, whose address this wallet does not write', async () => {
    const anchor = coinOf(Uint8Array.from([0x51, 0x02, 0x4e, 0x73]));
    serve(mainnet, [
      { scriptpubkey: '51024e73', scriptpubkey_address: 'bc1pfeessrawgf', value: 5_000 },
    ]);
    expect(await stateOf(anchor, mainnet)).toBe('found');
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
      Promise.resolve(Response.json(esploraTransaction('ef'.repeat(32), [outputOn(mainnet)])))
    );
    expect(await stateOf(coin, mainnet)).toBe('read-failed');
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ hello: 'world' })));
    expect(await stateOf(coin, mainnet)).toBe('read-failed');
  });

  it('is asked afresh, without the cache of the browser, and for 15 seconds at most', async () => {
    const reads: RequestInit[] = [];
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      reads.push(init);
      return new Promise((_, reject) =>
        init.signal?.addEventListener('abort', () => reject(new Error('timed out')))
      );
    });
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    const read = stateOf(coin, mainnet);
    expect(timeout.mock.calls).toEqual([[15_000]]);
    expect(reads).toEqual([expect.objectContaining({ cache: 'no-store', signal: limit.signal })]);
    limit.abort();
    expect(await read).toBe('read-failed');
    timeout.mockRestore();
  });

  it.each([5_000.5, -1])('is a failed read when the amount is %d', async value => {
    serve(mainnet, [{ ...outputOn(mainnet), value }]);
    expect(await stateOf(coin, mainnet)).toBe('read-failed');
  });

  it('is a failed read, not a mismatch, when an amount is no whole number of sats', async () => {
    serve(mainnet, [{ ...outputOn(mainnet), scriptpubkey: '00', value: 5_000.5 }]);
    expect(await stateOf(coin, mainnet)).toBe('read-failed');
  });

  it('is a failed read when the answer cannot be compared', async () => {
    serve(mainnet, [outputOn(mainnet)]);
    const unusable: SpentCoin = { ...coin };
    Object.defineProperty(unusable, 'script', {
      get() {
        throw new Error('no script');
      },
    });
    expect((await readCoinsOnNetwork([unusable], mainnet)).get(coin.outpoint)).toEqual({
      state: 'read-failed',
      reason: 'no script',
    });
  });

  it('asks once per transaction', async () => {
    const api = serve(mainnet, [outputOn(mainnet), outputOn(mainnet)]);
    const read = await readCoinsOnNetwork([coin, coinOf(coin.script, 1)], mainnet);
    const found = { state: 'found', script: coin.script, value: coin.amount };
    expect([...read.values()]).toEqual([found, found]);
    expect(api.calls).toHaveLength(1);
  });
});

describe('the inputs of a request as the network answers them', () => {
  const second = { ...coin, vout: 1, outpoint: `${coin.txid}:1`, amount: 7_000n };
  const plan: PsbtSigningPlan = {
    ownInputs: [],
    ownRules: [],
    signedBefore: [],
    coins: [second, coin],
    targets: [],
    refusal: null,
  };
  const found: CoinOnNetwork = { state: 'found', script: coin.script, value: 5_000n };

  it('gives script and value of a coin it has, and unknown for one it does not know', () => {
    const answers = new Map<string, CoinOnNetwork>([
      [coin.outpoint, found],
      [second.outpoint, { state: 'not-found' }],
    ]);
    expect(inputsOnNetwork(plan, outpoint => answers.get(outpoint))).toEqual([
      { index: 0, outpoint: second.outpoint, coin: 'unknown' },
      { index: 1, outpoint: coin.outpoint, coin: { script: coin.script, value: 5_000n } },
    ]);
  });

  it.each<CoinOnNetwork | undefined>([
    undefined,
    { state: 'read-failed', reason: 'HTTP 503' },
    { state: 'mismatch', reason: 'The amount differs.' },
  ])('gives nothing while a coin has no usable answer: %o', answer => {
    expect(
      inputsOnNetwork(plan, outpoint => (outpoint === coin.outpoint ? answer : found))
    ).toBeNull();
  });
});

describe('the approval of a coin', () => {
  function approve(
    shown: CoinOnNetwork['state'],
    network: SigningNetwork,
    whose: Whose = { isSigned: true }
  ) {
    return assertCoinsApproved(planOf(whose), [{ outpoint: coin.outpoint, shown }], network);
  }

  it('is refused for a coin that was not shown, before anything is read', async () => {
    const api = serve(mainnet, [outputOn(mainnet)]);
    await expect(assertCoinsApproved(planOf({ isSigned: false }), [], mainnet)).rejects.toThrow(
      coinOnNetworkCopy.notApproved
    );
    expect(api.calls).toEqual([]);
  });

  it.each([mainnet, testnet])(
    'is refused on $name when the coin differs or was not read',
    async network => {
      for (const isSigned of [true, false]) {
        serve(network, [{ ...outputOn(network), value: 1 }]);
        await expect(approve('found', network, { isSigned })).rejects.toThrow(
          'This request describes a coin differently than the network does, so nothing was signed.'
        );
        serve(network, 503);
        await expect(approve('read-failed', network, { isSigned })).rejects.toThrow(
          'The coins in this request could not be checked, so nothing was signed. Start the request again from the site.'
        );
      }
    }
  );

  it.each<Whose>([{ isSigned: true }, { isSigned: false, isOwn: true }])(
    'is refused on a test network for an own coin that is not found (signed: $isSigned)',
    async whose => {
      serve(testnet, undefined);
      await expect(approve('not-found', testnet, whose)).rejects.toThrow(
        'This request is for Testnet3, but a coin in it could not be found there, so nothing was signed.'
      );
    }
  );

  it.each([
    { network: mainnet, isSigned: true },
    { network: mainnet, isSigned: false },
    { network: testnet, isSigned: false },
  ])(
    'holds on $network.name for a missing coin shown as missing (signed: $isSigned)',
    async ({ network, isSigned }) => {
      serve(network, undefined);
      await expect(approve('not-found', network, { isSigned })).resolves.toBeUndefined();
      await expect(approve('found', network, { isSigned })).rejects.toThrow(
        coinOnNetworkCopy.changedSinceShown
      );
    }
  );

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
      'The network does not know a coin this transaction would spend, so nothing was signed.'
    );
    serve(regtest, undefined);
    await expect(assertCoinsFound([coin], regtest)).rejects.toThrow(
      coinOnNetworkCopy.notOnTestNetwork('Regtest')
    );
    serve(regtest, [outputOn(mainnet)]);
    await expect(assertCoinsFound([coin], regtest)).rejects.toThrow(coinOnNetworkCopy.mismatch);
  });
});
