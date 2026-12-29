// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import {
  WalletSettings,
  amountsOnPage,
  letTooltipsOpen,
  settingsWith,
} from '@tests/unit/hidden-amounts';
import { openWindow } from '@tests/unit/scrolled-window';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { RpcSendTransfer } from './rpc-send-transfer';

/* The send request of a site with its real account card and the real setting. The coins, the
   request and what "Approve" does are given in the shape their hooks return. */

const shown = vi.hoisted(() => ({
  isNotCovered: false,
  unchecked: new Array<{ cause: string }>(),
}));

vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => ({
    status: 'ready',
    contentCheck: 'checked',
    spendable: [],
    keptOut: { assets: [], unknown: [], scanning: [] },
    held: null,
    unchecked: shown.unchecked,
  }),
}));
vi.mock('@app/features/plain-send-coins/plain-send-coins-notice', () => ({
  PlainSendCoinsNotice: () => null,
}));
vi.mock('@app/features/fee-editor/fee-editor.context', () => ({
  useFeeEditorContext: () => ({
    availableBalance: createMoney(5_100_000, 'BTC'),
    isLoadingFees: false,
    marketData: null,
    onUserActivatesFeeEditor: vi.fn(),
    selectedFee: undefined,
  }),
}));
vi.mock('@app/features/fee-editor/fee-editor', () => ({ FeeEditor: { Trigger: () => null } }));
vi.mock('./rpc-send-transfer.context', () => ({
  useRpcSendTransferContext: () => ({
    recipients: [{ address: 'bc1qpaid', amount: createMoney(31_000, 'BTC') }],
    recipientAddresses: ['bc1qpaid'],
    amount: createMoney(31_000, 'BTC'),
    origin: 'https://example.com',
    isLoadingBalance: false,
    tabId: 1,
  }),
}));
vi.mock('./use-rpc-send-transfer-actions', () => ({
  useRpcSendTransferActions: () => ({
    approverActions: [],
    endReason: null,
    isBroadcasting: false,
    isSubmitted: false,
    shownFee: createMoney(400, 'BTC'),
    shownRate: 2,
    droppedChange: 0,
    change: null,
    isWaitingForRates: false,
    isNotCovered: shown.isNotCovered,
    buildFailure: null,
    buildAgain: vi.fn(),
    isSignedBefore: false,
    setEnd: vi.fn(),
    setContent: vi.fn(),
    setBar: vi.fn(),
    isToScroll: false,
    endId: 'end',
    earlierPayment: { found: 'none', isTickNeeded: false, isTicked: false, onTick: vi.fn() },
  }),
}));
// 50 000 dollars a bitcoin.
vi.mock('@app/common/hooks/use-convert-to-fiat-amount', () => ({
  useConvertCryptoCurrencyToFiatAmount: () => (money: { amount: { toNumber(): number } }) =>
    createMoney(money.amount.toNumber() / 20, 'USD'),
}));
vi.mock('@app/query/common/compliance-checker/compliance-checker.query', () => ({
  useBreakOnNonCompliantEntity: () => undefined,
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ name: 'Mainnet', chain: { bitcoin: { mode: 'mainnet' } } }),
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'f', accountIndex: 0 }),
}));
vi.mock('@app/components/account/account-bitcoin-address', () => ({
  AccountBitcoinAddress: () => null,
}));
vi.mock('@app/common/hooks/account/use-account-names', () => ({
  useAccountDisplayName: () => ({ data: 'Account 1' }),
}));
vi.mock('@app/store/accounts/blockchain/stacks/stacks-account.hooks', () => ({
  useCurrentStacksAccount: () => undefined,
}));
vi.mock('@app/ui/components/account/account-avatar/account-avatar-item', () => ({
  AccountAvatarItem: () => null,
}));
vi.mock('@app/query/common/account-balance/use-retry-btc-reads', () => ({
  useRetryBtcReads: () => ({ isRetrying: false, retry: vi.fn() }),
}));

/** The balance of the account: in BTC, in sats and in dollars. */
const balance = ['0.051', '5100000', '2550'];

function openRequest({ isHidden }: { isHidden: boolean }) {
  render(
    <WalletSettings store={settingsWith({ isHidden })}>
      <MemoryRouter>
        <RpcSendTransfer />
      </MemoryRouter>
    </WalletSettings>
  );
}

beforeEach(() => {
  openWindow();
  letTooltipsOpen();
});
afterEach(() => {
  cleanup();
  shown.isNotCovered = false;
  shown.unchecked = [];
  vi.unstubAllGlobals();
});

describe('the send request of a site with hidden amounts', () => {
  it('names the balance of the account nowhere, in BTC or in dollars', () => {
    openRequest({ isHidden: true });
    expect(amountsOnPage(balance)).toEqual([]);
    expect(screen.getAllByText('***')).toHaveLength(2);
  });

  it('names the balance while amounts are shown', () => {
    openRequest({ isHidden: false });
    expect(amountsOnPage(balance)).toEqual(['0.051', '2550']);
  });

  it('keeps what the request sends, and its total', () => {
    openRequest({ isHidden: true });
    // The payment alone, and with the fee.
    expect(amountsOnPage(['0.00031', '0.000314'])).toEqual(['0.00031', '0.000314']);
  });

  it('says that the balance does not cover the request, without the balance', () => {
    shown.isNotCovered = true;
    openRequest({ isHidden: true });
    expect(screen.getByText('Available balance insufficient')).toBeTruthy();
    expect(amountsOnPage(balance)).toEqual([]);
  });

  it('keeps "Unknown", with why, for a coin that could not be checked', () => {
    shown.unchecked = [{ cause: 'cat21-ord answered HTTP 503' }];
    openRequest({ isHidden: true });
    expect(screen.getByTestId('signing-account-balance-unchecked-unknown').textContent).toBe(
      'Unknown'
    );
    expect(screen.getByTestId('signing-account-balance-unchecked-reason').textContent).toBe(
      '1 coin could not be checked: cat21-ord answered HTTP 503'
    );
    expect(amountsOnPage(balance)).toEqual([]);
  });
});
