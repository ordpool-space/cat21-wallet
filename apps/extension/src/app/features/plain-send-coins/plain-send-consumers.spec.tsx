// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Formik } from 'formik';
import type { UtxoClassification } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OwnedUtxo } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { BitcoinCustomFeeInput } from '@app/components/bitcoin-custom-fee/bitcoin-custom-fee-input';
import { useBitcoinCustomFee } from '@app/components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee';
import { useBitcoinFeesList } from '@app/components/bitcoin-fees-list/use-bitcoin-fees-list';
import { BitcoinUtxosLoader } from '@app/components/loaders/bitcoin-utxos-loader';
import { useValidateBitcoinSpend } from '@app/features/bitcoin-choose-fee/hooks/use-validate-bitcoin-spend';
import { BitcoinFeesLoader } from '@app/features/fee-editor/bitcoin/bitcoin-fees-loader';
import { BitcoinSendMaxButton } from '@app/pages/send/send-crypto-asset-form/family/bitcoin/components/bitcoin-send-max-button';
import { useBtcChooseFeeState } from '@app/pages/send/send-crypto-asset-form/form/btc/btc-choose-fee';
import { useBtcSendForm } from '@app/pages/send/send-crypto-asset-form/form/btc/use-btc-send-form';

import { PlainSendCoinsNotice, plainSendCopy } from './plain-send-coins-notice';
import {
  assetClasses,
  assetDetails,
  cleanScan,
  coin,
  hasAssets,
  paymentAddress,
  taprootAddress,
} from './plain-send-coins.fixtures';
import { coinOutpoint, plainSendCta } from './plain-send-coins.model';
import { usePlainSendFeeQuotes } from './plain-send-fees';
import { usePlainSendCoins } from './use-plain-send-coins';

/**
 * Every plain-send surface spends only the coins `usePlainSendCoins` yields
 * (HQ "Never let a user spend an asset to the miners by accident"). The
 * account holds a small clean payment coin, a larger payment coin per asset
 * class (inscription, rune, rare sat, cat), one of unknown content, and the
 * same on the taproot address plus a clean taproot coin. The larger dirty
 * coins are what Leather's largest-first selection takes first, so a consumer
 * that saw them would select them. Mocked at the IO boundary: the coin set
 * read, the content scan (`classifyOutpointAt`), the fee rates and the coin
 * selection of `@leather.io/bitcoin`, which records the coins it is given.
 */

const cleanPayment = coin('1', paymentAddress, 10_000);
const unknownPayment = coin('0', paymentAddress, 300_000);
const cleanTaproot = coin('9', taprootAddress, 400_000);
const dirtyPayment = assetClasses.map((_assetClass, i) =>
  coin(String.fromCharCode(97 + i), paymentAddress, 200_000)
);
const dirtyTaproot = assetClasses.map((_assetClass, i) =>
  coin(String.fromCharCode(101 + i), taprootAddress, 200_000)
);
const COINS: OwnedUtxo[] = [
  cleanPayment,
  unknownPayment,
  cleanTaproot,
  ...dirtyPayment,
  ...dirtyTaproot,
];
const SCANS = new Map<string, UtxoClassification>([
  [coinOutpoint(cleanPayment), cleanScan],
  [coinOutpoint(cleanTaproot), cleanScan],
  ...assetClasses.map((assetClass, i): [string, UtxoClassification] => [
    coinOutpoint(dirtyPayment[i]),
    hasAssets(assetDetails[assetClass]),
  ]),
  ...assetClasses.map((assetClass, i): [string, UtxoClassification] => [
    coinOutpoint(dirtyTaproot[i]),
    hasAssets(assetDetails[assetClass]),
  ]),
]);
const TOTAL_SATS = COINS.reduce((sum, c) => sum + c.value, 0);
const RECIPIENT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

const mocks = vi.hoisted(() => ({
  selected: [] as unknown[][],
  navigate: vi.fn(),
  maxSpendCoins: [] as unknown[][],
  mode: 'mainnet',
  invalidRecipient: false,
  feeRatesEnabled: [] as unknown[],
  /** The coins another transaction holds, and what the selections make of a list. */
  inUse: {},
  spendableBtc: vi.fn((_utxos: unknown[]) => 0),
  isTooFew: vi.fn((_utxos: unknown[]) => false),
}));

