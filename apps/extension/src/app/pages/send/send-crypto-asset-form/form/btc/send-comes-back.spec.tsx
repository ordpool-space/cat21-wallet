// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the form of a send with its fields and its checks, what it keeps for the password page
 * Faked:  the coins, the balance, the network and the addresses of the account
 * Proves: entries handed over by the password page stand in the form and are checked there as
 *         typed ones are
 */
import '@tests/unit/jsdom-bytes';

import { Route, Routes, useLocation } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { walletWrapper } from '@tests/unit/psbt-signing-wallet';
import { walletOfSend } from '@tests/unit/wallet-of-send';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { coin, paymentAddress } from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import { typedSend } from '@app/features/popup-send-form-restoration/typed-send';
import { ToastsProvider } from '@app/features/toasts/toasts-provider';
import { useLeaveOncePaid } from '@app/routes/leave-once-paid';
import { tellPaid } from '@app/routes/paid-payments';

import { BtcSendForm } from './btc-send-form';

const spendable = [coin('1', paymentAddress, 90_000)];

vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => ({
    status: 'ready',
    contentCheck: 'checked',
    spendable,
    keptOut: { assets: [], unknown: [], scanning: [] },
    unchecked: [],
    refetchCoins: () => Promise.resolve(),
    readAgain: () => Promise.resolve(),
  }),
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({
    coinState: { state: 'known' },
    utxos: { available: spendable },
    refetchUtxos: () => Promise.resolve(),
  }),
}));
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useCurrentBtcBalance: () => ({
    state: 'known',
    btc: createBtcBalance(createMoney(90_000, 'BTC')),
    unchecked: [],
  }),
}));
vi.mock('@app/store/networks/networks.selectors', async original => ({
  ...(await original<object>()),
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'mainnet', bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/store/networks/networks.hooks', async original => ({
  ...(await original<object>()),
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/query/leather-query-provider', async original => {
  const { defaultNetworksKeyedById } = await import('@leather.io/models');
  return {
    ...(await original<object>()),
    useLeatherNetwork: () => defaultNetworksKeyedById.mainnet,
  };
});
vi.mock('@app/store/settings/settings.selectors', () => ({ useIsPrivateMode: () => false }));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => undefined,
}));
vi.mock('@app/query/bitcoin/fees/current-fee-rates', () => ({
  useCurrentFeeRates: () => ({ rates: { standard: { rate: 2 } } }),
}));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
vi.mock('@app/common/validation/forms/compliance-validators', async () => {
  const yup = await import('yup');
  return { complianceValidator: () => yup.string() };
});
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe = () => undefined;
    disconnect = () => undefined;
  }
);

const recipient = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

function FeePage() {
  return <output data-testid="fee-page">{JSON.stringify(useLocation().state)}</output>;
}
/** As the container does around every page. */
function LeaveOncePaid() {
  useLeaveOncePaid();
  return null;
}
function comeBack(state: object) {
  const Wrapper = walletWrapper({ initialEntries: [{ pathname: '/send/btc', state }] });
  render(
    <Wrapper>
      <RadixTooltip.Provider>
        <ToastsProvider>
          <LeaveOncePaid />
          <Routes>
            <Route path="/send/btc" element={<BtcSendForm />} />
            <Route path="/send/btc/choose-fee" element={<FeePage />} />
            <Route path="/" element={<p>the home page</p>} />
          </Routes>
        </ToastsProvider>
      </RadixTooltip.Provider>
    </Wrapper>
  );
}
function amountField() {
  return screen.getByTestId<HTMLInputElement>(SendCryptoAssetSelectors.AmountFieldInput);
}
function recipientField() {
  return screen.getByTestId<HTMLInputElement>(SendCryptoAssetSelectors.RecipientFieldInput);
}
function goOn() {
  fireEvent.click(screen.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn));
}

afterEach(cleanup);

describe('a send that comes back from the password page', () => {
  it('stands in the form, and goes on as typed', async () => {
    comeBack({ recipient, amount: '0.0001', isSendingMax: false });
    expect([recipientField().value, amountField().value]).toEqual([recipient, '0.0001']);
    goOn();
    const { values, isSendingMax } = JSON.parse(
      (await screen.findByTestId('fee-page')).textContent ?? ''
    );
    expect({ values, isSendingMax }).toEqual({
      isSendingMax: false,
      values: { recipient, amount: '0.0001', recipientBnsName: '', symbol: 'BTC' },
    });
  });

  it.each([
    ['a recipient that is no address', { recipient: 'bc1qnot-an-address', amount: '0.0001' }],
    ['an amount the coins do not have', { recipient, amount: '0.5' }],
    ['an amount that is no number', { recipient, amount: 'much' }],
    ['an amount below the smallest', { recipient, amount: '0.00000001' }],
  ])('is checked again: %s does not go on', async (_, state) => {
    comeBack(state);
    goOn();
    const { AmountFieldInputErrorLabel, FormFieldInputErrorLabel } = SendCryptoAssetSelectors;
    await waitFor(() =>
      expect(
        [AmountFieldInputErrorLabel, FormFieldInputErrorLabel].flatMap(id =>
          screen.queryAllByTestId(id)
        )
      ).not.toHaveLength(0)
    );
    expect(screen.queryByTestId('fee-page')).toBeNull();
  });

  it('sends all there is again, whatever amount stood there', async () => {
    comeBack({ recipient, amount: '0.5', isSendingMax: true });
    expect(screen.getByTestId(SendCryptoAssetSelectors.SendMaxBtn).textContent).toBe('Sending max');
    await waitFor(() => expect(Number(amountField().value)).toBeLessThan(0.0009));
    expect(Number(amountField().value)).toBeGreaterThan(0.0008);
  });

  it.each([
    ['the amount that stands there now', '0.0002', 'home'],
    ['the amount that stood there before', '0.0001', 'form'],
  ])('gives way to the home page once it was paid with %s', async (_, amount, then) => {
    comeBack({ recipient, amount: '0.0001' });
    fireEvent.change(amountField(), { target: { value: '0.0002' } });
    await waitFor(() => expect(typedSend()).toMatchObject({ amount: '0.0002' }));
    const of = walletOfSend();
    act(() => tellPaid({ recipient, amount, isSendingMax: false, of }));
    expect(screen.queryByText('the home page') === null ? 'form' : 'home').toBe(then);
  });

  it('stays when another account paid the same', () => {
    comeBack({ recipient, amount: '0.0001' });
    const paid = { recipient, amount: '0.0001', isSendingMax: false };
    act(() => tellPaid({ ...paid, of: 'cd'.repeat(32) }));
    expect(amountField().value).toBe('0.0001');
    const of = walletOfSend();
    act(() => tellPaid({ ...paid, of }));
    expect(screen.getByText('the home page')).toBeTruthy();
  });

  it('is kept as it stands while the form is shown, and not after it', async () => {
    comeBack({ recipient, amount: '0.0001' });
    fireEvent.change(amountField(), { target: { value: '0.0002' } });
    await waitFor(() =>
      expect(typedSend()).toMatchObject({ recipient, amount: '0.0002', isSendingMax: false })
    );
    cleanup();
    expect(typedSend()).toBeNull();
  });
});
