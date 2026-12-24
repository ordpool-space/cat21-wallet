import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import {
  type EsploraAnswer,
  type EsploraOutput,
  esploraTransaction,
  esploraTxFetch,
  sentTransaction,
} from '@tests/unit/esplora-tx-fetch';
import { listedOnMainnet } from '@tests/unit/listed-on-mainnet';
import { segwitKey, segwitPayment, taprootPayment } from '@tests/unit/psbt-signing-wallet';

import {
  answeredFirst,
  assertCoinsApproved,
  assertCoinsFound,
  coinOnNetworkCopy,
  inputsOnNetwork,
  mayReadAgain,
  readCoinsOnNetwork,
  refusalAfterRead,
} from './coin-on-network';
import { isCoinProven } from './parent-transaction';
import type {
  CoinOnNetwork,
  PsbtSigningPlan,
  SigningNetwork,
  SigningTarget,
  SpentCoin,
} from './psbt-signing.types';

const paid = { scriptpubkey: bytesToHex(segwitPayment().script), value: 5_000 };
/** A transaction with two equal outputs of ours. */
const txid = sentTransaction('cd'.repeat(32), [paid, paid]);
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
  /** Whether the request carries the transaction the coin comes from. */
  isProven?: boolean;
  areCoinsFixed?: boolean;
}
function planOf({
  isSigned,
  isOwn = false,
  isProven = false,
  areCoinsFixed = false,
}: Whose): PsbtSigningPlan {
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
    areCoinsFixed,
    coins: [{ ...coin, isProven }],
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

/** The transaction as this network lists it. */
function bothOn(network: SigningNetwork) {
  return [outputOn(network), outputOn(network)];
}

function serve(network: SigningNetwork, answer: EsploraAnswer | undefined, of = txid) {
  const api = esploraTxFetch(
    answer === undefined ? {} : { [network.bitcoinUrl]: { [of]: answer } }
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
      const api = serve(network, bothOn(network));
      expect(await stateOf(coin, network)).toBe('found');
      expect(api.calls).toEqual([`${network.bitcoinUrl}/tx/${txid}`]);
    }
  );

  it.each<[string, Partial<SpentCoin>]>([
    ['another amount', { amount: 5_001n }],
    ['another script', { script: taprootPayment().script }],
    ['another output of the transaction', { vout: 3 }],
    ['the output after the last one', { vout: 2 }],
  ])('is a mismatch when the request gives %s', async (_, difference) => {
    serve(mainnet, bothOn(mainnet));
    expect(await stateOf({ ...coin, ...difference }, mainnet)).toBe('mismatch');
  });

  it.each([taprootPayment().address, undefined])(
    'is a mismatch when the network lists it at another address (%s)',
    async address => {
      const listed = { ...outputOn(mainnet), scriptpubkey_address: address };
      serve(mainnet, [listed, listed]);
      expect(await stateOf(coin, mainnet)).toBe('mismatch');
    }
  );

  it.each([
    ['amount', { value: 5_001 }],
    ['script', { scriptpubkey: bytesToHex(taprootPayment().script) }],
  ])(
    'is a failed read when the answer has another %s than its txid stands for',
    async (_, difference) => {
      const asListed = { ...outputOn(mainnet), ...difference };
      for (const answer of [
        [asListed, outputOn(mainnet)],
        [outputOn(mainnet), asListed],
        [outputOn(mainnet)],
      ]) {
        serve(mainnet, answer);
        expect(await stateOf(coin, mainnet)).toBe('read-failed');
      }
    }
  );

  it('comes with the transaction that proves it', async () => {
    serve(mainnet, bothOn(mainnet));
    const read = (await readCoinsOnNetwork([coin], mainnet)).get(coin.outpoint);
    if (read?.state !== 'found') throw new Error('The coin was not found');
    expect(isCoinProven(read.parent, coin)).toBe(true);
    expect(isCoinProven(read.parent, { ...coin, amount: 4_999n })).toBe(false);
    expect(isCoinProven(read.parent, { ...coin, vout: 2 })).toBe(false);
    expect(isCoinProven(read.parent, { ...coin, txid: 'ab'.repeat(32) })).toBe(false);
  });

  it.each(listedOnMainnet)('is worked out for the listed transaction %#', async listed => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json(listed)));
    const [{ scriptpubkey, value }] = listed.vout;
    const spent: SpentCoin = {
      ...coin,
      txid: listed.txid,
      vout: 0,
      outpoint: `${listed.txid}:0`,
      script: hexToBytes(scriptpubkey),
      amount: BigInt(value),
    };
    expect((await readCoinsOnNetwork([spent], mainnet)).get(spent.outpoint)).not.toMatchObject({
      state: 'read-failed',
    });
    const [first] = listed.vin;
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ ...listed, vin: [{ ...first, sequence: 1 }] }))
    );
    expect(await stateOf(spent, mainnet)).toBe('read-failed');
  });

  it('is a mismatch on regtest when the API reports it at a mainnet address', async () => {
    serve(regtest, bothOn(mainnet));
    expect(await stateOf(coin, regtest)).toBe('mismatch');
  });

  function coinIn(output: EsploraOutput): SpentCoin {
    const parent = sentTransaction('ef'.repeat(32), [output]);
    const script = hexToBytes(output.scriptpubkey);
    return { ...coin, txid: parent, outpoint: `${parent}:0`, script };
  }

  it('finds a pay-to-anchor output, whose address this wallet does not write', async () => {
    const output = {
      scriptpubkey: '51024e73',
      scriptpubkey_address: 'bc1pfeessrawgf',
      value: 5_000,
    };
    const anchor = coinIn(output);
    serve(mainnet, [output], anchor.txid);
    expect(await stateOf(anchor, mainnet)).toBe('found');
  });

  it('counts a script without an address form on mainnet only', async () => {
    const script = btc.OutScript.encode({ type: 'pk', pubkey: segwitKey.publicKey });
    const output = { scriptpubkey: bytesToHex(script), value: 5_000 };
    const bare = coinIn(output);
    serve(mainnet, [output], bare.txid);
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

  it('is not asked for any more once the read is ended', async () => {
    const ended = new AbortController();
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      signals.push(init.signal);
      return new Promise((_, reject) =>
        init.signal?.addEventListener('abort', () => reject(new Error('ended')))
      );
    });
    const coins = ['01', '02', '03', '04', '05'].map(byte => ({ ...coin, txid: byte.repeat(32) }));
    const read = readCoinsOnNetwork(coins, mainnet, ended.signal);
    expect(signals.map(signal => signal?.aborted)).toEqual([false, false, false, false]);
    ended.abort();
    await read;
    expect(signals.map(signal => signal?.aborted)).toEqual([true, true, true, true]);
  });

  it('counts every answer that came before the end, whatever is still open', async () => {
    const ended = new AbortController();
    const api = serve(mainnet, bothOn(mainnet));
    const differing = { ...coin, amount: 1n };
    const open = { ...coin, txid: '02'.repeat(32), outpoint: `${'02'.repeat(32)}:0` };
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      url.endsWith(coin.txid)
        ? api.fetch(url)
        : new Promise((_, reject) =>
            init.signal?.addEventListener('abort', () => reject(new Error('ended')))
          )
    );
    const read = readCoinsOnNetwork([open, differing], mainnet, ended.signal);
    await new Promise(resolve => setTimeout(resolve));
    ended.abort();
    expect([...(await read)].map(([outpoint, { state }]) => [outpoint, state])).toEqual([
      [open.outpoint, 'read-failed'],
      [coin.outpoint, 'mismatch'],
    ]);
  });

  it('is read again in the order of the answers before', () => {
    const states = ['read-failed', 'not-found', 'found', undefined, 'not-found', 'found'] as const;
    const coins = states.map((_, vout) => ({ ...coin, vout, outpoint: `${coin.txid}:${vout}` }));
    const inOrder = answeredFirst(coins, outpoint => states[Number(outpoint.split(':')[1])]);
    expect(inOrder.map(({ vout }) => vout)).toEqual([2, 5, 1, 4, 0, 3]);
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
    serve(mainnet, bothOn(mainnet));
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
    const api = serve(mainnet, bothOn(mainnet));
    const read = await readCoinsOnNetwork([coin, coinOf(coin.script, 1)], mainnet);
    const found = { state: 'found', script: coin.script, value: coin.amount };
    expect([...read.values()]).toMatchObject([found, found]);
    expect(api.calls).toHaveLength(1);
  });
});