vi.mock('@leather.io/services', () => ({}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => {
  function read() {
    return {
      coinState: { state: 'known' },
      utxos: { available: COINS, unchecked: [], ...mocks.inUse },
      refetchUtxos: () => Promise.resolve(),
    };
  }
  return { useCurrentNativeSegwitUtxos: read, useCurrentUtxos: read };
});
vi.mock('./classify-coin', () => ({
  classifyOutpointAt: (outpoint: string) => {
    const answer = SCANS.get(outpoint);
    return answer ? Promise.resolve(answer) : Promise.reject(new Error('ord answered HTTP 503'));
  },
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({
    chain: { bitcoin: { mode: mocks.mode, bitcoinNetwork: mocks.mode } },
  }),
}));
vi.mock('@leather.io/bitcoin', async () => {
  const { createMoney: money } = await import('@leather.io/utils');
  class BitcoinError extends Error {}
  function select({ utxos }: { utxos: unknown[] }) {
    // The real selection validates the recipient first (`InvalidAddress`).
    if (mocks.invalidRecipient) throw new BitcoinError('InvalidAddress');
    mocks.selected.push([...utxos]);
    if (mocks.isTooFew(utxos)) throw new BitcoinError('InsufficientFunds');
    return { fee: money(141, 'BTC'), size: 141, inputs: utxos, outputs: [] };
  }
  return {
    BitcoinError,
    bitcoinNetworkModeToCoreNetworkMode: (mode: string) => mode,
    determineUtxosForSpend: select,
    determineUtxosForSpendAll: select,
  };
});
vi.mock('@app/query/bitcoin/fees/bitcoin-fee-rates.hooks', () => ({
  useBitcoinFeeRates: (options: { enabled: boolean }) => {
    mocks.feeRatesEnabled.push(options.enabled);
    return {
      data: { low: { rate: 1 }, standard: { rate: 2 }, high: { rate: 3 } },
      isError: false,
      isFetchedAfterMount: true,
      fetchStatus: 'idle',
      dataUpdatedAt: Date.now(),
    };
  },
}));
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', async () => {
  const utils = await import('@leather.io/utils');
  return {
    useCurrentBtcBalance: () => ({
      state: 'known',
      btc: utils.createBtcBalance(utils.createMoney(TOTAL_SATS, 'BTC')),
    }),
  };
});
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => null,
}));
vi.mock('@app/common/hooks/balance/use-calculate-max-spend', () => ({
  useCalculateMaxBitcoinSpend: () => (_address: string, utxos: unknown[]) => {
    mocks.maxSpendCoins.push([...utxos]);
    const btc = mocks.spendableBtc(utxos);
    return {
      spendableBitcoin: { toString: () => String(btc), toNumber: () => btc },
      spendAllFee: 0,
    };
  },
}));
vi.mock('@app/pages/send/send-crypto-asset-form/hooks/use-send-form-navigate', () => ({
  useSendFormNavigate: () => ({ toChooseTransactionFee: mocks.navigate }),
}));
vi.mock('@app/features/popup-send-form-restoration/use-update-persisted-send-form-values', () => ({
  useUpdatePersistedSendFormValues: () => ({ onFormStateChange: () => undefined }),
}));
vi.mock('@app/common/validation/forms/compliance-validators', async () => {
  const yup = await import('yup');
  return { complianceValidator: () => yup.string() };
});
vi.mock('@app/common/hooks/use-location-state', () => ({
  useLocationStateWithCache: (key: string) =>
    key === 'values' ? { recipient: RECIPIENT, amount: '0.0001' } : false,
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({}) }));
// The notice's links: the network and the rune etchings.
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: mocks.mode } } }),
}));
vi.mock('@leather.io/features', () => ({ getBitcoinExplorerLink: () => null }));
// The fee screen's own components and hooks, not rendered here.
vi.mock('@app/components/bitcoin-fees-list/bitcoin-fees-list', () => ({
  BitcoinFeesList: () => null,
}));
vi.mock('@app/features/bitcoin-choose-fee/bitcoin-choose-fee', () => ({
  BitcoinChooseFee: () => null,
}));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
vi.mock('@app/services/accounts/use-account-request', () => ({
  useAccountRequest: () => ({ account: {} }),
}));
vi.mock('@app/pages/send/send-crypto-asset-form/form/btc/use-btc-choose-fee', () => ({
  useBtcChooseFee: () => ({}),
}));
vi.mock(
  '@app/pages/send/send-crypto-asset-form/family/bitcoin/components/send-bitcoin-asset-container',
  () => ({ useSendBitcoinAssetContextState: () => ({}) })
);

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RadixTooltip.Provider>{children}</RadixTooltip.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const amount = createMoney(5_000, 'BTC');
const recipients = [{ address: RECIPIENT, amount }];

