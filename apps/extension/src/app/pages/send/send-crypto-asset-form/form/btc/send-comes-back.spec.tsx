// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the form of a send with its fields and its checks, what it keeps for the password page
 * Faked:  the coins, the balance, the network and the addresses of the account
 * Proves: entries handed over by the password page stand in the form and are checked there as
 *         typed ones are
 */
import '@tests/unit/jsdom-bytes';

import { Route, Routes, useLocation, useNavigate } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { fingerprint, secondAccountKeys, walletWrapper } from '@tests/unit/psbt-signing-wallet';
import { walletOfSend } from '@tests/unit/wallet-of-send';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getNativeSegwitPaymentFromAddressIndex } from '@leather.io/bitcoin';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';

import { coin, paymentAddress } from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import { typedSend } from '@app/features/popup-send-form-restoration/typed-send';
import { ToastsProvider } from '@app/features/toasts/toasts-provider';
import { useLeaveOncePaid } from '@app/routes/leave-once-paid';
import { tellPaid } from '@app/routes/paid-payments';

import { AccountListItem } from '../../components/recipient-accounts-dialog/account-list-item';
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
vi.mock('@app/components/account-total-balance', () => ({ AccountTotalBalance: () => null }));
Object.assign(window, { matchMedia: () => ({ matches: false }) });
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
/** The second account of the wallet, as the list of the own accounts shows it. */
function SecondAccount() {
  const navigate = useNavigate();
  return (
    <AccountListItem
      accountId={{ fingerprint, accountIndex: 1 }}
      stacksAccount={undefined}
      onClose={() => void navigate('..', { replace: true })}
    />
  );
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
            <Route path="/send/btc" element={<BtcSendForm />}>
              <Route
                path={RouteUrls.SendCryptoAssetFormRecipientAccounts}
                element={<SecondAccount />}
              />
            </Route>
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
      values: { recipient, amount: '0.0001', symbol: 'BTC' },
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

/** Does it, and lets the checks it starts come to an end. */
async function settled(event: () => void) {
  await act(() => {
    event();
    return Promise.resolve();
  });
}
/** What the page of the fees was handed, or null while the form is still shown. */
function handedOn() {
  const page = screen.queryByTestId('fee-page');
  return page && JSON.parse(page.textContent ?? '');
}
function recipientMessage() {
  return screen.queryByTestId(SendCryptoAssetSelectors.FormFieldInputErrorLabel)?.textContent;
}

describe('the recipient of a send', () => {
  it('is one field for an address, with no choice of a name', () => {
    comeBack({ amount: '0.0001' });
    const field = recipientField();
    expect(screen.getAllByRole('textbox')).toEqual([amountField(), field]);
    expect(field.name).toBe('recipient');
    // Nothing else names the field, so a screen reader takes its name from the placeholder.
    expect(field.placeholder).toBe('Recipient');
    expect(field.labels).toHaveLength(0);
    expect(field.getAttributeNames().filter(name => /^(aria-|title)/.test(name))).toEqual([]);
    const label = screen.getByText('Address');
    const control = label.closest('button, a, [role], [tabindex], [aria-haspopup]');
    expect(control?.tagName).toBeUndefined();
    expect(label.closest('label')?.outerHTML).not.toMatch(/cursor|hover|<svg/);
    expect(screen.queryByText('BNS Name')).toBeNull();
    expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
      'Select account',
      'Continue',
    ]);
  });

  it('is never the name a kept page carries', async () => {
    comeBack({ recipient: '', recipientBnsName: 'name.btc', amount: '0.0001' });
    expect(recipientField().value).toBe('');
    expect(screen.queryByDisplayValue('name.btc')).toBeNull();
    await settled(goOn);
    expect(handedOn()).toBeNull();
    expect(recipientField().value).toBe('');
  });

  it('is the address that stands beside such a name, and the name goes nowhere', async () => {
    comeBack({ recipient, recipientBnsName: 'name.btc', amount: '0.0001' });
    expect(recipientField().value).toBe(recipient);
    goOn();
    await screen.findByTestId('fee-page');
    expect(handedOn().values).toEqual({ recipient, amount: '0.0001', symbol: 'BTC' });
  });

  it('is the address of the own account a person chooses, in place of what stood there', async () => {
    comeBack({ recipient, amount: '0.0001' });
    fireEvent.click(screen.getByRole('button', { name: 'Select account' }));
    fireEvent.click(screen.getByText('Account 2'));
    const { address } = getNativeSegwitPaymentFromAddressIndex(
      secondAccountKeys.segwit.node,
      'mainnet'
    );
    expect(address).toMatch(/^bc1q/);
    expect(recipientField().value).toBe(address);
    expect(screen.queryByText('Account 2')).toBeNull();
    goOn();
    await screen.findByTestId('fee-page');
    expect(handedOn().values).toEqual({ recipient: address, amount: '0.0001', symbol: 'BTC' });
  });

  const foreign = 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq';
  const notValid = 'Address is not valid';
  const wrongNetwork = 'Address is for incorrect network';
  const checks: [string, string, string | null, string | undefined][] = [
    ['an address of this network', foreign, foreign, undefined],
    [
      'an address of another network',
      'tb1q4qgnjewwun2llgken94zqjrx5kpqqycaz5522d',
      null,
      wrongNetwork,
    ],
    ['text that is no address', 'bc1qnot-an-address', null, notValid],
    ['nothing', '', null, undefined],
    ['an address with spaces around it', `  ${foreign} `, foreign, undefined],
    ["the account's own address", recipient, recipient, undefined],
    ['a name', 'name.btc', null, notValid],
  ];
  it.each(checks)('pasted, then left: %s', async (_, pasted, sent, message) => {
    comeBack({ amount: '0.0001' });
    act(() => recipientField().focus());
    fireEvent.change(recipientField(), { target: { value: pasted } });
    await settled(() => recipientField().blur());
    expect(recipientMessage()).toBe(message);
    await settled(goOn);
    await waitFor(() => expect(handedOn()?.values.recipient ?? null).toBe(sent));
  });

  it.each(checks)('pasted, then "Continue" at once: %s', async (_, pasted, sent, message) => {
    comeBack({ amount: '0.0001' });
    act(() => recipientField().focus());
    fireEvent.change(recipientField(), { target: { value: pasted } });
    await settled(goOn);
    await waitFor(() => expect(handedOn()?.values.recipient ?? null).toBe(sent));
    if (sent === null) expect(recipientMessage()).toBe(message);
  });
});
