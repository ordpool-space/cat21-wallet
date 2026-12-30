// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { segwitPayment, taprootPayment, walletWrapper } from '@tests/unit/psbt-signing-wallet';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { truncateMiddle } from '@leather.io/utils';

import { ToastContext } from '@app/features/toasts/use-toast';

import { ReceiveBtcModal } from './receive-btc';
import { ReceiveSheet } from './receive-dialog';

/** What the person is told to hand out for a cat, and what for bitcoin. */

const copied = vi.hoisted(() => new Array<string>());
vi.mock('@app/common/utils/copy-to-clipboard', () => ({
  copyToClipboard(text: string) {
    copied.push(text);
    return Promise.resolve();
  },
}));
vi.mock('@shared/utils/analytics', () => ({ analytics: { track: () => undefined } }));

const toast = {
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  promise: vi.fn(),
  keep: vi.fn(),
  endKept: vi.fn(),
  closeKept: vi.fn(),
  kept: [],
};
function show(page: React.JSX.Element, wallet?: Parameters<typeof walletWrapper>[0]) {
  render(<ToastContext.Provider value={toast}>{page}</ToastContext.Provider>, {
    wrapper: walletWrapper(wallet),
  });
}
const catAddress = taprootPayment().address;
const bitcoinAddress = segwitPayment().address;

beforeEach(() => {
  copied.length = 0;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['CAT-21 cats', 'Taproot address', HomePageSelectors.ReceiveBtcTaprootQrCodeBtn, catAddress],
  [
    'Bitcoin (BTC)',
    'For bitcoin only',
    HomePageSelectors.ReceiveBtcNativeSegwitQrCodeBtn,
    bitcoinAddress,
  ],
])(
  'the row "%s" says "%s", and shows and copies the main address for it',
  async (title, note, qr, address) => {
    show(<ReceiveSheet />);
    expect(screen.getByText(title).textContent).toBe(`${title}${note}`);
    let row: Element | null = screen.getByTestId(qr);
    while (row && !row.textContent?.includes(title)) row = row.parentElement;
    // The two icons have a name each.
    expect(row?.textContent).toBe(`${title}${note}${truncateMiddle(address ?? '', 6)}CopyQrCode`);
    const copy = screen.getByTestId(qr).previousElementSibling;
    if (!copy) throw new Error('There is no button to copy');
    fireEvent.click(copy);
    await waitFor(() => expect(copied).toEqual([address]));
  }
);

it.each([
  ['btc-taproot' as const, catAddress],
  ['btc' as const, bitcoinAddress],
])('the page of %s shows the main address', (type, address) => {
  show(<ReceiveBtcModal type={type} />);
  expect(screen.getByTestId(SharedComponentsSelectors.AddressDisplayer).textContent).toBe(address);
});

it('the page of the payment address says first that it is for bitcoin only, and both pages what the wallet can’t see', () => {
  show(<ReceiveBtcModal type="btc" />);
  const bitcoinOnly = screen.getByText(/^For bitcoin only\./u);
  expect(bitcoinOnly.textContent).toBe(
    'For bitcoin only. Cats sent here can’t be sent from My cats.'
  );
  expect(
    bitcoinOnly.compareDocumentPosition(screen.getByText('This wallet only indexes cats'))
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.getByText(/inscriptions, runes, rare sats or stamps/u)).toBeTruthy();
  cleanup();
  show(<ReceiveBtcModal type="btc-taproot" />);
  expect(screen.queryByText(/For bitcoin only/u)).toBeNull();
  expect(screen.getByText('This wallet only indexes cats')).toBeTruthy();
});

it('a Ledger without bitcoin keys opens Receive and finds no address there', () => {
  show(<ReceiveSheet />, { type: 'ledger', ledgerKeys: 'stacks' });
  expect(screen.getByTestId(HomePageSelectors.ReceiveAssetsTab)).toBeTruthy();
  expect(screen.queryByText('Bitcoin (BTC)')).toBeNull();
  expect(screen.queryByText('CAT-21 cats')).toBeNull();
  cleanup();
  show(<ReceiveSheet />, { type: 'ledger' });
  expect(screen.getByText('Bitcoin (BTC)')).toBeTruthy();
});
