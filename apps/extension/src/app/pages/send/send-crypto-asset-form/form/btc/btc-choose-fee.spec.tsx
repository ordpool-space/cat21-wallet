// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { BtcChooseFee } from './btc-choose-fee';

/** The notice of the fee page; the fees, the coins and the signer are mocked. */
const mocks = vi.hoisted(() => ({
  notSigned: null as string | null,
  close: vi.fn(),
  isSendingMax: false,
  owner: { accountId: 'aabbccdd:0', networkId: 'mainnet' },
  toNewSend: vi.fn(),
}));
const VALUES = { recipient: 'recipient', amount: '0.0007' };
vi.mock('@app/common/made-for', () => ({ useMadeFor: () => mocks.owner }));
vi.mock('../../hooks/use-send-form-navigate', () => ({
  useSendFormNavigate: () => ({ toNewSend: mocks.toNewSend }),
}));
vi.mock('./use-btc-choose-fee', () => ({
  useBtcChooseFee: () => ({
    amountAtRate: vi.fn(),
    previewTransaction: vi.fn(),
    notSigned: mocks.notSigned,
    closeNotSigned: mocks.close,
  }),
}));
vi.mock('@app/routes/start-again-note', () => ({ StartAgainNote: () => null }));
vi.mock('@app/query/bitcoin/transaction/use-earlier-tries', () => ({
  useEarlierTries: () => ({
    found: 'none',
    isTickNeeded: false,
    isTicked: false,
    holdsSend: false,
  }),
}));
vi.mock('react-router', () => ({ Outlet: () => <p>the step of a device</p> }));
vi.mock('@app/common/hooks/use-location-state', () => ({
  useLocationStateWithCache: (key: string) =>
    ({
      values: VALUES,
      isSendingMax: mocks.isSendingMax,
      madeFor: { accountId: 'aabbccdd:0', networkId: 'mainnet' },
    })[key],
}));
vi.mock('@app/components/bitcoin-fees-list/bitcoin-fees-list', () => ({
  BitcoinFeesList: () => null,
}));
vi.mock('@app/components/bitcoin-fees-list/use-bitcoin-fees-list', () => ({
  useBitcoinFeesList: () => ({ feesList: [], isLoading: false, error: null }),
}));
vi.mock('@app/features/bitcoin-choose-fee/bitcoin-choose-fee', () => ({
  BitcoinChooseFee: () => <p>the fees</p>,
}));
vi.mock('@app/features/bitcoin-choose-fee/hooks/use-validate-bitcoin-spend', () => ({
  useValidateBitcoinSpend: () => ({}),
}));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => ({ spendable: [] }),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({ useAccountRequest: () => ({}) }));
vi.mock('../../family/bitcoin/components/send-bitcoin-asset-container', () => ({
  useSendBitcoinAssetContextState: () => ({}),
}));

afterEach(cleanup);

it('says above the fees why nothing was signed, until it is closed', () => {
  mocks.notSigned = 'why';
  render(<BtcChooseFee />);
  const notice = screen.getByRole('alert');
  expect(notice.textContent).toContain('why');
  expect(notice.compareDocumentPosition(screen.getByText('the fees'))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(mocks.close).toHaveBeenCalledOnce();
});

it.each([
  ['another account', { accountId: 'aabbccdd:1', networkId: 'mainnet' }],
  ['the same place on another key', { accountId: '11223344:0', networkId: 'mainnet' }],
  ['another network', { accountId: 'aabbccdd:0', networkId: 'testnet4' }],
])('has no fees for a send that was made for %s, and leads to a new one', (_label, owner) => {
  mocks.notSigned = null;
  const own = mocks.owner;
  const { rerender } = render(<BtcChooseFee />);
  mocks.owner = owner;
  mocks.isSendingMax = true;
  rerender(<BtcChooseFee />);
  expect(screen.queryByText('the fees')).toBeNull();
  expect(screen.getByText('the step of a device')).toBeTruthy();
  expect(
    screen.getByText(
      'The wallet is on another account or network now, so nothing was signed this time. Start again.'
    )
  ).toBeTruthy();
  mocks.toNewSend.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
  expect(mocks.toNewSend.mock.calls).toEqual([[true, VALUES]]);
  // On its own account again it goes on.
  mocks.owner = own;
  mocks.isSendingMax = false;
  rerender(<BtcChooseFee />);
  expect(screen.getByText('the fees')).toBeTruthy();
});

it('shows no notice while there is nothing to say', () => {
  mocks.notSigned = null;
  render(<BtcChooseFee />);
  expect(screen.getByText('the fees')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
