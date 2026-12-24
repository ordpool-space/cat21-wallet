// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useFastestFeeRate } from './use-fastest-fee-rate';

const mocks = vi.hoisted(() => ({ useCurrentFeeRates: vi.fn() }));
vi.mock('@app/query/bitcoin/fees/current-fee-rates', () => mocks);

const loading = { rates: undefined, isLoading: true };
const failed = { rates: undefined, isLoading: false };
function answered(rate: number) {
  return {
    rates: { high: { rate }, standard: { rate: 2 }, low: { rate: 1 } },
    isLoading: false,
  };
}
function open(enabled = true) {
  return renderHook(props => useFastestFeeRate(props), { initialProps: { enabled } });
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('is the highest of the present rates', () => {
  mocks.useCurrentFeeRates.mockReturnValue(answered(7.5));
  expect(open().result.current).toEqual({ rate: 7.5, isReading: false });
});

it('asks for none when it is not needed', () => {
  mocks.useCurrentFeeRates.mockReturnValue(failed);
  expect(open(false).result.current).toEqual({ rate: null, isReading: false });
  expect(mocks.useCurrentFeeRates).toHaveBeenLastCalledWith({ enabled: false });
});

it.each([
  ['the read failed', failed],
  ['the answer names no rate', answered(0)],
])('is not known when %s', (_, read) => {
  mocks.useCurrentFeeRates.mockReturnValue(read);
  expect(open().result.current).toEqual({ rate: null, isReading: false });
});

it('is waited for ten seconds, and taken when it comes later', () => {
  mocks.useCurrentFeeRates.mockReturnValue(loading);
  const { result, rerender } = open();
  act(() => void vi.advanceTimersByTime(9_999));
  expect(result.current).toEqual({ rate: null, isReading: true });
  act(() => void vi.advanceTimersByTime(1));
  expect(result.current).toEqual({ rate: null, isReading: false });
  mocks.useCurrentFeeRates.mockReturnValue(answered(3));
  rerender({ enabled: true });
  expect(result.current).toEqual({ rate: 3, isReading: false });
});
