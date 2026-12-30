// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BtcAssetItemBalanceLoader } from './btc-balance-loader';

/* HACK -- Cat21: the Bitcoin row on Home when the balance could not be read.
   The balance hook and the shared "Try again" are mocked as the loader's
   collaborators, in the shapes they return. */

const retry = vi.hoisted(() => ({ current: () => undefined }));

vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useBtcAccountBalance: () => ({
    state: 'error',
    errorMessage:
      'Bitcoin API (https://api.ordpool.space/api/address/bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh/utxo): HTTP 503',
  }),
}));
vi.mock('@app/query/common/account-balance/use-retry-home-balances', () => ({
  useRetryHomeBalances: () => ({ isRetrying: false, retry: () => retry.current() }),
}));

afterEach(cleanup);

describe('BtcAssetItemBalanceLoader', () => {
  it('a failed read: the Bitcoin row reads "Balance unknown" with the reason and Try again', () => {
    const onRetry = vi.fn();
    retry.current = onRetry;
    const children = vi.fn(() => null);
    render(
      <BtcAssetItemBalanceLoader accountId={{ fingerprint: 'f', accountIndex: 0 }}>
        {children}
      </BtcAssetItemBalanceLoader>
    );
    expect(screen.getByTestId('btc-row-balance-unknown').textContent).toBe('Balance unknown');
    expect(screen.getByTestId('btc-row-balance-reason').textContent).toBe(
      'Reason: Bitcoin API (https://api.ordpool.space): HTTP 503'
    );
    expect(document.body.textContent).not.toContain('Unable to load');
    expect(children).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('btc-row-balance-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
