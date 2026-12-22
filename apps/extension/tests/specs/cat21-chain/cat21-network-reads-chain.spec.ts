import { expect } from '@playwright/test';
import { createServer } from 'node:net';
import { seedDirtyCoin } from 'ordpool-sdk/e2e';

import { classifyOutpointAt } from '../../../src/app/features/plain-send-coins/classify-coin';
import { readCoinSpend } from '../../../src/background/cat21/outspend-read';
import { OUTSPEND_RELEASE_MS, createSpentCoins } from '../../../src/background/cat21/spent-coins';
import { test } from '../../fixtures/fixtures';
import {
  ELECTRS_BASE,
  fundAddress,
  fundCleanCoin,
  getEsploraTx,
  mine,
  newRegtestAddress,
  regtestIndexes,
  spendUnconfirmedOutput,
  waitElectrsSynced,
  waitOrdStockIndexed,
  waitOutpointClassifiedDirty,
  waitOutputIndexed,
} from './regtest-harness';

/**
 * Two reads the wallet's cat actions stand on, called as the wallet calls them,
 * from node, against the real electrs and both real ords: no page, and no route
 * that answers for a server.
 *
 *   - `readCoinSpend`: what became of a coin the wallet spent. A coin is free
 *     again only on "unspent", and given up for good only on "confirmed".
 *   - `classifyOutpointAt`: what is on a coin, for paying coins and for coins at
 *     other addresses. Only "clean" lets a coin count as money.
 *
 * Each case also pins the server's own answer, which the unit specs' stand-ins copy
 * (`outspend-read.spec.ts`, `tests/unit/ord-output-fetch.ts`).
 *
 * Prereqs/run: see cat21-mint-chain.spec.ts (same stack). No backend needed.
 */

const UNKNOWN_TXID = 'ab'.repeat(32);
const COIN_BTC = 0.0005;

/** electrs' own answer to the read's request. */
async function outspendAnswer(txid: string) {
  const response = await fetch(`${ELECTRS_BASE}/txs/outspends?txids=${txid}`);
  const body: unknown = await response.json();
  return { status: response.status, type: response.headers.get('content-type'), body };
}

/** An ord's own answer to the scan's request. */
async function outputAnswer(ordUrl: string, outpoint: string) {
  const response = await fetch(`${ordUrl}/output/${outpoint}`, {
    headers: { Accept: 'application/json' },
  });
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    body: await response.text(),
  };
}

/** The address of a loopback port that was free a moment ago: nothing listens on it. */
async function closedLoopbackUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  await new Promise(resolve => server.close(resolve));
  return `http://127.0.0.1:${address.port}`;
}

/** A confirmed coin of the miner, which `spendUnconfirmedOutput` can spend. */
async function minerCoin() {
  const address = newRegtestAddress('bech32');
  const txid = fundAddress(address, COIN_BTC);
  await waitElectrsSynced();
  const { vout: outputs } = await getEsploraTx(txid);
  const vout = outputs.findIndex(o => o.scriptpubkey_address === address);
  return { txid, vout, outpoint: `${txid}:${vout}`, outputs: outputs.length };
}

/**
 * What the agent's list of spent coins (`createSpentCoins`) makes of a coin of
 * unclear outcome once the read at `bitcoinUrl` was asked: the coin's outcome, or
 * undefined when it is free, and whether it is asked for again.
 */
async function afterTheRead(bitcoinUrl: string, outpoint: string) {
  const items = new Map<string, unknown>();
  let now = 0;
  let reads = 0;
  const spentCoins = createSpentCoins({
    area: {
      get: key => Promise.resolve(items.has(key) ? { [key]: items.get(key) } : {}),
      set: entries => {
        for (const [key, value] of Object.entries(entries)) items.set(key, value);
        return Promise.resolve();
      },
    },
    now: () => now,
    readSpend: asked => {
      reads += 1;
      return readCoinSpend(bitcoinUrl, asked);
    },
  });
  await spentCoins.note({ id: 'attempt', outpoints: [outpoint] }, 'unclear');
  now += OUTSPEND_RELEASE_MS;
  const mark = spentCoins.mark();
  const outcome = (await spentCoins.spentAmong([outpoint], mark)).get(outpoint);
  await spentCoins.spentAmong([outpoint], mark);
  return { outcome, isAskedAgain: reads === 2 };
}
/** The coin stays held with its note as it was: neither released nor given up. */
const UNCHANGED = { outcome: 'unclear', isAskedAgain: true };

