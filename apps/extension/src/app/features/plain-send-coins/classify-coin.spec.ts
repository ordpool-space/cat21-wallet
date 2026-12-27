import { type OutputAnswers, mainnetIndexes, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { classifyOutpointAt, classifyReplacedInputAt } from './classify-coin';
import { contentIndexEndpoints } from './content-index-endpoints';
import { ordAnswers, palindromeSat } from './plain-send-coins.fixtures';

/**
 * The wallet's content-scan port (`classifyOutpointAt`) over the indexes' own
 * `/output` answers, with the setting `contentIndexEndpoints` gives each
 * network: the network decides whether a rare palindrome counts (always on
 * mainnet, the build's setting on regtest), and an answer from another
 * network rejects, so it is never read as clean.
 */

vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));

const outpoint = `${'7'.repeat(64)}:0`;

function scanWith(
  answers: OutputAnswers,
  network: 'mainnet' | 'regtest',
  palindromes: 'on' | 'off'
) {
  vi.stubGlobal('fetch', ordOutputFetch({ [outpoint]: answers }));
  const indexes = contentIndexEndpoints(network, palindromes);
  if (indexes == null) throw new Error(`no indexes for ${network}`);
  return classifyOutpointAt(outpoint, indexes);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('classifyOutpointAt', () => {
  it('counts a rare palindrome on a regtest coin when the setting is on', async () => {
    const verdict = await scanWith(ordAnswers.palindromeRegtest, 'regtest', 'on');
    expect(verdict).toMatchObject({
      verdict: 'has-assets',
      assets: { rareSats: [{ sat: palindromeSat, kind: 'palindrome-3d' }], incomplete: false },
    });
  });

  it('reads the same regtest coin as clean when the setting is off', async () => {
    expect(await scanWith(ordAnswers.palindromeRegtest, 'regtest', 'off')).toEqual({
      verdict: 'clean',
    });
  });

  it('always counts a rare palindrome on mainnet, whatever the regtest setting says', async () => {
    const verdict = await scanWith(ordAnswers.palindromeMainnet, 'mainnet', 'off');
    expect(verdict).toMatchObject({
      verdict: 'has-assets',
      assets: { rareSats: [{ sat: palindromeSat, kind: 'palindrome-3d' }] },
    });
  });

  it('rejects an answer from another network than the scan is set for, never reading it as clean', async () => {
    await expect(scanWith(ordAnswers.palindromeRegtest, 'mainnet', 'off')).rejects.toThrow(
      /not an address on it/
    );
    await expect(scanWith(ordAnswers.palindromeMainnet, 'regtest', 'off')).rejects.toThrow(
      /not an address on it/
    );
  });

  it('rejects an answer without an address, so a coin whose network cannot be told is never clean', async () => {
    // Both answers say nothing is on the coin, yet neither names an address.
    await expect(scanWith(ordAnswers.withoutAddress, 'mainnet', 'off')).rejects.toThrow(
      /gave no address/
    );
  });

  it('rejects an unindexed empty answer, so a lagging ord never reads as clean', async () => {
    const unindexed: OutputAnswers = {
      ord: { indexed: false, inscriptions: [], runes: {}, sat_ranges: [] },
      cat21Ord: { indexed: false, cats: [], runes: null, sat_ranges: [] },
    };
    await expect(scanWith(unindexed, 'mainnet', 'off')).rejects.toThrow(/has not indexed/);
  });
});

describe('classifyReplacedInputAt', () => {
  const pendingTxid = 'a1'.repeat(32);
  const otherTxid = 'b2'.repeat(32);
  const esploraApiUrl = 'https://bitcoin.example/api';
  const waiting = { confirmed: false };

  /** The ords' answers for the coin, and the bitcoin API's word on who spends it. */
  function answerWith(outspend: object) {
    const ords = ordOutputFetch({ [outpoint]: ordAnswers.twoRareSats });
    const [txid, vout] = outpoint.split(':');
    vi.stubGlobal('fetch', (input: string) =>
      input === `${esploraApiUrl}/tx/${txid}/outspend/${vout}`
        ? Promise.resolve(Response.json(outspend))
        : ords(input)
    );
  }
  function readInput() {
    return classifyReplacedInputAt(outpoint, mainnetIndexes, { esploraApiUrl, pendingTxid });
  }

  it.each([
    [
      'another transaction that waits',
      { spent: true, txid: otherTxid, vin: 0, status: waiting },
      { spentBy: otherTxid, height: null },
    ],
    [
      'another transaction in a block',
      { spent: true, txid: otherTxid, vin: 0, status: { confirmed: true, block_height: 850_001 } },
      { spentBy: otherTxid, height: 850_001 },
    ],
    [
      'the pending transaction, in a block',
      {
        spent: true,
        txid: pendingTxid,
        vin: 0,
        status: { confirmed: true, block_height: 850_002 },
      },
      { spentBy: pendingTxid, height: 850_002 },
    ],
    ['nobody', { spent: false }, { spentBy: null, height: null }],
  ])('answers who spends the coin: %s', async (_name, outspend, spender) => {
    answerWith(outspend);
    expect(await readInput()).toEqual(spender);
  });

  it('answers what is on the coin while the pending transaction spends it', async () => {
    answerWith({ spent: true, txid: pendingTxid, vin: 0, status: waiting });
    expect(await readInput()).toMatchObject({ verdict: 'has-assets' });
  });
});