function expectOnlyCleanPaymentSelected() {
  // Before the scans answer the list is empty; once they do, it is the clean
  // payment coin. No selection ever sees another coin.
  expect(mocks.selected.at(-1)).toEqual([cleanPayment]);
  for (const coins of mocks.selected) for (const c of coins) expect(c).toEqual(cleanPayment);
}

beforeEach(() => {
  mocks.selected.length = 0;
  mocks.maxSpendCoins.length = 0;
  mocks.navigate.mockReset();
  mocks.mode = 'mainnet';
  mocks.invalidRecipient = false;
  mocks.inUse = {};
  mocks.spendableBtc.mockReset().mockReturnValue(0);
  mocks.isTooFew.mockReset().mockReturnValue(false);
});
afterEach(cleanup);

describe('plain-send consumers never select a kept-out coin', () => {
  it('the send form validates and navigates with the spendable list', async () => {
    const { result } = renderHook(
      () => useBtcSendForm(createBtcBalance(createMoney(TOTAL_SATS, 'BTC')), false),
      { wrapper }
    );
    await waitFor(() => expect(result.current.sendCoins.status).toBe('ready'));
    const values = {
      amount: '0.00005',
      fee: '',
      feeCurrency: 'BTC',
      feeType: '',
      memo: '',
      recipient: RECIPIENT,
      recipientBnsName: '',
      symbol: 'BTC',
    };
    await act(() =>
      result.current.chooseTransactionFee(values, {
        validateForm: () => Promise.resolve({}),
      } as never)
    );
    expect(mocks.navigate).toHaveBeenCalledWith(false, [cleanPayment], values);
    // The max-spend mock reports nothing spendable, so the amount is refused;
    // what counts is the coins the validator priced it over.
    await expect(
      result.current.validationSchema.validateAt('amount', { amount: 0.00005 })
    ).rejects.toThrow();
    expect(mocks.maxSpendCoins.at(-1)).toEqual([cleanPayment]);
  });

  it('send max computes over the spendable list', async () => {
    render(
      <Formik
        initialValues={{ recipient: RECIPIENT, amount: '', fee: '' }}
        onSubmit={() => undefined}
      >
        <BitcoinSendMaxButton
          balance={createMoney(TOTAL_SATS, 'BTC')}
          onSetIsSendingMax={() => undefined}
        />
      </Formik>,
      { wrapper }
    );
    await waitFor(() => expect(mocks.maxSpendCoins.at(-1)).toEqual([cleanPayment]));
    for (const coins of mocks.maxSpendCoins) expect(coins).not.toContainEqual(dirtyPayment[0]);
  });

  it('the fee list prices its options over the spendable list', async () => {
    const state = renderHook(() => useBtcChooseFeeState(), { wrapper });
    await waitFor(() => expect(state.result.current.utxos).toEqual([cleanPayment]));
    const list = renderHook(
      () =>
        useBitcoinFeesList({
          account: { account: {} } as never,
          amount,
          recipient: RECIPIENT,
          utxos: state.result.current.utxos,
        }),
      { wrapper }
    );
    expect(list.result.current.feesList).toHaveLength(3);
    expectOnlyCleanPaymentSelected();
  });

  it('the fee loader prices its options over the spendable list', async () => {
    let handedOn: OwnedUtxo[] = [];
    render(
      <BitcoinUtxosLoader>
        {utxos => {
          handedOn = utxos;
          return (
            <BitcoinFeesLoader
              keepsLastRates={false}
              account={{ account: {} } as never}
              recipients={recipients}
              utxos={utxos}
            >
              {() => null}
            </BitcoinFeesLoader>
          );
        }}
      </BitcoinUtxosLoader>,
      { wrapper }
    );
    await waitFor(() => expect(handedOn).toEqual([cleanPayment]));
    expectOnlyCleanPaymentSelected();
  });

  it('the custom fee prices over the spendable list', async () => {
    const { result } = renderHook(() => useBitcoinCustomFee({ isSendingMax: false, recipients }), {
      wrapper,
    });
    // While the coins are checked the fee is not known: null, never 0.
    expect(result.current(2)).toBeNull();
    await waitFor(() => expect(result.current(2)?.fee).toBe(141));
    expectOnlyCleanPaymentSelected();
  });

  it('the spend validation checks against the spendable total, not the balance', async () => {
    const { result } = renderHook(
      () => useValidateBitcoinSpend(createMoney(50_000, 'BTC'), false),
      {
        wrapper,
      }
    );
    // The balance covers 50 000 sats many times over; the clean coin (10 000) does not.
    await waitFor(() => expect(result.current.onValidateBitcoinFeeSpend(1)).toBe(true));
    let ok = true;
    act(() => {
      ok = result.current.onValidateBitcoinAmountSpend(500);
    });
    expect(ok).toBe(false);
    expect(result.current.showInsufficientBalanceError).toBe(true);
  });

  it('the dApp sendTransfer loader hands the spendable list on', async () => {
    let handedOn: OwnedUtxo[] = [];
    render(
      <BitcoinUtxosLoader>
        {utxos => {
          handedOn = utxos;
          return null;
        }}
      </BitcoinUtxosLoader>,
      { wrapper }
    );
    await waitFor(() => expect(handedOn).toEqual([cleanPayment]));
    expect(handedOn).not.toContainEqual(cleanTaproot);
  });
});

