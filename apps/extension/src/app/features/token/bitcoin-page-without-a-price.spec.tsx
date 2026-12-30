// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { btcAsset } from '@leather.io/constants';
import { createActivityView } from '@leather.io/features';
import { type Activity, type Money, defaultNetworksKeyedById } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { BitcoinTokenDetails } from './bitcoin-token-details';

/* The page of bitcoin with its real layout. The reads are given in the shape their hooks
   return. */

interface Reads {
  dollarsPerBtc: number | null;
  isPriceLoading: boolean;
  coins: 'read' | 'failed';
}
const reads = vi.hoisted(
  (): Reads => ({ dollarsPerBtc: 50_000, isPriceLoading: false, coins: 'read' })
);

vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => {
  function balance(sats: number) {
    if (reads.coins === 'failed') return { state: 'error', errorMessage: 'utxos: HTTP 503' };
    const cents = dollars(sats);
    return {
      state: 'success',
      value: {
        btc: createBtcBalance(createMoney(sats, 'BTC')),
        quote: cents && { totalBalance: cents, availableBalance: cents },
        unchecked: [],
      },
    };
  }
  return {
    useNativeSegwitBtcAccountBalance: () => balance(100_000),
    useTaprootBtcAccountBalance: () => balance(20_000),
  };
});
vi.mock('@app/query/common/market-data/market-data.query', () => ({
  useMarketData: () => {
    if (reads.isPriceLoading) return { state: 'loading' };
    const price = dollars(100_000_000);
    return price ? { state: 'success', value: { price } } : { state: 'error', errorMessage: '' };
  },
}));
vi.mock('@app/query/market-history/market-history.query', () => ({
  usePriceChangePercentage: () =>
    reads.dollarsPerBtc ? { state: 'success', value: 2 } : { state: 'error', errorMessage: '' },
}));
vi.mock('@app/query/assets/fungible-asset-info.query', () => ({
  useAssetDescription: () => ({ state: 'success', value: { description: 'About bitcoin' } }),
}));
vi.mock('@app/query/activity/activity.query', () => ({
  useActivityByAsset: () => {
    const history: Activity[] = [
      { ...payment('a'), type: 'receiveAsset', senders: ['bc1qsender'] },
      { ...payment('b'), type: 'sendAsset', receivers: ['bc1qpaid'] },
    ];
    return {
      data: history.map(item => createActivityView(item, defaultNetworksKeyedById.mainnet)),
    };
  },
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({}) }));
vi.mock('./components/token-details-actions', () => ({ TokenDetailsActionsRow: () => null }));
vi.mock('./components/token-details-header', () => ({ TokenDetailsHeader: () => null }));
vi.mock('@app/store/settings/settings.selectors', () => ({ useIsPrivateMode: () => false }));
vi.mock('@app/store/settings/settings.actions', () => ({ useTogglePrivateMode: () => vi.fn() }));
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry: vi.fn() }),
}));

const account = { id: { fingerprint: 'f', accountIndex: 0 } };

function dollars(sats: number): Money | null {
  if (!reads.dollarsPerBtc) return null;
  return createMoney((sats * reads.dollarsPerBtc) / 1_000_000, 'USD');
}

function payment(id: string) {
  const quote = dollars(40_000);
  const crypto = createMoney(40_000, 'BTC');
  return {
    level: 'account',
    timestamp: 1_800_000_000,
    account: account.id,
    status: 'success',
    asset: btcAsset,
    txid: id.repeat(64),
    amount: crypto.amount,
    value: quote ? { crypto, quote } : { crypto },
  } satisfies Partial<Activity>;
}

function openPage() {
  const { container } = render(
    <RadixTooltip.Provider>
      <MemoryRouter>
        <BitcoinTokenDetails accountId={account.id} account={account} />
      </MemoryRouter>
    </RadixTooltip.Provider>
  );
  return container;
}

/** The right side of the row `title` in the balances. */
function balanceOf(title: string) {
  return screen.getByText(title).closest('button')?.lastElementChild?.textContent;
}

/** The right side of the row `title` in the history. */
function paymentOf(title: string) {
  const row = screen.getByText(title).closest('button');
  return row?.firstElementChild?.lastElementChild?.textContent;
}

beforeEach(() => {
  reads.dollarsPerBtc = 50_000;
  reads.isPriceLoading = false;
  reads.coins = 'read';
});
afterEach(cleanup);

describe('the page of bitcoin', () => {
  it('has the balance, the price and the history in dollars with a price', () => {
    openPage();
    expect(screen.getByTestId('token-overview-amount').textContent).toBe('120\u00a0000\u00a0sats');
    expect(screen.getByTestId('token-overview-fiat-amount').textContent).toBe('$60.00');
    expect(screen.getByTestId('token-details-price').textContent).toContain('$50,000.00');
    expect(screen.getByTestId('token-details-price-change').textContent).toContain('2');
  });

  it.each([
    ['without one', false],
    ['while its first read has not ended', true],
  ])(
    'has the balance in bitcoin, and nothing about dollars or a price, %s',
    (_, isPriceLoading) => {
      reads.dollarsPerBtc = null;
      reads.isPriceLoading = isPriceLoading;
      const page = openPage();
      expect(screen.getByTestId('token-overview-amount').textContent).toBe(
        '120\u00a0000\u00a0sats'
      );
      expect(balanceOf('Native Segwit')).toBe('100\u00a0000\u00a0sats');
      expect(balanceOf('Taproot')).toBe('20\u00a0000\u00a0sats');
      expect(screen.getByTestId('token-details-name')).toBeDefined();
      expect(page.textContent).not.toContain('$');
      expect(page.textContent).not.toMatch(/price|unknown/iu);
      expect(screen.queryByTestId('token-overview-fiat-amount')).toBeNull();
    }
  );

  it('is not shown when the coins cannot be read, with a price and without', () => {
    reads.coins = 'failed';
    openPage();
    expect(screen.getByTestId('token-details-error')).toBeDefined();
    cleanup();
    reads.dollarsPerBtc = null;
    openPage();
    expect(screen.getByTestId('token-details-error')).toBeDefined();
  });
});

describe('the history on the page of bitcoin', () => {
  it('has the amount in bitcoin first, and its value in dollars below, with a price', () => {
    openPage();
    expect(paymentOf('Received')).toBe('+ 40\u00a0000\u00a0sats$20.00');
    expect(paymentOf('Sent')).toBe('− 40\u00a0000\u00a0sats$20.00');
  });

  it('has the amount in bitcoin alone, with its sign and its unit, without a price', () => {
    reads.dollarsPerBtc = null;
    openPage();
    expect(paymentOf('Received')).toBe('+ 40\u00a0000\u00a0sats');
    expect(paymentOf('Sent')).toBe('− 40\u00a0000\u00a0sats');
  });
});