describe('the inputs of a request as the network answers them', () => {
  const second = { ...coin, vout: 1, outpoint: `${coin.txid}:1`, amount: 7_000n };
  const plan: PsbtSigningPlan = {
    ownInputs: [],
    ownRules: [],
    signedBefore: [],
    areCoinsFixed: false,
    coins: [second, coin],
    targets: [],
    refusal: null,
  };
  const parent = { version: 2, inputs: [], outputs: [], lockTime: 0 };
  const found: CoinOnNetwork = { state: 'found', script: coin.script, value: 5_000n, parent };

  it.each<[string, CoinOnNetwork]>([
    ['unknown', { state: 'not-found' }],
    ['not-checked', { state: 'read-failed', reason: 'HTTP 503' }],
  ])('gives script and value of a coin it has, and %s for another', (word, answer) => {
    const answers = new Map<string, CoinOnNetwork>([
      [coin.outpoint, found],
      [second.outpoint, answer],
    ]);
    expect(inputsOnNetwork(plan, outpoint => answers.get(outpoint))).toEqual([
      { index: 0, outpoint: second.outpoint, coin: word },
      { index: 1, outpoint: coin.outpoint, coin: { script: coin.script, value: 5_000n } },
    ]);
  });

  it.each<CoinOnNetwork | undefined>([
    undefined,
    { state: 'mismatch', reason: 'The amount differs.' },
  ])('gives nothing while a coin is not read or differs: %o', answer => {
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
    const api = serve(mainnet, bothOn(mainnet));
    await expect(assertCoinsApproved(planOf({ isSigned: false }), [], mainnet)).rejects.toThrow(
      coinOnNetworkCopy.notApproved
    );
    expect(api.calls).toEqual([]);
  });

  it.each([mainnet, testnet])('is refused on $name when the coin differs', async network => {
    for (const isSigned of [true, false]) {
      for (const isCertain of [true, false]) {
        const listed = { ...outputOn(network), scriptpubkey_address: 'another' };
        serve(network, [listed, listed]);
        const whose = { isSigned, isProven: isCertain, areCoinsFixed: isCertain };
        await expect(approve('found', network, whose)).rejects.toThrow(
          'This request describes a coin differently than the network does, so nothing was signed.'
        );
      }
    }
  });

  describe.each<[string, EsploraAnswer | undefined, CoinOnNetwork['state'], string]>([
    [
      'does not know',
      undefined,
      'not-found',
      'A coin in this request could no longer be checked on the network, so nothing was signed. Start the request again from the site.',
    ],
    [
      'did not answer for',
      503,
      'read-failed',
      'The coins in this request could not be checked just now, so nothing was signed. Start the request again from the site.',
    ],
  ])('of a coin the network %s', (_, answer, shown, sentence) => {
    it.each<Whose>([{ isSigned: true }, { isSigned: false, isOwn: true }, { isSigned: false }])(
      'is refused when nothing proves it (signed: $isSigned, own: $isOwn)',
      async whose => {
        serve(mainnet, answer);
        await expect(approve(shown, mainnet, whose)).rejects.toThrow(sentence);
      }
    );

    it.each<Whose>([
      { isSigned: true, isProven: true },
      { isSigned: true, areCoinsFixed: true },
      { isSigned: false, isProven: true },
      { isSigned: false, areCoinsFixed: true },
    ])('holds when the request proves it or every signature fixes it (%o)', async whose => {
      serve(mainnet, answer);
      await expect(approve(shown, mainnet, whose)).resolves.toBeInstanceOf(Map);
      await expect(approve('found', mainnet, whose)).rejects.toThrow(
        coinOnNetworkCopy.changedSinceShown
      );
    });

    it('is refused on a test network for an own coin, proven or not', async () => {
      serve(testnet, answer);
      const reason = answer === undefined ? 'This request is for Testnet3' : sentence;
      for (const isSigned of [true, false]) {
        const whose = { isSigned, isOwn: true, isProven: true, areCoinsFixed: true };
        await expect(approve(shown, testnet, whose)).rejects.toThrow(reason);
      }
      await expect(
        approve(shown, testnet, { isSigned: false, isProven: true })
      ).resolves.toBeInstanceOf(Map);
    });
  });

  it('is refused for a coin the network contradicted before, whatever it says now', async () => {
    const api = serve(mainnet, bothOn(mainnet));
    const whose = { isSigned: true, isProven: true, areCoinsFixed: true };
    await expect(approve('mismatch', mainnet, whose)).rejects.toThrow(coinOnNetworkCopy.mismatch);
    expect(api.calls).toEqual([]);
  });

  it('holds when a coin shown as missing, which the request proves, is found by now', async () => {
    serve(mainnet, bothOn(mainnet));
    const read = await approve('not-found', mainnet, { isSigned: true, isProven: true });
    expect(read.get(coin.outpoint)?.state).toBe('found');
  });

  it.each(['not-found', 'read-failed'] as const)(
    'ends when the fee it was given without is known by now (%s)',
    async shown => {
      serve(mainnet, bothOn(mainnet));
      const whose = { isSigned: true, areCoinsFixed: true };
      await expect(approve(shown, mainnet, whose)).rejects.toThrow(
        'The fee of this request is known now, and you have not seen it yet, so nothing was signed. Start the request again from the site.'
      );
    }
  );

  it.each([
    ['not-found', 503],
    ['read-failed', undefined],
  ] as const)('holds when a coin shown as %s has another reason by now', async (shown, answer) => {
    serve(mainnet, answer);
    const whose = { isSigned: true, areCoinsFixed: true };
    await expect(approve(shown, mainnet, whose)).resolves.toBeInstanceOf(Map);
  });

  it('names a lasting reason before one that another read can lift', () => {
    const second = { ...coin, outpoint: `${txid}:1` };
    const plan = { ...planOf({ isSigned: true }), coins: [coin, second] };
    const states: Record<string, CoinOnNetwork> = {
      [coin.outpoint]: { state: 'read-failed', reason: 'HTTP 503' },
      [second.outpoint]: { state: 'mismatch', reason: 'The amount differs.' },
    };
    const refusal = refusalAfterRead(plan, outpoint => states[outpoint], mainnet);
    expect(refusal).toBe(coinOnNetworkCopy.mismatch);
    expect(
      [refusal, coinOnNetworkCopy.readFailed, coinOnNetworkCopy.notProven, null].map(mayReadAgain)
    ).toEqual([false, true, true, false]);
  });
});

describe('a coin the wallet picked itself', () => {
  it('has to be found, on mainnet too', async () => {
    serve(mainnet, bothOn(mainnet));
    await expect(assertCoinsFound([coin], mainnet)).resolves.toBeUndefined();
    serve(mainnet, undefined);
    await expect(assertCoinsFound([coin], mainnet)).rejects.toThrow(
      'The network does not know a coin this transaction would spend, so nothing was signed.'
    );
    serve(regtest, undefined);
    await expect(assertCoinsFound([coin], regtest)).rejects.toThrow(
      coinOnNetworkCopy.notOnTestNetwork('Regtest')
    );
    serve(regtest, bothOn(mainnet));
    await expect(assertCoinsFound([coin], regtest)).rejects.toThrow(coinOnNetworkCopy.mismatch);
  });
});
