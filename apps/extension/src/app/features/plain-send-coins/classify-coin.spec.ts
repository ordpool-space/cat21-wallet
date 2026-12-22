import { type OutputAnswers, ordOutputFetch } from '@tests/unit/ord-output-fetch';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { classifyOutpointAt } from './classify-coin';
import { contentIndexEndpoints } from './content-index-endpoints';
import { contentReadEndedByLimit } from './content-read-signal';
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

/** A fetch that only ends when its signal does. */
function neverAnswers(_url: string, { signal }: { signal: AbortSignal }) {
  return new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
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
      ord: { address: null, indexed: false, inscriptions: [], runes: {}, sat_ranges: [] },
      cat21Ord: { address: null, indexed: false, cats: [], runes: null, sat_ranges: [] },
    };
    await expect(scanWith(unindexed, 'mainnet', 'off')).rejects.toThrow(/has not indexed/);
  });
});

describe('a scan whose index does not answer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ends with a rejection after two minutes, and is known as ended by the limit', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    vi.stubGlobal('fetch', neverAnswers);
    const indexes = contentIndexEndpoints('mainnet', 'on');
    if (indexes == null) throw new Error('no indexes for mainnet');
    const scan = expect(classifyOutpointAt(outpoint, indexes)).rejects.toThrow('aborted');
    expect(timeout).toHaveBeenCalledWith(120_000);
    controller.abort();
    await scan;
    expect(contentReadEndedByLimit(outpoint)).toBe(true);
  });
});
