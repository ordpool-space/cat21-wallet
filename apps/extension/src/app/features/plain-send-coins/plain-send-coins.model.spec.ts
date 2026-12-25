import { coinAssetLines, defaultCoinLink } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';

import { contentIndexEndpoints } from './content-index-endpoints';
import {
  assetClasses,
  assetDetails,
  cleanScan,
  coin,
  hasAssets,
  paymentAddress,
  taprootAddress,
  unnamedAssets,
} from './plain-send-coins.fixtures';
import {
  coinOutpoint,
  keptOutText,
  keptOutView,
  plainSendCta,
  planPlainSendCoins,
  signedInputContent,
} from './plain-send-coins.model';
import type { CoinScan, ContentCheck } from './plain-send-coins.types';

vi.mock('@leather.io/services', () => ({
  getOrdpoolOrdBasePath: () => 'https://ord.ordpool.space',
  getCat21OrdBasePath: () => 'https://ord.cat21.space',
}));

/**
 * What a plain BTC send may spend (HQ "Never let a user spend an asset to the
 * miners by accident"). The scan answers come in the shape the wallet's scan
 * returns; the plan decides from them alone.
 */

function scans(answers: Map<OwnedUtxo, CoinScan>) {
  return (c: OwnedUtxo): CoinScan => answers.get(c) ?? { state: 'scanning' };
}

const cleanPayment = coin('1', paymentAddress, 50_000);

