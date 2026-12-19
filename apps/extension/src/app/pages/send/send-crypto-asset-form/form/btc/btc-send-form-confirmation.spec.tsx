// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type MarketData, createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { BtcSendFormConfirmation } from './btc-send-form-confirmation';

/* HACK -- Cat21: the BTC send confirmation shows the amount without a fiat
   value when no BTC price is known (FAMILY_UX money format), never $0.00.
   The price hook, the transaction decoding, the coins, the broadcast, the
   navigation and the page header are mocked as the page's collaborators. */

const price = vi.hoisted(() => {
  const stub: { current: MarketData | null } = { current: null };
  return stub;
});

vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () => price.current,
}));
// A transfer of 10 000 sats; decoding loads the signing libraries, which jsdom cannot run.
vi.mock('@leather.io/bitcoin', () => ({
  decodeBitcoinTx: () => ({ inputs: [], outputs: [{ amount: 10_000n }] }),
}));
vi.mock('@scure/btc-signer', () => ({
  Transaction: { fromRaw: () => ({ hex: 'aa' }) },
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ refetchUtxos: () => Promise.resolve() }),
}));
vi.mock('@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction', () => ({
  useBitcoinBroadcastTransaction: () => ({ broadcastTx: vi.fn() }),
}));
vi.mock('../../hooks/use-send-form-navigate', () => ({
  useSendFormNavigate: () => ({ toErrorPage: vi.fn() }),
}));
vi.mock('@app/common/persistence', () => ({ queryClient: { invalidateQueries: vi.fn() } }));
vi.mock('@app/features/container/headers/page.header', () => ({ PageHeader: () => null }));
vi.mock('@app/components/address-displayer/form-address-displayer', () => ({
  FormAddressDisplayer: () => null,
}));

afterEach(cleanup);

function renderConfirmation() {
  render(
    <RadixTooltip.Provider>
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/send/btc/confirm',
            state: {
              tx: 'aa',
              fee: 500,
              feeRowValue: '500 sats',
              time: '~10 min',
              recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
            },
          },
        ]}
      >
        <BtcSendFormConfirmation />
      </MemoryRouter>
    </RadixTooltip.Provider>
  );
  return screen.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsAssetValue).textContent;
}

describe('BtcSendFormConfirmation', () => {
  it('shows the amount without a fiat value when no price is known', () => {
    price.current = null;
    const card = renderConfirmation();
    expect(card).toContain('0.0001');
    expect(card).not.toContain('$');
  });

  it('shows the fiat value of the amount at a known price', () => {
    // 59 273 USD per BTC, in cents: 10 000 sats are 5.93 USD.
    price.current = createMarketData(createMarketPair('BTC', 'USD'), createMoney(59273_00, 'USD'));
    expect(renderConfirmation()).toContain('$5.93');
  });
});
