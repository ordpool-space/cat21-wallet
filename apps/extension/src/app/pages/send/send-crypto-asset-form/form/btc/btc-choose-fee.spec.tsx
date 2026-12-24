// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { BtcChooseFee } from './btc-choose-fee';

/** The notice of the fee page; the fees, the coins and the signer are mocked. */
const mocks = vi.hoisted(() => ({ notSigned: null as string | null, close: vi.fn() }));
vi.mock('./use-btc-choose-fee', () => ({
  useBtcChooseFee: () => ({
    amountAtRate: vi.fn(),
    previewTransaction: vi.fn(),
    notSigned: mocks.notSigned,
    closeNotSigned: mocks.close,
  }),
}));
vi.mock('react-router', () => ({ Outlet: () => null }));
vi.mock('@app/common/hooks/use-location-state', () => ({
  useLocationStateWithCache: () => ({ recipient: 'recipient', amount: '0.0007' }),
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

it('shows no notice while there is nothing to say', () => {
  mocks.notSigned = null;
  render(<BtcChooseFee />);
  expect(screen.getByText('the fees')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