describe('planPlainSendCoins on a network with content indexes', () => {
  it('spends a payment coin that scanned clean', () => {
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [cleanPayment],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: scans(new Map([[cleanPayment, { state: 'scanned', classification: cleanScan }]])),
    });
    expect(plan.status).toBe('ready');
    expect(plan.spendable).toEqual([cleanPayment]);
  });

  it.each(assetClasses)('keeps out a %s coin on the payment address and names it', assetClass => {
    const dirty = coin('2', paymentAddress, 90_000);
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [cleanPayment, dirty],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: scans(
        new Map<OwnedUtxo, CoinScan>([
          [cleanPayment, { state: 'scanned', classification: cleanScan }],
          [dirty, { state: 'scanned', classification: hasAssets(assetDetails[assetClass]) }],
        ])
      ),
    });
    expect(plan.spendable).toEqual([cleanPayment]);
    expect(plan.keptOut.assets).toEqual([{ coin: dirty, assets: assetDetails[assetClass] }]);
  });

  it('keeps out every taproot coin, clean or not', () => {
    const cleanTaproot = coin('3', taprootAddress, 70_000);
    const dirtyTaproot = coin('4', taprootAddress, 70_000);
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [cleanTaproot, dirtyTaproot],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: scans(
        new Map<OwnedUtxo, CoinScan>([
          [cleanTaproot, { state: 'scanned', classification: cleanScan }],
          [dirtyTaproot, { state: 'scanned', classification: hasAssets(assetDetails.cat) }],
        ])
      ),
    });
    expect(plan.spendable).toEqual([]);
  });

  it('keeps out a coin whose scan failed or that ord has not indexed, as unknown', () => {
    const failed = coin('5', paymentAddress, 60_000);
    const unindexed = coin('6', paymentAddress, 60_000);
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [failed, unindexed],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: scans(
        new Map<OwnedUtxo, CoinScan>([
          [failed, { state: 'failed', reason: 'ord answered HTTP 503' }],
          [unindexed, { state: 'failed', reason: 'ord has not indexed it' }],
        ])
      ),
    });
    expect(plan.spendable).toEqual([]);
    expect(plan.keptOut.unknown.map(u => u.coin)).toEqual([failed, unindexed]);
    expect(plan.status).toBe('ready');
  });

  it('keeps out a has-assets coin whose assets the scan cannot name, as unknown', () => {
    const unnamed = coin('7', paymentAddress, 60_000);
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [unnamed],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: scans(new Map([[unnamed, { state: 'scanned', classification: unnamedAssets }]])),
    });
    expect(plan.spendable).toEqual([]);
    expect(plan.keptOut.unknown.map(u => u.coin)).toEqual([unnamed]);
    // The SDK words it as assets that could not be named, not as a failed scan.
    expect(keptOutView(plan, defaultCoinLink)?.coins.map(c => c.heading)).toEqual([
      'Kept out of this payment: it carries assets that could not be named',
    ]);
  });

  it('words a has-assets answer without a detail as assets that could not be named', () => {
    const unnamed = coin('7', paymentAddress, 60_000);
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [unnamed],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: scans(new Map([[unnamed, { state: 'scanned', classification: 'has-assets' }]])),
    });
    expect(keptOutView(plan, defaultCoinLink)?.coins.map(c => c.heading)).toEqual([
      'Kept out of this payment: it carries assets that could not be named',
    ]);
  });

  it('is checking, and spends nothing of a coin, while that coin scans', () => {
    const scanning = coin('8', paymentAddress, 60_000);
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [scanning],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: () => ({ state: 'scanning' }),
    });
    expect(plan.status).toBe('checking');
    expect(plan.spendable).toEqual([]);
    expect(plainSendCta(plan)).toEqual({ held: true, label: 'Checking your coins…' });
  });

  it('spends nothing while the coin set loads or could not be read', () => {
    const scanOf = scans(
      new Map([[cleanPayment, { state: 'scanned', classification: cleanScan }]])
    );
    const loading = planPlainSendCoins({
      coinSet: 'loading',
      coins: [cleanPayment],
      unchecked: [],
      contentCheck: 'checked',
      scanOf,
    });
    const unknown = planPlainSendCoins({
      coinSet: 'unknown',
      coins: [cleanPayment],
      unchecked: [],
      contentCheck: 'checked',
      scanOf,
    });
    expect([loading.status, loading.spendable]).toEqual(['checking', []]);
    expect([unknown.status, unknown.spendable]).toEqual(['coins-unknown', []]);
    expect(plainSendCta(unknown).held).toBe(true);
  });

  it('splits a mix of clean, asset, unknown and scanning coins', () => {
    const asset = coin('a', paymentAddress, 1);
    const unknown = coin('b', paymentAddress, 2);
    const scanning = coin('c', paymentAddress, 3);
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [cleanPayment, asset, unknown, scanning],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: scans(
        new Map<OwnedUtxo, CoinScan>([
          [cleanPayment, { state: 'scanned', classification: cleanScan }],
          [asset, { state: 'scanned', classification: hasAssets(assetDetails.rune) }],
          [unknown, { state: 'failed', reason: 'timeout' }],
        ])
      ),
    });
    expect(plan.spendable).toEqual([cleanPayment]);
    expect(plan.keptOut.assets.map(a => a.coin)).toEqual([asset]);
    expect(plan.keptOut.unknown.map(u => u.coin)).toEqual([unknown]);
    expect(plan.keptOut.scanning).toEqual([scanning]);
    expect(plan.status).toBe('checking');
  });
});

describe('planPlainSendCoins on a network without content indexes', () => {
  it('spends every payment coin, unchecked, never labelled clean', () => {
    const other = coin('2', paymentAddress, 90_000);
    const scanOf = vi.fn((): CoinScan => ({ state: 'scanning' }));
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [cleanPayment, other],
      unchecked: [],
      contentCheck: 'not-checkable',
      scanOf,
    });
    expect(plan.status).toBe('ready');
    expect(plan.contentCheck).toBe('not-checkable');
    expect(plan.spendable).toEqual([cleanPayment, other]);
    expect(plainSendCta(plan)).toEqual({ held: false, label: null });
    expect(scanOf).not.toHaveBeenCalled();
  });

  it('keeps out every taproot coin there too', () => {
    const taproot = coin('3', taprootAddress, 70_000);
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [cleanPayment, taproot],
      unchecked: [],
      contentCheck: 'not-checkable',
      scanOf: () => ({ state: 'scanning' }),
    });
    expect(plan.spendable).toEqual([cleanPayment]);
  });
});