test.describe('the outspend read against the real electrs (regtest, node side)', () => {
  test('a coin nothing spends is unspent; a spend is unconfirmed until a block holds it', async () => {
    const coin = await minerCoin();
    expect(await readCoinSpend(ELECTRS_BASE, coin.outpoint)).toBe('unspent');
    expect((await afterTheRead(ELECTRS_BASE, coin.outpoint)).outcome).toBeUndefined();
    const unspent = await outspendAnswer(coin.txid);
    expect(unspent).toEqual({ status: 200, type: 'application/json', body: [expect.any(Array)] });
    expect(unspent).toHaveProperty('body.0.length', coin.outputs);
    expect(unspent).toHaveProperty(`body.0.${coin.vout}`, { spent: false });

    const spender = spendUnconfirmedOutput(coin.txid, coin.vout, 5);
    // The node has it at once, electrs with its next look at the mempool.
    await expect.poll(() => readCoinSpend(ELECTRS_BASE, coin.outpoint)).toBe('unconfirmed');
    expect(await outspendAnswer(coin.txid)).toHaveProperty(`body.0.${coin.vout}`, {
      spent: true,
      txid: spender,
      vin: expect.any(Number),
      status: { confirmed: false },
    });

    mine(1);
    await waitElectrsSynced();
    await expect.poll(() => readCoinSpend(ELECTRS_BASE, coin.outpoint)).toBe('confirmed');
    expect(await outspendAnswer(coin.txid)).toHaveProperty(`body.0.${coin.vout}`, {
      spent: true,
      txid: spender,
      vin: expect.any(Number),
      status: {
        confirmed: true,
        block_height: expect.any(Number),
        block_hash: expect.stringMatching(/^[0-9a-f]{64}$/u),
        block_time: expect.any(Number),
      },
    });
    expect(await afterTheRead(ELECTRS_BASE, coin.outpoint)).toEqual({
      outcome: 'sent',
      isAskedAgain: false,
    });
  });

  test('a transaction electrs does not know: no word on the coin, neither free nor spent', async () => {
    expect(await outspendAnswer(UNKNOWN_TXID)).toEqual({
      status: 200,
      type: 'application/json',
      body: [[]],
    });
    const outpoint = `${UNKNOWN_TXID}:0`;
    await expect(readCoinSpend(ELECTRS_BASE, outpoint)).rejects.toThrow(
      'outspends: the answer does not name the output'
    );
    expect(await afterTheRead(ELECTRS_BASE, outpoint)).toEqual(UNCHANGED);
  });

  test('an output past the last one of a known transaction: no word on it either', async () => {
    const coin = await minerCoin();
    const past = `${coin.txid}:${coin.outputs}`;
    expect(await outspendAnswer(coin.txid)).toHaveProperty('body.0.length', coin.outputs);
    await expect(readCoinSpend(ELECTRS_BASE, past)).rejects.toThrow(
      'outspends: the answer does not name the output'
    );
    expect(await afterTheRead(ELECTRS_BASE, past)).toEqual(UNCHANGED);
  });

  test('an electrs that is not reachable: the read rejects, the coin stays held', async () => {
    const closed = await closedLoopbackUrl();
    const outpoint = `${UNKNOWN_TXID}:0`;
    await expect(readCoinSpend(closed, outpoint)).rejects.toThrow('fetch failed');
    expect(await afterTheRead(closed, outpoint)).toEqual(UNCHANGED);
  });
});

test.describe('the scan of one coin against both real ords (regtest, node side)', () => {
  test('a plain coin is clean', async () => {
    const coin = await fundCleanCoin(newRegtestAddress('bech32'), COIN_BTC);
    await waitOrdStockIndexed(coin.txid, coin.vout);
    expect(await classifyOutpointAt(coin.outpoint, regtestIndexes)).toEqual({ verdict: 'clean' });

    const ord = await outputAnswer(regtestIndexes.ordApiUrl, coin.outpoint);
    const cat21Ord = await outputAnswer(regtestIndexes.cat21OrdApiUrl, coin.outpoint);
    expect([ord.status, ord.type]).toEqual([200, 'application/json']);
    expect([cat21Ord.status, cat21Ord.type]).toEqual([200, 'application/json']);
    const plain = {
      address: expect.any(String),
      indexed: true,
      sat_ranges: expect.arrayContaining([[expect.any(Number), expect.any(Number)]]),
    };
    expect(JSON.parse(ord.body)).toMatchObject({ ...plain, inscriptions: [] });
    // `toMatchObject` takes `{}` for any object, runes in it included.
    expect(JSON.parse(ord.body)).toHaveProperty('runes', {});
    expect(JSON.parse(cat21Ord.body)).toMatchObject({ ...plain, cats: [], runes: null });
  });

  test('a coin with an inscription has assets, and names it', async () => {
    const dirty = await seedDirtyCoin({
      asset: 'inscription',
      address: newRegtestAddress('bech32'),
      valueSats: 20_000,
    });
    mine(1);
    await waitElectrsSynced();
    await waitOutputIndexed(dirty.txid, dirty.vout);
    await waitOutpointClassifiedDirty(dirty.outpoint);
    expect(await classifyOutpointAt(dirty.outpoint, regtestIndexes)).toMatchObject({
      verdict: 'has-assets',
      assets: { inscriptionIds: [dirty.assetId] },
    });
  });

  test('a coin the ords do not know is never clean', async () => {
    const outpoint = `${UNKNOWN_TXID}:0`;
    for (const url of [regtestIndexes.ordApiUrl, regtestIndexes.cat21OrdApiUrl]) {
      expect(await outputAnswer(url, outpoint)).toEqual({
        status: 404,
        type: 'text/plain; charset=utf-8',
        body: `output ${outpoint} not found`,
      });
    }
    await expect(classifyOutpointAt(outpoint, regtestIndexes)).rejects.toThrow('returned 404');
  });

  test('one ord that does not answer: a clean coin is not read as clean', async () => {
    const coin = await fundCleanCoin(newRegtestAddress('bech32'), COIN_BTC);
    await waitOrdStockIndexed(coin.txid, coin.vout);
    const closed = await closedLoopbackUrl();
    await expect(
      classifyOutpointAt(coin.outpoint, { ...regtestIndexes, ordApiUrl: closed })
    ).rejects.toThrow('fetch failed');
    await expect(
      classifyOutpointAt(coin.outpoint, { ...regtestIndexes, cat21OrdApiUrl: closed })
    ).rejects.toThrow('fetch failed');
    // With both there again, it is.
    expect(await classifyOutpointAt(coin.outpoint, regtestIndexes)).toEqual({ verdict: 'clean' });
  });
});