describe('the amount of the send form', () => {
  it('the send form refuses a negative amount and takes the same amount without the sign', async () => {
    mocks.spendableBtc.mockReturnValue(1);
    const { result } = renderHook(
      () => useBtcSendForm(createBtcBalance(createMoney(TOTAL_SATS, 'BTC')), false),
      { wrapper }
    );
    await waitFor(() => expect(result.current.sendCoins.status).toBe('ready'));
    const { validationSchema } = result.current;
    await expect(validationSchema.validateAt('amount', { amount: '-0.5' })).rejects.toThrow(
      'Enter the amount in BTC with a point, for example 0.5.'
    );
    await expect(validationSchema.validateAt('amount', { amount: '0.5' })).resolves.toBe(0.5);
  });
});

describe('a shortfall while a transaction holds coins', () => {
  const inUse = coin('2', paymentAddress, 50_000);
  const reason =
    'Some of your coins are used by a transaction that is still waiting for a block. Try again once it is confirmed.';
  beforeEach(() => {
    mocks.inUse = { held: 'sent', heldCoins: [inUse] };
  });
  function hasInUse(utxos: unknown[]) {
    return utxos.includes(inUse);
  }

  it.each([
    [0.0004, reason],
    [0.0007, 'Insufficient funds'],
  ])('the send form says why, for an amount of %d BTC', async (btc, said) => {
    mocks.spendableBtc.mockImplementation(utxos => (hasInUse(utxos) ? 0.0005 : 0.0001));
    const { result } = renderHook(
      () => useBtcSendForm(createBtcBalance(createMoney(TOTAL_SATS, 'BTC')), false),
      { wrapper }
    );
    await waitFor(() => expect(result.current.sendCoins.status).toBe('ready'));
    await expect(
      result.current.validationSchema.validateAt('amount', { amount: btc })
    ).rejects.toThrow(said);
  });

  it.each([
    ['would cover it', (utxos: unknown[]) => !hasInUse(utxos), reason],
    ['would not', () => true, 'Insufficient funds'],
  ])('the custom fee says why, when they %s', async (_label, isTooFew, said) => {
    mocks.isTooFew.mockImplementation(isTooFew);
    render(
      <Formik initialValues={{ feeRate: '2' }} onSubmit={() => undefined}>
        <BitcoinCustomFeeInput
          isSendingMax={false}
          recipients={recipients}
          hasInsufficientBalanceError={false}
          customFeeInitialValue="2"
        />
      </Formik>,
      { wrapper }
    );
    expect(await screen.findByText(said)).toBeTruthy();
  });
});