describe('the per-network endpoint map', () => {
  it('names endpoints for mainnet and regtest, none for testnet and signet', () => {
    const indexed = {
      ordApiUrl: 'https://ord.ordpool.space',
      cat21OrdApiUrl: 'https://ord.cat21.space',
    };
    // Mainnet scans with the palindrome check always on; regtest with the
    // build's setting, off unless the build turns it on.
    expect(contentIndexEndpoints('mainnet')).toEqual({
      ...indexed,
      contentScan: { network: 'mainnet' },
    });
    expect(contentIndexEndpoints('regtest')).toEqual({
      ...indexed,
      contentScan: { network: 'regtest', rarePalindromes: 'off' },
    });
    expect(contentIndexEndpoints('regtest', 'on')).toEqual({
      ...indexed,
      contentScan: { network: 'regtest', rarePalindromes: 'on' },
    });
    expect(contentIndexEndpoints('testnet')).toBeNull();
    expect(contentIndexEndpoints('signet')).toBeNull();
  });
});

describe('keptOutView', () => {
  const linkFor = defaultCoinLink;

  it('names every asset of a kept-out coin with the SDK lines', () => {
    const dirty = coin('2', paymentAddress, 90_000);
    const view = keptOutView(
      {
        status: 'ready',
        contentCheck: 'checked',
        spendable: [],
        keptOut: {
          assets: [{ coin: dirty, assets: assetDetails.inscription }],
          unknown: [],
          scanning: [],
        },
        unchecked: [],
      },
      linkFor
    );
    expect(view?.coins).toEqual([
      {
        heading: 'Kept out of this payment: it carries assets',
        assetLines: coinAssetLines(assetDetails.inscription, { linkFor }),
      },
    ]);
  });

  it('gives each partly scanned kept-out coin its own heading and lines', () => {
    const partial = { ...assetDetails.inscription, incomplete: true };
    const partialRune = { ...assetDetails.rune, incomplete: true };
    const view = keptOutView(
      {
        status: 'ready',
        contentCheck: 'checked',
        spendable: [],
        keptOut: {
          assets: [
            { coin: coin('2', paymentAddress, 90_000), assets: partial },
            { coin: coin('3', paymentAddress, 80_000), assets: partialRune },
          ],
          unknown: [],
          scanning: [],
        },
        unchecked: [],
      },
      linkFor
    );
    const heading = 'Kept out of this payment: its contents could not be fully checked';
    const incomplete = 'Other content on this coin could not be checked';
    expect(
      view?.coins.map(c => ({ heading: c.heading, lines: c.assetLines.map(line => line.text) }))
    ).toEqual([
      {
        heading,
        lines: [...coinAssetLines(partial, { linkFor }).map(line => line.text), incomplete],
      },
      {
        heading,
        lines: [...coinAssetLines(partialRune, { linkFor }).map(line => line.text), incomplete],
      },
    ]);
  });

  it('keeps a partial scan that found nothing as unknown content, never as an empty asset line', () => {
    const coins = planPlainSendCoins({
      coinSet: 'known',
      coins: [coin('2', paymentAddress, 90_000)],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: () => ({
        state: 'scanned',
        classification: hasAssets({
          ...assetDetails.inscription,
          inscriptionIds: [],
          incomplete: true,
        }),
      }),
    });
    expect(coins.keptOut.assets).toEqual([]);
    expect(coins.keptOut.unknown).toHaveLength(1);
  });

  it('says nothing when nothing is kept out on a checked network', () => {
    expect(
      keptOutView(
        {
          status: 'ready',
          contentCheck: 'checked',
          spendable: [cleanPayment],
          keptOut: { assets: [], unknown: [], scanning: [] },
          unchecked: [],
        },
        linkFor
      )
    ).toBeNull();
  });

  it('always speaks on a network without indexes', () => {
    expect(
      keptOutView(
        {
          status: 'ready',
          contentCheck: 'not-checkable',
          spendable: [cleanPayment],
          keptOut: { assets: [], unknown: [], scanning: [] },
          unchecked: [],
        },
        linkFor
      )
    ).toEqual({ coins: [], unknownCount: 0, notCheckable: true });
  });
});

