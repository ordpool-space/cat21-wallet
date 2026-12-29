// @vitest-environment jsdom
/**
 * @test-kind component
 * Real:   the text of an amount in the window that signs a PSBT, up to the formatter of the SDK
 * Faked:  the network of the window, the price of bitcoin
 * Proves: sats with their value in dollars, and sats alone where they have none
 */
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { satsOf, useAmountText, useValueText } from './use-amount-text';

const given = vi.hoisted(() => ({ mode: 'mainnet', dollars: null as number | null }));
vi.mock('./use-signing-network', () => ({ useSigningNetwork: () => ({ mode: given.mode }) }));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () =>
    given.dollars === null ? null : { price: createMoney(given.dollars * 100, 'USD') },
}));

function textOf(sats: bigint, mode: string, dollars: number | null) {
  Object.assign(given, { mode, dollars });
  return renderHook(() => useAmountText()).result.current(sats);
}
const alone = '5\u00a0000\u00a0sats';

describe('useAmountText', () => {
  it.each([
    ['mainnet', `${alone} ($2.96)`],
    ['regtest', `${alone} ($2.96)`],
    ['testnet', alone],
    ['signet', alone],
  ])('names the value in dollars where the coins have one: %s', (mode, text) => {
    expect(textOf(5_000n, mode, 59_273)).toBe(text);
  });

  it.each([null, 0])('names no value with a price of %s', dollars => {
    expect(textOf(5_000n, 'mainnet', dollars)).toBe(alone);
  });

  it('keeps the exact amount above 2^53', () => {
    const sats = 2n ** 53n + 1n;
    expect(satsOf(createMoney(sats, 'BTC'))).toBe(sats);
    expect(textOf(sats, 'mainnet', null)).toBe(
      '9 007 199 254 740 993 sats'.replaceAll(' ', '\u00a0')
    );
  });
});

describe('useValueText', () => {
  function valueOf(sats: bigint, mode: string, dollars: number | null) {
    Object.assign(given, { mode, dollars });
    return renderHook(() => useValueText()).result.current(sats);
  }

  it.each([
    [5_000n, '$2.96'],
    [8_400_000n, '$4,978.93'],
    [0n, '$0.00'],
  ])('gives the value in dollars alone, for a line of its own: %s', (sats, text) => {
    expect(valueOf(sats, 'mainnet', 59_273)).toBe(text);
    expect(valueOf(sats, 'regtest', 59_273)).toBe(text);
  });

  it.each([
    ['testnet', 59_273],
    ['signet', 59_273],
    ['mainnet', null],
    ['mainnet', 0],
  ])('gives nothing on %s with a price of %s', (mode, dollars) => {
    expect(valueOf(5_000n, mode, dollars)).toBe('');
  });
});
