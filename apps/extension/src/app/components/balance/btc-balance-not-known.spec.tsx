// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readAgainInterval } from '@app/common/hooks/use-read-again-while-held';

import { BtcBalanceNotKnown } from './btc-balance-not-known';

/* HACK -- Cat21: what a spending screen shows in place of its form while the
   balance is not known. */

const readFailedBtcReads = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('@app/query/common/account-balance/retry-failed-btc-reads', () => ({ readFailedBtcReads }));

afterEach(cleanup);

describe('BtcBalanceNotKnown', () => {
  it('says the balance is unknown and reads it again on "Try again"', () => {
    const retry = vi.fn();
    render(
      <BtcBalanceNotKnown
        subject="balance"
        balance={{ state: 'unknown', errorMessage: 'utxos: HTTP 503', isRetrying: false, retry }}
      />
    );
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown).textContent).toContain(
      'Balance unknown'
    );
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceRetry));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('reads again by itself what failed, and nothing while it loads', () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <BtcBalanceNotKnown subject="coins" balance={{ state: 'loading' }} />
    );
    vi.advanceTimersByTime(3 * readAgainInterval);
    expect(readFailedBtcReads).not.toHaveBeenCalled();
    rerender(
      <BtcBalanceNotKnown
        subject="coins"
        balance={{ state: 'unknown', errorMessage: '', isRetrying: false, retry: vi.fn() }}
      />
    );
    vi.advanceTimersByTime(readAgainInterval);
    expect(readFailedBtcReads).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('names the reason the read failed by host and status, without the account in the URL', () => {
    // The message of a failed coin read, as the e2e lane printed it.
    const message =
      'Leather API (https://staging.api.leather.io/v1/utxos/wpkh(xpub6BuKrNqTrGfsy8VAAdUW2KCxbHywuSKjg7hZuAXERXDv7GfuxUgUWdVRKNsgujcwdjEHCjaXWouPKi1m5gMgdWX8JpRcyMkrSxPe4Da3Lx8)?network=mainnet): 503 Service Unavailable';
    render(
      <BtcBalanceNotKnown
        subject="balance"
        balance={{ state: 'unknown', errorMessage: message, isRetrying: false, retry: vi.fn() }}
      />
    );
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknownReason).textContent).toBe(
      'Reason: Leather API (https://staging.api.leather.io): 503 Service Unavailable'
    );
  });

  it('keeps only the host of an address URL in the reason', () => {
    render(
      <BtcBalanceNotKnown
        subject="balance"
        balance={{
          state: 'unknown',
          errorMessage:
            'request to http://localhost:3010/api/proxy/address/bcrt1qxyz/utxo failed: HTTP 500',
          isRetrying: false,
          retry: vi.fn(),
        }}
      />
    );
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknownReason).textContent).toBe(
      'Reason: request to http://localhost:3010 failed: HTTP 500'
    );
  });

  it('shows "Try again" busy while a new read runs', () => {
    render(
      <BtcBalanceNotKnown
        subject="balance"
        balance={{
          state: 'unknown',
          errorMessage: 'utxos: HTTP 503',
          isRetrying: true,
          retry: vi.fn(),
        }}
      />
    );
    const button = screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceRetry);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.hasAttribute('disabled')).toBe(true);
  });

  it('shows a spinner and no notice while the balance loads', () => {
    render(<BtcBalanceNotKnown balance={{ state: 'loading' }} subject="balance" />);
    // The spinner's own label, read by screen readers.
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceLoading).textContent).toBe(
      'Loading...'
    );
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeNull();
  });

  it('offers "Reject" only when the screen has a request to reject', () => {
    const onReject = vi.fn();
    const balance = {
      state: 'unknown' as const,
      errorMessage: '',
      isRetrying: false,
      retry: vi.fn(),
    };
    const { rerender } = render(<BtcBalanceNotKnown balance={balance} subject="balance" />);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceReject)).toBeNull();
    rerender(<BtcBalanceNotKnown balance={balance} subject="balance" onReject={onReject} />);
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceReject));
    expect(onReject).toHaveBeenCalledTimes(1);
  });

  it('names the coins, not the balance, when the coins could not be read', () => {
    render(
      <BtcBalanceNotKnown
        subject="coins"
        balance={{ state: 'unknown', errorMessage: '', isRetrying: false, retry: vi.fn() }}
      />
    );
    const notice = screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown).textContent;
    expect(notice).toContain('Coins unknown');
    expect(notice).toContain('could not read this account’s coins');
  });
});
