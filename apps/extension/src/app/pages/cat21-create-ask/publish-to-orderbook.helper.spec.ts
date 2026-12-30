import { cat21OrdKeyOfCat, parseCatId } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import { NoServerError } from '@leather.io/models';
import type { OrdCat21, OrdOutput } from '@leather.io/services';

import { Cat21AskPublishError } from '@app/common/cat21-orderbook/cat21-orderbook.types';

import { publishFailureOf, resolveAskBundle, toAskNetwork } from './publish-to-orderbook.helper';

/**
 * The bundle resolver is the one place the wallet turns the cats on the
 * seller's coin into the cat NUMBERS the orderbook DTO carries. cat21-ord's
 * `/output.cats` lists the cats as its own key STRINGS ("<txid>i0"); the
 * cat21-indexer `getCatsAtOutput` regression is exactly what happens when a
 * consumer assumes they are numbers. These tests pin that the resolver reads
 * them as cat ids end to end and looks each one up by its key, never a number.
 *
 * The resolver is mocked at its two IO methods (`fetchCat21`, `fetchOutput`),
 * which answer in cat21-ord's wire format, the shapes of `OrdCat21` /
 * `OrdOutput` as the sibling cat21-ord-api.schema spec parses them from live
 * responses.
 */

const HEADLINE_ID = parseCatId('aa'.repeat(32));
const SIBLING_ID = parseCatId('bb'.repeat(32));
/** cat21-ord's keys of the two cats, as its `/output` lists them. */
const HEADLINE_KEY = cat21OrdKeyOfCat(HEADLINE_ID);
const SIBLING_KEY = cat21OrdKeyOfCat(SIBLING_ID);
const SELLER_UTXO = { txid: 'aa'.repeat(32), vout: 0 };

/** A cat21-ord cat record (`OrdCat21`) for the key `id`. */
function ordCat(id: string, number: number): OrdCat21 {
  return {
    id,
    number,
    satpoint: `${SELLER_UTXO.txid}:0:0`,
    content_type: null,
    height: 824_205,
    fee: 40_834,
    weight: 705,
    block_hash: null,
    timestamp: 1_704_315_886,
  };
}

function resolver(opts: { numbersByKey: Record<string, number>; outputCats: string[] }) {
  const fetchCat21 = vi.fn((id: string): Promise<OrdCat21> => {
    const number = opts.numbersByKey[id];
    if (number === undefined) return Promise.reject(new Error(`no cat for id ${id}`));
    return Promise.resolve(ordCat(id, number));
  });
  const fetchOutput = vi.fn(
    (): Promise<OrdOutput> => Promise.resolve({ value: 546, indexed: true, cats: opts.outputCats })
  );
  return { ord: { fetchCat21, fetchOutput }, fetchCat21, fetchOutput };
}

describe('resolveAskBundle', () => {
  it('resolves a single-cat UTXO without a redundant /cat lookup for the headline', async () => {
    const { ord, fetchCat21 } = resolver({
      numbersByKey: { [HEADLINE_KEY]: 42 },
      outputCats: [HEADLINE_KEY],
    });

    const result = await resolveAskBundle(ord, { catId: HEADLINE_ID, sellerUtxo: SELLER_UTXO });

    expect(result).toEqual({ headlineNumber: 42, bundleCatNumbers: [42] });
    // headline resolved once; the bundle entry reuses it, so exactly one call.
    expect(fetchCat21).toHaveBeenCalledTimes(1);
    expect(fetchCat21).toHaveBeenCalledWith(HEADLINE_KEY, undefined);
  });

  it('resolves a multi-cat bundle, mapping each cat id to its number', async () => {
    const { ord, fetchCat21 } = resolver({
      numbersByKey: { [HEADLINE_KEY]: 42, [SIBLING_KEY]: 100 },
      outputCats: [HEADLINE_KEY, SIBLING_KEY],
    });

    const result = await resolveAskBundle(ord, { catId: HEADLINE_ID, sellerUtxo: SELLER_UTXO });

    expect(result).toEqual({ headlineNumber: 42, bundleCatNumbers: [42, 100] });
    // The sibling is looked up by its cat21-ord key (the STRING "<txid>i0"),
    // never coerced to a number. This is the getCatsAtOutput guard.
    expect(fetchCat21).toHaveBeenCalledWith(SIBLING_KEY, undefined);
    expect(typeof fetchCat21.mock.calls[fetchCat21.mock.calls.length - 1][0]).toBe('string');
  });

  it('preserves ord’s bundle order (backend cross-checks the exact set)', async () => {
    const { ord } = resolver({
      numbersByKey: { [HEADLINE_KEY]: 42, [SIBLING_KEY]: 7 },
      // ord lists the sibling first; the resolved numbers must follow that order.
      outputCats: [SIBLING_KEY, HEADLINE_KEY],
    });

    const result = await resolveAskBundle(ord, { catId: HEADLINE_ID, sellerUtxo: SELLER_UTXO });

    expect(result.bundleCatNumbers).toEqual([7, 42]);
  });

  it('reads the LIVE output (skipCache) so a stale bundle cannot be published', async () => {
    const { ord, fetchOutput } = resolver({
      numbersByKey: { [HEADLINE_KEY]: 42 },
      outputCats: [HEADLINE_KEY],
    });

    await resolveAskBundle(ord, {
      catId: HEADLINE_ID,
      sellerUtxo: { txid: 'aa'.repeat(32), vout: 3 },
    });

    expect(fetchOutput).toHaveBeenCalledWith(`${'aa'.repeat(32)}:3`, { skipCache: true });
  });

  it('propagates a resolution failure (unknown id) instead of inventing a number', async () => {
    const { ord } = resolver({
      numbersByKey: { [HEADLINE_KEY]: 42 },
      outputCats: [HEADLINE_KEY, SIBLING_KEY], // sibling has no number → reject
    });

    await expect(
      resolveAskBundle(ord, { catId: HEADLINE_ID, sellerUtxo: SELLER_UTXO })
    ).rejects.toThrow();
  });
});

describe('toAskNetwork', () => {
  it('passes mainnet and regtest through unchanged', () => {
    expect(toAskNetwork('mainnet')).toBe('mainnet');
    expect(toAskNetwork('regtest')).toBe('regtest');
  });

  it.each(['testnet', 'testnet4', 'signet', 'anything-else', ''])(
    'collapses the non-mainnet, non-regtest mode %s to testnet3',
    mode => {
      expect(toAskNetwork(mode)).toBe('testnet3');
    }
  );
});

describe('publishFailureOf: what the sell form shows for a failed publish', () => {
  it("shows the orderbook's own error when it refused the ask", () => {
    expect(
      publishFailureOf(
        new Cat21AskPublishError(
          { code: 'cats-bundle-drift', detail: 'bundle changed' },
          { mayBePublished: false }
        )
      )
    ).toEqual({ code: 'cats-bundle-drift', detail: 'bundle changed' });
  });

  it('says that the network has no orderbook, and nothing of the kind without a cat21-ord', () => {
    expect(publishFailureOf(new NoServerError('orderbook', 'testnet4'))).toEqual({
      code: 'no-orderbook',
      detail: 'There is no orderbook on this network.',
    });
    expect(publishFailureOf(new NoServerError('cat21-ord', 'testnet4'))).toEqual({
      code: 'network-error',
      detail: 'Cats are not listed on this network.',
    });
  });

  it('shows any other failure as a network error with its message', () => {
    expect(publishFailureOf(new Error('cat21-ord unreachable'))).toEqual({
      code: 'network-error',
      detail: 'cat21-ord unreachable',
    });
  });
});
