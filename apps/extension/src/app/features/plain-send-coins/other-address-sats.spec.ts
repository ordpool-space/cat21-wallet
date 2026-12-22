import type { UtxoClassification } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';

import { logger } from '@shared/logger';

import { btcMinimumSpendValidator } from '@app/common/validation/forms/amount-validators';

import { readOtherAddressFunds, sendableSats } from './other-address-sats';
import { coinOutpoint } from './plain-send-coins.model';
import type { CoinScan } from './plain-send-coins.types';

const PAYMENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const ELSEWHERE = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';

function coin(txidByte: string, value: number, address = ELSEWHERE): OwnedUtxo {
  return { txid: txidByte.repeat(32), vout: 0, value, address, path: '', keyOrigin: '' };
}

const BIG = coin('a1', 40_000);
const OTHER = coin('a2', 60_000);
const CLEAN: CoinScan = { state: 'scanned', classification: 'clean' };
const INSCRIBED: UtxoClassification = {
  verdict: 'has-assets',
  assets: {
    inscriptionIds: [`${'ab'.repeat(32)}i0`],
    runeNames: [],
    catIds: [],
    cats: [],
    catSat: null,
    rareSat: null,
    runeBalances: null,
    rareSats: [],
    incomplete: false,
  },
};

function sats(
  coins: OwnedUtxo[],
  { feeRate = 1, scans }: { feeRate?: number; scans?: Record<string, CoinScan> } = {}
) {
  return sendableSats({
    coins,
    paymentAddress: PAYMENT,
    contentCheck: 'checked',
    scanOf: c => scans?.[coinOutpoint(c)] ?? CLEAN,
    feeRate,
  });
}

describe('the sats at other addresses that the send form would send', () => {
  it('counts every clean coin, before the fee', () => {
    expect(sats([BIG, OTHER])).toBe(100_000);
    expect(sats([])).toBe(0);
  });

  it.each<[string, CoinScan]>([
    ['assets', { state: 'scanned', classification: INSCRIBED }],
    ['a failed scan', { state: 'failed', reason: 'HTTP 503' }],
  ])('does not count a coin with %s', (_label, scan) => {
    const scans = { [coinOutpoint(BIG)]: scan };
    expect(sats([BIG, OTHER], { scans })).toBe(60_000);
    expect(sats([BIG], { scans })).toBe(0);
  });

  it('is not known while a coin is being scanned', () => {
    expect(
      sats([BIG, OTHER], { scans: { [coinOutpoint(BIG)]: { state: 'scanning' } } })
    ).toBeNull();
  });

  it('counts unchecked coins on a network without indexes, as the send form does', () => {
    expect(
      sendableSats({
        coins: [BIG],
        paymentAddress: PAYMENT,
        contentCheck: 'not-checkable',
        scanOf: () => ({ state: 'scanning' }),
        feeRate: 1,
      })
    ).toBe(40_000);
  });

  it('counts no coin that costs more than it brings, and is 0 when none is left', () => {
    const small = coin('a3', 1_000);
    expect(sats([BIG, small], { feeRate: 5 })).toBe(41_000);
    expect(sats([BIG, small], { feeRate: 50 })).toBe(40_000);
    expect(sats([small], { feeRate: 50 })).toBe(0);
  });

  it("is 0 below the send form's minimum", async () => {
    const minimum = btcMinimumSpendValidator();
    expect([await minimum.isValid(0.00000545), await minimum.isValid(0.00000546)]).toEqual([
      false,
      true,
    ]);
    // One input and one output at 1 sat/vB cost 110 sats.
    expect(sats([coin('a3', 655)])).toBe(0);
    expect(sats([coin('a3', 656)])).toBe(656);
  });
});

describe('the facts for a refusal', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  function read(over: Partial<Parameters<typeof readOtherAddressFunds>[0]> = {}) {
    return readOtherAddressFunds({
      coins: [BIG, OTHER],
      paymentAddress: PAYMENT,
      contentCheck: 'checked',
      classify: () => Promise.resolve('clean'),
      feeRates: () => Promise.resolve({ standard: { rate: 1 } }),
      ...over,
    });
  }

  it('reads nothing without such coins', async () => {
    const classify = vi.fn(() => Promise.resolve('clean' as const));
    const feeRates = vi.fn(() => Promise.resolve({ standard: { rate: 1 } }));
    expect(await read({ coins: [], classify, feeRates })).toBeNull();
    expect(classify).not.toHaveBeenCalled();
    expect(feeRates).not.toHaveBeenCalled();
  });

  it('scans each coin once and names the sats', async () => {
    const classify = vi.fn(() => Promise.resolve('clean' as const));
    expect(await read({ classify })).toMatchObject({ sats: 100_000, paymentAddress: PAYMENT });
    expect(classify.mock.calls).toEqual([[coinOutpoint(BIG)], [coinOutpoint(OTHER)]]);
  });

  it('scans at most 4 coins at once and every coin', async () => {
    const coins = Array.from({ length: 10 }, (_, i) => coin(`b${i}`, 10_000));
    let running = 0;
    let most = 0;
    const classify = vi.fn(async (): Promise<'clean'> => {
      running += 1;
      most = Math.max(most, running);
      await new Promise(resolve => setTimeout(resolve, 1));
      running -= 1;
      return 'clean';
    });
    expect(await read({ coins, classify })).toMatchObject({ sats: 100_000 });
    expect(classify).toHaveBeenCalledTimes(10);
    expect(most).toBe(4);
  });

  it('starts no scan once the 10 seconds are over', async () => {
    vi.useFakeTimers();
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const coins = Array.from({ length: 10 }, (_, i) => coin(`b${i}`, 10_000));
    const classify = vi.fn(
      () => new Promise<'clean'>(resolve => setTimeout(() => resolve('clean'), 6_000))
    );
    const answer = read({ coins, classify });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await answer).toBeNull();
    // 4 at the start, 4 after 6 s; the last 2 would have started after 12 s.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(classify).toHaveBeenCalledTimes(8);
  });

  it('scans nothing on a network without indexes', async () => {
    const classify = vi.fn(() => Promise.reject(new Error('no index')));
    expect(await read({ contentCheck: 'not-checkable', classify })).toMatchObject({
      sats: 100_000,
    });
    expect(classify).not.toHaveBeenCalled();
  });

  it('says nothing when the fee rate cannot be read', async () => {
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    expect(await read({ feeRates: () => Promise.reject(new Error('HTTP 503')) })).toBeNull();
    expect(logged).toHaveBeenCalled();
  });

  it('holds a refusal for 10 seconds at most', async () => {
    vi.useFakeTimers();
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    let answer: unknown = 'none yet';
    const waiting = read({ classify: () => new Promise(() => undefined) }).then(a => {
      answer = a;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(answer).toBe('none yet');
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(answer).toBeNull();
  });
});
