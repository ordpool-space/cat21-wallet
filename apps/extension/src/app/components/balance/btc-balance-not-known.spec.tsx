// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BtcBalanceNotKnown } from './btc-balance-not-known';

/* HACK -- Cat21: what a spending screen shows in place of its form while the
   balance is not known. */

afterEach(cleanup);

describe('BtcBalanceNotKnown', () => {
  it('says the balance is unknown and reads it again on "Try again"', () => {
    const retry = vi.fn();
    render(
      <BtcBalanceNotKnown
        balance={{ state: 'unknown', errorMessage: 'utxos: HTTP 503', isRetrying: false, retry }}
      />
    );
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown).textContent).toContain(
      'Balance unknown'
    );
    fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceRetry));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('names the reason the read failed by host and status, without the account in the URL', () => {
    // The message of a failed coin read, as the e2e lane printed it.
    const message =
      'Leather API (https://staging.api.leather.io/v1/utxos/wpkh(xpub6BuKrNqTrGfsy8VAAdUW2KCxbHywuSKjg7hZuAXERXDv7GfuxUgUWdVRKNsgujcwdjEHCjaXWouPKi1m5gMgdWX8JpRcyMkrSxPe4Da3Lx8)?network=mainnet): 503 Service Unavailable';
    render(
      <BtcBalanceNotKnown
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
    render(<BtcBalanceNotKnown balance={{ state: 'loading' }} />);
    // The spinner's own label, read by screen readers.
    expect(screen.getByTestId(SendCryptoAssetSelectors.BtcBalanceLoading).textContent).toBe(
      'Loading...'
    );
    expect(screen.queryByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown)).toBeNull();
  });
});
