import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  OUTSPEND_TIMEOUT_MS,
  readCoinSpend,
  readCoinSpenders,
  readTransaction,
  readWhereabouts,
} from './outspend-read';

const TXID = 'a1'.repeat(32);
const TX_A = 'b1'.repeat(32);
const TX_B = 'b2'.repeat(32);
const API = 'https://api.example/api';
/** electrs' answer for an output nothing spends, and for one a transaction spends. */
const UNSPENT = { spent: false };
const SPENT = { spent: true, txid: TX_A, vin: 0, status: { confirmed: false } };
/** electrs' answer for a transaction it does not know. */
const UNKNOWN: unknown[] = [];

function answering(body: unknown, status = 200) {
  const fetched = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    )
  );
  vi.stubGlobal('fetch', fetched);
  return fetched;
}

/** Past any cache, and with nothing the browser knows of the person: no cookie, no referrer. */
const asStranger = {
  cache: 'no-store',
  credentials: 'omit',
  referrerPolicy: 'no-referrer',
  signal: expect.any(AbortSignal),
};

function ask(vout = 0, spentBy = [TX_A]) {
  return readCoinSpend(API, { outpoint: `${TXID}:${vout}`, spentBy });
}

afterEach(() => vi.unstubAllGlobals());

describe(readCoinSpend.name, () => {
  it('asks once, past any cache, for the coin and the transactions over it', async () => {
    const fetched = answering([[SPENT, UNSPENT], UNKNOWN, UNKNOWN]);
    expect(await ask(1, [TX_A, TX_B, TX_A])).toBe('unspent');
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched.mock.calls[0][0]).toBe(`${API}/txs/outspends?txids=${TXID},${TX_A},${TX_B}`);
    expect(fetched.mock.calls[0][1]).toEqual(asStranger);
  });

  it('is not "unspent" while the server knows one of the transactions', async () => {
    answering([[UNSPENT], UNKNOWN, [UNSPENT]]);
    expect(await ask(0, [TX_A, TX_B])).toBe('unconfirmed');
  });

  it.each([
    ['in a block', { confirmed: true, block_height: 840_000 }, 'confirmed'],
    ['in no block', { confirmed: false }, 'unconfirmed'],
    ['without a word on it', undefined, 'unconfirmed'],
  ])('a spend %s', async (_label, status, spend) => {
    answering([[{ ...SPENT, status }], [UNSPENT]]);
    expect(await ask()).toBe(spend);
  });

  it.each([
    ['an unknown transaction', [UNKNOWN, UNKNOWN], 0],
    ['an output past the last one', [[UNSPENT], UNKNOWN], 1],
    ['an output past the last one, the others spent', [[SPENT, SPENT], UNKNOWN], 2],
  ])('rejects on %s, which the network answers with 200', async (_label, body, vout) => {
    answering(body);
    await expect(ask(vout)).rejects.toThrow('outspends: the answer does not name the output');
  });

  it.each([
    ['no answer for the transaction over it', [[UNSPENT]], 200],
    ['an answer too many', [[UNSPENT], UNKNOWN, UNKNOWN], 200],
    ['another shape of the coin', [[{ spent: 'no' }], UNKNOWN], 200],
    ['another shape of the transaction', [[UNSPENT], null], 200],
    ['no list', { error: 'busy' }, 200],
    ['an error status', [[UNSPENT], UNKNOWN], 503],
  ])('rejects on %s: it does not say unspent', async (_label, body, status) => {
    answering(body, status);
    await expect(ask()).rejects.toThrow('outspends: ');
  });

  it('gives up a server that does not answer, and says nothing about the coin', async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    vi.stubGlobal(
      'fetch',
      (_url: string, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('signal timed out')));
        })
    );
    const reading = ask();
    expect(timeout).toHaveBeenCalledWith(OUTSPEND_TIMEOUT_MS);
    limit.abort();
    await expect(reading).rejects.toThrow('signal timed out');
    timeout.mockRestore();
  });

  it.each([
    [49, 1],
    [50, 2],
    [120, 3],
  ])(
    'names all of %i transactions, in %i questions with the coin in each',
    async (count, asked) => {
      const many = Array.from({ length: count }, (_, i) => i.toString(16).padStart(64, '0'));
      const known = new Set<string>();
      const questions: string[][] = [];
      vi.stubGlobal('fetch', (url: string) => {
        const txids = new URL(url).searchParams.get('txids')?.split(',') ?? [];
        questions.push(txids);
        const answer = txids.map(txid => (txid === TXID || known.has(txid) ? [UNSPENT] : UNKNOWN));
        return Promise.resolve(new Response(JSON.stringify(answer)));
      });
      expect(await ask(0, many)).toBe('unspent');
      expect(questions).toHaveLength(asked);
      expect(questions.every(([first, ...rest]) => first === TXID && rest.length <= 49)).toBe(true);
      expect(questions.flatMap(([, ...rest]) => rest)).toEqual(many);
      known.add(many[count - 1]);
      expect(await ask(0, many)).toBe('unconfirmed');
    }
  );

  it('says nothing when one of several questions has no answer', async () => {
    const many = Array.from({ length: 60 }, (_, i) => i.toString(16).padStart(64, '0'));
    vi.stubGlobal('fetch', (url: string) => {
      const txids = new URL(url).searchParams.get('txids')?.split(',') ?? [];
      const answer = txids.map(txid => (txid === TXID ? [UNSPENT] : UNKNOWN));
      const status = txids.includes(many[59]) ? 503 : 200;
      return Promise.resolve(new Response(JSON.stringify(answer), { status }));
    });
    await expect(ask(0, many)).rejects.toThrow('outspends: HTTP 503');
  });
});