describe('signedInputContent', () => {
  it('names the assets of a scanned input', () => {
    expect(
      signedInputContent('checked', {
        state: 'scanned',
        classification: hasAssets(assetDetails.cat),
      })
    ).toEqual({ state: 'assets', assets: assetDetails.cat });
    expect(signedInputContent('checked', { state: 'scanned', classification: cleanScan })).toEqual({
      state: 'plain',
    });
  });

  it('says the content is unknown for a failed scan', () => {
    expect(signedInputContent('checked', { state: 'failed', reason: 'HTTP 503' })).toEqual({
      state: 'unknown',
      reason: 'HTTP 503',
    });
  });

  it('says the input cannot be checked on a network without indexes', () => {
    expect(signedInputContent('not-checkable', { state: 'scanning' })).toEqual({
      state: 'not-checkable',
    });
  });
});

describe('coinOutpoint', () => {
  it('is txid:vout', () => {
    expect(coinOutpoint({ txid: 'ab', vout: 3 })).toBe('ab:3');
  });
});

describe('planPlainSendCoins: coins the cat probe could not check', () => {
  const held = coin('7', paymentAddress, 1_234_567);
  const cause = 'cat21-ord answered HTTP 503';

  it('an unchecked payment coin is kept out as unknown, with the probe cause, never spendable', () => {
    const checks: ContentCheck[] = ['checked', 'not-checkable'];
    for (const contentCheck of checks) {
      const plan = planPlainSendCoins({
        coinSet: 'known',
        coins: [cleanPayment],
        unchecked: [{ utxo: held, cause }],
        contentCheck,
        scanOf: scans(new Map([[cleanPayment, { state: 'scanned', classification: cleanScan }]])),
      });
      expect(plan.spendable).toEqual([cleanPayment]);
      expect(plan.keptOut.unknown).toEqual([
        { coin: held, reason: cause, pick: { bucket: 'failed' } },
      ]);
      expect(plan.unchecked).toEqual([{ coin: held, cause }]);
      expect(plan.status).toBe('ready');
    }
  });

  it('the kept-out line names it before the CTA, with Retry', () => {
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [],
      unchecked: [{ utxo: held, cause }],
      contentCheck: 'checked',
      scanOf: scans(new Map()),
    });
    const view = keptOutView(plan, defaultCoinLink);
    expect(view?.unknownCount).toBe(1);
    expect(view?.coins).toHaveLength(1);
    expect(view?.coins[0]?.heading).toMatch(/could not be/u);
  });

  it('an unchecked taproot coin is not named: the plain send never reads that address', () => {
    const plan = planPlainSendCoins({
      coinSet: 'known',
      coins: [],
      unchecked: [{ utxo: coin('8', taprootAddress, 9_000), cause }],
      contentCheck: 'checked',
      scanOf: scans(new Map()),
    });
    expect(plan.keptOut.unknown).toEqual([]);
    expect(plan.unchecked).toEqual([]);
  });
});

describe('keptOutText', () => {
  const asset = coin('3', paymentAddress, 1_000);
  const base = {
    ...planPlainSendCoins({
      coinSet: 'known',
      coins: [],
      unchecked: [],
      contentCheck: 'checked',
      scanOf: scans(new Map()),
    }),
    held: null,
  };
  const failed = { bucket: 'failed' as const };
  const lines: Parameters<typeof keptOutText>[0][] = [
    base,
    { ...base, held: 'sent' },
    { ...base, contentCheck: 'not-checkable' },
    ...[assetDetails.inscription, assetDetails.rune].map(assets => ({
      ...base,
      keptOut: { ...base.keptOut, assets: [{ coin: asset, assets }] },
    })),
    {
      ...base,
      keptOut: { ...base.keptOut, unknown: [{ coin: asset, reason: 'a', pick: failed }] },
    },
    { ...base, unchecked: [{ coin: asset, cause: 'a' }] },
    { ...base, unchecked: [{ coin: asset, cause: 'b' }] },
  ];

  it('is another one for every other line, and the same for the same', () => {
    expect(new Set(lines.map(keptOutText)).size).toBe(lines.length);
    expect(keptOutText({ ...base })).toBe(keptOutText(base));
  });

  it('is the same for other coins that can be spent, which the line does not name', () => {
    expect(keptOutText({ ...base, spendable: [asset] })).toBe(keptOutText(base));
  });
});
