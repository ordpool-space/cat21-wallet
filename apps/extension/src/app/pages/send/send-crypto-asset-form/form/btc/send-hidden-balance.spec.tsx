// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import {
  WalletSettings,
  amountsOnPage,
  letTooltipsOpen,
  settingsWith,
} from '@tests/unit/hidden-amounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { BitcoinChooseFee } from '@app/features/bitcoin-choose-fee/bitcoin-choose-fee';

import { BtcSendForm } from './btc-send-form';

/* The two steps of a send that name the available balance, with the real setting. The coins,
   the balance and the form's own hook are given in the shape their hooks return. */

const balance = createBtcBalance(createMoney(5_200_000, 'BTC'));
const coins = {
  status: 'ready',
  contentCheck: 'checked',
  spendable: [{ txid: 'aa', vout: 0, value: 5_100_000 }],
  keptOut: { assets: [], unknown: [], scanning: [] },
  held: null,
  unchecked: [],
  coinsUnknown: null,
  readAgain: () => Promise.resolve(),
};

vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useCurrentBtcBalance: () => ({ state: 'known', btc: balance, unchecked: [] }),
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ coinState: { state: 'known' } }),
}));
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => coins,
}));
vi.mock('./use-btc-send-form', () => ({
  useBtcSendForm: () => ({
    balance,
    calcMaxSpend: () => ({ spendableBitcoin: { toNumber: () => 0 } }),
    chooseTransactionFee: () => Promise.resolve(),
    currentNetwork: { chain: { bitcoin: { mode: 'mainnet' } } },
    formRef: { current: null },
    isSendingMax: false,
    onFormStateChange: vi.fn(),
    onSetIsSendingMax: vi.fn(),
    sendCoins: coins,
    validationSchema: undefined,
  }),
}));
vi.mock('@app/common/hooks/balance/use-calculate-max-spend', () => ({
  useCalculateMaxBitcoinSpend: () => () => ({ spendableBitcoin: '0.051', spendAllFee: 0 }),
}));
vi.mock('../../hooks/use-send-form-route-state', () => ({
  useSendFormRouteState: () => ({ amount: '0.00031' }),
}));
vi.mock('../../family/bitcoin/components/bitcoin-recipient-field', () => ({
  TransferRecipientField: () => null,
}));
vi.mock('../../components/send-fiat-value', () => ({ SendFiatValue: () => null }));
vi.mock('../../components/selected-asset-field', () => ({ SelectedAssetField: () => null }));
vi.mock('@app/common/made-for', () => ({
  useMadeFor: () => ({ accountId: 'aabbccdd:0', networkId: 'mainnet' }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({}) }));
// The links of the notice about the coins.
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: 'mainnet' } } }),
}));
vi.mock('@app/features/cat21-confirmation/cat21-funding-notice', () => ({
  useRuneEtchingTxids: () => ({}),
}));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  // 50 000 dollars a bitcoin.
  useCryptoCurrencyMarketDataMeanAverage: () => ({ price: createMoney(50_000_00, 'USD') }),
}));
vi.mock('@app/features/psbt-signer/hooks/use-signing-network', () => ({
  useSigningNetwork: () => ({ mode: 'mainnet' }),
}));
vi.mock('@app/components/bitcoin-custom-fee/bitcoin-custom-fee', () => ({
  BitcoinCustomFee: () => null,
}));
vi.mock('@app/features/bitcoin-choose-fee/components/choose-fee-tabs', () => ({
  ChooseFeeTabs: () => null,
  CustomFeeTabs: { Recommended: 'recommended', Custom: 'custom' },
}));

function ChooseFee({ showError }: { showError: boolean }) {
  return (
    <BitcoinChooseFee
      amount={createMoney(31_000, 'BTC')}
      amountAtRate={() => createMoney(31_000, 'BTC')}
      selectedFeeRate={2}
      highFeeRate={3}
      defaultToCustomFee={false}
      feesList={<div />}
      isLoading={false}
      isSendingMax={false}
      onChooseFee={() => Promise.resolve()}
      onSetSelectedFeeType={() => undefined}
      onValidateBitcoinSpend={() => !showError}
      recipients={[]}
      recommendedFeeRate="2"
      showError={showError}
    />
  );
}

function open(step: ReactNode, { isHidden }: { isHidden: boolean }) {
  render(
    <WalletSettings store={settingsWith({ isHidden })}>
      <MemoryRouter>{step}</MemoryRouter>
    </WalletSettings>
  );
}

/** The balance, and the coins the send can pay from: in BTC, in sats and in dollars. */
const amounts = ['0.051', '5100000', '2550', '0.052', '5200000', '2600'];
/** Each step, and the amount of the send as it has it: typed in BTC, or named by its size. */
const steps: [string, () => ReactNode, string][] = [
  ['the send form', () => <BtcSendForm />, '0.00031'],
  ['the choice of a fee', () => <ChooseFee showError={false} />, '31000'],
];

beforeEach(letTooltipsOpen);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a send with hidden amounts', () => {
  it.each(steps)(
    'names the available balance nowhere, and keeps the amount: %s',
    (_, step, amount) => {
      open(step(), { isHidden: true });
      expect(amountsOnPage(amounts)).toEqual([]);
      expect(document.body.textContent).toContain('***');
      expect(amountsOnPage([amount])).toEqual([amount]);
    }
  );

  it.each(steps)('names the available balance while amounts are shown: %s', (_, step) => {
    open(step(), { isHidden: false });
    expect(amountsOnPage(amounts)).toEqual(['0.051', '2550']);
  });

  it('says that the balance does not cover the send, without the balance', () => {
    open(<ChooseFee showError />, { isHidden: true });
    expect(screen.getByText('Fee is too expensive for available bitcoin balance')).toBeTruthy();
    expect(amountsOnPage(amounts)).toEqual([]);
  });
});