describe('a network without content indexes', () => {
  it('spends every payment coin unchecked, keeps taproot out, and says so before the CTA', () => {
    mocks.mode = 'testnet';
    const { result } = renderHook(() => usePlainSendCoins(), { wrapper });
    expect(result.current.contentCheck).toBe('not-checkable');
    expect(result.current.status).toBe('ready');
    expect(plainSendCta(result.current).held).toBe(false);
    expect(result.current.spendable).toEqual([cleanPayment, unknownPayment, ...dirtyPayment]);

    render(<PlainSendCoinsNotice coins={result.current} isUseSaid={false} />, { wrapper });
    expect(screen.getByTestId(SendCryptoAssetSelectors.PlainSendNotCheckable).textContent).toBe(
      plainSendCopy.notCheckable
    );
  });
});

describe('a send that cannot be priced', () => {
  it('answers with why, during render, and never throws (a recipient that is not an address)', () => {
    mocks.invalidRecipient = true;
    const { result } = renderHook(
      () =>
        usePlainSendFeeQuotes({
          recipients,
          utxos: [cleanPayment],
          isSendingMax: false,
          enabled: true,
        }),
      { wrapper }
    );
    expect(result.current.quotes).toBeNull();
    expect(result.current.error).toBe('The recipient address is not a valid bitcoin address.');
  });
});

describe('fee rates for a send that cannot be offered yet', () => {
  it('asks for no fee rates while the send is not enabled, and for them once it is', () => {
    mocks.feeRatesEnabled.length = 0;
    const { rerender } = renderHook(
      ({ enabled }) =>
        usePlainSendFeeQuotes({ recipients, utxos: [cleanPayment], isSendingMax: false, enabled }),
      { wrapper, initialProps: { enabled: false } }
    );
    expect(mocks.feeRatesEnabled.at(-1)).toBe(false);
    rerender({ enabled: true });
    expect(mocks.feeRatesEnabled.at(-1)).toBe(true);
  });
});

describe('the custom fee field while coins are checked', () => {
  it('says "Checking your coins…" and shows no number', () => {
    render(
      <Formik initialValues={{ feeRate: '2' }} onSubmit={() => undefined}>
        <BitcoinCustomFeeInput
          isSendingMax={false}
          recipients={recipients}
          hasInsufficientBalanceError={false}
          customFeeInitialValue="2"
        />
      </Formik>,
      { wrapper }
    );
    expect(screen.getByTestId('bitcoin-custom-fee-checking').textContent).toBe(
      'Checking your coins…'
    );
    expect(screen.queryByText(/BTC/u)).toBeNull();
  });

  it('prices the fee once the coins settle, with no keystroke', async () => {
    render(
      <Formik initialValues={{ feeRate: '2' }} onSubmit={() => undefined}>
        <BitcoinCustomFeeInput
          isSendingMax={false}
          recipients={recipients}
          hasInsufficientBalanceError={false}
          customFeeInitialValue="2"
        />
      </Formik>,
      { wrapper }
    );
    // The selection mock's fee: 141 sats.
    await waitFor(() => expect(screen.getByText(/0\.00000141/u)).toBeTruthy());
    expect(screen.queryByTestId('bitcoin-custom-fee-checking')).toBeNull();
  });
});
