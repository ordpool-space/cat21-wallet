// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { BtcChooseFee } from './btc-choose-fee';

/**
 * The fee page of a payment: choosing a fee signs, so it waits for what an earlier payment
 * asks for. The page's collaborators are mocked; the notice is real.
 */
const page = vi.hoisted(() => ({
  asked: vi.fn(),
  spendTick: vi.fn(),
  previewTransaction: vi.fn(),
  earlier: { found: 'none', isTickNeeded: false, isTicked: false, holdsSend: false },
  chooser: vi.fn(),
}));
vi.mock('@app/query/bitcoin/transaction/use-earlier-tries', () => ({
  useEarlierTries(args: unknown) {
    page.asked(args);
    return { ...page.earlier, spendTick: page.spendTick, onTick: vi.fn() };
  },
}));
const OWNER = vi.hoisted(() => ({ accountId: 'aabbccdd:0', networkId: 'mainnet' }));
vi.mock('@app/common/made-for', () => ({ useMadeFor: () => OWNER }));
vi.mock('../../hooks/use-send-form-navigate', () => ({ useSendFormNavigate: () => ({}) }));
vi.mock('react-router', () => ({ Outlet: () => null }));
vi.mock('@app/common/hooks/use-location-state', () => ({
  useLocationStateWithCache: (key: string) =>
    ({
      values: { recipient: 'the recipient', amount: '0.0001' },
      isSendingMax: false,
      madeFor: OWNER,
    })[key],
}));
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => ({ spendable: [] }),
}));
vi.mock('../../family/bitcoin/components/send-bitcoin-asset-container', () => ({
  useSendBitcoinAssetContextState: () => ({ selectedFeeType: null, setSelectedFeeType: vi.fn() }),
}));
vi.mock('./use-btc-choose-fee', () => ({
  useBtcChooseFee: () => ({
    amountAsMoney: {},
    amountAtRate: () => ({}),
    previewTransaction: page.previewTransaction,
    notSigned: null,
    closeNotSigned: vi.fn(),
  }),
}));
vi.mock('@app/services/accounts/use-account-request', () => ({ useAccountRequest: () => ({}) }));
vi.mock('@app/components/bitcoin-fees-list/use-bitcoin-fees-list', () => ({
  useBitcoinFeesList: () => ({
    feesList: [],
    isLoading: false,
    error: null,
    highRate: 5,
    areRatesUnknown: false,
  }),
}));
vi.mock('@app/components/bitcoin-fees-list/bitcoin-fees-list', () => ({
  BitcoinFeesList: () => null,
}));
vi.mock('@app/features/bitcoin-choose-fee/hooks/use-validate-bitcoin-spend', () => ({
  useValidateBitcoinSpend: () => ({}),
}));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
vi.mock('@app/routes/start-again-note', () => ({ StartAgainNote: () => null }));
vi.mock('@app/features/bitcoin-choose-fee/bitcoin-choose-fee', () => ({
  BitcoinChooseFee(props: unknown) {
    page.chooser(props);
    return <p>The fees</p>;
  },
}));

const chosen = { feeRate: 3, feeValue: 424, time: '~10 min', choice: { option: 'high' } };

beforeEach(() => {
  vi.clearAllMocks();
  page.earlier = { found: 'none', isTickNeeded: false, isTicked: false, holdsSend: false };
});
afterEach(cleanup);

/** What the page handed the fee chooser last: the typed rate's click and the list's click. */
function chooser() {
  const props = page.chooser.mock.lastCall?.[0];
  return { ...props, clicks: [props.onChooseFee, props.feesList.props.onChooseFee] };
}

it('without an earlier payment a fee is chosen as ever', async () => {
  render(<BtcChooseFee />);
  expect(screen.queryByTestId(SharedComponentsSelectors.EarlierTry)).toBeNull();
  expect(page.asked).toHaveBeenLastCalledWith({
    recipients: ['the recipient'],
    next: 'payment',
    isPaused: false,
  });
  expect(chooser()).toMatchObject({ inert: false, opacity: 1 });
  for (const choose of chooser().clicks) await act(() => choose(chosen));
  expect(page.previewTransaction.mock.calls).toEqual([[chosen], [chosen]]);
});

it('no fee can be chosen until the box is ticked, and the tick is for one choice', async () => {
  page.earlier = { found: 'same-recipient', isTickNeeded: true, isTicked: false, holdsSend: true };
  const { rerender } = render(<BtcChooseFee />);
  const notice = screen.getByTestId(SharedComponentsSelectors.EarlierTry);
  expect(notice.textContent).toBe(
    'The transaction may have been sent. Check your activity before you try again.I know that this may be a second payment'
  );
  expect(notice.compareDocumentPosition(screen.getByText('The fees'))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
  expect(chooser()).toMatchObject({ inert: true, opacity: 0.5 });
  for (const choose of chooser().clicks) await act(() => choose(chosen));
  expect(page.previewTransaction).not.toHaveBeenCalled();
  expect(page.spendTick).not.toHaveBeenCalled();

  page.earlier = { ...page.earlier, isTicked: true, holdsSend: false };
  rerender(<BtcChooseFee />);
  expect(chooser()).toMatchObject({ inert: false });
  await act(() => chooser().onChooseFee(chosen));
  expect(page.previewTransaction.mock.calls).toEqual([[chosen]]);
  expect(page.spendTick).toHaveBeenCalledTimes(1);
});