describe(readCoinSpenders.name, () => {
  const OTHER_TX = 'a2'.repeat(32);
  const confirmed = { ...SPENT, txid: TX_B, status: { confirmed: true, block_height: 840_000 } };

  it('names who spends each coin, in one question', async () => {
    const fetched = answering([[UNSPENT, SPENT], [confirmed]]);
    const spenders = await readCoinSpenders(API, [`${TXID}:0`, `${TXID}:1`, `${OTHER_TX}:0`]);
    expect([...spenders]).toEqual([
      [`${TXID}:0`, null],
      [`${TXID}:1`, { txid: TX_A, isConfirmed: false }],
      [`${OTHER_TX}:0`, { txid: TX_B, isConfirmed: true }],
    ]);
    expect(fetched.mock.calls.map(([url]) => url)).toEqual([
      `${API}/txs/outspends?txids=${TXID},${OTHER_TX}`,
    ]);
    expect(fetched.mock.calls[0][1]).toEqual(asStranger);
  });

  it('says that nobody spends a coin whose transaction the server does not know', async () => {
    const fetched = answering([UNKNOWN]);
    const spenders = await readCoinSpenders(`${API}/`, [`${TXID}:3`]);
    expect([...spenders]).toEqual([[`${TXID}:3`, null]]);
    expect(fetched.mock.calls.map(([url]) => url)).toEqual([`${API}/txs/outspends?txids=${TXID}`]);
  });

  it('asks nothing without a coin', async () => {
    const fetched = answering([]);
    expect([...(await readCoinSpenders(API, []))]).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each([
    ['an output past the last one', [UNSPENT]],
    ['a spend that does not say whether a block has it', [UNSPENT, { ...SPENT, status: {} }]],
    ['a spend by nobody it names', [UNSPENT, { spent: true, status: { confirmed: true } }]],
    ['a spend by no txid', [UNSPENT, { ...SPENT, txid: 'no' }]],
    ['another shape of the coin', [UNSPENT, { spent: 'no' }]],
    ['no list', null],
  ])('says nothing about a coin on %s, and what it knows of the others', async (_label, own) => {
    answering([own, [UNSPENT]]);
    const spenders = await readCoinSpenders(API, [`${TXID}:1`, `${OTHER_TX}:0`]);
    expect([...spenders]).toEqual([[`${OTHER_TX}:0`, null]]);
  });

  it.each([
    ['an error status', [[UNSPENT]], 503],
    ['an answer too few', [], 200],
    ['no list', { error: 'busy' }, 200],
  ])('says nothing on %s', async (_label, body, status) => {
    answering(body, status);
    expect([...(await readCoinSpenders(API, [`${TXID}:0`]))]).toEqual([]);
  });

  it('asks about 120 transactions in three questions, and one that fails costs its own coins', async () => {
    const many = Array.from({ length: 120 }, (_, i) => i.toString(16).padStart(64, '0'));
    vi.stubGlobal('fetch', (url: string) => {
      const txids = new URL(url).searchParams.get('txids')?.split(',') ?? [];
      const status = txids.includes(many[60]) ? 503 : 200;
      return Promise.resolve(new Response(JSON.stringify(txids.map(() => [UNSPENT])), { status }));
    });
    const spenders = await readCoinSpenders(
      API,
      many.map(id => `${id}:0`)
    );
    expect([...spenders.keys()]).toEqual(
      [...many.slice(0, 50), ...many.slice(100)].map(id => `${id}:0`)
    );
  });
});

/**
 * Answers of https://api.ordpool.space/api on 2026-12-24: `/txs/outspends` for the first CAT-21
 * mint and for a txid nobody has, and on 2026-12-25 `/tx/<txid>` of the mint, shortened to what
 * is read.
 */
const MINT = '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892';
const MINT_SPENDS = [
  { spent: false },
  {
    spent: true,
    status: {
      block_hash: '0000000000000000000382fcf79f2cfc7985f9299e55892e493f934731ee681a',
      block_height: 824319,
      block_time: 1704374564,
      confirmed: true,
    },
    txid: '90dcf7825be098d1700014f15c6e4b5f99371d61cc7fc40cd5c3ae9228c64290',
    vin: 0,
  },
];
const NOBODY_HAS: unknown[] = [];
const MINT_TX = {
  txid: MINT,
  locktime: 21,
  vin: [
    {
      prevout: {
        scriptpubkey: 'a914f15d0dc87fc1cd6d2395870a7c6a6788854c03ec87',
        value: 634426,
      },
      txid: '97b4ecfe7c015aa35f3a2e0299be09a0dc3d02c6dbcff31a23c80f806a19af9a',
      vout: 11,
    },
  ],
  vout: [
    {
      scriptpubkey: '51203d07d2d99aed4e465abb056e679dc6b697152db27149fedf23464d626e188f1d',
      value: 546,
    },
    { scriptpubkey: 'a9148042770d5c6df6139944e63a368228131f117c1a87', value: 593046 },
  ],
};

describe(readWhereabouts.name, () => {
  const question = { txid: TX_A, replacedTxid: null, outpoints: [`${MINT}:1`] };

  it('asks once, past any cache, for the transaction, the replaced one and the coins', async () => {
    const fetched = answering([NOBODY_HAS, NOBODY_HAS, MINT_SPENDS]);
    await readWhereabouts(API, {
      txid: TX_A,
      replacedTxid: TX_B,
      outpoints: [`${MINT}:0`, `${MINT}:1`],
    });
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched.mock.calls[0][0]).toBe(`${API}/txs/outspends?txids=${TX_A},${TX_B},${MINT}`);
    expect(fetched.mock.calls[0][1]).toMatchObject({ cache: 'no-store' });
  });

  it('knows a transaction by its outputs', async () => {
    answering([MINT_SPENDS, NOBODY_HAS]);
    const asked = { txid: MINT, replacedTxid: null, outpoints: [`${TXID}:0`] };
    expect(await readWhereabouts(API, asked)).toEqual({ is: 'known' });
  });

  it('knows it by a coin it spends', async () => {
    answering([NOBODY_HAS, MINT_SPENDS]);
    expect(await readWhereabouts(API, { ...question, txid: MINT_SPENDS[1].txid ?? '' })).toEqual({
      is: 'known',
    });
  });

  it('knows it by a coin it spends while no block has it', async () => {
    answering([NOBODY_HAS, [UNSPENT, SPENT]]);
    expect(await readWhereabouts(API, question)).toEqual({ is: 'known' });
  });

  it('does not know it by a coin it spends when nobody says whether a block has it', async () => {
    answering([NOBODY_HAS, [UNSPENT, { ...SPENT, status: undefined }]]);
    expect(await readWhereabouts(API, question)).toEqual({ is: 'unknown', isReplacedKnown: false });
  });

  it('does not know it when its list is empty, which comes with 200', async () => {
    answering([NOBODY_HAS, MINT_SPENDS]);
    expect(await readWhereabouts(API, { ...question, outpoints: [`${MINT}:0`] })).toEqual({
      is: 'unknown',
      isReplacedKnown: false,
    });
  });

  it('says which transaction in a block has one of its coins', async () => {
    answering([NOBODY_HAS, MINT_SPENDS]);
    expect(await readWhereabouts(API, question)).toEqual({
      is: 'overtaken',
      by: MINT_SPENDS[1].txid,
    });
  });

  it('one that is in no block overtakes nothing', async () => {
    answering([NOBODY_HAS, [UNSPENT, { ...MINT_SPENDS[1], status: { confirmed: false } }]]);
    expect(await readWhereabouts(API, question)).toMatchObject({ is: 'unknown' });
  });

  it('a coin whose transaction the server does not know says nothing', async () => {
    answering([NOBODY_HAS, NOBODY_HAS]);
    expect(await readWhereabouts(API, question)).toMatchObject({ is: 'unknown' });
  });

  it('says whether it knows the replaced one', async () => {
    answering([NOBODY_HAS, [UNSPENT], [UNSPENT, UNSPENT]]);
    expect(await readWhereabouts(API, { ...question, replacedTxid: TX_B })).toEqual({
      is: 'unknown',
      isReplacedKnown: true,
    });
  });

  it('asks about more coins than fit into one question in several', async () => {
    const parents = Array.from({ length: 60 }, (_, i) => i.toString(16).padStart(64, '0'));
    const asked: number[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      const txids = new URL(url).searchParams.get('txids')?.split(',') ?? [];
      asked.push(txids.length);
      const answer = txids.map(txid => (txid === parents[59] ? [SPENT_IN_BLOCK] : UNKNOWN));
      return Promise.resolve(new Response(JSON.stringify(answer)));
    });
    const SPENT_IN_BLOCK = { ...SPENT, txid: TX_B, status: { confirmed: true } };
    const outpoints = parents.map(parent => `${parent}:0`);
    expect(await readWhereabouts(API, { ...question, outpoints })).toEqual({
      is: 'overtaken',
      by: TX_B,
    });
    expect(asked).toEqual([50, 11]);
  });

  it.each([
    ['an error', [NOBODY_HAS, MINT_SPENDS], 503],
    ['an answer too few', [NOBODY_HAS], 200],
    ['an answer that is no list', [null, MINT_SPENDS], 200],
  ])('rejects on %s', async (_label, body, status) => {
    answering(body, status);
    await expect(readWhereabouts(API, question)).rejects.toThrow('outspends:');
  });
});

