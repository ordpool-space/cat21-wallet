// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter } from 'react-router';

import { act, cleanup, render, screen } from '@testing-library/react';
import {
  WalletSettings,
  amountsOnPage,
  letTooltipsOpen,
  settingsWith,
} from '@tests/unit/hidden-amounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { btcAsset } from '@leather.io/constants';
import { createActivityView } from '@leather.io/features';
import { type Activity, defaultNetworksKeyedById } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { settingsSlice } from '@app/store/settings/settings.slice';

import { BitcoinTokenDetails } from './bitcoin-token-details';

/* The page of bitcoin with its real layout and the real setting. The reads are given in the
   shape their hooks return. */

const reads = vi.hoisted(() => ({ unchecked: new Array<{ cause: string }>() }));

vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => {
  function balance(sats: number, cents: number, unchecked = new Array<{ cause: string }>()) {
    const dollars = createMoney(cents, 'USD');
    return {
      state: 'success',
      value: {
        btc: createBtcBalance(createMoney(sats, 'BTC')),
        quote: { totalBalance: dollars, availableBalance: dollars },
        unchecked,
      },
    };
  }
  return {
    useNativeSegwitBtcAccountBalance: () => balance(5_100_000, 255_100, reads.unchecked),
    useTaprootBtcAccountBalance: () => balance(2_300_000, 115_300),
  };
});
vi.mock('@app/query/common/market-data/market-data.query', () => ({
  useMarketData: () => ({ state: 'success', value: { price: createMoney(5_000_000, 'USD') } }),
}));
vi.mock('@app/query/market-history/market-history.query', () => ({
  usePriceChangePercentage: () => ({ state: 'success', value: 2 }),
}));
vi.mock('@app/query/assets/fungible-asset-info.query', () => ({
  useAssetDescription: () => ({ state: 'success', value: { description: 'About bitcoin' } }),
}));
vi.mock('@app/query/activity/activity.query', () => ({
  useActivityByAsset: () => ({
    data: [createActivityView(received, defaultNetworksKeyedById.mainnet)],
  }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({}) }));
vi.mock('./components/token-details-actions', () => ({ TokenDetailsActionsRow: () => null }));
vi.mock('./components/token-details-header', () => ({ TokenDetailsHeader: () => null }));
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry: vi.fn() }),
}));

const account = { id: { fingerprint: 'f', accountIndex: 0 } };
const received: Activity = {
  type: 'receiveAsset',
  level: 'account',
  timestamp: 1_800_000_000,
  account: account.id,
  status: 'success',
  asset: btcAsset,
  txid: 'a'.repeat(64),
  senders: ['bc1qsender'],
  amount: createMoney(970_000, 'BTC').amount,
  value: { crypto: createMoney(970_000, 'BTC'), quote: createMoney(48_570, 'USD') },
};

/** In bitcoin and in dollars: both types of address together, each of them, and the payment. */
const shown = ['0.074', '3704', '0.051', '2551', '0.023', '1153', '970000', '485.7'];
const otherUnit = ['7400000', '5100000', '2300000', '0.0097'];

function openPage({ isHidden }: { isHidden: boolean }) {
  const store = settingsWith({ isHidden });
  render(
    <WalletSettings store={store}>
      <MemoryRouter>
        <BitcoinTokenDetails accountId={account.id} account={account} />
      </MemoryRouter>
    </WalletSettings>
  );
  return {
    toggle() {
      act(() => void store.dispatch(settingsSlice.actions.togglePrivateMode()));
    },
  };
}

beforeEach(letTooltipsOpen);
afterEach(() => {
  cleanup();
  reads.unchecked = [];
  vi.unstubAllGlobals();
});

describe('the page of bitcoin with hidden amounts', () => {
  it('names the balance and its value in dollars nowhere', () => {
    openPage({ isHidden: true });
    expect(amountsOnPage([...shown, ...otherUnit])).toEqual([]);
    expect(screen.getByTestId('token-overview-amount').textContent).toBe('***');
    expect(screen.getByTestId('token-overview-fiat-amount').textContent).toBe('***');
  });

  it.each(['Native Segwit', 'Taproot'])('has no amount in the row "%s"', title => {
    openPage({ isHidden: true });
    const row = screen.getByText(title).closest('button');
    expect(row?.lastElementChild?.textContent).toBe('******');
  });

  it('keeps the price of bitcoin and its change', () => {
    openPage({ isHidden: true });
    expect(screen.getByTestId('token-details-price').textContent).toContain('$50,000.00');
    expect(screen.getByTestId('token-details-price-change').textContent).toContain('2');
  });

  it('keeps "Unknown", with why, for coins that could not be checked', () => {
    reads.unchecked = [{ cause: 'cat21-ord answered HTTP 503' }];
    openPage({ isHidden: true });
    expect(screen.getByTestId('btc-details-unchecked-Native Segwit').textContent).toBe('Unknown');
    expect(screen.getByTestId('btc-details-unchecked-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(amountsOnPage([...shown, ...otherUnit])).toEqual([]);
  });

  it('has the amounts again once they are shown, and none once they are hidden again', () => {
    const { toggle } = openPage({ isHidden: true });
    toggle();
    expect(amountsOnPage([...shown, ...otherUnit])).toEqual(shown);
    toggle();
    expect(amountsOnPage([...shown, ...otherUnit])).toEqual([]);
  });
});