describe(readTransaction.name, () => {
  it('reads what it spends and what it pays', async () => {
    const fetched = answering(MINT_TX);
    expect(await readTransaction(API, MINT)).toEqual({
      lockTime: 21,
      outpoints: ['97b4ecfe7c015aa35f3a2e0299be09a0dc3d02c6dbcff31a23c80f806a19af9a:11'],
      inputScripts: ['a914f15d0dc87fc1cd6d2395870a7c6a6788854c03ec87'],
      payouts: [
        {
          script: '51203d07d2d99aed4e465abb056e679dc6b697152db27149fedf23464d626e188f1d',
          sats: 546,
        },
        { script: 'a9148042770d5c6df6139944e63a368228131f117c1a87', sats: 593_046 },
      ],
    });
    expect(fetched.mock.calls[0][0]).toBe(`${API}/tx/${MINT}`);
    expect(fetched.mock.calls[0][1]).toEqual({
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: expect.any(AbortSignal),
    });
  });

  it('takes an address of the server that ends with a slash', async () => {
    const fetched = answering(MINT_TX);
    await readTransaction(`${API}/`, MINT);
    expect(fetched.mock.calls.map(([url]) => url)).toEqual([`${API}/tx/${MINT}`]);
  });

  const [input] = MINT_TX.vin;
  const [output] = MINT_TX.vout;
  it.each([
    ['a transaction it does not know', 'Transaction not found', 404],
    ['another transaction', { ...MINT_TX, txid: TX_A }, 200],
    ['no lock time', { ...MINT_TX, locktime: undefined }, 200],
    ['no inputs', { ...MINT_TX, vin: undefined }, 200],
    ['an input without a coin', { ...MINT_TX, vin: [{ ...input, vout: undefined }] }, 200],
    ['an input without its script', { ...MINT_TX, vin: [{ ...input, prevout: null }] }, 200],
    ['no outputs', { ...MINT_TX, vout: undefined }, 200],
    ['an output without a script', { ...MINT_TX, vout: [{ value: 546 }] }, 200],
    ['an output without an amount', { ...MINT_TX, vout: [{ ...output, value: '546' }] }, 200],
  ])('rejects on %s', async (_label, body, status) => {
    answering(body, status);
    await expect(readTransaction(API, MINT)).rejects.toThrow('tx:');
  });
});
